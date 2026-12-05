/** Resolve native requests against the current conversation's retained browser pages. */
import type { Context } from '@deepseek-ai/cordis'
import { parseBrowserAddress } from '../browser/url.ts'
import type { AppearanceStyles } from './appearance.ts'
import type { TauriPage } from './page.ts'

type Action = { readonly type: 'click'; readonly targetRef: string }
  | { readonly type: 'type'; readonly targetRef: string; readonly text: string }
  | { readonly type: 'select'; readonly targetRef: string; readonly value: string }

type GuestCommand = { readonly type: 'observe' }
  | { readonly type: 'screenshot'; readonly observationRef: string }
  | { readonly type: 'checkStyles'; readonly url: string; readonly selector: string; readonly styles: AppearanceStyles }
  | { readonly type: 'verify'; readonly expectedText: string; readonly origin: string }
  | { readonly type: 'act'; readonly observationRef: string; readonly action: Action; readonly expectedText?: string }

type Request = { readonly type: 'listTabs' }
  | { readonly type: 'attach'; readonly url?: string; readonly reload?: boolean; readonly newTab?: boolean; readonly tabRef?: string }
  | { readonly type: 'listDownloads'; readonly handle: string }
  | ({ readonly handle: string } & GuestCommand)

type Message = { readonly type: 'cancel'; readonly id: string }
  | { readonly type: 'request'; readonly id: string; readonly sessionId: string; readonly command: Request }

type UserGuestCommand = { readonly type: 'selection'; readonly expectedUrl: string; readonly after: number }
  | { readonly type: 'diagnostics'; readonly expectedUrl: string }
  | { readonly type: 'inspectPreview'; readonly expectedUrl: string; readonly expectedText?: string }
  | { readonly type: 'picker'; readonly id: string; readonly expectedUrl: string; readonly phase: 'start' | 'check' | 'cancel' | 'capture'; readonly mode?: 'area' }

/** Narrow native bridge available only in the application's main Tauri renderer. */
export interface TauriSidebarAgent {
  readonly available: boolean
  command(id: string, command: GuestCommand | UserGuestCommand, epoch?: number): Promise<unknown>
  reply(id: string, result: unknown): Promise<void>
  subscribe(listener: (message: Message) => void): () => void
}

function waitForViewport(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  return new Promise((resolve) => { setTimeout(resolve, 75) })
}

type SidebarConnection = Pick<Context['sidebarRight'], 'mounted' | 'active' | 'openTabs' | 'focus' | 'isExpanded' | 'toggleExpanded' | 'openTab'>
type AgentPage = Pick<TauriPage, 'tabId' | 'handle' | 'getSnapshot' | 'automationReady' | 'agentPaused' | 'controlEpoch'
  | 'loadUrl' | 'reload' | 'markAgentAttached' | 'beginAgentAction'>

/**
 * Route work to the current tab without borrowing a tab from another conversation.
 * @param sidebar - Sidebar that identifies the focused conversation and tab.
 * @param pages - Native pages retained for each conversation.
 * @param bridge - Desktop request and reply transport.
 * @returns Cleanup that unsubscribes and cancels pending browser requests.
 */
export function connectSidebarAgent(sidebar: SidebarConnection, pages: ReadonlyMap<string, ReadonlySet<AgentPage>>,
  bridge: TauriSidebarAgent): () => void {
  const requests = new Map<string, AbortController>()
  async function handle(message: Extract<Message, { type: 'request' }>, signal: AbortSignal): Promise<unknown> {
    const { sessionId, command } = message
    if (sidebar.mounted.getSnapshot() !== sessionId) return { status: 'conversation-hidden', dispatched: false }
    const sessionPages = (): readonly AgentPage[] => [...(pages.get(sessionId) ?? [])]
    if (command.type === 'listTabs') {
      const active = sidebar.active()?.id
      return { status: 'listed', tabs: sidebar.openTabs.getSnapshot()
        .filter(tab => tab.sessionId === sessionId && tab.kind === 'browser').slice(0, 24).map((tab) => {
          const target = sessionPages().find(page => page.tabId === tab.tabId)?.getSnapshot().target
          const url = target === undefined ? undefined : new URL(target.url)
          return { tabRef: tab.tabId, active: tab.tabId === active, title: target?.title ?? '',
            ...(url === undefined ? {} : { url: (url.origin + url.pathname).slice(0, 1024) }),
          }
        }) }
    }
    if (command.type === 'attach') {
      const current = sidebar.active()
      const url = command.url === undefined ? undefined : parseBrowserAddress(command.url, location.origin)
      if (url !== undefined && !url.ok) return { status: 'address-blocked' }
      const existing = sidebar.openTabs.getSnapshot().filter(tab => tab.sessionId === sessionId && tab.kind === 'browser')
      if (command.newTab && (command.tabRef !== undefined || url === undefined)) return { status: 'invalid-tab-request' }
      const explicit = command.tabRef === undefined ? undefined : existing.find(tab => tab.tabId === command.tabRef)?.tabId
      if (command.tabRef !== undefined && explicit === undefined) return { status: 'tab-unavailable' }
      let selected = command.newTab ? undefined
        : explicit ?? (current?.kind === 'browser' ? current.id : existing.length === 1 ? existing[0]?.tabId : undefined)
      if (selected !== undefined) {
        sidebar.focus(selected)
        if (!sidebar.isExpanded()) sidebar.toggleExpanded()
      } else {
        if ((!command.newTab && existing.length > 0) || url === undefined) return { status: 'select-tab' }
        if (existing.length >= 24) return { status: 'tab-limit' }
        sidebar.openTab('browser', { params: { url: url.target.url }, revealIfOpened: false })
        const opened = sidebar.active()
        if (opened?.kind !== 'browser' || existing.some(tab => tab.tabId === opened.id)) return { status: 'tab-unavailable' }
        selected = opened.id
      }
      const deadline = Date.now() + 5_000
      let addressRequested = false
      while (Date.now() < deadline && sidebar.mounted.getSnapshot() === sessionId) {
        signal.throwIfAborted()
        if (sidebar.active()?.id !== selected) return { status: 'tab-changed' }
        const page = sessionPages().find(candidate => candidate.tabId === selected)
        if (page !== undefined) {
          const snapshot = page.getSnapshot()
          if (snapshot.error !== undefined) return { status: 'page-unavailable' }
          if (page.agentPaused) return { status: 'paused', handle: page.handle, tabRef: selected }
          if (!addressRequested && url !== undefined && snapshot.target?.url !== url.target.url) {
            addressRequested = true
            page.loadUrl(url.target)
          } else if (!addressRequested && command.reload && snapshot.target !== undefined) {
            addressRequested = true
            page.reload()
          } else if (page.automationReady && snapshot.target !== undefined && !snapshot.loading) {
            page.markAgentAttached()
            return { status: 'attached', handle: page.handle, tabRef: selected, url: snapshot.target.url }
          } else if (url === undefined && snapshot.target === undefined) {
            return { status: 'enter-address' }
          }
        }
        await waitForViewport(signal)
      }
      return { status: 'page-unavailable' }
    }
    const page = sessionPages().find(candidate => candidate.handle === command.handle)
    if (command.type === 'listDownloads') {
      return page === undefined ? { status: 'tab-unavailable' }
        : { status: 'listed', downloads: page.getSnapshot().downloads ?? [] }
    }
    if (page?.agentPaused === true) return { status: 'paused', dispatched: false }
    if (page?.automationReady !== true) return { status: 'tab-hidden', dispatched: false }
    signal.throwIfAborted()
    const { handle: _handle, ...guestCommand } = command
    const settleAction = guestCommand.type === 'act' ? page.beginAgentAction() : undefined
    let lastAction: Action['type'] | undefined
    try {
      const result = await bridge.command(page.handle, guestCommand, page.controlEpoch)
      if (guestCommand.type === 'act' && result !== null && typeof result === 'object'
        && 'dispatched' in result && result.dispatched === true) lastAction = guestCommand.action.type
      return result
    } catch (error) {
      return { status: String(error).includes('sidebar_guest_outcome_unknown') ? 'outcome-unknown' : 'page-unavailable' }
    } finally {
      settleAction?.(lastAction)
    }
  }
  const unsubscribe = bridge.subscribe((message) => {
    if (message.type === 'cancel') {
      requests.get(message.id)?.abort()
      return
    }
    if (requests.has(message.id)) return
    const controller = new AbortController()
    requests.set(message.id, controller)
    void handle(message, controller.signal).catch(() => ({ status: 'page-unavailable' })).then(async (result) => {
      if (!controller.signal.aborted) await bridge.reply(message.id, result)
    }).catch((_error: unknown) => { console.error('Verboo Code: sidebar agent reply unavailable') })
      .finally(() => { requests.delete(message.id) })
  })
  return () => {
    unsubscribe()
    for (const controller of requests.values()) controller.abort()
    requests.clear()
  }
}
