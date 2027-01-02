/** Register the HTTP(S) Browser tab type in the right Sidebar. */
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { verifyPreview, type BrowserProfileBridge, type ProjectPreviewBridge, type ProjectPreviewServices } from './tauri/preview.ts'
import type { BrowserBodyProps } from './view/BrowserBody.tsx'
import { SidebarBrowserBody } from './view/SidebarBrowserBody.tsx'
import { BrowserTitle } from './view/BrowserTitle.tsx'
import { BrowserChangeDock, type BrowserChangeActivity } from './view/BrowserChangeQueue.tsx'
import { createBrowserControllers } from './browser/BrowserController.ts'
import type { BrowserInjected } from './browser/BrowserController.ts'
import { createTauriPage, type TauriPage, type TauriSidebarBrowser } from './tauri/page.ts'
import { connectSidebarAgent, type TauriSidebarAgent } from './tauri/agent.ts'
import { createSelectionCapture, type PageSelection } from './tauri/selection.ts'
import { createPagePicker } from './tauri/picker.ts'
import { readPageDiagnostics } from './tauri/diagnostics.ts'
import { createIframePage } from './pages.ts'
import { createElectronPage } from './electron/pages.ts'
import type { DesktopBrowserBridge } from '../types.ts'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit'
import { browserWorkspace } from './electron/workspace.ts'
import type { BrowserPageFactory } from './browser/BrowserPage.ts'
import { BROWSER_ID, BROWSER_KIND, browserDefinition } from './definition.tsx'
import { en, ja, es, fr, de, ru, pt, zh } from './locales.ts'
import { createBrowserStore } from './browser/store.ts'
import { decodePicture, ServerRooms } from './server/room.ts'
import type { ServerBrowserInjected } from './server/ServerBrowserBody.tsx'
import type {} from './server/contracts.ts'
// Type-only: the optional `ctx.externalLinks` service merge read below.
import type {} from '@deepseek-ai/dsh-client-external-links/client'

export type { BrowserBodyProps } from './view/BrowserBody.tsx'
export type { BrowserControllerState, BrowserInjected, BrowserMountRequest } from './browser/BrowserController.ts'
export type { BrowserFrame, BrowserFrameState, BrowserLoadError, BrowserSandboxControl } from './browser/BrowserFrame.ts'
export type { BrowserPage, BrowserPageFactory, BrowserPageOptions } from './browser/BrowserPage.ts'
export type { BrowserPresentation } from './view/BrowserPresentation.ts'
export type { BrowserFailure, BrowserHistoryEntry, BrowserNavigationStatus, BrowserTabState } from './browser/BrowserPersistence.ts'
export type { SidebarBrowserKey } from './locales.ts'
export type { ServerBrowserLink, ServerBrowserPanel, ServerBrowserProvider, ServerFileRefusal } from './server/contracts.ts'
export type { BrowserState } from './browser/store.ts'
export type { BrowserAddressFailure, BrowserAddressResult, BrowserTarget } from './browser/url.ts'

declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap {
    /** Optional initial Browser URL. */
    browser: { readonly url?: string }
  }
}

/** Required Browser services. */
export const inject = ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs']

/** Register the Browser type, localized guide entry, body, and title. */
export function apply(ctx: Context): void {
  const namespace = 'sidebarBrowser'
  const t = ctx.locale.bind(namespace)
  const browserTabs = (sessionId: BrowserBodyProps['sessionId']) => ctx.sidebarRight.openTabs.getSnapshot()
    .filter(tab => tab.sessionId === sessionId && tab.kind === BROWSER_KIND)
  const show = (sessionId: BrowserBodyProps['sessionId']): void => {
    if (ctx.sidebarRight.mounted.getSnapshot() !== sessionId) return
    const open = browserTabs(sessionId)
    const active = ctx.sidebarRight.active()
    const first = open.find(tab => tab.tabId === active?.id) ?? open[0]
    if (first === undefined) { ctx.sidebarRight.openTab(BROWSER_KIND); return }
    ctx.sidebarRight.focus(first.tabId)
    if (!ctx.sidebarRight.isExpanded()) ctx.sidebarRight.toggleExpanded()
  }
  const rooms = new ServerRooms({ decode: decodePicture, reveal: show })
  ctx.effect(() => ctx.provide('serverBrowserPanel', { show }), 'ui-sidebar-browser.server-panel')
  ctx.effect(() => rooms.follow(ctx.sidebarRight.mounted), 'ui-sidebar-browser.server')
  ctx.inject(['serverBrowser'], (scope) => {
    scope.effect(() => {
      rooms.provide(scope.serverBrowser)
      return () => { rooms.provide(undefined) }
    }, 'ui-sidebar-browser.server-provider')
  })
  ctx.inject(['shortcuts'], (ctx) => {
    ctx.effect(() => ctx.shortcuts.register({
      id: 'browser.new' as ShortcutCommandId, label: () => t('guide.title'), aliases: ['browser', 'new browser tab'],
      defaults: {
        'desktop:macos': { code: 'KeyT', modifiers: ['primary'] },
        'desktop:windows': { code: 'KeyT', modifiers: ['primary'] },
        'desktop:linux': { code: 'KeyT', modifiers: ['primary'] },
        'web:macos': { code: 'KeyT', modifiers: ['primary', 'alt'] },
        'web:windows': { code: 'KeyT', modifiers: ['primary', 'alt'] },
      },
      // Each tab plugin owns its command's availability, localized refusal, and tab kind.
      /* jscpd:ignore-start */
      regions: ['page', 'editable', 'terminal'], modals: [],
      resolve: ({ target: element }) => {
        const target = ctx.sidebarRight.commandTarget(element)
        if (target === undefined) return { status: 'blocked', reason: t('shortcut.noSession') }
        return { status: 'handled', run: () => {
          const room = rooms.of(target.sessionId)
          const open = browserTabs(target.sessionId)[0]
          // On a server the pages are tabs of one browser, which already has its place here.
          if (!room.view.getSnapshot().server || open === undefined) ctx.sidebarRight.openTabFromTarget('browser', target)
          else { ctx.sidebarRight.focus(open.tabId); room.newTab() }
        } }
      },
      /* jscpd:ignore-end */
    }), 'ui-sidebar-browser: shortcut')
  })
  const store = createBrowserStore()
  const openTabs = ctx.sidebarRight.openTabs
  const carrier = (globalThis as typeof globalThis & {
    dshDesktop?: { readonly protocolVersion: number; readonly browser?: DesktopBrowserBridge }
    __VERBOO_DESKTOP__?: {
      readonly framework: string
      readonly sidebarBrowser?: TauriSidebarBrowser
      readonly sidebarAgent?: TauriSidebarAgent
      readonly projectPreview?: ProjectPreviewBridge
      readonly projectBrowserProfile?: BrowserProfileBridge
    }
  })
  const electron = carrier.dshDesktop
  const desktop = electron?.protocolVersion === 1 ? electron.browser : undefined
  const native = carrier.__VERBOO_DESKTOP__
  const tauri = native?.framework === 'tauri' ? native.sidebarBrowser : undefined
  ctx.effect(() => ctx.locale.register(namespace, { zh, en, ja, es, fr, de, ru, pt }), 'ui-sidebar-browser.copy')
  ctx.effect(() => ctx.sidebarRightTabs.register({ ...browserDefinition(t), keepMounted: desktop !== undefined || tauri !== undefined }), 'ui-sidebar-browser.type')
  const installFrames = (scope: Context, factory: (sessionId: BrowserBodyProps['sessionId']) => BrowserPageFactory,
    nativeActions?: {
      readonly revealDownload: (sessionId: string, tabId: string, index: number) => Promise<boolean>
      readonly readDiagnostics: (sessionId: string, tabId: string, expectedUrl: string) => ReturnType<typeof readPageDiagnostics>
      readonly captureSelection: (sessionId: string, tabId: string, after: number) => Promise<PageSelection>
      readonly pickChangeTarget: ReturnType<typeof createPagePicker>['pickChangeTarget']
      readonly pickArea: ReturnType<typeof createPagePicker>['pickArea']
      readonly setManualControl: (sessionId: string, tabId: string, paused: boolean) => void
    }, projectPreview?: (sessionId: BrowserBodyProps['sessionId']) => ProjectPreviewServices): void => {
    const controllers = new Map<BrowserBodyProps['sessionId'], BrowserInjected & ServerBrowserInjected>()
    const changeActivities = new Map<BrowserBodyProps['sessionId'], SnapshotStore<BrowserChangeActivity>>()
    const changeActivityFor = (sessionId: BrowserBodyProps['sessionId']): SnapshotStore<BrowserChangeActivity> => {
      let activity = changeActivities.get(sessionId)
      if (activity === undefined) {
        activity = createSnapshotStore<BrowserChangeActivity>({ pickers: 0, sending: false })
        changeActivities.set(sessionId, activity)
      }
      return activity
    }
    scope.effect(() => async () => {
      const pending = [...controllers.values()].map(controller => controller.dispose())
      controllers.clear()
      changeActivities.clear()
      await Promise.all(pending)
    }, 'ui-sidebar-browser.frames')
    if (nativeActions !== undefined) {
      scope.effect(() => scope.slots.inject('conversation.input.dock', () => scope.slots.register({
        name: 'conversation.input.dock', id: 'sidebar-browser.requests', order: 30, locale: namespace, store,
        inject: (sessionId, actions) => {
          const activity = changeActivityFor(sessionId)
          return {
            hooks: { browserChangeActivity: activity },
            async submitChanges(id: string, text: string): Promise<void> {
              const current = activity.getSnapshot()
              if (current.sending || current.pickers > 0) return
              activity.set({ ...current, sending: true })
              try {
                actions.startBatch(id)
                const session = scope.get('sessions')?.binding(sessionId)?.session
                if (session === undefined) return
                const result = await session.prompt([{ type: 'text', text }], 'queue', undefined,
                  id as Parameters<typeof session.prompt>[3])
                if (result.ok) actions.clearBatch(id)
              } catch (_error) {
                // The saved batch retains its ID for retry after a lost acknowledgement.
              } finally {
                activity.set({ ...activity.getSnapshot(), sending: false })
              }
            },
          }
        },
      }, BrowserChangeDock)), 'ui-sidebar-browser.requests')
    }
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab', key: BROWSER_ID, locale: namespace, store,
      inject: (sessionId, actions) => {
        const existing = controllers.get(sessionId)
        if (existing !== undefined) {
          existing.rebind(actions)
          return existing
        }
        const frames = createBrowserControllers(
          actions,
          factory(sessionId),
          tabId => openTabs.getSnapshot().some(tab => tab.sessionId === sessionId && tab.tabId === tabId),
          // The toolbar's system-browser action takes the product destination
          // policy, the same one every other link uses.
          (url) => { void ctx.get('externalLinks')?.open(url) },
        )
        const room = rooms.of(sessionId)
        const controller = { ...frames, server: room, hooks: { serverBrowser: room.view },
          showConversation: () => { if (ctx.sidebarRight.isExpanded()) ctx.sidebarRight.toggleExpanded() },
          ...(projectPreview === undefined ? {} : { projectPreview: projectPreview(sessionId) }),
          ...(nativeActions === undefined ? {} : {
            revealDownload: (tabId: string, index: number) => nativeActions.revealDownload(sessionId, tabId, index),
            readDiagnostics: (tabId: string, expectedUrl: string) => nativeActions.readDiagnostics(sessionId, tabId, expectedUrl),
            captureSelection: (tabId: TabId, after: number) => nativeActions.captureSelection(sessionId, tabId, after),
            async pickChangeTarget(tabId: TabId, signal: AbortSignal, onPick: Parameters<NonNullable<BrowserInjected['pickChangeTarget']>>[2]) {
              const activity = changeActivityFor(sessionId)
              const current = activity.getSnapshot()
              if (current.sending) return 'cancelled' as const
              activity.set({ ...current, pickers: current.pickers + 1 })
              try {
                return await nativeActions.pickChangeTarget(sessionId, tabId, signal, onPick)
              } finally {
                const latest = activity.getSnapshot()
                activity.set({ ...latest, pickers: latest.pickers - 1 })
              }
            },
            pickArea: (tabId: TabId, signal: AbortSignal) => nativeActions.pickArea(sessionId, tabId, signal),
            async submitAreaQuestion(id: string, text: string, image: string, signal: AbortSignal) {
              const session = scope.get('sessions')?.binding(sessionId)?.session
              if (session === undefined || signal.aborted || ctx.sidebarRight.mounted.getSnapshot() !== sessionId) return 'failed' as const
              const result = await session.prompt([
                { type: 'text', text },
                { type: 'image', mediaType: 'image/png', name: 'browser-selection.png', data: image },
              ], 'queue', signal, id as Parameters<typeof session.prompt>[3])
              if (result.ok) return 'sent' as const
              const details = result.error.details
              return 'reason' in details && details.reason === 'MODEL_DOES_NOT_SUPPORT_IMAGES' ? 'model' as const : 'failed' as const
            },
            setManualControl: (tabId: TabId, paused: boolean) => { nativeActions.setManualControl(sessionId, tabId, paused) },
          }),
        }
        controllers.set(sessionId, controller)
        return controller
      },
    }, SidebarBrowserBody)), 'ui-sidebar-browser.body')
  }
  if (tauri !== undefined) {
    const pages = new Map<string, Set<TauriPage>>()
    const agent = native?.sidebarAgent
    const workspacePaths = new Map<string, string>()
    const factory = (sessionId: BrowserBodyProps['sessionId']): BrowserPageFactory => (options) => {
      const session = pages.get(sessionId) ?? new Set<TauriPage>()
      const page = createTauriPage(options, tauri, () => {
        session.delete(page.frame)
        if (session.size === 0) pages.delete(sessionId)
      })
      page.frame.setWorkspace(workspacePaths.get(sessionId))
      session.add(page.frame)
      pages.set(sessionId, session)
      return page
    }
    const actions = agent?.available === true ? {
      async revealDownload(sessionId: string, tabId: string, index: number) {
        if (ctx.sidebarRight.mounted.getSnapshot() !== sessionId) return false
        const page = [...(pages.get(sessionId) ?? [])].find(candidate => candidate.tabId === tabId)
        return page?.revealDownload(index) ?? false
      },
      readDiagnostics: (sessionId: string, tabId: string, expectedUrl: string) => readPageDiagnostics(
        ctx.sidebarRight.mounted.getSnapshot() === sessionId
          ? [...(pages.get(sessionId) ?? [])].find(candidate => candidate.tabId === tabId)
          : undefined,
        agent, expectedUrl),
      captureSelection: createSelectionCapture(ctx.sidebarRight, pages, agent),
      ...createPagePicker(ctx.sidebarRight, pages, agent),
      setManualControl(sessionId: string, tabId: string, paused: boolean) {
        if (ctx.sidebarRight.mounted.getSnapshot() !== sessionId) return
        const page = [...(pages.get(sessionId) ?? [])].find(candidate => candidate.tabId === tabId)
        if (page?.selectionReady === true) void page.setManualControl(paused)
      },
    } : undefined
    const preview = native?.projectPreview
    const profile = native?.projectBrowserProfile
    if (preview === undefined) installFrames(ctx, factory, actions)
    else ctx.inject(['workspaces', 'remote'], (scope) => {
      if (profile !== undefined) scope.effect(() => {
        const sync = (): void => {
          const snapshot = scope.workspaces.list.getSnapshot()
          if (snapshot.phase !== 'ready') return
          workspacePaths.clear()
          for (const workspace of snapshot.items) {
            for (const id of workspace.sessionIds) workspacePaths.set(id, workspace.path)
          }
          for (const [id, tabs] of pages) for (const page of tabs) page.setWorkspace(workspacePaths.get(id))
        }
        sync()
        return scope.workspaces.list.subscribe(sync)
      }, 'ui-sidebar-browser.project-profiles')
      const projectPages = (workspace: string): TauriPage[] => [...pages.entries()]
        .filter(([id]) => workspacePaths.get(id) === workspace).flatMap(([, tabs]) => [...tabs])
      installFrames(scope, factory, actions, sessionId => ({
        ...(profile === undefined ? {} : { profile: {
          get: workspace => profile(workspace, { type: 'get' }),
          remember: async (workspace, enabled) => {
            const result = await profile(workspace, { type: 'remember', enabled })
            await Promise.all(projectPages(workspace).map(page => page.reopenProfile()))
            return result
          },
          clear: async (workspace, tabId) => {
            const page = [...(pages.get(sessionId) ?? [])].find(candidate => candidate.tabId === tabId)
            if (page?.selectionReady !== true) throw new Error('Browser tab unavailable')
            const result = await profile(workspace, { type: 'clear', id: page.handle })
            for (const tab of projectPages(workspace)) tab.reload()
            return result
          },
        } }),
        workspaceList: scope.workspaces.list,
        run: preview,
        onTurnComplete: callback => scope.remote.$on('api-session/turn-completed', (completed) => {
          if (completed === sessionId) callback()
        }),
        verify: (tabId, snapshot, signal, reload) => verifyPreview(
          [...(pages.get(sessionId) ?? [])].find(candidate => candidate.tabId === tabId),
          agent, snapshot, signal, reload),
      }))
    })
    if (agent?.available === true) ctx.effect(() => connectSidebarAgent(ctx.sidebarRight, pages, agent),
      'ui-sidebar-browser.desktop-agent')
  }
  else if (desktop === undefined) installFrames(ctx, () => createIframePage)
  else ctx.inject(['workspaces'], (scope) => {
    installFrames(scope, sessionId => options => createElectronPage(options, desktop,
      signal => browserWorkspace(scope.workspaces.list, sessionId, signal)))
  })
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title', key: BROWSER_ID, store,
    inject: sessionId => ({ hooks: { serverBrowser: rooms.of(sessionId).view } }),
  }, BrowserTitle)), 'ui-sidebar-browser.title')
}
