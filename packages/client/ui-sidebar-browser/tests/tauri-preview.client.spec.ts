import { afterEach, expect, it, vi } from 'vitest'
import { emptyBrowserFrame, type BrowserFrameState } from '../src/client/browser/BrowserFrame.ts'
import { verifyPreview, type PreviewSnapshot } from '../src/client/tauri/preview.ts'

const url = 'http://localhost:2300/'
const preview: PreviewSnapshot = { status: 'ready', command: 'pnpm dev', url, expectedText: 'Preview ready', httpStatus: 200 }
const loaded = { status: 'loaded', documentId: 'original', canReload: true, matchesText: true }
type Page = NonNullable<Parameters<typeof verifyPreview>[0]>
type Agent = NonNullable<Parameters<typeof verifyPreview>[1]>

function fixture() {
  let frame: BrowserFrameState = { ...emptyBrowserFrame(), target: { kind: 'http', url, title: 'Preview' }, address: 'observed' }
  const control = { selectionReady: true, agentPaused: false }
  const page = {
    handle: 'preview-page',
    get selectionReady() { return control.selectionReady },
    get agentPaused() { return control.agentPaused },
    getSnapshot: () => frame,
    reload: vi.fn(),
  } satisfies Page
  const agent = {
    available: true,
    command: vi.fn<Agent['command']>().mockResolvedValue(loaded),
  } satisfies Agent
  const update = (value: Partial<BrowserFrameState>) => { frame = { ...frame, ...value } }
  return { page, agent, update, control }
}

afterEach(() => { vi.useRealTimers() })

it('verifies the exact rendered route and reports network-only verification without the bridge', async () => {
  const { page, agent } = fixture()
  const signal = new AbortController().signal
  await expect(verifyPreview(undefined, agent, preview, signal, false)).resolves.toBe('page-unavailable')
  await expect(verifyPreview(page, agent, { ...preview, url: null }, signal, false)).resolves.toBe('page-unavailable')
  await expect(verifyPreview(page, undefined, preview, signal, false)).resolves.toBe('http-only')
  await expect(verifyPreview(page, agent, preview, signal, false)).resolves.toBe('verified')
  expect(agent.command).toHaveBeenCalledExactlyOnceWith(page.handle, {
    type: 'inspectPreview', expectedUrl: url, expectedText: 'Preview ready',
  })
  expect(page.reload).not.toHaveBeenCalled()
})

it('after requesting a reload, waits for a new document', async () => {
  vi.useFakeTimers()
  const { page, agent } = fixture()
  agent.command.mockResolvedValueOnce(loaded).mockResolvedValueOnce(loaded).mockResolvedValue({ ...loaded, documentId: 'reloaded' })
  const result = verifyPreview(page, agent, { ...preview, expectedText: null }, new AbortController().signal, true)
  await vi.advanceTimersByTimeAsync(500)
  await expect(result).resolves.toBe('verified')
  expect(page.reload).toHaveBeenCalledOnce()
  expect(agent.command).toHaveBeenCalledTimes(3)
  expect(agent.command).toHaveBeenLastCalledWith(page.handle, { type: 'inspectPreview', expectedUrl: url })
})

it('keeps active user input and automation actions intact', async () => {
  const { page, agent, update, control } = fixture()
  const signal = new AbortController().signal
  control.agentPaused = true
  await expect(verifyPreview(page, agent, preview, signal, true)).resolves.toBe('preserved')
  control.agentPaused = false
  update({ agentControl: { mode: 'agent', actionInFlight: true } })
  await expect(verifyPreview(page, agent, preview, signal, true)).resolves.toBe('preserved')
  expect(agent.command).not.toHaveBeenCalled()
  update({ agentControl: { mode: 'agent', actionInFlight: false } })
  agent.command.mockResolvedValueOnce({ ...loaded, canReload: false })
  await expect(verifyPreview(page, agent, preview, signal, true)).resolves.toBe('preserved')

  const pending = Promise.withResolvers<unknown>()
  agent.command.mockReturnValueOnce(pending.promise)
  const result = verifyPreview(page, agent, preview, signal, true)
  update({ agentControl: { mode: 'agent', actionInFlight: true } })
  pending.resolve(loaded)
  await expect(result).resolves.toBe('preserved')
  expect(page.reload).not.toHaveBeenCalled()
})

it('waits for the bounded viewport without accepting a reply from a previous route', async () => {
  vi.useFakeTimers()
  const { page, agent, update } = fixture()
  const pending = Promise.withResolvers<unknown>()
  agent.command.mockReturnValueOnce(pending.promise)
  const result = verifyPreview(page, agent, preview, new AbortController().signal, true)
  update({ target: { kind: 'http', url: 'http://localhost:2300/other', title: 'Other page' } })
  pending.resolve(loaded)
  await vi.advanceTimersByTimeAsync(8_000)
  await expect(result).resolves.toBe('page-unavailable')
  expect(page.reload).not.toHaveBeenCalled()
})

it('waits for a loading, obscured or failed viewport and honors cancellation', async () => {
  vi.useFakeTimers()
  const { page, agent, update, control } = fixture()
  const controller = new AbortController()
  update({ error: { code: undefined, description: undefined } })
  const result = verifyPreview(page, agent, preview, controller.signal, false)
  const canceled = expect(result).rejects.toMatchObject({ name: 'AbortError' })
  update({ error: undefined })
  control.selectionReady = false
  await vi.advanceTimersByTimeAsync(250)
  control.selectionReady = true
  update({ loading: true })
  await vi.advanceTimersByTimeAsync(250)
  expect(agent.command).not.toHaveBeenCalled()
  const pending = Promise.withResolvers<unknown>()
  agent.command.mockReturnValueOnce(pending.promise)
  update({ loading: false })
  await vi.advanceTimersByTimeAsync(250)
  controller.abort()
  pending.resolve(loaded)
  await canceled
})

it('requires well-formed rendered evidence and distinguishes missing preview text', async () => {
  vi.useFakeTimers()
  const { page, agent } = fixture()
  for (const fragment of [
    'unauthorized', null, {}, { status: 'pending' }, { status: 'loaded' },
    { ...loaded, documentId: 3 }, { status: 'loaded', documentId: 'sample' },
    { ...loaded, canReload: 1 }, { status: 'loaded', documentId: 'sample', canReload: true },
    { ...loaded, matchesText: 'yes' },
  ]) agent.command.mockResolvedValueOnce(fragment)
  agent.command.mockResolvedValue({ ...loaded, matchesText: false })
  const result = verifyPreview(page, agent, preview, new AbortController().signal, false)
  await vi.advanceTimersByTimeAsync(8_000)
  await expect(result).resolves.toBe('missing-text')
})
