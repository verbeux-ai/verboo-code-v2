// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PaneId, TabId } from '@deepseek-ai/dsh-client-ui-dockkit'
import { observeSidebarFocus } from '@deepseek-ai/dsh-client-ui-sidebar-right/src/client/focus.ts'
import { createBrowserControllers, type BrowserControllerState, type BrowserInjected } from '../src/client/browser/BrowserController.ts'
import { createBrowserStore } from '../src/client/browser/store.ts'
import type { BrowserBodyProps } from '../src/client/view/BrowserBody.tsx'
import { BrowserBody } from '../src/client/view/BrowserBody.tsx'
import { WEB_BROWSER_SANDBOX } from '../src/client/view/IframePresentation.ts'
import { createIframePage } from '../src/client/pages.ts'
import { zh } from '../src/client/locales.ts'
import { browserAddressCheckpoint, type BrowserTabState } from '../src/client/browser/BrowserPersistence.ts'
import type { BrowserPageFactory, BrowserPageOptions } from '../src/client/browser/BrowserPage.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { emptyBrowserFrame, type BrowserFrameState } from '../src/client/browser/BrowserFrame.ts'

const SESSION = 'session' as SessionId
const TAB = 'tab' as TabId
const messages: Readonly<Record<string, string>> = zh
const lifetimes = new Set<AbortController>()
const controllers: BrowserInjected[] = []
let mountSequence = 0

function hookOf<T>(store: { subscribe(listener: () => void): () => void; getSnapshot(): T }) {
  return function useSelector<S>(select: (state: T) => S): S {
    return select(useSyncExternalStore(
      listener => store.subscribe(listener),
      () => store.getSnapshot(),
    ))
  }
}

const absentState = {
  subscribe: (_listener: () => void): (() => void) => () => {},
  getSnapshot: (): BrowserControllerState | undefined => undefined,
}

function mountBrowser(navigation?: { readonly url?: string },
  options: {
    initial?: BrowserTabState
    createPage?: BrowserPageFactory
    refreshShortcut?: ReturnType<BrowserBodyProps['useTabInfo']>['tab']['refreshShortcut']
    captureSelection?: BrowserInjected['captureSelection']
    insertQuote?: BrowserBodyProps['inputActions']['insertQuote']
    setManualControl?: BrowserInjected['setManualControl']
    running?: boolean
    pickChangeTarget?: BrowserInjected['pickChangeTarget']
    pickArea?: BrowserInjected['pickArea']
    submitAreaQuestion?: BrowserInjected['submitAreaQuestion']
    projectPreview?: BrowserInjected['projectPreview']
    readDiagnostics?: BrowserInjected['readDiagnostics']
    revealDownload?: BrowserInjected['revealDownload']
  } = {}) {
  const store = createBrowserStore().create(`browser-body-test-${String(++mountSequence)}`)
  if (options.initial !== undefined) store.actions.replace(TAB, options.initial)
  const lifetime = new AbortController()
  lifetimes.add(lifetime)
  const external = vi.fn<(url: string) => void>()
  const injected = createBrowserControllers(store.actions, options.createPage ?? createIframePage, () => true, external)
  controllers.push(injected)
  const { keyedHooks, ...commands } = injected
  const visibility = createSnapshotStore(true)
  const tabActions = { bindCommands: vi.fn<ReturnType<BrowserBodyProps['useTabInfo']>['tab']['actions']['bindCommands']>(() => vi.fn()), openResource: vi.fn(), openTab: vi.fn(), close: vi.fn() }
  const props: Pick<BrowserBodyProps, 'sessionId' | 'useTabInfo' | 'useStore' | 'actions' | 't' | 'useBrowserState'>
    & Omit<BrowserInjected, 'keyedHooks'> = {
      sessionId: SESSION,
      useTabInfo: () => ({
        sidebar: { expanded: true, fullscreen: false }, panel: { id: 'pane' as PaneId, isFloating: false },
        tab: {
          id: TAB, kind: 'browser', title: 'Browser', contentId: 'sidebar://browser/1',
          visible: useSyncExternalStore(listener => visibility.subscribe(listener), () => visibility.getSnapshot()),
          navigation: { address: 'sidebar://browser/1', params: navigation, revision: 0 },
          signal: lifetime.signal,
          actions: tabActions, refreshShortcut: options.refreshShortcut,
        },
      }),
      useStore: hookOf(store),
      actions: store.actions,
      t: (key, params) => {
        const template = messages[key] ?? key
        return params === undefined ? template : template.replace(/\{(\w+)\}/g, (_match, name: string) => String(params[name]))
      },
      ...commands,
      useBrowserState: (key: string) => {
        const state = keyedHooks.browserState(key) ?? absentState
        return useSyncExternalStore(state.subscribe, state.getSnapshot)
      },
    }
  const renderBody = () => render(<BrowserBody {...{
    ...props, captureSelection: options.captureSelection,
    pickChangeTarget: options.pickChangeTarget,
    inputActions: { insertQuote: options.insertQuote },
    pickArea: options.pickArea, submitAreaQuestion: options.submitAreaQuestion,
    projectPreview: options.projectPreview, readDiagnostics: options.readDiagnostics, revealDownload: options.revealDownload,
    setManualControl: options.setManualControl,
    useSession: <T,>(select: (snapshot: { running: boolean }) => T): T => select({ running: options.running ?? false }),
  } as BrowserBodyProps} />)
  return {
    view: renderBody(), remount: renderBody, store, lifetime, injected, tabActions, external, visibility,
  }
}

afterEach(async () => {
  cleanup()
  await Promise.all(controllers.splice(0).map(controller => controller.dispose()))
  for (const lifetime of lifetimes) lifetime.abort()
  lifetimes.clear()
  localStorage.clear()
  vi.restoreAllMocks()
})

const orderPage = { kind: 'https', url: 'https://fixture.example/orders', title: 'Orders' } as const

function nativeFrame(overrides: Partial<BrowserFrameState> = {}) {
  const snapshot = createSnapshotStore<BrowserFrameState>({
    ...emptyBrowserFrame(), address: 'observed', target: orderPage, ...overrides,
  })
  const frame = { ...snapshot, loadUrl: vi.fn(), goBack: vi.fn(), goForward: vi.fn(), reload: vi.fn(), dispose: async () => {} }
  const createPage: BrowserPageFactory = () => ({ frame, presentation: { mount: () => () => {} } })
  return { snapshot, frame, createPage }
}

it('binds the native tab refresh command and reveals the chosen download for that tab', async () => {
  const page = nativeFrame()
  const revealDownload = vi.fn<NonNullable<BrowserInjected['revealDownload']>>().mockResolvedValue(true)
  const f = mountBrowser(undefined, { createPage: page.createPage, revealDownload })
  const refresh = f.tabActions.bindCommands.mock.lastCall?.[0]?.refresh
  if (refresh === undefined) throw new Error('Expected the tab refresh command')
  act(() => { refresh() })
  expect(page.frame.reload).toHaveBeenCalledOnce()
  const downloads = f.view.getByRole('button', { name: zh['downloads.title'] })
  fireEvent.click(downloads)
  expect(f.view.getByText(zh['downloads.empty'])).toBeTruthy()
  act(() => {
    page.snapshot.set({ ...page.snapshot.getSnapshot(), downloads: [{ id: 8, name: 'orders.pdf', status: 'complete' }] })
  })
  fireEvent.click(f.view.getByRole('button', { name: zh['downloads.reveal'] }))
  await waitFor(() => { expect(revealDownload).toHaveBeenCalledExactlyOnceWith(TAB, 8) })
  fireEvent.click(downloads)
  expect(f.view.queryByText('orders.pdf')).toBeNull()
})

it('supports keyboard search, normal blur and submission without reopening the history menu', () => {
  const page = nativeFrame()
  const f = mountBrowser(undefined, { createPage: page.createPage, captureSelection: vi.fn() })
  const address = f.view.getByRole('combobox')
  fireEvent.keyDown(address, { key: 'ArrowDown' })
  act(() => {
    f.store.actions.visit({ url: 'https://history.example/untitled', title: '' }, Date.now() - 100)
    f.store.actions.visit({ url: 'https://history.example/recent', title: 'Recent orders' }, Date.now())
  })
  fireEvent.change(address, { target: { value: 'history.example' } })
  const options = f.view.getAllByRole('option')
  expect(options.map(option => option.textContent)).toEqual([
    'Recent ordershttps://history.example/recent', 'https://history.example/untitled',
  ])
  const scrollIntoView = vi.fn()
  for (const option of options) Object.assign(option, { scrollIntoView })
  fireEvent.keyDown(address, { key: 'ArrowUp' })
  expect(options[1]?.getAttribute('aria-selected')).toBe('true')
  fireEvent.keyDown(address, { key: 'ArrowDown' })
  expect(options[0]?.getAttribute('aria-selected')).toBe('true')
  expect(scrollIntoView).toHaveBeenCalledTimes(2)
  fireEvent.keyDown(address, { key: 'Escape' })
  expect(f.view.queryByRole('listbox')).toBeNull()
  fireEvent.change(address, { target: { value: 'un' } })
  fireEvent.blur(address)
  expect(f.view.queryByRole('listbox')).toBeNull()
  fireEvent.change(address, { target: { value: 'untitled' } })
  const row = f.view.getByRole('option')
  Object.assign(row, { scrollIntoView })
  fireEvent.keyDown(address, { key: 'ArrowDown' })
  const go = f.view.getByRole('button', { name: zh.go })
  fireEvent.mouseDown(go)
  if (go.closest('form') === null) throw new Error('Expected the address form')
  fireEvent.submit(go.closest('form')!)
  expect(page.frame.loadUrl).toHaveBeenLastCalledWith(expect.objectContaining({ url: 'https://history.example/untitled' }))
})

it.each(['navigation', 'hide', 'abort', 'unmount'] as const)('ignores a native selection that completes after %s', async (event) => {
  const page = nativeFrame()
  const capture = Promise.withResolvers<Awaited<ReturnType<NonNullable<BrowserInjected['captureSelection']>>>>()
  const captureSelection = vi.fn<NonNullable<BrowserInjected['captureSelection']>>()
    .mockResolvedValue({ status: 'empty' }).mockReturnValueOnce(capture.promise)
  const insertQuote = vi.fn<BrowserBodyProps['inputActions']['insertQuote']>().mockReturnValue(true)
  const f = mountBrowser(undefined, { createPage: page.createPage, captureSelection, insertQuote })
  await waitFor(() => { expect(captureSelection).toHaveBeenCalledExactlyOnceWith(TAB, expect.any(Number)) })
  act(() => {
    if (event === 'navigation') page.snapshot.set({
      ...page.snapshot.getSnapshot(), target: { ...orderPage, url: 'https://fixture.example/different' },
    })
    if (event === 'hide') f.visibility.set(false)
    if (event === 'abort') f.lifetime.abort()
  })
  if (event === 'unmount') f.view.unmount()
  await act(async () => {
    capture.resolve({ status: 'selected', text: 'Old selection', url: orderPage.url, title: '', capturedAt: '2026-12-02T10:00:00Z' })
    await capture.promise
  })
  expect(insertQuote).not.toHaveBeenCalled()
})

it('recovers automatic selection after a draft or native failure', async () => {
  const page = nativeFrame()
  const captureSelection = vi.fn<NonNullable<BrowserInjected['captureSelection']>>()
    .mockResolvedValueOnce({ status: 'selected', text: 'Order summary', url: orderPage.url, title: '', capturedAt: '2026-12-02T10:00:00Z' })
    .mockRejectedValueOnce(new Error('Selection unavailable'))
    .mockResolvedValueOnce({ status: 'selected', text: 'Updated order', url: orderPage.url, title: '', capturedAt: '2026-12-02T10:00:01Z' })
    .mockResolvedValue({ status: 'empty' })
  const insertQuote = vi.fn<BrowserBodyProps['inputActions']['insertQuote']>().mockReturnValueOnce(false).mockReturnValue(true)
  const f = mountBrowser(undefined, { createPage: page.createPage, captureSelection, insertQuote })
  expect(await f.view.findByText(zh['selection.draft-unavailable'])).toBeTruthy()
  expect(insertQuote.mock.lastCall?.[0]).toContain(orderPage.url)
  await waitFor(() => { expect(insertQuote).toHaveBeenCalledTimes(2) })
  expect(insertQuote.mock.lastCall?.[0]).toContain('Updated order')
  expect(f.view.queryByText(zh['selection.draft-unavailable'])).toBeNull()
})

it('pauses automatic selection while the document is hidden and reports the native capture limits after resuming', async () => {
  vi.useFakeTimers()
  try {
    const page = nativeFrame()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const captureSelection = vi.fn<NonNullable<BrowserInjected['captureSelection']>>()
      .mockResolvedValueOnce({ status: 'sensitive' })
      .mockResolvedValueOnce({ status: 'too-large' })
      .mockResolvedValue({ status: 'empty' })
    const insertQuote = vi.fn()
    const f = mountBrowser(undefined, { createPage: page.createPage, captureSelection, insertQuote })
    hidden.mockReturnValue(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(350) })
    expect(captureSelection).not.toHaveBeenCalled()
    hidden.mockReturnValue(false)
    const visibleAt = Date.now()
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(350) })
    expect(captureSelection).toHaveBeenCalledExactlyOnceWith(TAB, visibleAt)
    expect(f.view.getByText(zh['selection.sensitive'])).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(350) })
    expect(f.view.getByText(zh['selection.too-large'])).toBeTruthy()
    expect(insertQuote).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

it('does not display a native selection failure after the originating panel is hidden', async () => {
  const page = nativeFrame()
  const result = Promise.withResolvers<Awaited<ReturnType<NonNullable<BrowserInjected['captureSelection']>>>>()
  const captureSelection = vi.fn<NonNullable<BrowserInjected['captureSelection']>>().mockReturnValue(result.promise)
  const f = mountBrowser(undefined, { createPage: page.createPage, captureSelection, insertQuote: vi.fn() })
  await waitFor(() => { expect(captureSelection).toHaveBeenCalledOnce() })
  act(() => { f.visibility.set(false) })
  await act(async () => {
    result.reject(new Error('The guest closed'))
    await result.promise.catch(() => {})
  })
  expect(f.view.queryByText(zh['selection.unavailable'])).toBeNull()
})

it.each(['changed', 'sensitive', 'unavailable'] as const)('reports an interrupted element picker: %s', async (outcome) => {
  const page = nativeFrame()
  const pickChangeTarget = vi.fn<NonNullable<BrowserInjected['pickChangeTarget']>>()
  if (outcome === 'unavailable') pickChangeTarget.mockRejectedValueOnce(new Error('Browser transport unavailable'))
  else pickChangeTarget.mockResolvedValueOnce(outcome)
  const f = mountBrowser(undefined, { createPage: page.createPage, pickChangeTarget })
  fireEvent.click(f.view.getByRole('button', { name: zh['change.request'] }))
  expect(await f.view.findByText(outcome === 'sensitive' ? zh['area.sensitive'] : zh[`selection.${outcome}`])).toBeTruthy()
  expect(f.view.queryByText(zh['change.pick'])).toBeNull()
})

it('cancels element picking from the toolbar or Escape while the native selection is still pending', async () => {
  const page = nativeFrame()
  const pickChangeTarget = vi.fn<NonNullable<BrowserInjected['pickChangeTarget']>>()
    .mockImplementation(async (_tabId, signal) => {
      await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
      return 'cancelled'
    })
  const f = mountBrowser(undefined, { createPage: page.createPage, pickChangeTarget })
  const request = f.view.getByRole('button', { name: zh['change.request'] })
  fireEvent.click(request)
  expect(f.view.getByText(zh['change.pick'])).toBeTruthy()
  fireEvent.keyDown(request, { key: 'Escape' })
  await waitFor(() => { expect(request.getAttribute('aria-pressed')).toBe('false') })
  fireEvent.click(request)
  fireEvent.click(request)
  await waitFor(() => { expect(request.getAttribute('aria-pressed')).toBe('false') })
  expect(pickChangeTarget.mock.calls.map(([, signal]) => signal.aborted)).toEqual([true, true])
})

it('coalesces element requests and ignores a late callback after leaving the tab', async () => {
  const page = nativeFrame()
  const pickChangeTarget = vi.fn<NonNullable<BrowserInjected['pickChangeTarget']>>()
  const result = Promise.withResolvers<Awaited<ReturnType<NonNullable<BrowserInjected['pickChangeTarget']>>>>()
  pickChangeTarget.mockReturnValue(result.promise)
  const f = mountBrowser(undefined, { createPage: page.createPage, pickChangeTarget })
  const request = f.view.getByRole('button', { name: zh['change.request'] })
  act(() => {
    fireEvent.click(request)
    fireEvent.click(request)
  })
  expect(pickChangeTarget).toHaveBeenCalledOnce()
  const selection = pickChangeTarget.mock.lastCall
  if (selection === undefined) throw new Error('Expected the native selection request')
  act(() => { f.visibility.set(false) })
  expect(selection[1].aborted).toBe(true)
  await act(async () => {
    selection[2]({
      title: orderPage.title, url: orderPage.url, capturedAt: '2026-12-02T10:00:00Z', target: 'button', text: 'Add order', x: 60,
    })
    result.resolve('sensitive')
    await result.promise
  })
  expect(f.view.queryByText('Add order')).toBeNull()
  expect(f.view.queryByText(zh['area.sensitive'])).toBeNull()
})

it.each(['sensitive', 'unavailable', 'cancelled', 'hidden'] as const)('settles a native area request that became %s', async (outcome) => {
  const page = nativeFrame()
  const pickArea = vi.fn<NonNullable<BrowserInjected['pickArea']>>()
  const picked = Promise.withResolvers<Awaited<ReturnType<NonNullable<BrowserInjected['pickArea']>>>>()
  if (outcome === 'unavailable') pickArea.mockRejectedValueOnce(new Error('Native capture unavailable'))
  else if (outcome === 'hidden') pickArea.mockReturnValueOnce(picked.promise)
  else pickArea.mockResolvedValueOnce({ status: outcome })
  const f = mountBrowser(undefined, { createPage: page.createPage, pickArea, submitAreaQuestion: vi.fn() })
  const ask = f.view.getByRole('button', { name: zh['area.ask'] })
  fireEvent.click(ask)
  if (outcome === 'hidden') {
    expect(f.view.getByText(zh['area.pick'])).toBeTruthy()
    await act(async () => { f.visibility.set(false) })
    await waitFor(() => { expect(pickArea.mock.lastCall?.[1].aborted).toBe(true) })
    await act(async () => { picked.resolve({ status: 'captured', image: 'preview' }); await picked.promise })
  }
  await waitFor(() => { expect(f.view.queryByText(zh['area.pick'])).toBeNull() })
  expect(ask.getAttribute('aria-pressed')).toBe('false')
  if (outcome === 'sensitive' || outcome === 'unavailable') expect(f.view.getByText(zh[`area.${outcome}`])).toBeTruthy()
  expect(f.view.queryByRole('form', { name: zh['area.ask'] })).toBeNull()
})

it('offers an area retry after a failed submission and cancels without altering the conversation', async () => {
  const page = nativeFrame()
  const pickArea = vi.fn<NonNullable<BrowserInjected['pickArea']>>().mockResolvedValue({ status: 'captured', image: 'preview' })
  const submitAreaQuestion = vi.fn<NonNullable<BrowserInjected['submitAreaQuestion']>>().mockRejectedValueOnce(new Error('Request failed'))
  const f = mountBrowser(undefined, { createPage: page.createPage, pickArea, submitAreaQuestion })
  fireEvent.click(f.view.getByRole('button', { name: zh['area.ask'] }))
  fireEvent.change(await f.view.findByRole('textbox', { name: zh['area.placeholder'] }), { target: { value: 'Summarize this' } })
  fireEvent.click(f.view.getByRole('button', { name: zh['area.send'] }))
  expect(await f.view.findByText(zh['area.failed'])).toBeTruthy()
  fireEvent.keyDown(f.view.getByRole('textbox', { name: zh['area.placeholder'] }), { key: 'Escape' })
  expect(f.view.queryByRole('form', { name: zh['area.ask'] })).toBeNull()
  expect(submitAreaQuestion.mock.lastCall?.[3].aborted).toBe(true)
})

it('deduplicates starting an area selection and rejects a submission after cancellation', async () => {
  const page = nativeFrame()
  const pickArea = vi.fn<NonNullable<BrowserInjected['pickArea']>>().mockResolvedValue({ status: 'captured', image: 'preview' })
  const submitAreaQuestion = vi.fn<NonNullable<BrowserInjected['submitAreaQuestion']>>()
  const f = mountBrowser(undefined, { createPage: page.createPage, pickArea, submitAreaQuestion })
  const ask = f.view.getByRole('button', { name: zh['area.ask'] })
  act(() => {
    fireEvent.click(ask)
    fireEvent.click(ask)
  })
  expect(pickArea).toHaveBeenCalledOnce()
  const field = await f.view.findByRole('textbox', { name: zh['area.placeholder'] })
  fireEvent.change(field, { target: { value: 'Summarize these orders' } })
  const form = f.view.getByRole('form', { name: zh['area.ask'] })
  await act(async () => {
    fireEvent.keyDown(field, { key: 'Escape' })
    fireEvent.submit(form)
  })
  expect(f.view.queryByRole('form', { name: zh['area.ask'] })).toBeNull()
  expect(submitAreaQuestion).not.toHaveBeenCalled()
})

it('attaches a native diagnostic to the initiating conversation through its own input service', async () => {
  const page = nativeFrame()
  const readDiagnostics = vi.fn<NonNullable<BrowserInjected['readDiagnostics']>>().mockResolvedValue({
    errors: [{ message: 'Order summary unavailable', source: 'orders.js', line: 24 }], resources: [],
  })
  const insertQuote = vi.fn<BrowserBodyProps['inputActions']['insertQuote']>().mockReturnValue(true)
  const f = mountBrowser(undefined, { createPage: page.createPage, readDiagnostics, insertQuote })
  fireEvent.click(f.view.getByRole('button', { name: zh['diagnostics.title'] }))
  fireEvent.click(await f.view.findByRole('button', { name: zh['diagnostics.add'] }))
  expect(readDiagnostics).toHaveBeenCalledExactlyOnceWith(TAB, orderPage.url)
  expect(insertQuote).toHaveBeenCalledTimes(1)
  expect(insertQuote.mock.lastCall?.[0]).toContain('Order summary unavailable')
})

it('opens the verified workspace preview through the owning native tab', async () => {
  const page = nativeFrame()
  type Preview = NonNullable<BrowserInjected['projectPreview']>
  type WorkspaceSnapshot = ReturnType<Preview['workspaceList']['getSnapshot']>
  type Workspace = WorkspaceSnapshot['items'][number]
  const workspace = '/work/orders'
  const timestamp = '2026-12-02T10:00:00Z'
  const url = 'http://127.0.0.1:4321/'
  const run = vi.fn<Preview['run']>().mockResolvedValue({
    status: 'ready', command: 'pnpm dev', url, expectedText: 'Orders', httpStatus: 200,
  })
  const projectPreview: Preview = {
    workspaceList: createSnapshotStore<WorkspaceSnapshot>({
      items: [{
        workspaceId: 'orders' as Workspace['workspaceId'], title: 'Orders', path: workspace,
        sessionIds: [SESSION], createdAt: timestamp, updatedAt: timestamp,
      }],
      archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
    }),
    run, verify: vi.fn(), onTurnComplete: () => () => {},
  }
  const f = mountBrowser(undefined, { createPage: page.createPage, projectPreview })
  fireEvent.click(f.view.getByRole('button', { name: zh['project.controls'] }))
  fireEvent.click(f.view.getByRole('button', { name: zh['preview.title'] }))
  fireEvent.click(await f.view.findByRole('button', { name: zh['preview.open'] }))
  await waitFor(() => { expect(page.frame.loadUrl).toHaveBeenCalledWith(expect.objectContaining({ url })) })
  expect(run.mock.calls).toEqual([[workspace, { type: 'inspect' }], [workspace, { type: 'check' }]])
})

it('shows pending handoff status and the last action after the agent releases the native tab', () => {
  const page = nativeFrame({ agentControl: { mode: 'agent', actionInFlight: false } })
  const setManualControl = vi.fn<NonNullable<BrowserInjected['setManualControl']>>()
  const f = mountBrowser(undefined, { createPage: page.createPage, setManualControl })
  expect(f.view.queryByText(zh['control.agent'])).toBeNull()
  const current = page.snapshot.getSnapshot()
  act(() => { page.snapshot.set({ ...current, agentControl: { mode: 'taking', actionInFlight: true } }) })
  expect(f.view.getByText(zh['control.in-flight'])).toBeTruthy()
  const resume = f.view.getByRole('button', { name: zh['control.resume'] })
  expect(resume).toHaveProperty('disabled', true)
  act(() => { page.snapshot.set({ ...current, agentControl: { mode: 'user', actionInFlight: false } }) })
  expect(f.view.getByText(zh['control.reobserve'])).toBeTruthy()
  act(() => { page.snapshot.set({ ...current, agentControl: { mode: 'user', actionInFlight: false, lastAction: 'click' } }) })
  expect(f.view.getByText(zh['control.last-click'])).toBeTruthy()
  fireEvent.click(resume)
  expect(setManualControl).toHaveBeenCalledExactlyOnceWith(TAB, false)
})

describe('BrowserBody', () => {
  it('keeps the project preview and session controls behind one toggle', () => {
    const now = new Date().toISOString()
    const { view } = mountBrowser(undefined, { projectPreview: {
      workspaceList: createSnapshotStore({
        items: [{ workspaceId: 'workspace' as never, path: '/project', title: 'Project', sessionIds: [SESSION],
          createdAt: now, updatedAt: now }],
        archivedSessionIds: [], pinnedSessionIds: [], state: 'idle' as const, phase: 'ready' as const, error: null,
      }),
      run: vi.fn(), onTurnComplete: vi.fn(), verify: vi.fn(),
      profile: { get: vi.fn(), remember: vi.fn(), clear: vi.fn() },
    } })
    const controls = view.getByRole('button', { name: zh['project.controls'] })
    expect(controls.getAttribute('aria-expanded')).toBe('false')
    expect(view.queryByRole('button', { name: zh['preview.title'] })).toBeNull()
    expect(view.queryByRole('button', { name: zh['profile.title'] })).toBeNull()
    fireEvent.click(controls)
    expect(view.getByRole('button', { name: zh['preview.title'] })).toBeDefined()
    expect(view.getByRole('button', { name: zh['profile.title'] })).toBeDefined()
    fireEvent.click(controls)
    expect(view.queryByRole('button', { name: zh['preview.title'] })).toBeNull()
  })

  it('adds the pointed element once and closes the form after the browser releases the picker', async () => {
    const state = createSnapshotStore<BrowserFrameState>({ ...emptyBrowserFrame(), address: 'observed',
      target: { kind: 'https', url: 'https://fixture.example/orders', title: 'Orders' } })
    let signal: AbortSignal | undefined
    const releasePicker = Promise.withResolvers()
    const mounted = mountBrowser(undefined, { pickChangeTarget: async (_tabId, lifetime, onPick) => {
      signal = lifetime
      onPick({ text: 'Order summary', target: 'h2#summary', title: 'Orders', url: 'https://fixture.example/orders',
        capturedAt: '2026-11-28T18:00:00.000Z', x: 50 })
      await new Promise<void>((resolve) => {
        lifetime.addEventListener('abort', () => { resolve() }, { once: true })
      })
      await releasePicker.promise
      return 'cancelled'
    }, createPage: () => ({
      presentation: { mount: () => () => {} },
      frame: { ...state, loadUrl: vi.fn(), goBack: vi.fn(), goForward: vi.fn(), reload: vi.fn(), dispose: async () => {} },
    }) })
    fireEvent.click(mounted.view.getByRole('button', { name: zh['change.request'] }))
    const comment = mounted.view.getByRole('textbox', { name: zh['change.describe'] })
    fireEvent.change(comment, { target: { value: 'Move this heading' } })
    fireEvent.click(mounted.view.getByRole('button', { name: zh['change.add'] }))
    fireEvent.click(mounted.view.getByRole('button', { name: zh['change.add'] }))
    expect(mounted.store.getSnapshot().changes?.items).toMatchObject([
      { instruction: 'Move this heading', element: { target: 'h2#summary', text: 'Order summary' } },
    ])
    expect(mounted.view.queryByRole('button', { name: zh['change.submit'] })).toBeNull()
    expect(signal?.aborted).toBe(true)
    expect(mounted.view.queryByRole('textbox', { name: zh['change.describe'] })).not.toBeNull()
    releasePicker.resolve(undefined)
    await waitFor(() => { expect(mounted.view.queryByRole('textbox', { name: zh['change.describe'] })).toBeNull() })
  })
  it('keeps a captured question on model refusal and retries the same submission once', async () => {
    const page = createSnapshotStore<BrowserFrameState>({ ...emptyBrowserFrame(), address: 'observed',
      target: { kind: 'https', url: 'https://fixture.example/orders', title: 'Orders' } })
    const pending = Promise.withResolvers<'sent'>()
    const pickArea = vi.fn<NonNullable<BrowserInjected['pickArea']>>()
      .mockResolvedValue({ status: 'captured', image: 'sample' })
    const submitAreaQuestion = vi.fn<NonNullable<BrowserInjected['submitAreaQuestion']>>()
      .mockResolvedValueOnce('model').mockReturnValueOnce(pending.promise)
    const { view } = mountBrowser(undefined, { pickArea, submitAreaQuestion, createPage: () => ({
      presentation: { mount: () => () => {} },
      frame: { ...page, loadUrl: vi.fn(), goBack: vi.fn(), goForward: vi.fn(), reload: vi.fn(), dispose: async () => {} },
    }) })
    fireEvent.click(view.getByRole('button', { name: zh['area.ask'] }))
    const question = await view.findByRole('textbox', { name: zh['area.placeholder'] })
    const send = view.getByRole('button', { name: zh['area.send'] })
    expect(view.getByRole('img', { name: zh['area.preview'] }).getAttribute('src')).toBe('data:image/png;base64,sample')
    expect(send).toHaveProperty('disabled', true)
    fireEvent.change(question, { target: { value: '  What is this?  ' } })
    fireEvent.click(send)
    expect((await view.findByRole('alert')).textContent).toBe(zh['area.model'])
    expect(question).toHaveProperty('value', '  What is this?  ')
    fireEvent.click(send)
    fireEvent.submit(view.getByRole('form', { name: zh['area.ask'] }))
    expect(submitAreaQuestion).toHaveBeenCalledTimes(2)
    for (const [id, text, image] of submitAreaQuestion.mock.calls) {
      expect(id).toBe(submitAreaQuestion.mock.calls[0]?.[0])
      expect([text, image]).toEqual(['What is this?', 'sample'])
    }
    pending.resolve('sent')
    await waitFor(() => { expect(view.queryByRole('form', { name: zh['area.ask'] })).toBeNull() })
  })
  it('offers explicit control of an attached page and resumes only from manual control', () => {
    const page = emptyBrowserFrame()
    const state = createSnapshotStore<BrowserFrameState>({ ...page, agentControl: { mode: 'agent', actionInFlight: false } })
    const setManualControl = vi.fn()
    const mounted = mountBrowser(undefined, { running: true, setManualControl, createPage: () => ({
      presentation: { mount: () => () => {} },
      frame: { ...state, loadUrl: vi.fn(), goBack: vi.fn(), goForward: vi.fn(), reload: vi.fn(), dispose: async () => {} },
    }) })
    fireEvent.click(mounted.view.getByRole('button', { name: zh['control.take'] }))
    expect(setManualControl).toHaveBeenLastCalledWith(TAB, true)
    act(() => { state.set({ ...page, agentControl: { mode: 'taking', actionInFlight: true } }) })
    expect(mounted.view.getByRole('button', { name: zh['control.resume'] })).toHaveProperty('disabled', true)
    expect(mounted.view.getByText(zh['control.in-flight'])).toBeDefined()
    act(() => { state.set({ ...page, agentControl: { mode: 'user', actionInFlight: false, lastAction: 'type' } }) })
    expect(mounted.view.getByText(zh['control.last-type'])).toBeDefined()
    fireEvent.click(mounted.view.getByRole('button', { name: zh['control.resume'] }))
    expect(setManualControl.mock.calls).toEqual([[TAB, true], [TAB, false]])
  })
  it('adds a completed selection to the draft automatically and ignores empty reads', async () => {
    const state = createSnapshotStore<BrowserFrameState>({ ...emptyBrowserFrame(), address: 'observed',
      target: { kind: 'https', url: 'https://fixture.example/orders', title: 'Orders' } })
    let capturedAt: string
    const captureSelection = vi.fn<NonNullable<BrowserInjected['captureSelection']>>()
      .mockResolvedValue({ status: 'empty' })
      .mockResolvedValueOnce({ status: 'empty' }).mockImplementationOnce(async () => {
        capturedAt = new Date().toISOString()
        return { status: 'selected', title: 'Orders', url: 'https://fixture.example/orders',
          capturedAt, text: 'Order\tTotal\n4821\t129.90' }
      })
    const insertQuote = vi.fn(() => true)
    const mounted = mountBrowser(undefined, { captureSelection, insertQuote, createPage: () => ({
      presentation: { mount: () => () => {} },
      frame: { ...state, loadUrl: vi.fn(), goBack: vi.fn(), goForward: vi.fn(), reload: vi.fn(), dispose: async () => {} },
    }) })
    await waitFor(() => { expect(captureSelection).toHaveBeenCalledTimes(1) })
    expect(mounted.view.queryByRole('status')).toBeNull()
    expect(insertQuote).not.toHaveBeenCalled()
    await waitFor(() => { expect(insertQuote).toHaveBeenCalledExactlyOnceWith(
      `网页选段：Orders · https://fixture.example/orders · 采集于 ${capturedAt}\n\nOrder\tTotal\n4821\t129.90`,
      { focus: false },
    ) })
    expect(captureSelection.mock.calls).toEqual([[TAB, expect.any(Number)], [TAB, expect.any(Number)]])
  })
  it('displays the effective browser refresh accelerator', () => {
    const mounted = mountBrowser(undefined, { refreshShortcut: { id: 'page.refresh' as never,
      label: 'Refresh', aliases: [], binding: null, keys: ['Ctrl', 'R'], aria: 'Control+R',
      modified: true, conflicts: [], issue: null } })
    expect(mounted.view.getByRole('button', { name: zh.reload }).getAttribute('aria-keyshortcuts')).toBe('Control+R')
  })
  it('shows the saved title and URL without loading until Restore is clicked', async () => {
    const target = { kind: 'https' as const, url: 'https://saved.example/page', title: 'Saved title' }
    const mounted = mountBrowser(undefined, { initial: browserAddressCheckpoint(target, 1) })
    expect(mounted.view.getByText(target.title)).toBeDefined()
    expect(mounted.view.getByText(target.url)).toBeDefined()
    expect(mounted.view.container.querySelector('iframe')).toBeNull()
    expect(mounted.view.getByRole('button', { name: zh.reload })).toHaveProperty('disabled', false)
    fireEvent.click(mounted.view.getByRole('button', { name: zh['restore.action'] }))
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.src).toBe(target.url) })
    expect(mounted.view.queryByText(target.title)).toBeNull()
  })

  it('renders native error details and routes provider open requests through the source tab', () => {
    const state = createSnapshotStore<BrowserFrameState>({ ...emptyBrowserFrame(), error: { code: -105, description: 'DNS failure' } })
    const providers: BrowserPageOptions[] = []
    const mounted = mountBrowser(undefined, { createPage: (options) => {
      providers.push(options)
      return {
        presentation: { mount: () => () => {} },
        frame: { getSnapshot: () => state.getSnapshot(), subscribe: listener => state.subscribe(listener),
          loadUrl: vi.fn(), goBack: vi.fn(), goForward: vi.fn(), reload: vi.fn(), dispose: async () => {} },
      }
    } })
    expect(mounted.view.getByRole('status').textContent).toContain('DNS failure')
    expect(mounted.view.getByRole('status').textContent).toContain('-105')
    act(() => { state.set({ ...state.getSnapshot(), error: { code: -105, description: undefined } }) })
    expect(mounted.view.getByRole('status').textContent).toBe(zh['load.failed'])
    act(() => { providers[0]!.openRequested('https://new.example/') })
    expect(mounted.tabActions.openTab).toHaveBeenCalledExactlyOnceWith('browser', {
      params: { url: 'https://new.example/' }, revealIfOpened: false,
    })
  })

  it('routes address input to the controller and renders parser failures', async () => {
    const mounted = mountBrowser()
    const input = mounted.view.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'javascript:alert(1)' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.getByRole('alert').textContent).toBe(zh['error.protocol']) })
    expect(input).toHaveProperty('value', 'javascript:alert(1)')
    expect(mounted.view.container.querySelector('iframe')).toBeNull()
    fireEvent.change(input, { target: { value: 'file:///work/index.html' } })
    fireEvent.submit(input.closest('form')!)
    expect(mounted.view.getByRole('alert').textContent).toBe(zh['error.protocol'])
  })

  it('opens a history suggestion when the docked browser handles a pointer click', async () => {
    const { view, store } = mountBrowser(undefined, { captureSelection: vi.fn() })
    const panel = view.container
    const sidebar = document.createElement('div')
    sidebar.dataset.sidebarRightSession = SESSION
    panel.dataset.dockkitPane = 'pane'
    panel.tabIndex = -1
    panel.before(sidebar)
    sidebar.append(panel)
    const dispose = observeSidebarFocus(document)
    try {
      const url = 'https://example.com/history'
      act(() => { store.actions.visit({ url, title: 'Recent page' }, Date.now()) })
      const address = view.getByRole('combobox')
      address.focus()
      fireEvent.change(address, { target: { value: 'Recent page' } })
      const suggestion = view.getByRole('option')
      fireEvent.pointerDown(suggestion)
      expect(document.activeElement).toBe(address)
      fireEvent.click(suggestion)
      await waitFor(() => { expect(panel.querySelector('iframe')?.getAttribute('src')).toBe(url) })
    } finally {
      dispose()
      sidebar.replaceWith(panel)
    }
  })

  it('renders HTTPS in the fixed sandbox and follows controller history', async () => {
    const mounted = mountBrowser()
    const input = mounted.view.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'example.com/one' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')).not.toBeNull() })
    expect(input).toHaveProperty('value', 'https://example.com/one')
    let frame = mounted.view.container.querySelector('iframe')!
    expect(frame.getAttribute('src')).toBe('https://example.com/one')
    expect(frame.getAttribute('sandbox')).toBe(WEB_BROWSER_SANDBOX)
    expect(frame.getAttribute('allow')).toBeNull()
    // jsdom does not reflect the iframe referrerPolicy property to its attribute.
    expect(frame.referrerPolicy).toBe('no-referrer')
    const disableSandbox = mounted.view.getByRole('button', { name: zh['sandbox.disable'] })
    const protectedMark = disableSandbox.querySelector('svg path:last-child')?.getAttribute('d')
    fireEvent.click(disableSandbox)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('sandbox')).toBeNull() })
    expect(mounted.view.getByRole('status').textContent).toBe(zh['sandbox.warning'])
    const enableSandbox = mounted.view.getByRole('button', { name: zh['sandbox.enable'] })
    expect(enableSandbox.querySelector('svg path:last-child')?.getAttribute('d')).not.toBe(protectedMark)
    fireEvent.click(enableSandbox)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('sandbox')).toBe(WEB_BROWSER_SANDBOX) })
    expect(mounted.view.getByRole('button', { name: zh['sandbox.disable'] }).querySelector('svg path:last-child')?.getAttribute('d')).toBe(protectedMark)

    fireEvent.change(input, { target: { value: 'https://example.com/two' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('https://example.com/two') })
    fireEvent.click(mounted.view.getByRole('button', { name: zh.back }))
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('https://example.com/one') })
    expect(input).toHaveProperty('value', 'https://example.com/one')
    frame = mounted.view.container.querySelector('iframe')!
    expect(frame.getAttribute('src')).toBe('https://example.com/one')
    expect(mounted.store.getSnapshot().byTab[TAB]?.index).toBe(0)
    fireEvent.click(mounted.view.getByRole('button', { name: zh.forward }))
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('https://example.com/two') })
    expect(input).toHaveProperty('value', 'https://example.com/two')

    const beforeReload = mounted.store.getSnapshot().byTab[TAB]!.request!.revision
    fireEvent.click(mounted.view.getByRole('button', { name: zh.reload }))
    expect(mounted.store.getSnapshot().byTab[TAB]!.request?.revision).toBe(beforeReload + 1)
    fireEvent.submit(input.closest('form')!)
    expect(mounted.store.getSnapshot().byTab[TAB]!.request?.revision).toBe(beforeReload + 2)
    act(() => { mounted.tabActions.bindCommands.mock.calls.at(-1)![0].refresh!() })
    expect(mounted.store.getSnapshot().byTab[TAB]!.request?.revision).toBe(beforeReload + 3)
  })

  it('marks later frame loads unknown and limits unsafe toolbar actions', async () => {
    const mounted = mountBrowser()
    const input = mounted.view.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'https://example.com/one' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')).not.toBeNull() })
    fireEvent.change(input, { target: { value: 'https://example.com/two' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('https://example.com/two') })
    const frame = mounted.view.container.querySelector('iframe')!
    const revision = mounted.store.getSnapshot().byTab[TAB]!.request!.revision

    fireEvent.load(frame)
    expect(mounted.store.getSnapshot().byTab[TAB]?.navigation).toEqual({ status: 'known', revision })
    expect(mounted.view.getByRole('button', { name: zh.back })).toHaveProperty('disabled', false)
    fireEvent.load(frame)
    expect(mounted.store.getSnapshot().byTab[TAB]?.navigation).toEqual({ status: 'unknown', revision })
    expect(mounted.view.getByText(zh['address.changed'])).toBeDefined()
    expect(mounted.view.getByRole('button', { name: zh.back })).toHaveProperty('disabled', true)
    expect(mounted.view.getByRole('button', { name: zh.forward })).toHaveProperty('disabled', true)
    expect(mounted.view.getByRole('button', { name: zh.external })).toHaveProperty('disabled', true)
    expect(mounted.view.getByRole('button', { name: zh.reload })).toHaveProperty('disabled', false)
    fireEvent.click(mounted.view.getByRole('button', { name: zh.external }))
    expect(mounted.external).not.toHaveBeenCalled()

    fireEvent.click(mounted.view.getByRole('button', { name: zh.reload }))
    expect(mounted.store.getSnapshot().byTab[TAB]?.navigation).toEqual({ status: 'loading', revision: revision + 1 })
  })

  it('shows a best-effort iframe error notice until the next controlled load', async () => {
    const mounted = mountBrowser()
    const input = mounted.view.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'https://example.com/one' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')).not.toBeNull() })
    const failedFrame = mounted.view.container.querySelector('iframe')!

    fireEvent.error(failedFrame)
    expect(mounted.injected.keyedHooks.browserState(TAB)?.getSnapshot().frame.error).toBeDefined()
    await waitFor(() => { expect(mounted.view.getByText(zh['load.failed'])).toBeDefined() })
    fireEvent.click(mounted.view.getByRole('button', { name: zh.reload }))
    await waitFor(() => { expect(mounted.view.queryByText(zh['load.failed'])).toBeNull() })
    fireEvent.error(failedFrame)
    expect(mounted.view.queryByText(zh['load.failed'])).toBeNull()
  })

  it('loads loopback under the default sandbox and keeps it across sandbox changes', async () => {
    const mounted = mountBrowser()
    const input = mounted.view.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'http://localhost:5173/' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('http://localhost:5173/') })
    expect(mounted.view.container.querySelector('iframe')?.getAttribute('sandbox')).toBe(WEB_BROWSER_SANDBOX)

    fireEvent.click(mounted.view.getByRole('button', { name: zh['sandbox.disable'] }))
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('sandbox')).toBeNull() })
    fireEvent.click(mounted.view.getByRole('button', { name: zh['sandbox.enable'] }))
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('sandbox')).toBe(WEB_BROWSER_SANDBOX) })
    expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('http://localhost:5173/')
  })

  it('hands known Web targets to the system browser and consumes an initial typed navigation', async () => {
    const mounted = mountBrowser({ url: 'https://initial.example/path' })
    const input = mounted.view.getByRole('textbox') as HTMLInputElement
    await waitFor(() => { expect(input.value).toBe('https://initial.example/path') })
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')).not.toBeNull() })
    fireEvent.click(mounted.view.getByRole('button', { name: zh.external }))
    expect(mounted.external).toHaveBeenCalledWith('https://initial.example/path')
  })

  it('keeps a rejected initial URL in the address input for editing', async () => {
    const mounted = mountBrowser({ url: 'file:/work/index.html' })
    const input = mounted.view.getByRole('textbox')
    await waitFor(() => { expect(mounted.view.getByRole('alert').textContent).toBe(zh['error.protocol']) })
    expect(input).toHaveProperty('value', 'file:/work/index.html')
    expect(mounted.view.container.querySelector('iframe')).toBeNull()
  })

  it('reloads the latest controlled URL instead of replaying the initial URL after remount', async () => {
    const mounted = mountBrowser({ url: 'https://initial.example/path' })
    const input = mounted.view.getByRole('textbox')
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('https://initial.example/path') })
    fireEvent.change(input, { target: { value: 'https://latest.example/path' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('https://latest.example/path') })

    mounted.view.unmount()
    const remounted = mounted.remount()
    await waitFor(() => { expect(remounted.container.querySelector('iframe')?.getAttribute('src')).toBe('https://latest.example/path') })
    expect(remounted.getByRole('textbox')).toHaveProperty('value', 'https://latest.example/path')
    expect(mounted.store.getSnapshot().byTab[TAB]?.entries.at(-1)?.url).toBe('https://latest.example/path')
  })

})
