// @vitest-environment jsdom
/** Browser type, Slot, locale, and HMR disposal through the real registries. */
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { ShortcutRegistry } from '@deepseek-ai/dsh-client-shortcuts/src/client/registry.ts'
import type { ShortcutCommand, ShortcutPlatform } from '@deepseek-ai/dsh-client-shortcuts/client'
import { Context } from '@deepseek-ai/cordis'
import type { ServerBrowserFrame, ServerBrowserInput } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { ServerBrowserProvider } from '../src/client/server/contracts.ts'
import type { ServerBrowserView } from '../src/client/server/room.ts'
import type { ServerBrowserInjected } from '../src/client/server/ServerBrowserBody.tsx'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SidebarRightTabRegistry } from '@deepseek-ai/dsh-client-ui-sidebar-right/src/client/tab-registry.ts'
import { SidebarBrowserBody } from '../src/client/view/SidebarBrowserBody.tsx'
import { BrowserChangeDock, type BrowserChangeActivity } from '../src/client/view/BrowserChangeQueue.tsx'
import { BrowserTitle } from '../src/client/view/BrowserTitle.tsx'
import type { BrowserInjected } from '../src/client/browser/BrowserController.ts'
import { BROWSER_ID, BROWSER_KIND } from '../src/client/definition.tsx'
import { apply, inject } from '../src/client/index.ts'
import { en, ja, zh, es, fr, de, ru, pt } from '../src/client/locales.ts'
import { createBrowserStore } from '../src/client/browser/store.ts'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit'
import type { DesktopBrowserBridge, DesktopBrowserLeaseId } from '../src/types.ts'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type { WorkspaceSnapshot, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TauriSidebarAgent } from '../src/client/tauri/agent.ts'
import type { TauriSidebarBrowser } from '../src/client/tauri/page.ts'
import type { BrowserProfileBridge, ProjectPreviewBridge } from '../src/client/tauri/preview.ts'

const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

interface Recorded {
  name: string
  key: string
  locale?: string
  store?: unknown
  inject?: unknown
  component: unknown
}

async function boot(platform: ShortcutPlatform = 'macos', runtime: 'desktop' | 'web' = 'desktop') {
  const ctx = new Context()
  contexts.push(ctx)
  const tabs = new SidebarRightTabRegistry(ctx)
  const registered: Recorded[] = []
  const slots = {
    inject: vi.fn((_name: string, register: () => () => void) => register()),
    register: vi.fn((options: Omit<Recorded, 'component'>, component: unknown) => {
      const entry: Recorded = { ...options, component }
      registered.push(entry)
      return () => { registered.splice(registered.indexOf(entry), 1) }
    }),
  }
  const dictionaries = new Map<string, unknown>()
  const locale = {
    bind: vi.fn(() => (key: string) => key),
    register: vi.fn((namespace: string, value: unknown) => {
      dictionaries.set(namespace, value)
      return () => { dictionaries.delete(namespace) }
    }),
  }
  const openTabs = createSnapshotStore<readonly { sessionId: string; tabId: TabId; kind?: string }[]>([])
  const prompt = vi.fn()
  const mounted = createSnapshotStore<string | undefined>('session')
  const target = { sessionId: 'session', paneId: 'pane' }
  const sidebar = { mounted, openTabs, commandTarget: vi.fn<() => typeof target | undefined>(() => target),
    openTabFromTarget: vi.fn(), active: vi.fn<() => { id: TabId; kind: string } | undefined>(),
    openTab: vi.fn(), toggleExpanded: vi.fn(), focus: vi.fn(), isExpanded: vi.fn(() => true) }
  const registry = new ShortcutRegistry(runtime, platform)
  const workspaces = createSnapshotStore<WorkspaceSnapshot>({
    phase: 'ready', items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', error: null,
  })
  const removeListener = vi.fn()
  const onRemote = vi.fn((_name: 'api-session/turn-completed', _listener: (id: SessionId) => void) => removeListener)
  ctx.provide('sidebarRight', sidebar as never)
  ctx.provide('shortcuts', { register: (command: ShortcutCommand) => registry.register(command) } as never)
  ctx.provide('sidebarRightTabs', tabs as never)
  ctx.provide('workspaces', { list: workspaces } as never)
  ctx.provide('remote', { $on: onRemote } as never)
  ctx.provide('slots', slots as never)
  ctx.provide('locale', locale as never)
  ctx.provide('sessions', { binding: (id: string) => id === target.sessionId ? { session: { prompt } } : undefined } as never)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  return { ctx, tabs, registered, dictionaries, fiber, openTabs, registry, sidebar, target, prompt, workspaces, onRemote, removeListener }
}

function browserController(host: Awaited<ReturnType<typeof boot>>, sessionId = 'session'): BrowserInjected & ServerBrowserInjected {
  const mount = host.registered.find(entry => entry.name === 'sidebar.right.pane.tab')?.inject as
    (sessionId: string, actions: Parameters<BrowserInjected['rebind']>[0]) => BrowserInjected & ServerBrowserInjected
  const store = createBrowserStore().create(sessionId)
  return mount(sessionId, store.actions)
}

const testPage = 'https://fixture.example/preview'
const testTab = 'native-tab' as TabId

function nativeHarness() {
  vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); disconnect = vi.fn() })
  const browser = vi.fn<TauriSidebarBrowser>(async (_handle, action) => action.type === 'snapshot'
    ? { url: testPage, title: 'Preview', loading: false, blocked: false } : null)
  const removeAgent = vi.fn()
  const subscribe = vi.fn<TauriSidebarAgent['subscribe']>(() => removeAgent)
  const reply = vi.fn<TauriSidebarAgent['reply']>(async () => {})
  const agent: TauriSidebarAgent = {
    available: true,
    command: vi.fn<TauriSidebarAgent['command']>(async (_handle, command) => command.type === 'inspectPreview'
      ? { status: 'loaded', documentId: 'fixture', matchesText: true, canReload: true }
      : { status: 'diagnostics', errors: [], resources: [] }),
    reply,
    subscribe,
  }
  return { browser, agent, subscribe, reply, removeAgent }
}

function mountNative(controller: BrowserInjected, tabId: TabId, url: string) {
  const viewport = document.createElement('div')
  viewport.id = `viewport-${tabId}`
  viewport.dataset.browserTab = tabId
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 300, 200))
  document.body.append(viewport)
  const signal = new AbortController()
  const unmount = controller.mount({ tabId, signal: signal.signal, viewportId: viewport.id, initial: undefined,
    initialUrl: url, applicationOrigin: 'https://verboo.example', openTab: vi.fn() })
  onTestFinished(() => {
    unmount()
    viewport.remove()
  })
}

describe('ui-sidebar-browser apply', () => {
  it('gives the composer the browser store and retains the same batch when submission must be retried', async () => {
    vi.stubGlobal('__VERBOO_DESKTOP__', {
      framework: 'tauri',
      sidebarBrowser: vi.fn(),
      sidebarAgent: { available: true, subscribe: () => () => {}, command: vi.fn(), reply: vi.fn() },
    })
    const h = await boot()
    const body = h.registered.find(entry => entry.name === 'sidebar.right.pane.tab')!
    const dock = h.registered.find(entry => entry.name === 'conversation.input.dock')!
    expect(dock.component).toBe(BrowserChangeDock)
    expect(dock.store).toBe(body.store)

    const store = (dock.store as ReturnType<typeof createBrowserStore>).create('composer-queue-apply')
    store.actions.addChange({
      id: 'annotation', instruction: 'Move the heading',
      element: { title: 'Preview', text: 'Heading', target: 'h1', url: 'https://example.test/', capturedAt: '2026-11-28T21:00:00Z' },
    })
    const id = store.getSnapshot().changes!.id
    const injectDock = dock.inject as (sessionId: string, actions: typeof store.actions) => {
      hooks: { browserChangeActivity: HostObservable<BrowserChangeActivity> }
      submitChanges(id: string, text: string): Promise<void>
    }
    const outside = injectDock('retired-conversation', store.actions)
    await outside.submitChanges(id, 'Move the heading')
    expect(outside.hooks.browserChangeActivity.getSnapshot().sending).toBe(false)
    expect(h.prompt).not.toHaveBeenCalled()
    const injected = injectDock(h.target.sessionId, store.actions)
    const injectBrowser = body.inject as (sessionId: string, actions: typeof store.actions) => BrowserInjected
    const browser = injectBrowser(h.target.sessionId, store.actions)
    const picking = browser.pickChangeTarget!('tab' as TabId, new AbortController().signal, vi.fn())
    expect(injected.hooks.browserChangeActivity.getSnapshot().pickers).toBe(1)
    await injected.submitChanges(id, 'Move the heading')
    expect(h.prompt).not.toHaveBeenCalled()
    await picking

    const acknowledgement = Promise.withResolvers<{ ok: boolean }>()
    h.prompt.mockReturnValueOnce(acknowledgement.promise)
      .mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true })
    const firstSend = injected.submitChanges(id, 'Move the heading')
    const remounted = injectDock(h.target.sessionId, store.actions)
    expect(remounted.hooks.browserChangeActivity.getSnapshot().sending).toBe(true)
    expect(await browser.pickChangeTarget!('tab' as TabId, new AbortController().signal, vi.fn())).toBe('cancelled')
    await remounted.submitChanges(id, 'Move the heading')
    expect(h.prompt).toHaveBeenCalledExactlyOnceWith([{ type: 'text', text: 'Move the heading' }], 'queue', undefined, id)
    acknowledgement.reject(new Error('connection lost'))
    await firstSend
    expect(store.getSnapshot().changes).toMatchObject({ id, submitted: true })

    await remounted.submitChanges(id, 'Move the heading')
    expect(store.getSnapshot().changes).toMatchObject({ id, submitted: true })
    await remounted.submitChanges(id, 'Move the heading')
    expect(h.prompt).toHaveBeenCalledTimes(3)
    expect(h.prompt.mock.calls[1]).toEqual(h.prompt.mock.calls[0])
    expect(h.prompt.mock.calls[2]).toEqual(h.prompt.mock.calls[0])
    expect(store.getSnapshot().changes).toBeUndefined()
    store.clearPersisted?.()
  })

  it('keeps native browser actions on the current conversation and forwards external destinations to its link policy', async () => {
    const { browser, agent, subscribe, reply, removeAgent } = nativeHarness()
    vi.stubGlobal('__VERBOO_DESKTOP__', { framework: 'tauri', sidebarBrowser: browser, sidebarAgent: agent })
    const h = await boot()
    const openExternal = vi.fn(async () => 'window')
    h.ctx.provide('externalLinks', { open: openExternal } as never)
    const controller = browserController(h)
    expect(h.tabs.get(BROWSER_KIND)?.keepMounted).toBe(true)
    expect(subscribe).toHaveBeenCalledOnce()
    controller.openExternal(testPage)
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(testPage)
    expect(await controller.revealDownload!(testTab, 0)).toBe(false)
    expect(await controller.readDiagnostics!(testTab, testPage)).toBeUndefined()
    expect(await controller.captureSelection!(testTab, Date.now())).toEqual({ status: 'unavailable' })
    const onPick = vi.fn()
    expect(await controller.pickChangeTarget!(testTab, new AbortController().signal, onPick)).toBe('unavailable')
    expect(await controller.pickArea!(testTab, AbortSignal.abort())).toEqual({ status: 'cancelled' })
    expect(onPick).not.toHaveBeenCalled()
    controller.setManualControl!(testTab, true)
    mountNative(controller, testTab, testPage)
    mountNative(controller, 'second-tab' as TabId, testPage)
    await vi.waitFor(() => {
      expect(controller.keyedHooks.browserState(testTab)?.getSnapshot().frame).toMatchObject({
        address: 'observed', target: { url: testPage },
      })
    })
    expect(await controller.revealDownload!(testTab, 0)).toBe(true)
    expect(browser).toHaveBeenCalledWith(expect.any(String), { type: 'revealDownload', index: 0 })
    expect(await controller.readDiagnostics!(testTab, testPage)).toEqual({ errors: [], resources: [] })
    h.sidebar.active.mockReturnValue({ id: testTab, kind: BROWSER_KIND })
    const receive = subscribe.mock.lastCall?.[0]
    receive?.({ type: 'request', id: 'attach-current-tab', sessionId: 'session', command: { type: 'attach' } })
    await vi.waitFor(() => {
      expect(reply).toHaveBeenCalledWith('attach-current-tab', expect.objectContaining({ status: 'attached', tabRef: testTab }))
    })
    controller.setManualControl!(testTab, true)
    await vi.waitFor(() => { expect(browser).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ type: 'control', paused: true })) })

    const before = browser.mock.calls.filter(([, action]) => action.type === 'control' || action.type === 'revealDownload')
    h.sidebar.mounted.set('other-session')
    expect(await controller.readDiagnostics!(testTab, testPage)).toBeUndefined()
    expect(await controller.revealDownload!(testTab, 0)).toBe(false)
    controller.setManualControl!(testTab, false)
    expect(browser.mock.calls.filter(([, action]) => action.type === 'control' || action.type === 'revealDownload')).toEqual(before)
    await h.fiber.dispose()
    expect(removeAgent).toHaveBeenCalledOnce()
    expect(browser.mock.calls.filter(([, action]) => action.type === 'close')).toHaveLength(2)
  })

  it('keeps a native viewport available when the account has no sidebar agent service', async () => {
    const { browser, agent, subscribe } = nativeHarness()
    vi.stubGlobal('__VERBOO_DESKTOP__', { framework: 'tauri', sidebarBrowser: browser,
      sidebarAgent: { ...agent, available: false } })
    const h = await boot()
    const controller = browserController(h)
    expect(h.tabs.get(BROWSER_KIND)?.keepMounted).toBe(true)
    expect(controller).not.toHaveProperty('captureSelection')
    expect(subscribe).not.toHaveBeenCalled()
    mountNative(controller, testTab, testPage)
    await vi.waitFor(() => {
      expect(browser).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ type: 'open', url: testPage }))
    })
  })

  it('keeps area questions with their originating session and reports image support', async () => {
    const { browser, agent } = nativeHarness()
    vi.stubGlobal('__VERBOO_DESKTOP__', { framework: 'tauri', sidebarBrowser: browser, sidebarAgent: agent })
    const h = await boot()
    const controller = browserController(h)
    const active = new AbortController()
    const text = 'Update this heading'
    const image = 'aW1hZ2U='
    const other = browserController(h, 'other-session')
    expect(await other.submitAreaQuestion!('capture', text, image, active.signal)).toBe('failed')
    const prompt = h.prompt
    const cancelled = AbortSignal.abort()
    expect(await controller.submitAreaQuestion!('capture', text, image, cancelled)).toBe('failed')
    h.sidebar.mounted.set('other-session')
    expect(await controller.submitAreaQuestion!('capture', text, image, active.signal)).toBe('failed')
    expect(prompt).not.toHaveBeenCalled()
    h.sidebar.mounted.set('session')
    prompt.mockResolvedValueOnce({ ok: true })
    expect(await controller.submitAreaQuestion!('capture', text, image, active.signal)).toBe('sent')
    expect(prompt).toHaveBeenLastCalledWith([
      { type: 'text', text }, { type: 'image', mediaType: 'image/png', name: 'browser-selection.png', data: image },
    ], 'queue', active.signal, 'capture')
    prompt.mockResolvedValueOnce({ ok: false, error: { details: { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' } } })
    expect(await controller.submitAreaQuestion!('capture', text, image, active.signal)).toBe('model')
    prompt.mockResolvedValueOnce({ ok: false, error: { details: { reason: 'INVALID_IMAGE' } } })
    expect(await controller.submitAreaQuestion!('capture', text, image, active.signal)).toBe('failed')
    prompt.mockResolvedValueOnce({ ok: false, error: { details: {} } })
    expect(await controller.submitAreaQuestion!('capture', text, image, active.signal)).toBe('failed')
  })

  it.each([false, true])('registers preview and honors optional project browser storage (%s)', async (withProfile) => {
    const { browser, agent } = nativeHarness()
    const snapshot = { status: 'ready', url: testPage, expectedText: 'Preview', command: null, httpStatus: 200 } as const
    const projectPreview = vi.fn<ProjectPreviewBridge>().mockResolvedValue(snapshot)
    const projectBrowserProfile = vi.fn<BrowserProfileBridge>().mockResolvedValue(true)
    vi.stubGlobal('__VERBOO_DESKTOP__', { framework: 'tauri', sidebarBrowser: browser, sidebarAgent: agent,
      projectPreview, ...(withProfile ? { projectBrowserProfile } : {}) })
    const h = await boot()
    h.workspaces.set({ ...h.workspaces.getSnapshot(), state: 'loading', phase: 'pending' })
    const workspace: WorkspaceView = {
      workspaceId: 'fixture-project' as WorkspaceView['workspaceId'], title: 'Preview project', path: '/work/preview',
      sessionIds: ['session' as SessionId], createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
    }
    h.workspaces.set({ ...h.workspaces.getSnapshot(), state: 'idle', phase: 'ready', items: [workspace] })
    const controller = browserController(h)
    const otherController = browserController(h, 'other-session')
    const signal = new AbortController().signal
    const services = controller.projectPreview!
    await expect(services.verify(testTab, snapshot, signal, false)).resolves.toBe('page-unavailable')
    if (withProfile) await expect(services.profile!.clear(workspace.path, testTab)).rejects.toThrow('Browser tab unavailable')
    mountNative(controller, testTab, testPage)
    mountNative(otherController, 'other-tab' as TabId, testPage)
    const callback = vi.fn()
    const dispose = services.onTurnComplete(callback)
    const notify = h.onRemote.mock.lastCall?.[1]
    notify?.('other-session' as SessionId)
    expect(callback).not.toHaveBeenCalled()
    notify?.('session' as SessionId)
    expect(callback).toHaveBeenCalledOnce()
    dispose()
    expect(h.removeListener).toHaveBeenCalledOnce()
    expect(services.workspaceList.getSnapshot().items).toEqual([workspace])
    expect(await services.run(workspace.path, { type: 'check' })).toBe(snapshot)
    await expect(services.verify(testTab, snapshot, signal, false)).resolves.toBe('verified')
    await expect(services.verify('missing-tab', snapshot, signal, false)).resolves.toBe('page-unavailable')

    if (!withProfile) {
      expect(services.profile).toBeUndefined()
      return
    }
    const profile = services.profile!
    expect(await profile.get(workspace.path)).toBe(true)
    expect(projectBrowserProfile).toHaveBeenCalledWith(workspace.path, { type: 'get' })
    const old = browser.mock.calls.find(([, action]) => action.type === 'open' && action.workspace === workspace.path)
    expect(old).toBeDefined()
    await expect(profile.clear(workspace.path, 'missing-tab')).rejects.toThrow('Browser tab unavailable')
    expect(await profile.clear(workspace.path, testTab)).toBe(true)
    expect(projectBrowserProfile).toHaveBeenCalledWith(workspace.path, { type: 'clear', id: old?.[0] })
    await vi.waitFor(() => { expect(browser).toHaveBeenCalledWith(old?.[0], { type: 'reload' }) })
    expect(await profile.remember(workspace.path, true)).toBe(true)
    expect(projectBrowserProfile).toHaveBeenCalledWith(workspace.path, { type: 'remember', enabled: true })
    expect(browser.mock.calls.filter(([, action]) => action.type === 'close').map(([handle]) => handle)).toEqual([old?.[0]])
    const moved = '/work/moved'
    h.workspaces.set({ ...h.workspaces.getSnapshot(), items: [{ ...workspace, path: moved }] })
    await vi.waitFor(() => {
      expect(browser).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ type: 'open', workspace: moved }))
    })
  })

  it.each([0, 1])('binds and rebinds session controllers under desktop protocol %s', async (protocolVersion) => {
    const acquire = vi.fn(async () => ({ lease: 'test-lease' as DesktopBrowserLeaseId, partition: 'test-partition' }))
    const bridge: DesktopBrowserBridge = {
      acquire,
      release: vi.fn(async () => {}),
      onOpenRequested: vi.fn(() => () => {}),
    }
    vi.stubGlobal('dshDesktop', { protocolVersion, browser: bridge })
    const h = await boot()
    expect(h.tabs.get(BROWSER_KIND)?.keepMounted).toBe(protocolVersion === 1)
    const injectFace = h.registered.find(entry => entry.name === 'sidebar.right.pane.tab')!.inject as
      (sessionId: string, actions: Parameters<BrowserInjected['rebind']>[0]) => BrowserInjected
    const firstStore = createBrowserStore().create(`apply-first-${protocolVersion}`)
    const replacementStore = createBrowserStore().create(`apply-replacement-${protocolVersion}`)
    const controller = injectFace('session', firstStore.actions)
    expect(injectFace('session', replacementStore.actions)).toBe(controller)
    const host = document.createElement('div')
    host.id = `browser-apply-${protocolVersion}`
    document.body.append(host)
    const signal = new AbortController()
    const tabId = 'apply-tab' as TabId
    try {
      controller.mount({ tabId, signal: signal.signal, viewportId: host.id, applicationOrigin: 'https://dsh.example',
        initial: undefined, initialUrl: 'https://example.test/', openTab: vi.fn() })
      expect(replacementStore.getSnapshot().byTab[tabId]).toBeDefined()
      expect(firstStore.getSnapshot().byTab[tabId]).toBeUndefined()
      if (protocolVersion === 1) await vi.waitFor(() => { expect(acquire).toHaveBeenCalledWith('session:session') })
      else expect(host.querySelector('iframe')).not.toBeNull()
      h.openTabs.set([{ sessionId: 'other', tabId }, { sessionId: 'session', tabId: 'other-tab' as TabId }])
      signal.abort()
      expect(replacementStore.getSnapshot().byTab[tabId]).toBeUndefined()
      const reopened = new AbortController()
      controller.mount({ tabId, signal: reopened.signal, viewportId: host.id, applicationOrigin: 'https://dsh.example',
        initial: undefined, initialUrl: 'https://retained.example/', openTab: vi.fn() })
      h.openTabs.set([{ sessionId: 'session', tabId }])
      reopened.abort()
      expect(replacementStore.getSnapshot().byTab[tabId]).toBeDefined()
      const active = new AbortController()
      controller.mount({ tabId, signal: active.signal, viewportId: host.id, applicationOrigin: 'https://dsh.example',
        initial: undefined, initialUrl: undefined, openTab: vi.fn() })
      await h.fiber.dispose()
      expect(controller.keyedHooks.browserState(tabId)).toBeUndefined()
    } finally {
      await h.fiber.dispose()
      host.remove()
    }
  })

  it('registers a multi-instance builtin and its body and title', async () => {
    const { tabs, registered, dictionaries } = await boot()
    const definition = tabs.get(BROWSER_KIND)
    expect(definition).toMatchObject({ id: BROWSER_ID, kind: BROWSER_KIND, multiple: true, priority: 'builtin' })
    expect(definition?.title('sidebar://browser')).toBe('type.label')
    expect(definition?.guide?.map(entry => [entry.order, entry.title(), entry.description?.()]))
      .toEqual([[30, 'guide.title', 'guide.description']])
    expect(dictionaries.get('sidebarBrowser')).toEqual({ zh, en, ja, es, fr, de, ru, pt })
    expect(dictionaries.get('sidebarBrowser')).toMatchObject({
      zh: { 'guide.description': '浏览网页' },
      en: { 'guide.description': 'Browse web pages' },
    })
    expect(registered.map(entry => [entry.name, entry.key, entry.locale, entry.component])).toEqual([
      ['sidebar.right.pane.tab', BROWSER_ID, 'sidebarBrowser', SidebarBrowserBody],
      ['sidebar.right.pane.tab.title', BROWSER_ID, undefined, BrowserTitle],
    ])
    expect(registered[0]?.store).toBeDefined()
    expect(registered[0]?.inject).toBeTypeOf('function')
    const injectFace = registered[0]?.inject as ((sessionId: string, actions: unknown) => unknown)
    const browser = injectFace('session', { replace: vi.fn(), forget: vi.fn() }) as BrowserInjected
    expect(browser.keyedHooks.browserState('missing')).toBeUndefined()
    expect(typeof browser.mount).toBe('function')
  })

  it.each(['macos', 'windows'] as const)('opens the resolved Browser target with the %s default and releases the shortcut', async (platform) => {
    const h = await boot(platform)
    try {
      expect(h.registry.catalog.getSnapshot()[0]?.keys).toEqual(platform === 'macos' ? ['⌘', 'T'] : ['Ctrl', '+', 'T'])
      expect(h.tabs.get(BROWSER_KIND)?.guide?.[0]?.commandId).toBe('browser.new')
      const gesture = { code: 'KeyT', control: platform === 'windows', meta: platform === 'macos',
        alt: false, shift: false, repeat: false, composing: false, defaultPrevented: false }
      const context = { region: 'page' as const, modal: null, target: null }
      const consume = vi.fn()
      expect(h.registry.dispatch(gesture, context, consume).status).toBe('handled')
      expect(h.sidebar.openTabFromTarget).toHaveBeenCalledExactlyOnceWith('browser', h.target)
      h.registry.dispatch({ ...gesture, repeat: true }, context, consume)
      expect(h.sidebar.openTabFromTarget).toHaveBeenCalledOnce()
      h.sidebar.commandTarget.mockReturnValue(undefined)
      expect(h.registry.dispatch(gesture, context, consume).status).toBe('blocked')
    } finally { await h.fiber.dispose() }
    expect(h.registry.catalog.getSnapshot()).toEqual([])
  })

  it('shows the browser of a server: opens its tab when the assistant begins, and its shortcut adds a page there', async () => {
    const h = await boot()
    let receive: (frame: ServerBrowserFrame) => void = () => {}
    const sent: ServerBrowserInput[] = []
    const close = vi.fn()
    const provider: ServerBrowserProvider = {
      onServer: () => createSnapshotStore(true),
      open: (_id, next) => { receive = next; return { send: (input) => { sent.push(input) }, close } },
      save: vi.fn(), upload: vi.fn(),
    }
    const withdraw = h.ctx.provide('serverBrowser', provider)
    const title = h.registered.find(entry => entry.name === 'sidebar.right.pane.tab.title')?.inject as
      (sessionId: string) => { hooks: { serverBrowser: HostObservable<ServerBrowserView> } }
    const view = title('session').hooks.serverBrowser
    await vi.waitFor(() => { expect(view.getSnapshot().server).toBe(true) })
    const state = { type: 'state', tabs: [], back: false, forward: false, working: false, uses: 0, user: false, downloads: [] } as const
    const begin = () => { receive({ ...state, attached: false }); receive({ ...state, attached: true }) }
    begin()
    expect(h.sidebar.openTab).toHaveBeenCalledExactlyOnceWith(BROWSER_KIND)
    const tab = (id: string, sessionId = 'session') => ({ sessionId, tabId: id as TabId, kind: BROWSER_KIND })
    h.openTabs.set([tab('other', 'else'), tab('first'), tab('second')])
    begin()
    expect(h.sidebar.focus).toHaveBeenLastCalledWith('first')
    expect(h.sidebar.toggleExpanded).not.toHaveBeenCalled()
    h.sidebar.active.mockReturnValue({ id: 'second' as TabId, kind: BROWSER_KIND })
    h.sidebar.isExpanded.mockReturnValue(false)
    begin()
    expect(h.sidebar.focus).toHaveBeenLastCalledWith('second')
    expect(h.sidebar.toggleExpanded).toHaveBeenCalledOnce()
    const gesture = { code: 'KeyT', control: false, meta: true, alt: false, shift: false, repeat: false, composing: false, defaultPrevented: false }
    h.registry.dispatch(gesture, { region: 'page', modal: null, target: null }, vi.fn())
    expect(sent.at(-1)).toEqual({ type: 'tab.new' })
    expect(h.sidebar.openTabFromTarget).not.toHaveBeenCalled()
    const left = receive
    h.sidebar.mounted.set('else')
    const opened = h.sidebar.focus.mock.calls.length
    left({ ...state, attached: false })
    left({ ...state, attached: true })
    expect(h.sidebar.focus).toHaveBeenCalledTimes(opened)
    withdraw()
    await vi.waitFor(() => { expect(view.getSnapshot().server).toBe(false) })
    await h.fiber.dispose()
    expect(close).toHaveBeenCalled()
  })

  it('uncovers the conversation by closing the panel, and shows the browser when asked', async () => {
    const h = await boot()
    try {
      const { showConversation } = browserController(h)
      showConversation()
      expect(h.sidebar.toggleExpanded).toHaveBeenCalledOnce()
      h.sidebar.isExpanded.mockReturnValue(false)
      showConversation()
      expect(h.sidebar.toggleExpanded).toHaveBeenCalledOnce()
      h.ctx.get('serverBrowserPanel')?.show('session' as SessionId)
      expect(h.sidebar.openTab).toHaveBeenCalledExactlyOnceWith(BROWSER_KIND)
    } finally { await h.fiber.dispose() }
    expect(h.ctx.get('serverBrowserPanel')).toBeUndefined()
  })

  it('publishes the macOS Web Browser default', async () => {
    const h = await boot('macos', 'web')
    try { expect(h.registry.catalog.getSnapshot()[0]?.binding).toEqual({ code: 'KeyT', modifiers: ['alt', 'meta'] }) }
    finally { await h.fiber.dispose() }
  })

  it('removes every registration when the plugin is disposed', async () => {
    const { tabs, registered, dictionaries, fiber } = await boot()
    await fiber.dispose()
    expect(tabs.get(BROWSER_KIND)).toBeUndefined()
    expect(registered).toEqual([])
    expect(dictionaries.size).toBe(0)
  })
})
