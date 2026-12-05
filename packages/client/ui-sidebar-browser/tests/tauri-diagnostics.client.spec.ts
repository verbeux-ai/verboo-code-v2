import { expect, it, vi } from 'vitest'
import type { TauriSidebarAgent } from '../src/client/tauri/agent.ts'
import { readPageDiagnostics } from '../src/client/tauri/diagnostics.ts'
import type { TauriPage } from '../src/client/tauri/page.ts'

const expectedUrl = 'https://preview.example.test/page'

function fixture(response: unknown, ready = true, url = expectedUrl) {
  let current: string | undefined = url
  const snapshot: object = {
    automationReady: ready,
    handle: 'fixture-tab',
    getSnapshot: () => ({ target: current === undefined ? null : { url: current } }),
  }
  const command = vi.fn(async () => response)
  const transport: object = { command }
  return {
    page: snapshot as TauriPage,
    bridge: transport as TauriSidebarAgent,
    command,
    navigate: (target: string | undefined) => { current = target },
  }
}

it('only reads diagnostics from a ready page at the requested URL', async () => {
  const { page, bridge, command, navigate } = fixture({ status: 'diagnostics' })
  await expect(readPageDiagnostics(undefined, bridge, expectedUrl)).resolves.toBeUndefined()
  const loading = fixture({}, false)
  await expect(readPageDiagnostics(loading.page, loading.bridge, expectedUrl)).resolves.toBeUndefined()
  expect(loading.command).not.toHaveBeenCalled()
  navigate(undefined)
  await expect(readPageDiagnostics(page, bridge, expectedUrl)).resolves.toBeUndefined()
  navigate('https://preview.example.test/other')
  await expect(readPageDiagnostics(page, bridge, expectedUrl)).resolves.toBeUndefined()
  expect(command).not.toHaveBeenCalled()
})

it('discards diagnostics if the tab navigates before the reply arrives', async () => {
  const reply = Promise.withResolvers<unknown>()
  const { page, bridge, command, navigate } = fixture(reply.promise)
  const reading = readPageDiagnostics(page, bridge, expectedUrl)
  expect(command).toHaveBeenCalledExactlyOnceWith(page.handle, { type: 'diagnostics', expectedUrl })
  navigate('https://preview.example.test/another')
  reply.resolve({ status: 'diagnostics', errors: [{ message: 'Old page error', source: 'old.js', line: 12 }] })
  await expect(reading).resolves.toBeUndefined()
})

it.each([null, 'incorrect', { status: 'stale' }])('ignores a bridge reply without diagnostics', async (reply) => {
  const { page, bridge } = fixture(reply)
  await expect(readPageDiagnostics(page, bridge, expectedUrl)).resolves.toBeUndefined()
})

it('returns empty arrays when the bridge omits diagnostic entries', async () => {
  const { page, bridge } = fixture({ status: 'diagnostics' })
  await expect(readPageDiagnostics(page, bridge, expectedUrl)).resolves.toEqual({ errors: [], resources: [] })
})

it('keeps bounded, validated diagnostic fields from the matching page', async () => {
  const error = { message: 'Resource unavailable', source: 'view.js', line: 4 }
  const resource = { url: 'https://preview.example.test/logo.png', status: 404 }
  const noStatus = { url: 'https://preview.example.test/reset.png', status: null }
  const { page, bridge } = fixture({
    status: 'diagnostics',
    errors: [{ ...error, detail: 'Fixture extra field' }, null, { ...error, source: 7 }, { ...error, line: '4' }, {}],
    resources: [{ ...resource, detail: 'Fixture extra field' }, noStatus, {}, { ...resource, status: '404' }, null],
  })
  await expect(readPageDiagnostics(page, bridge, expectedUrl)).resolves.toEqual({
    errors: [error], resources: [resource, noStatus],
  })

  const many = fixture({
    status: 'diagnostics',
    errors: Array.from({ length: 22 }, (_, index) => ({ ...error, line: index + 1 })),
    resources: Array.from({ length: 22 }, () => resource),
  })
  const diagnostics = await readPageDiagnostics(many.page, many.bridge, expectedUrl)
  expect(diagnostics?.errors.map(entry => entry.line)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1))
  expect(diagnostics?.resources).toHaveLength(20)
})
