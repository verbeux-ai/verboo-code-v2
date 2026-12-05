import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { TabId, TabRecord } from '@deepseek-ai/dsh-client-ui-dockkit'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { emptyBrowserFrame, type BrowserFrameState } from '../src/client/browser/BrowserFrame.ts'
import type { BrowserTarget } from '../src/client/browser/url.ts'
import { connectSidebarAgent, type TauriSidebarAgent } from '../src/client/tauri/agent.ts'

type Listener = Parameters<TauriSidebarAgent['subscribe']>[0]
type Request = Extract<Parameters<Listener>[0], { type: 'request' }>['command']
type Sidebar = Parameters<typeof connectSidebarAgent>[0]
const session = 'current' as SessionId
const other = 'other' as SessionId
const route = 'https://preview.example.test/orders?private=id#fragment'
const target: BrowserTarget = { kind: 'https', url: route, title: 'Orders' }
const tab = (id: string, kind = 'browser'): TabRecord => ({ id: id as TabId, kind, contentId: `sidebar://${id}`, title: id })
const initial = tab('orders')

function nativePage(active = initial) {
  const state = { paused: false, ready: true }
  const frame = createSnapshotStore<BrowserFrameState>({ ...emptyBrowserFrame(), target, address: 'observed' })
  const settle = vi.fn<(action?: 'click' | 'type' | 'select') => void>()
  const page = {
    tabId: active.id, handle: `native-${active.id}`, controlEpoch: 7,
    get agentPaused() { return state.paused },
    get automationReady() { return state.ready },
    getSnapshot: () => frame.getSnapshot(),
    loadUrl: vi.fn((address: BrowserTarget) => { frame.set({ ...frame.getSnapshot(), target: address }) }),
    reload: vi.fn(), markAgentAttached: vi.fn(), beginAgentAction: vi.fn(() => settle),
  }
  return { page, frame, state, settle }
}

function fixture() {
  const current = nativePage()
  const privateTab = nativePage(tab('unrelated'))
  const pages = new Map([
    [session, new Set([current.page])],
    [other, new Set([privateTab.page])],
  ])
  const state = { active: initial as TabRecord | undefined, expanded: false }
  const mounted = createSnapshotStore<SessionId | undefined>(session)
  const openTabs = createSnapshotStore<ReturnType<Sidebar['openTabs']['getSnapshot']>>([])
  function list(rows: readonly TabRecord[], id = session): void {
    openTabs.set(rows.map(row => ({ sessionId: id, tabId: row.id, kind: row.kind, contentId: row.contentId })))
  }
  list([initial])
  const sidebar = {
    mounted, openTabs, active: () => state.active,
    isExpanded: () => state.expanded, toggleExpanded: vi.fn(() => { state.expanded = !state.expanded }),
    focus: vi.fn<Sidebar['focus']>(),
    openTab: vi.fn<Sidebar['openTab']>(),
  } satisfies Sidebar
  let receive: Listener | undefined
  const pending = new Map<string, PromiseWithResolvers<unknown>>()
  const command = vi.fn<TauriSidebarAgent['command']>()
  const reply = vi.fn<TauriSidebarAgent['reply']>(async (id, result) => { pending.get(id)?.resolve(result) })
  const unsubscribe = vi.fn(() => { receive = undefined })
  const stop = connectSidebarAgent(sidebar, pages, {
    available: true, command, reply,
    subscribe: (listener) => { receive = listener; return unsubscribe },
  })
  onTestFinished(stop)
  let nextId = 0
  function request(task: Request, requestSession = session, id = `request-${++nextId}`): Promise<unknown> {
    const result = Promise.withResolvers<unknown>()
    pending.set(id, result)
    receive?.({ type: 'request', id, sessionId: requestSession, command: task })
    return result.promise
  }
  const cancel = (id: string) => { receive?.({ type: 'cancel', id }) }
  return { current, pages, privateTab, state, sidebar, list, openTabs, mounted, request, cancel, stop, unsubscribe, command, reply }
}

beforeEach(() => { vi.stubGlobal('location', new URL('http://localhost:5100')) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('only lists visible-session browser tabs and removes queries and fragments from addresses', async () => {
  const f = fixture()
  const unrelated = { sessionId: other, tabId: f.privateTab.page.tabId, kind: 'browser', contentId: 'other' }
  f.list([initial, tab('terminal', 'terminal'), ...Array.from({ length: 25 }, (_, index) => tab(`spare-${index}`))])
  f.openTabs.set([unrelated, ...f.openTabs.getSnapshot()])
  await expect(f.request({ type: 'listTabs' }, other)).resolves.toEqual({ status: 'conversation-hidden', dispatched: false })
  const result = await f.request({ type: 'listTabs' })
  expect(result).toHaveProperty('status', 'listed')
  expect(result).toHaveProperty('tabs.length', 24)
  expect(result).toHaveProperty('tabs.0', { tabRef: initial.id, active: true, title: target.title, url: 'https://preview.example.test/orders' })
  expect(result).toHaveProperty('tabs.1', { tabRef: 'spare-0', active: false, title: '' })
  expect(f.command).not.toHaveBeenCalled()
})

it('does not attach to an unrelated tab or open a new tab without a permitted address', async () => {
  const f = fixture()
  await expect(f.request({ type: 'attach', url: 'file:///tmp/private.html' })).resolves.toEqual({ status: 'address-blocked' })
  await expect(f.request({ type: 'attach', newTab: true })).resolves.toEqual({ status: 'invalid-tab-request' })
  await expect(f.request({ type: 'attach', newTab: true, url: route, tabRef: initial.id })).resolves.toEqual({ status: 'invalid-tab-request' })
  await expect(f.request({ type: 'attach', tabRef: f.privateTab.page.tabId })).resolves.toEqual({ status: 'tab-unavailable' })
  f.state.active = tab('terminal', 'terminal')
  f.list([initial, tab('second')])
  await expect(f.request({ type: 'attach', url: route })).resolves.toEqual({ status: 'select-tab' })
  f.list([])
  await expect(f.request({ type: 'attach' })).resolves.toEqual({ status: 'select-tab' })
  f.list(Array.from({ length: 24 }, (_, index) => tab(`browser-${index}`)))
  await expect(f.request({ type: 'attach', newTab: true, url: route })).resolves.toEqual({ status: 'tab-limit' })
  expect(f.sidebar.openTab).not.toHaveBeenCalled()
  expect(f.current.page.loadUrl).not.toHaveBeenCalled()
})

it('focuses a retained tab, navigates once, and reloads only when explicitly requested', async () => {
  vi.useFakeTimers()
  const f = fixture()
  f.state.active = tab('terminal', 'terminal')
  f.sidebar.focus.mockImplementation(() => { f.state.active = initial })
  const expected = 'https://preview.example.test/new'
  const result = f.request({ type: 'attach', url: expected })
  await vi.advanceTimersByTimeAsync(75)
  await expect(result).resolves.toEqual({ status: 'attached', handle: f.current.page.handle, tabRef: initial.id, url: expected })
  expect(f.sidebar.focus).toHaveBeenCalledExactlyOnceWith(initial.id)
  expect(f.sidebar.toggleExpanded).toHaveBeenCalledOnce()
  expect(f.current.page.loadUrl).toHaveBeenCalledExactlyOnceWith({ kind: 'https', url: expected, title: 'preview.example.test' })
  expect(f.current.page.reload).not.toHaveBeenCalled()
  const reload = f.request({ type: 'attach', tabRef: initial.id, reload: true })
  await vi.advanceTimersByTimeAsync(75)
  await expect(reload).resolves.toHaveProperty('status', 'attached')
  expect(f.current.page.reload).toHaveBeenCalledOnce()
  expect(f.current.page.markAgentAttached).toHaveBeenCalledTimes(2)
})

it('confirms a new tab was actually created before attaching', async () => {
  const f = fixture()
  const freshTab = tab('fresh-preview')
  const fresh = nativePage(freshTab)
  await expect(f.request({ type: 'attach', newTab: true, url: route })).resolves.toEqual({ status: 'tab-unavailable' })
  f.sidebar.openTab.mockImplementation(() => {
    f.state.active = freshTab
    f.pages.get(session)?.add(fresh.page)
  })
  await expect(f.request({ type: 'attach', newTab: true, url: route })).resolves.toMatchObject({ status: 'attached', tabRef: freshTab.id })
  expect(f.sidebar.openTab).toHaveBeenLastCalledWith('browser', { params: { url: route }, revealIfOpened: false })
})

it('keeps a failed, empty, or manually paused tab from automatic attachment', async () => {
  const f = fixture()
  f.current.frame.set({ ...f.current.frame.getSnapshot(), error: { code: 7, description: 'Fixture page failed' } })
  await expect(f.request({ type: 'attach' })).resolves.toEqual({ status: 'page-unavailable' })
  f.current.frame.set(emptyBrowserFrame())
  f.current.state.paused = true
  await expect(f.request({ type: 'attach', url: route })).resolves.toMatchObject({ status: 'paused', tabRef: initial.id })
  f.current.state.paused = false
  await expect(f.request({ type: 'attach', reload: true })).resolves.toEqual({ status: 'enter-address' })
  expect(f.current.page.markAgentAttached).not.toHaveBeenCalled()
})

it.each(['tab changed', 'conversation changed', 'viewport timeout'] as const)('retires a pending attachment on %s', async (cause) => {
  vi.useFakeTimers()
  const f = fixture()
  f.pages.delete(session)
  const result = f.request({ type: 'attach', url: route })
  if (cause === 'tab changed') f.state.active = tab('other-tab')
  else if (cause === 'conversation changed') f.mounted.set(other)
  await vi.advanceTimersByTimeAsync(cause === 'viewport timeout' ? 5_100 : 75)
  await expect(result).resolves.toEqual({ status: cause === 'tab changed' ? 'tab-changed' : 'page-unavailable' })
  expect(f.command).not.toHaveBeenCalled()
})

it('returns downloads from the owning tab and respects tab visibility and manual control for guest commands', async () => {
  const f = fixture()
  const download = { id: 1, name: 'saved.txt', status: 'complete' as const }
  const handle = f.current.page.handle
  await expect(f.request({ type: 'listDownloads', handle })).resolves.toEqual({ status: 'listed', downloads: [] })
  f.current.frame.set({ ...f.current.frame.getSnapshot(), downloads: [download] })
  await expect(f.request({ type: 'listDownloads', handle })).resolves.toEqual({ status: 'listed', downloads: [download] })
  await expect(f.request({ type: 'listDownloads', handle: f.privateTab.page.handle })).resolves.toEqual({ status: 'tab-unavailable' })
  await expect(f.request({ type: 'observe', handle: f.privateTab.page.handle })).resolves.toEqual({ status: 'tab-hidden', dispatched: false })
  f.current.state.ready = false
  await expect(f.request({ type: 'observe', handle })).resolves.toEqual({ status: 'tab-hidden', dispatched: false })
  f.current.state.paused = true
  await expect(f.request({ type: 'observe', handle })).resolves.toEqual({ status: 'paused', dispatched: false })
  expect(f.command).not.toHaveBeenCalled()
  f.current.state.ready = true
  f.current.state.paused = false
  f.command.mockResolvedValue({ status: 'observed' })
  await expect(f.request({ type: 'observe', handle })).resolves.toEqual({ status: 'observed' })
  expect(f.command).toHaveBeenCalledExactlyOnceWith(handle, { type: 'observe' }, f.current.page.controlEpoch)
  expect(f.current.page.beginAgentAction).not.toHaveBeenCalled()
})

it('settles only confirmed dispatched actions and reports an unknown native result distinctly', async () => {
  const f = fixture()
  const action = { type: 'click', targetRef: 'refresh' } as const
  const task = { type: 'act', handle: f.current.page.handle, observationRef: 'current-view', action } as const
  f.command
    .mockResolvedValueOnce({ status: 'ok', dispatched: true })
    .mockResolvedValueOnce({ status: 'blocked', dispatched: false })
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce('no-result')
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce(new Error('sidebar_guest_outcome_unknown'))
    .mockRejectedValueOnce(new Error('fixture stopped'))
  await expect(f.request(task)).resolves.toMatchObject({ dispatched: true })
  expect(f.current.settle).toHaveBeenLastCalledWith('click')
  for (const result of [{ status: 'blocked', dispatched: false }, null, 'no-result', {}]) {
    await expect(f.request(task)).resolves.toEqual(result)
    expect(f.current.settle).toHaveBeenLastCalledWith(undefined)
  }
  await expect(f.request(task)).resolves.toEqual({ status: 'outcome-unknown' })
  await expect(f.request(task)).resolves.toEqual({ status: 'page-unavailable' })
  expect(f.current.page.beginAgentAction).toHaveBeenCalledTimes(7)
})

it('suppresses duplicate and canceled requests and detaches its listener on cleanup', async () => {
  vi.useFakeTimers()
  const f = fixture()
  f.current.state.ready = false
  void f.request({ type: 'attach' }, session, 'cancel-me')
  void f.request({ type: 'attach' }, session, 'cancel-me')
  await vi.advanceTimersByTimeAsync(5)
  expect(f.sidebar.focus).toHaveBeenCalledOnce()
  f.cancel('missing')
  f.cancel('cancel-me')
  await vi.advanceTimersByTimeAsync(75)
  expect(f.reply).not.toHaveBeenCalled()
  void f.request({ type: 'attach' }, session, 'unmount-me')
  f.stop()
  await vi.advanceTimersByTimeAsync(75)
  expect(f.reply).not.toHaveBeenCalled()
  expect(f.unsubscribe).toHaveBeenCalledOnce()
})

it('reports a failed reply without surfacing details from the transport', async () => {
  const f = fixture()
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  f.reply.mockRejectedValueOnce(new Error('private fixture transport'))
  void f.request({ type: 'listTabs' })
  await vi.waitFor(() => { expect(error).toHaveBeenCalledExactlyOnceWith('Verboo Code: sidebar agent reply unavailable') })
})
