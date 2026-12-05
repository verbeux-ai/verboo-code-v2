// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { PreviewSnapshot, Verification } from '../src/client/tauri/preview.ts'
import { ProjectPreview as PreviewSurface, useProjectBrowserWorkspace } from '../src/client/view/ProjectPreview.tsx'
import { en } from '../src/client/locales.ts'

type Props = Omit<ComponentProps<typeof PreviewSurface>, 'workspace'> & { sessionId: string }
type Snapshot = ReturnType<Props['services']['workspaceList']['getSnapshot']>
type Row = Snapshot['items'][number]
const url = 'http://localhost:2400/'
const path = '/work/project'
const updated = '2026-12-02T10:00:00.000Z'
const workspace: Row = {
  workspaceId: 'project' as Row['workspaceId'], title: 'Project', path,
  sessionIds: ['other' as Row['sessionIds'][number], 'current' as Row['sessionIds'][number]],
  createdAt: updated, updatedAt: updated,
}
const idle: PreviewSnapshot = { status: 'idle', command: 'pnpm dev', url: null, expectedText: null, httpStatus: null }
const ready: PreviewSnapshot = { ...idle, status: 'ready', url, httpStatus: 200 }
const labels: Readonly<Record<string, string>> = en

function ProjectPreview({ sessionId, ...props }: Props) {
  const workspace = useProjectBrowserWorkspace(props.services, sessionId)
  return workspace === undefined ? null : <PreviewSurface {...props} workspace={workspace} />
}

function fixture() {
  let listener: (() => void) | undefined
  const workspaceList = createSnapshotStore<Snapshot>({
    items: [workspace], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
  })
  const unsubscribe = vi.fn(() => { listener = undefined })
  const run = vi.fn<Props['services']['run']>().mockResolvedValue(idle)
  const verify = vi.fn<Props['services']['verify']>().mockResolvedValue('verified')
  const props: Props = {
    sessionId: 'current', tabId: 'tab', visible: true, currentUrl: undefined, browserBusy: false, navigate: vi.fn(),
    services: { workspaceList, run, verify, onTurnComplete: (callback) => { listener = callback; return unsubscribe } },
    t: (key, params) => (labels[key] ?? key).replace(/\{(\w+)\}/g, (_match: string, name: string) => String(params?.[name])),
  }
  return { props, workspaceList, unsubscribe, run, verify, complete: () => { listener?.() } }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const click = (label: string) => { fireEvent.click(screen.getByRole('button', { name: label })) }

it('mounts for the current workspace and starts its preview through readiness, verification and stop', async () => {
  vi.useFakeTimers()
  const f = fixture()
  const starting = Promise.withResolvers<PreviewSnapshot>()
  f.run.mockResolvedValueOnce(idle).mockReturnValueOnce(starting.promise)
    .mockResolvedValueOnce(ready).mockResolvedValueOnce(ready)
    .mockResolvedValueOnce({ ...idle, status: 'stopped' }).mockResolvedValueOnce(idle)
  const profile = { get: vi.fn().mockResolvedValue(false), remember: vi.fn(), clear: vi.fn() }
  const props = { ...f.props, services: { ...f.props.services, profile } }
  const view = render(<ProjectPreview {...props} sessionId="unassociated" />)
  expect(screen.queryByRole('region')).toBeNull()
  view.rerender(<ProjectPreview {...props} visible={false} />)
  click(en['preview.title'])
  expect(f.run).not.toHaveBeenCalled()
  await act(async () => { view.rerender(<ProjectPreview {...props} />) })
  expect(screen.getByText(idle.command ?? '')).toBeTruthy()
  expect(screen.getByRole('status').textContent).toBe(en['preview.idle'])
  expect(screen.getByRole('button', { name: en['profile.title'] })).toBeTruthy()
  click(en['preview.start'])
  expect(screen.getByRole('status').textContent).toBe(en['preview.starting'])
  expect(screen.getByRole<HTMLButtonElement>('button', { name: en['preview.start'] }).disabled).toBe(true)
  f.complete()
  expect(f.run).toHaveBeenCalledTimes(2)
  await act(async () => {
    starting.resolve({ ...ready, status: 'starting' })
    await starting.promise
  })
  expect(screen.getByRole('status').textContent).toBe(en['preview.starting'])
  expect(screen.getByRole('button', { name: en['preview.open'] })).toBeTruthy()
  await act(async () => { await vi.advanceTimersByTimeAsync(350) })
  expect(f.run.mock.calls.slice(0, 3)).toEqual([
    [path, { type: 'inspect' }], [path, { type: 'start', command: idle.command }], [path, { type: 'inspect' }],
  ])
  expect(props.navigate).toHaveBeenCalledExactlyOnceWith(url)
  expect(f.verify).toHaveBeenCalledWith(props.tabId, ready, expect.any(AbortSignal), false)
  expect(screen.getByRole('status').textContent).toBe(en['preview.verified'])
  await act(async () => { f.complete() })
  expect(f.run).toHaveBeenCalledTimes(3)
  view.rerender(<ProjectPreview {...props} currentUrl={url} />)
  await act(async () => { f.complete() })
  expect(f.run).toHaveBeenLastCalledWith(path, { type: 'check' })
  expect(f.verify).toHaveBeenLastCalledWith(props.tabId, ready, expect.any(AbortSignal), true)
  expect(props.navigate).toHaveBeenCalledTimes(1)
  await act(async () => { click(en['preview.stop']) })
  expect(f.run).toHaveBeenLastCalledWith(path, { type: 'stop' })
  expect(screen.getByRole('status').textContent).toBe(en['preview.stopped'])
  await act(async () => { click(en['preview.reload-config']) })
  expect(f.run).toHaveBeenLastCalledWith(path, { type: 'inspect' })
  expect(screen.getByRole('status').textContent).toBe(en['preview.idle'])
  click(en['preview.title'])
  expect(f.unsubscribe).toHaveBeenCalledOnce()
  expect(screen.queryByRole('status')).toBeNull()
})

it('opens an HTTP failure for inspection and leaves a failed verification visible', async () => {
  const f = fixture()
  const error = { ...ready, status: 'http-error' as const, httpStatus: 503 }
  f.run.mockResolvedValueOnce(ready).mockResolvedValueOnce(error).mockResolvedValue(ready)
  f.verify.mockRejectedValueOnce(new Error('Fixture bridge failure')).mockResolvedValueOnce('http-only')
  const view = render(<ProjectPreview {...f.props} />)
  click(en['preview.title'])
  await screen.findByText(en['preview.ready'])
  click(en['preview.open'])
  await screen.findByText('HTTP 503 on the preview route.')
  expect(f.props.navigate).toHaveBeenCalledExactlyOnceWith(url)
  expect(f.verify).not.toHaveBeenCalled()
  view.rerender(<ProjectPreview {...f.props} currentUrl={url} />)
  click(en['preview.verify'])
  await screen.findByText(en['preview.unavailable'])
  click(en['preview.verify'])
  await screen.findByText(en['preview.http-only'])
})

it('avoids a second navigation when a pending start reaches the route already open', async () => {
  const f = fixture()
  const pending = Promise.withResolvers<PreviewSnapshot>()
  f.run.mockResolvedValueOnce(idle).mockReturnValueOnce(pending.promise)
  const view = render(<ProjectPreview {...f.props} />)
  click(en['preview.title'])
  await screen.findByText(en['preview.idle'])
  click(en['preview.start'])
  view.rerender(<ProjectPreview {...f.props} currentUrl={url} />)
  pending.resolve(ready)
  await screen.findByText(en['preview.verified'])
  expect(f.props.navigate).not.toHaveBeenCalled()
})

it.each(['succeeds', 'fails'] as const)('ignores a verification that %s after moving to another workspace', async (outcome) => {
  const f = fixture()
  const pending = Promise.withResolvers<Verification>()
  f.run.mockResolvedValue(ready)
  f.verify.mockReturnValueOnce(pending.promise)
  render(<ProjectPreview {...f.props} currentUrl={url} />)
  click(en['preview.title'])
  await screen.findByText(en['preview.ready'])
  click(en['preview.verify'])
  await screen.findByText(en['preview.checking'])
  const signal = f.verify.mock.calls[0]?.[2]
  expect(signal?.aborted).toBe(false)
  await act(async () => {
    f.workspaceList.set({ ...f.workspaceList.getSnapshot(), items: [{ ...workspace, path: '/work/next' }] })
  })
  expect(signal?.aborted).toBe(true)
  await act(async () => {
    if (outcome === 'succeeds') pending.resolve('verified')
    else pending.reject(new Error('Previous workspace unavailable'))
    await pending.promise.catch(() => undefined)
  })
  expect(screen.queryByText(en['preview.verified'])).toBeNull()
  expect(f.unsubscribe).toHaveBeenCalledOnce()
  click(en['preview.title'])
  await screen.findByText(en['preview.ready'])
  expect(f.run).toHaveBeenLastCalledWith('/work/next', { type: 'inspect' })
})
