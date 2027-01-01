/**
 * Product-wide external link service. Every exit for an authored or
 * Host-supplied destination — Markdown anchors, tool rows, settings links,
 * plugin-market facts, context menus — calls `ctx.externalLinks.open()` so one
 * policy decides allowlisted schemes, the Sidebar Browser, the Desktop native
 * opener, and the refusal notice.
 */
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { ExternalLinkDestination, ExternalLinkOptions } from './links.ts'
import { ExternalLinks } from './links.ts'
import type { ExternalLinkNoticeInjected, ExternalLinkNoticeState } from './notice.tsx'
import { ExternalLinkNotice } from './notice.tsx'
import { NS, de, en, es, fr, ja, pt, ru, zh, type ExternalLinksKey } from './locales.ts'

export type {
  ExternalLinkDestination,
  ExternalLinkFailure,
  ExternalLinkOptions,
  ExternalLinkWindow,
} from './links.ts'
export type { ExternalLinkNoticeInjected, ExternalLinkNoticeState } from './notice.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Refusal copy for a destination the product could not open. */
    externalLinks: ExternalLinksKey
  }
}

/** Ordinary-click destination for a browsable scheme. */
export type ExternalLinkPreference = 'sidebar' | 'new-tab'

/** The external link service consumers inject. */
export interface ExternalLinksService {
  /**
   * Open one destination.
   * @param url - authored or Host-supplied destination.
   * @param options - cancellation for a gesture that ends before the open.
   * @returns the destination that accepted the URL, or `'blocked'` for a refusal.
   */
  open(url: string, options?: ExternalLinkOptions): Promise<ExternalLinkDestination>
  /**
   * Reserve a popup for a destination that only arrives after an async Host step.
   * A denied reservation surfaces as `'blocked'` from the following `open()`.
   * @returns nothing.
   */
  begin(): void
  /** Close an unused reservation without closing a handed-off popup. */
  end(): void
  /**
   * Set the destination ordinary clicks prefer.
   * @param preference - Sidebar Browser or a separate browser window.
   */
  setPreference(preference: ExternalLinkPreference): void
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Product-wide external destination policy and its refusal notice. */
    externalLinks: ExternalLinksService
  }
}

interface NativeCardSetup {
  operation: string
  url: string
  clientSecret: string
  publishableKey: string
  locale: string
  theme: 'light' | 'dark'
  labels: { title: string; description: string; close: string; loading: string; failed: string }
}

/** Native state of computer control. */
export interface ComputerUseState {
  /** Whether this system can control the computer at all. */
  readonly supported: boolean
  readonly on: boolean
  /** Combination that opens the floating bar while control is on. */
  readonly shortcut: string
  /** Empty where a program cannot take a combination for itself. */
  readonly shortcuts: readonly string[]
  /** What stops the agent: the Esc key, or the sign of the desktop for a shared screen. */
  readonly stop: 'escape' | 'desktop'
  /** Another program already owns the combination. */
  readonly shortcutTaken: boolean
  /** Permissions of macOS, or the shared screen of a Wayland desktop, which grants both at once. */
  readonly captureAllowed: boolean
  readonly inputAllowed: boolean
  /** Whether short texts appear beside the pointer; otherwise the bar shows them. */
  readonly balloons: boolean
}

/** What the floating bar shows of the conversation it belongs to. */
export interface ComputerBarView {
  readonly language: string
  readonly dark: boolean
  readonly labels: Readonly<Record<'placeholder' | 'send' | 'stop' | 'hide' | 'hideKey', string>>
  /** While the agent waits for the user, nothing works. */
  readonly status: 'idle' | 'working' | 'waiting'
  /** Short plain text over the field; empty when there is nothing to say. */
  readonly text: string
  /** Message that was not sent, which returns to an empty field. */
  readonly unsent?: string
}

/** What the native side reports: use of the computer and input in the bar. */
export type ComputerUseEvent =
  | { readonly type: 'opened' }
  /** The agent uses the computer; `text` is what it says about the step, or empty. */
  | { readonly type: 'active'; readonly sessionId: string; readonly text: string }
  /** The agent waits until the user did the step in `text`. */
  | { readonly type: 'asked'; readonly sessionId: string; readonly text: string }
  /** The user answered a permission question of the system. */
  | { readonly type: 'access' }
  | { readonly type: 'stop' }
  | { readonly type: 'submit'; readonly text: string }

/** Native switch, permissions and floating bar. */
export interface NativeComputerUse {
  read(): Promise<ComputerUseState>
  set(on: boolean): Promise<ComputerUseState>
  setShortcut(shortcut: string): Promise<ComputerUseState>
  /** Ask macOS for a permission, or open its settings page. */
  requestPermission(permission: 'input' | 'capture'): Promise<void>
  /** The turn that used the computer ended, so Esc belongs to the applications again. */
  finished(): Promise<void>
  /** The conversation received a message of the user, which ends a wait for them. */
  answered(): Promise<void>
  /**
   * Show a short text beside the pointer, where the system has balloons.
   * @param text - plain text; empty hides the balloon.
   * @param ended - the turn is over, so the text leaves after the time to read it.
   */
  say(text: string, ended: boolean): Promise<void>
  toggleBar(): Promise<void>
  present(view: ComputerBarView): Promise<void>
  /** @param listener - receives native events. @returns listener disposer. */
  subscribe(listener: (event: ComputerUseEvent) => void): () => void
}

declare global {
  /** Desktop bridge installed by the Tauri initialization script. */
  var __VERBOO_DESKTOP__: {
    readonly framework: 'tauri'
    readonly protocolVersion: number
    /** Placement of the native controls relative to the application toolbar. */
    readonly titlebar?: 'overlay' | 'native'
    /** Host-reported runtime identity shown in the account sheet. */
    deviceInfo?(): Promise<string>
    /** Main window zoom in percent, independent of system display scaling. */
    zoom?: { read(): Promise<number>; set(percent: number): Promise<void> }
    /** Consume a bounded startup diagnostic for the current desktop version. */
    takeStartupDiagnostic?(): Promise<unknown>
    /** Ask the desktop notification backend for permission after explicit opt-in. */
    notificationPermission?(): Promise<boolean>
    /** Send a generic completion notification when the window is out of focus. */
    notifyTaskComplete?(title: string, body: string): Promise<boolean>
    /** Control of other applications, which the native side enforces; absent on older shells. */
    computerUse?: NativeComputerUse
    /** Quit the native application after the user holds the shortcut. */
    quit?(this: void): Promise<void>
    /** Present a separate, unprivileged payment WebView until the user closes the modal. */
    openCardSetup?(this: void, setup: NativeCardSetup): Promise<boolean>
    /** Dismiss the native payment modal associated with an invalidated operation. */
    closeCardSetup?(operation: string): Promise<void>
    /**
     * Open a destination in the system browser.
     * @param url - absolute URL the bridge allowlist accepts.
     * @returns a promise that settles after the native opener accepts it.
     */
    openExternal(url: string): Promise<void>
  } | undefined
}

/** The Browser page's open parameters, named here because this package owns no tab type. */
interface BrowserTabOpener {
  /** @param kind - the Browser page kind registered by `ui-sidebar-browser`. @param options - initial address. */
  openTab(kind: 'browser', options: { readonly params: { readonly url: string } }): void
}

/** Registry, copy, and the overlay seat used by the refusal notice. */
export const inject = ['slots', 'locale']

/**
 * Provide the service and register its refusal notice.
 * @param ctx - client plugin context carrying slots and locale.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'external-links: dictionaries')
  const notice = createSnapshotStore<ExternalLinkNoticeState | null>(null)
  let seq = 0
  let preference: ExternalLinkPreference = 'sidebar'
  // The Desktop bridge is read once per activation: it is installed by the
  // native initialization script before the client bundle runs, and a page
  // that reloads gets a fresh activation.
  const bridge = globalThis.__VERBOO_DESKTOP__
  const links = new ExternalLinks({
    native: bridge === undefined ? undefined : { openExternal: url => bridge.openExternal(url) },
    openWindow: url => window.open(url, '_blank'),
    sidebar: () => ctx.get('sidebarRightTabs')?.get('browser') !== undefined,
    openSidebar: (url) => { (ctx.get('sidebarRight') as BrowserTabOpener | undefined)?.openTab('browser', { params: { url } }) },
    preference: () => preference,
    report: (failure) => { seq += 1; notice.set({ failure, seq }) },
  })
  const dismiss = (): void => { notice.set(null) }
  ctx.provide('externalLinks', {
    open: (url, options) => links.open(url, options),
    begin: () => { links.begin() },
    end: () => { links.end() },
    setPreference: (value) => { preference = value },
  })
  ctx.effect(() => () => { links.end(); dismiss() }, 'external-links: browser reservations')
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'external-links.notice', locale: NS,
    inject: (): ExternalLinkNoticeInjected => ({ hooks: { notice }, dismiss }),
  }, ExternalLinkNotice))
}
