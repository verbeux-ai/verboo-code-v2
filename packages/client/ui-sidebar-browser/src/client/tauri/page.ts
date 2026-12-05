/** Attach a Tauri child webview to one retained Sidebar tab. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { emptyBrowserFrame, type BrowserFrame, type BrowserFrameState } from '../browser/BrowserFrame.ts'
import { browserAddressCheckpoint } from '../browser/BrowserPersistence.ts'
import type { BrowserDownload } from '../browser/BrowserFrame.ts'
import type { BrowserPage, BrowserPageOptions } from '../browser/BrowserPage.ts'
import { parseBrowserAddress, type BrowserTarget } from '../browser/url.ts'
import type { BrowserPresentation } from '../view/BrowserPresentation.ts'

interface Bounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

interface NativeSnapshot {
  readonly url: string | null
  readonly title: string
  readonly loading: boolean
  readonly blocked: boolean
  readonly downloads?: readonly BrowserDownload[]
}

type NativeAction =
  | { readonly type: 'open'; readonly url: string; readonly bounds: Bounds; readonly workspace?: string }
  | { readonly type: 'navigate'; readonly url: string }
  | { readonly type: 'bounds'; readonly bounds: Bounds | null }
  | { readonly type: 'control'; readonly epoch: number; readonly paused: boolean }
  | { readonly type: 'revealDownload'; readonly index: number }
  | { readonly type: 'reload' | 'snapshot' | 'close' }

/** The main renderer's scoped Tauri commands. */
export type TauriSidebarBrowser = (id: string, action: NativeAction) => Promise<NativeSnapshot | null>

function panelBounds(viewport: HTMLElement): Bounds | null {
  if (document.hidden || !viewport.isConnected || viewport.dataset.browserVisible === 'false' || viewport.closest('[inert],[aria-hidden="true"]') !== null) return null
  const rect = viewport.getBoundingClientRect()
  const x = Math.max(0, Math.ceil(rect.left))
  const y = Math.max(0, Math.ceil(rect.top))
  const right = Math.min(window.innerWidth, Math.floor(rect.right))
  const bottom = Math.min(window.innerHeight, Math.floor(rect.bottom))
  if (right - x < 2 || bottom - y < 2) return null
  // A native guest covers renderer portals, so temporarily hide it for
  // dialogs and menus that overlap the viewport.
  const overlays = document.querySelectorAll<HTMLElement>('[role="dialog"], [role="menu"], [role="listbox"], [data-verboo-window-zoom]')
  for (const overlay of overlays) {
    if (overlay.closest('[aria-hidden="true"],[inert]') !== null || getComputedStyle(overlay).visibility !== 'visible') continue
    const box = overlay.getBoundingClientRect()
    if (box.width > 0 && box.height > 0 && box.left < right && box.right > x && box.top < bottom && box.bottom > y) return null
  }
  return { x, y, width: right - x, height: bottom - y }
}

/** Manage the native guest and visible browser state for a retained sidebar tab. */
export class TauriPage implements BrowserFrame, BrowserPresentation {
  private id = randomUUID()
  private workspacePath: string | undefined
  private profileChanges = 0
  private readonly store = createSnapshotStore<BrowserFrameState>(emptyBrowserFrame())
  private agentEpoch = 0
  private pendingActions = 0
  private picking: symbol | undefined
  private viewport: HTMLElement | undefined
  private bounds: Bounds | null = null
  private opened = false
  private disposed = false
  private revision = 0
  private pending = Promise.resolve()
  private waitingForLoadUntil = 0
  private refreshing = false
  private history: BrowserTarget[] = []
  private index = -1

  constructor(private readonly bridge: TauriSidebarBrowser, private readonly options: BrowserPageOptions,
    private readonly onDispose: () => void) {}

  /** The ID of the tab mounting this native guest. */
  get tabId(): string | undefined { return this.viewport?.dataset.browserTab }
  /** The native guest handle used by the desktop bridge. */
  get handle(): string { return this.id }
  /** Whether the native guest can accept tool commands. */
  get automationReady(): boolean { return !this.disposed && this.profileChanges === 0 && this.opened && this.bounds !== null }
  /** Whether the visible viewport can accept a user selection. */
  get selectionReady(): boolean { return this.automationReady && this.viewport !== undefined && panelBounds(this.viewport) !== null }
  /** The generation used to reject commands captured before a handoff. */
  get controlEpoch(): number { return this.agentEpoch }
  /** Whether manual control or element selection currently owns the page. */
  get agentPaused(): boolean {
    const control = this.store.getSnapshot().agentControl
    return this.picking !== undefined || (control !== undefined && control.mode !== 'agent')
  }

  /**
   * Reserve the visible browser for a user selection.
   * @returns A release callback, or undefined if ownership is unavailable.
   */
  beginPicking(): (() => void) | undefined {
    if (this.picking || this.disposed) return undefined
    const token = Symbol()
    this.picking = token
    return () => { if (this.picking === token) this.picking = undefined }
  }

  /**
   * Update the workspace that owns browser storage for the tab.
   * @param path - The workspace path, or undefined when no project owns the tab.
   */
  setWorkspace(path: string | undefined): void {
    if (this.workspacePath === path) return
    this.workspacePath = path
    if (this.opened) void this.reopenProfile()
  }

  /** Replace the guest after a project storage change while preserving the tab's URL and history. */
  reopenProfile(): Promise<void> {
    if (!this.opened || this.disposed) return this.pending
    this.profileChanges++
    this.enqueue(async () => {
      try {
        if (!this.opened) return
        await this.bridge(this.id, { type: 'close' })
        this.opened = false
        this.id = randomUUID()
        this.agentEpoch = 0
        this.pendingActions = 0
        this.picking = undefined
        const { agentControl: _control, ...state } = this.store.getSnapshot()
        this.store.set(state)
        const target = this.history[this.index]
        if (this.disposed || target === undefined) return
        this.publish(target, true)
        await this.open(target)
      } finally {
        this.profileChanges--
      }
    })
    return this.pending
  }

  /**
   * Reveal a completed download from this tab.
   * @param index - ID from the native download list.
   * @returns Whether the OS accepted the request.
   */
  async revealDownload(index: number): Promise<boolean> {
    if (!this.automationReady) return false
    await this.bridge(this.id, { type: 'revealDownload', index })
    return true
  }

  /** Expose agent controls after the conversation first attaches to the tab. */
  markAgentAttached(): void {
    const state = this.store.getSnapshot()
    if (state.agentControl === undefined) {
      this.store.set({ ...state, agentControl: { mode: 'agent', actionInFlight: false } })
    }
  }

  /**
   * Change ownership before scheduling additional tool calls. A failed handoff keeps agent actions blocked.
   * @param paused - Whether the user should take control of browser actions.
   */
  async setManualControl(paused: boolean): Promise<void> {
    const state = this.store.getSnapshot()
    const control = state.agentControl
    if (this.disposed || control === undefined || control.mode === 'taking' || control.mode === 'resuming'
      || paused === (control.mode !== 'agent')) return
    const epoch = ++this.agentEpoch
    const handle = this.id
    this.store.set({ ...state, agentControl: { ...control, mode: paused ? 'taking' : 'resuming' } })
    let mode: 'agent' | 'user' | 'blocked' = paused ? 'user' : 'agent'
    try {
      await this.bridge(handle, { type: 'control', epoch, paused })
    } catch (_error) {
      mode = 'blocked'
    }
    const current = this.store.getSnapshot()
    if (this.id === handle && this.controlEpoch === epoch && current.agentControl !== undefined) {
      this.store.set({ ...current, agentControl: { ...current.agentControl, mode } })
    }
  }

  /**
   * Track a submitted browser command until its dispatch result is known.
   * @returns A callback that clears the pending state and records a dispatched action.
   */
  beginAgentAction(): (action?: 'click' | 'type' | 'select') => void {
    const handle = this.id
    let settled = false
    this.pendingActions++
    const update = (lastAction?: 'click' | 'type' | 'select'): void => {
      const state = this.store.getSnapshot()
      if (this.disposed || state.agentControl === undefined) return
      this.store.set({ ...state, agentControl: { ...state.agentControl, actionInFlight: this.pendingActions > 0,
        ...(lastAction === undefined ? {} : { lastAction }) } })
    }
    update()
    return (action) => {
      if (settled) return
      settled = true
      if (this.id !== handle) return
      this.pendingActions--
      update(action)
    }
  }

  getSnapshot = (): BrowserFrameState => this.store.getSnapshot()

  subscribe = (listener: () => void): (() => void) => this.store.subscribe(listener)

  mount(viewportId: string): () => void {
    const viewport = document.getElementById(viewportId)
    if (viewport === null) throw new Error('Sidebar browser viewport is missing')
    this.viewport = viewport
    let scheduled = 0
    const sync = (): void => {
      if (scheduled !== 0 || this.disposed || this.viewport !== viewport) return
      scheduled = requestAnimationFrame(() => {
        scheduled = 0
        this.updateViewport()
      })
    }
    const resize = new ResizeObserver(sync)
    resize.observe(viewport)
    const mutations = new MutationObserver(sync)
    mutations.observe(document.body, { attributeFilter: ['aria-hidden', 'class', 'data-browser-visible', 'hidden', 'inert', 'style'],
      childList: true, subtree: true })
    window.addEventListener('resize', sync)
    window.addEventListener('scroll', sync, true)
    document.addEventListener('visibilitychange', sync)
    const timer = window.setInterval(() => {
      if (viewport.dataset.browserVisible === 'true') sync()
      if (!this.opened || this.bounds === null || this.refreshing) return
      this.refreshing = true
      this.enqueue(async () => {
        try { await this.refreshSnapshot() } finally { this.refreshing = false }
      })
    }, 350)
    sync()
    return () => {
      resize.disconnect()
      mutations.disconnect()
      window.removeEventListener('resize', sync)
      window.removeEventListener('scroll', sync, true)
      document.removeEventListener('visibilitychange', sync)
      window.clearInterval(timer)
      cancelAnimationFrame(scheduled)
      if (this.viewport === viewport) {
        this.viewport = undefined
        this.updateViewport()
      }
    }
  }

  loadUrl(target: BrowserTarget): void {
    if (this.disposed) return
    if (this.history[this.index]?.url === target.url && this.opened) {
      this.reload()
      return
    }
    this.history = [...this.history.slice(0, this.index + 1), target].slice(-100)
    this.index = this.history.length - 1
    this.navigate(target)
  }

  goBack(): void {
    if (this.index > 0) this.moveTo(this.index - 1)
  }

  goForward(): void {
    if (this.index < this.history.length - 1) this.moveTo(this.index + 1)
  }

  reload(): void {
    const target = this.history[this.index]
    if (target === undefined || this.disposed) return
    this.publish(target, true)
    this.enqueue(async () => {
      if (this.opened) {
        await this.bridge(this.id, { type: 'reload' })
        this.waitingForLoadUntil = Date.now() + 15_000
      } else {
        await this.open(target)
      }
    })
  }

  dispose(): Promise<void> {
    if (this.disposed) return this.pending
    this.disposed = true
    this.agentEpoch++
    this.onDispose()
    this.pending = this.pending.then(async () => {
      if (this.opened) await this.bridge(this.id, { type: 'close' })
    })
    return this.pending
  }

  private moveTo(index: number): void {
    const target = this.history[index]
    if (target === undefined || this.disposed) return
    this.index = index
    this.navigate(target)
  }

  private navigate(target: BrowserTarget): void {
    this.publish(target, true)
    this.enqueue(async () => {
      if (!this.opened) await this.open(target)
      else {
        await this.bridge(this.id, { type: 'navigate', url: target.url })
        this.waitingForLoadUntil = Date.now() + 15_000
      }
    })
  }

  private enqueue(action: () => Promise<void>): void {
    this.pending = this.pending.then(async () => {
      if (!this.disposed) await action()
    }).catch(() => { if (!this.disposed) this.fail() })
  }

  private updateViewport(): void {
    const bounds = this.viewport === undefined ? null : panelBounds(this.viewport)
    if (JSON.stringify(bounds) === JSON.stringify(this.bounds)) return
    this.bounds = bounds
    this.enqueue(async () => {
      if (this.opened) await this.bridge(this.id, { type: 'bounds', bounds })
      else if (bounds !== null) {
        const target = this.history[this.index]
        if (target !== undefined) await this.open(target)
      }
    })
  }

  private async open(target: BrowserTarget): Promise<void> {
    if (this.bounds === null || this.opened) return
    await this.bridge(this.id, { type: 'open', url: target.url, bounds: this.bounds,
      ...(this.workspacePath === undefined ? {} : { workspace: this.workspacePath }) })
    this.opened = true
    this.waitingForLoadUntil = Date.now() + 15_000
  }

  private async refreshSnapshot(): Promise<void> {
    const info = await this.bridge(this.id, { type: 'snapshot' })
    if (this.disposed || info === null) return
    const snapshot = this.store.getSnapshot()
    if (info.downloads !== undefined && JSON.stringify(snapshot.downloads) !== JSON.stringify(info.downloads)) {
      this.store.set({ ...snapshot, downloads: info.downloads })
    }
    if (info.blocked || (info.loading && this.waitingForLoadUntil > 0 && Date.now() >= this.waitingForLoadUntil)) {
      this.fail()
      return
    }
    if (info.loading) {
      if (this.waitingForLoadUntil === 0) this.waitingForLoadUntil = Date.now() + 15_000
      return
    }
    if (info.url === null) return
    this.waitingForLoadUntil = 0
    const parsed = parseBrowserAddress(info.url, window.location.origin)
    if (!parsed.ok) return
    const target = { ...parsed.target, title: info.title.trim() || parsed.target.title }
    const current = this.store.getSnapshot()
    if (!current.loading && current.error === undefined
      && current.target?.url === target.url && current.target.title === target.title) return
    if (this.history[this.index]?.url !== target.url && !current.loading) {
      this.history = this.history.slice(0, this.index + 1)
      this.history.push(target)
      if (this.history.length > 100) this.history.shift()
      this.index = this.history.length - 1
    } else {
      this.history[this.index] = target
    }
    this.options.persist(browserAddressCheckpoint(target, ++this.revision))
    this.publish(target, false)
  }

  private fail(): void {
    const current = this.store.getSnapshot()
    if (current.error === undefined) this.store.set({ ...current, loading: false, error: { code: undefined, description: undefined } })
  }

  private publish(target: BrowserTarget, loading: boolean): void {
    this.store.set({ ...this.store.getSnapshot(), target, address: loading ? 'requested' : 'observed', loading,
      canGoBack: this.index > 0, canGoForward: this.index < this.history.length - 1,
      error: undefined, sandboxEnabled: undefined })
  }
}

/**
 * Create a page whose native lifetime follows its sidebar tab.
 * @param options - Browser options for this tab.
 * @param bridge - Desktop command transport for the native guest.
 * @param onDispose - Cleanup called when the retained page closes.
 * @returns The browser frame and its native presentation.
 */
export function createTauriPage(options: BrowserPageOptions, bridge: TauriSidebarBrowser,
  onDispose: () => void): BrowserPage & { readonly frame: TauriPage } {
  const page = new TauriPage(bridge, options, onDispose)
  return { frame: page, presentation: page }
}
