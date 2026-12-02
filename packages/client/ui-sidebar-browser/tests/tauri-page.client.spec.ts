// @vitest-environment jsdom
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { BrowserPageOptions } from '../src/client/browser/BrowserPage.ts'
import type { BrowserTarget } from '../src/client/browser/url.ts'
import { createTauriPage, type TauriSidebarBrowser } from '../src/client/tauri/page.ts'

type BridgeSnapshot = NonNullable<Awaited<ReturnType<TauriSidebarBrowser>>>
const orders: BrowserTarget = { kind: 'https', url: 'https://fixture.example/orders', title: 'Orders' }
const notes: BrowserTarget = { kind: 'https', url: 'https://fixture.example/notes', title: 'Notes' }

function area(left = 10, top = 22, width = 300, height = 240): DOMRect {
  return new DOMRect(left, top, width, height)
}

function fixture() {
  vi.useFakeTimers()
  const resize = { observe: vi.fn(), disconnect: vi.fn() }
  vi.stubGlobal('ResizeObserver', class { observe = resize.observe; disconnect = resize.disconnect })
  const options = { initial: undefined, persist: vi.fn<BrowserPageOptions['persist']>(), openRequested: vi.fn() }
  const onDispose = vi.fn()
  let current: BridgeSnapshot | null = { url: null, title: '', loading: false, blocked: false }
  const bridge = vi.fn<TauriSidebarBrowser>(async (_id, action) => {
    switch (action.type) {
      case 'open':
      case 'navigate':
        current = { url: action.url, title: '', loading: false, blocked: false }
        return null
      case 'snapshot':
        return current
      default:
        return null
    }
  })
  const { frame, presentation } = createTauriPage(options, bridge, onDispose)
  const nodes: HTMLElement[] = []
  const detach: Array<() => void> = []
  onTestFinished(async () => {
    for (const cleanup of detach) cleanup()
    for (const node of nodes) node.remove()
    await frame.dispose()
  })
  function mount(id = 'native-browser', position = area()) {
    const viewport = document.createElement('div')
    viewport.id = id
    viewport.dataset.browserTab = id
    viewport.dataset.browserVisible = 'true'
    const rect = vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(position)
    nodes.push(viewport)
    document.body.appendChild(viewport)
    const cleanup = presentation.mount(id)
    detach.push(cleanup)
    return { viewport, rect, detach: cleanup }
  }
  return {
    frame, presentation, onDispose, options, bridge, mount, resize,
    snapshot: (value: BridgeSnapshot | null) => { current = value },
    actions: () => bridge.mock.calls.map(([, action]) => action),
  }
}

const nextFrame = () => vi.advanceTimersByTimeAsync(20)
const poll = () => vi.advanceTimersByTimeAsync(350)

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('waits for a live viewport and persists only the native address observed after opening', async () => {
  const f = fixture()
  expect(() => f.presentation.mount('missing-viewport')).toThrow('Sidebar browser viewport is missing')
  f.frame.reload()
  f.frame.goBack()
  f.frame.goForward()
  f.frame.setWorkspace('/work/orders')
  f.frame.setWorkspace('/work/orders')
  await f.frame.reopenProfile()
  expect(await f.frame.revealDownload(4)).toBe(false)
  f.frame.loadUrl(orders)
  f.frame.reload()
  await nextFrame()
  expect(f.frame.getSnapshot()).toMatchObject({ target: orders, address: 'requested', loading: true })
  expect(f.frame.selectionReady).toBe(false)
  expect(f.frame.tabId).toBeUndefined()
  expect(f.bridge).not.toHaveBeenCalled()
  const { viewport } = f.mount('orders-tab', area(-2.5, -3, 304, 226))
  const unsubscribe = f.frame.subscribe(vi.fn())
  onTestFinished(unsubscribe)
  await nextFrame()
  expect(f.frame.tabId).toBe('orders-tab')
  expect(f.frame.automationReady).toBe(true)
  expect(f.frame.selectionReady).toBe(true)
  expect(f.resize.observe).toHaveBeenCalledExactlyOnceWith(viewport)
  expect(f.actions()).toEqual([{
    type: 'open', url: orders.url, workspace: '/work/orders', bounds: { x: 0, y: 0, width: 301, height: 223 },
  }])
  await poll()
  expect(f.frame.getSnapshot()).toMatchObject({ target: { ...orders, title: 'fixture.example' }, address: 'observed' })
  expect(f.options.persist).toHaveBeenCalledOnce()
  await poll()
  expect(f.options.persist).toHaveBeenCalledOnce()
  expect(await f.frame.revealDownload(4)).toBe(true)
  expect(f.actions().at(-1)).toEqual({ type: 'revealDownload', index: 4 })
})

it('preserves the actual back and forward history and reloads the same controlled address', async () => {
  const f = fixture()
  f.mount()
  await nextFrame()
  f.frame.loadUrl(orders)
  await nextFrame()
  await poll()
  f.frame.loadUrl(notes)
  await nextFrame()
  await poll()
  expect(f.frame.getSnapshot()).toMatchObject({ canGoBack: true, canGoForward: false, target: { url: notes.url } })
  f.frame.goBack()
  await nextFrame()
  await poll()
  expect(f.frame.getSnapshot()).toMatchObject({ canGoBack: false, canGoForward: true, target: { url: orders.url } })
  f.frame.goForward()
  await nextFrame()
  expect(f.actions().at(-1)).toEqual({ type: 'navigate', url: notes.url })
  await poll()
  f.frame.loadUrl(notes)
  await nextFrame()
  expect(f.actions().at(-1)).toEqual({ type: 'reload' })
  await poll()
  const next = new URL('summary', notes.url).href
  f.snapshot({ url: next, title: '  Order summary  ', loading: false, blocked: false })
  await poll()
  expect(f.frame.getSnapshot()).toMatchObject({ target: { url: next, title: 'Order summary' } })
  f.frame.goBack()
  await nextFrame()
  expect(f.actions().at(-1)).toEqual({ type: 'navigate', url: notes.url })
})

it('hides the guest for a minimized, disconnected, hidden or covered viewport', async () => {
  const f = fixture()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const { viewport, rect } = f.mount()
  f.frame.loadUrl(orders)
  await nextFrame()
  const visibilityChange = async () => {
    document.dispatchEvent(new Event('visibilitychange'))
    await nextFrame()
  }
  hidden.mockReturnValue(true)
  await visibilityChange()
  expect(f.frame.selectionReady).toBe(false)
  expect(f.actions().at(-1)).toEqual({ type: 'bounds', bounds: null })
  hidden.mockReturnValue(false)
  await visibilityChange()
  expect(f.frame.selectionReady).toBe(true)
  rect.mockReturnValue(area(0, 0, 1, 1))
  window.dispatchEvent(new Event('resize'))
  window.dispatchEvent(new Event('resize'))
  await nextFrame()
  expect(f.frame.automationReady).toBe(false)
  rect.mockReturnValue(area(7, 10, 2000, 2000))
  viewport.dataset.browserVisible = 'false'
  await visibilityChange()
  expect(f.frame.selectionReady).toBe(false)
  await poll()
  viewport.dataset.browserVisible = 'true'
  viewport.setAttribute('aria-hidden', 'true')
  await visibilityChange()
  expect(f.frame.selectionReady).toBe(false)
  viewport.removeAttribute('aria-hidden')
  await visibilityChange()
  expect(f.actions().at(-1)).toEqual({ type: 'bounds',
    bounds: { x: 7, y: 10, width: window.innerWidth - 7, height: window.innerHeight - 10 } })
  const overlay = document.createElement('div')
  overlay.role = 'dialog'
  overlay.style.visibility = 'visible'
  vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue(area(12, 30, 40, 60))
  document.body.appendChild(overlay)
  onTestFinished(() => { overlay.remove() })
  await visibilityChange()
  expect(f.frame.selectionReady).toBe(false)
  overlay.setAttribute('inert', '')
  await visibilityChange()
  expect(f.frame.selectionReady).toBe(true)
  viewport.remove()
  await visibilityChange()
  expect(f.frame.automationReady).toBe(false)
})

it('ignores hidden and non-overlapping overlays while tracking only the currently mounted tab', async () => {
  const f = fixture()
  const first = f.mount('first')
  f.frame.loadUrl(orders)
  await nextFrame()
  const second = f.mount('current', area(6, 8, 180, 90))
  first.detach()
  await nextFrame()
  const overlay = document.createElement('div')
  overlay.role = 'menu'
  const bounds = vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue(area(7, 9, 20, 20))
  overlay.style.visibility = 'hidden'
  document.body.appendChild(overlay)
  onTestFinished(() => { overlay.remove() })
  expect(f.frame.selectionReady).toBe(true)
  overlay.style.visibility = 'visible'
  bounds.mockReturnValue(area(500, 550, 20, 20))
  await nextFrame()
  expect(f.frame.tabId).toBe('current')
  expect(f.frame.automationReady).toBe(true)
  second.detach()
  await nextFrame()
  expect(f.frame.tabId).toBeUndefined()
  expect(f.frame.selectionReady).toBe(false)
})

it('reports a timed-out or blocked load and recovers on a later observed response', async () => {
  const f = fixture()
  f.mount()
  f.frame.loadUrl(orders)
  await nextFrame()
  const pending: BridgeSnapshot = { url: null, title: '', loading: true, blocked: false }
  f.snapshot(pending)
  await poll()
  expect(f.frame.getSnapshot().loading).toBe(true)
  await vi.advanceTimersByTimeAsync(15_100)
  expect(f.frame.getSnapshot()).toMatchObject({ loading: false, error: {} })
  f.snapshot({ ...pending, blocked: true })
  await poll()
  expect(f.options.persist).not.toHaveBeenCalled()
  f.snapshot(null)
  await poll()
  f.snapshot({ ...pending, loading: false })
  await poll()
  expect(f.options.persist).not.toHaveBeenCalled()
  f.snapshot({ ...pending, url: 'about:blank', loading: false })
  await poll()
  expect(f.options.persist).not.toHaveBeenCalled()
  f.snapshot({ url: orders.url, title: 'Orders', loading: false, blocked: false,
    downloads: [{ id: 4, name: 'orders.pdf', status: 'complete' }] })
  await poll()
  expect(f.frame.getSnapshot()).toMatchObject({ target: orders, downloads: [{ id: 4 }], loading: false, error: undefined })
  f.snapshot(pending)
  await poll()
  expect(f.frame.getSnapshot().error).toBeUndefined()
  expect(f.options.persist).toHaveBeenCalledOnce()
})

it('reports bridge errors, then closes the guest once and discards a late snapshot after disposal', async () => {
  const f = fixture()
  f.mount()
  await nextFrame()
  f.bridge.mockRejectedValueOnce(new Error('Native open rejected'))
  f.frame.loadUrl(orders)
  await nextFrame()
  expect(f.frame.getSnapshot().error).toBeDefined()
  f.frame.reload()
  await nextFrame()
  await poll()
  const waiting = Promise.withResolvers<BridgeSnapshot>()
  const late = { url: notes.url, title: 'Late snapshot', loading: false, blocked: false }
  onTestFinished(() => { waiting.resolve(late) })
  f.bridge.mockReturnValueOnce(waiting.promise)
  await poll()
  await poll()
  const closing = f.frame.dispose()
  f.frame.loadUrl(notes)
  f.frame.reload()
  expect(f.frame.beginPicking()).toBeUndefined()
  waiting.resolve(late)
  await closing
  await f.frame.dispose()
  expect(f.onDispose).toHaveBeenCalledOnce()
  expect(f.actions().filter(action => action.type === 'close')).toHaveLength(1)
  expect(f.options.persist).toHaveBeenCalledOnce()
})

it('hands control to the user and handles a failed handoff without reopening the agent path', async () => {
  const f = fixture()
  f.mount()
  f.frame.loadUrl(orders)
  await nextFrame()
  await f.frame.setManualControl(true)
  expect(f.frame.agentPaused).toBe(false)
  const releasePick = f.frame.beginPicking()
  if (releasePick === undefined) throw new Error('Expected one available picker')
  expect(f.frame.beginPicking()).toBeUndefined()
  expect(f.frame.agentPaused).toBe(true)
  releasePick()
  expect(f.frame.agentPaused).toBe(false)
  f.frame.markAgentAttached()
  f.frame.markAgentAttached()
  await f.frame.setManualControl(false)
  const handoff = Promise.withResolvers<BridgeSnapshot | null>()
  onTestFinished(() => { handoff.resolve(null) })
  f.bridge.mockReturnValueOnce(handoff.promise)
  const taking = f.frame.setManualControl(true)
  expect(f.frame.getSnapshot().agentControl?.mode).toBe('taking')
  await f.frame.setManualControl(false)
  handoff.resolve(null)
  await taking
  expect(f.frame.getSnapshot().agentControl?.mode).toBe('user')
  await f.frame.setManualControl(true)
  f.bridge.mockRejectedValueOnce(new Error('Native handoff failed'))
  await f.frame.setManualControl(false)
  expect(f.frame.getSnapshot().agentControl?.mode).toBe('blocked')
  expect(f.frame.agentPaused).toBe(true)
  await f.frame.setManualControl(false)
  expect(f.frame.agentPaused).toBe(false)
  expect(f.actions().filter(action => action.type === 'control')).toEqual([
    { type: 'control', epoch: 1, paused: true },
    { type: 'control', epoch: 2, paused: false },
    { type: 'control', epoch: 3, paused: false },
  ])
})

it('counts submitted actions once and ignores retired guest callbacks after changing projects', async () => {
  const f = fixture()
  const finishedBeforeAttachment = f.frame.beginAgentAction()
  finishedBeforeAttachment()
  f.mount()
  f.frame.loadUrl(orders)
  await nextFrame()
  await poll()
  f.frame.markAgentAttached()
  const first = f.frame.beginAgentAction()
  const second = f.frame.beginAgentAction()
  first('click')
  first('type')
  expect(f.frame.getSnapshot().agentControl).toMatchObject({ actionInFlight: true, lastAction: 'click' })
  const oldHandle = f.frame.handle
  const handoff = Promise.withResolvers<BridgeSnapshot | null>()
  onTestFinished(() => { handoff.resolve(null) })
  f.bridge.mockReturnValueOnce(handoff.promise)
  const taking = f.frame.setManualControl(true)
  const oldSelection = f.frame.beginPicking()
  f.frame.setWorkspace('/work/notes')
  expect(f.frame.automationReady).toBe(false)
  await nextFrame()
  expect(f.frame.handle).not.toBe(oldHandle)
  expect(f.actions().at(-1)).toMatchObject({ type: 'open', url: orders.url, workspace: '/work/notes' })
  f.frame.markAgentAttached()
  const currentSelection = f.frame.beginPicking()
  oldSelection?.()
  expect(f.frame.agentPaused).toBe(true)
  currentSelection?.()
  expect(f.frame.agentPaused).toBe(false)
  const currentAction = f.frame.beginAgentAction()
  second('select')
  handoff.resolve(null)
  await taking
  expect(f.frame.getSnapshot().agentControl).toEqual({ mode: 'agent', actionInFlight: true })
  currentAction('type')
  expect(f.frame.getSnapshot().agentControl).toEqual({ mode: 'agent', actionInFlight: false, lastAction: 'type' })
})

it('does not close or poll a retained tab that never opened a native page', async () => {
  const f = fixture()
  const mount = f.mount()
  await nextFrame()
  await poll()
  mount.detach()
  await nextFrame()
  await f.frame.dispose()
  expect(f.bridge).not.toHaveBeenCalled()
})

it('coalesces consecutive profile rotations while the viewport is detached', async () => {
  const f = fixture()
  const mount = f.mount()
  f.frame.loadUrl(orders)
  await nextFrame()
  const old = f.frame.handle
  f.frame.setWorkspace('/work/archive')
  f.frame.setWorkspace('/work/orders')
  mount.detach()
  await nextFrame()
  expect(f.actions().map(action => action.type)).toEqual(['open', 'close'])
  expect(f.frame.handle).not.toBe(old)
  expect(f.frame.automationReady).toBe(false)
  f.mount('visible-again')
  await nextFrame()
  expect(f.actions().at(-1)).toMatchObject({ type: 'open', url: orders.url, workspace: '/work/orders' })
})

it('does not create a new guest when the tab closes during profile rotation', async () => {
  const f = fixture()
  f.mount()
  f.frame.loadUrl(orders)
  await nextFrame()
  const close = Promise.withResolvers<null>()
  const closingOldGuest = Promise.withResolvers<undefined>()
  onTestFinished(() => { close.resolve(null) })
  f.bridge.mockImplementationOnce(async () => {
    closingOldGuest.resolve(undefined)
    return close.promise
  })
  f.frame.setWorkspace('/work/orders')
  await closingOldGuest.promise
  const disposed = f.frame.dispose()
  close.resolve(null)
  await disposed
  expect(f.actions().map(action => action.type)).toEqual(['open', 'close'])
})

it('ignores a late bridge error and new navigation after the tab is disposed', async () => {
  const f = fixture()
  f.mount()
  f.frame.loadUrl(orders)
  await nextFrame()
  f.frame.loadUrl(notes)
  await nextFrame()
  await poll()
  const result = Promise.withResolvers<BridgeSnapshot | null>()
  f.bridge.mockReturnValueOnce(result.promise)
  await poll()
  const closing = f.frame.dispose()
  f.frame.goBack()
  result.reject(new Error('The native guest closed'))
  await closing
  expect(f.frame.getSnapshot()).toMatchObject({ target: { url: notes.url }, error: undefined })
  expect(f.actions().at(-1)).toEqual({ type: 'close' })
})

it('keeps the last 100 addresses when navigation happens inside the native guest', async () => {
  const f = fixture()
  f.mount()
  f.frame.loadUrl(orders)
  await nextFrame()
  await poll()
  const url = (index: number) => `https://fixture.example/view-${String(index)}`
  for (let index = 1; index <= 101; index++) {
    f.snapshot({ url: url(index), title: 'Order details', loading: false, blocked: false })
    await poll()
  }
  expect(f.frame.getSnapshot().target?.url).toBe(url(101))
  for (let count = 0; count < 100; count++) f.frame.goBack()
  expect(f.frame.getSnapshot()).toMatchObject({ target: { url: url(2) }, canGoBack: false, canGoForward: true })
})
