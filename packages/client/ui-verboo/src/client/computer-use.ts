/** Connects the native computer control and its floating bar to the conversations of this window. */
import type { ComputerBarView, ComputerUseEvent, ComputerUseState, NativeComputerUse } from '@deepseek-ai/dsh-client-external-links/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'

/** What the bar needs to know about one conversation. */
export interface ComputerConversation {
  readonly running: boolean
  /** Last answer as plain text, or why the conversation waits. */
  readonly text: string
  readonly question: { readonly key: string; readonly title: string; answer(allowed: boolean): void } | undefined
}

/** Conversation services used by the bar; the composition supplies them. */
export interface ComputerUseHost {
  /** @returns the conversation the user looks at, or null. */
  focused(): SessionId | null
  /** @param id - conversation. @returns its current state, or undefined when it is not open. */
  read(id: SessionId): ComputerConversation | undefined
  /** @param id - conversation whose answers call {@link ComputerUse.sync}, in place of the previous one. */
  watch(id: SessionId | null): void
  /** @param id - target, or null to start one. @param text - what the user wrote. @returns who received it, or why nobody did. */
  send(id: SessionId | null, text: string): Promise<{ readonly sent: SessionId } | { readonly refused: string }>
  /** @param id - conversation whose turn stops. */
  stop(id: SessionId): Promise<void>
  /** @returns language, theme and texts of the bar. */
  appearance(): Pick<ComputerBarView, 'language' | 'dark' | 'labels'>
}

/** Native state and whether the last native request failed. */
export interface ComputerUseSnapshot {
  /** Null until it was read, and where the system has no computer control. */
  readonly native: ComputerUseState | null
  readonly failed: boolean
}

/** Longest answer shown in the bar; the conversation holds the rest. */
const shownText = 1200

/** Window-wide owner of the switch and of the conversation behind the bar. */
export class ComputerUse {
  readonly state = createSnapshotStore<ComputerUseSnapshot>({ native: null, failed: false })
  /** Conversation that received the last message of the bar; null while the bar follows the focused one. */
  private bound: SessionId | null = null
  /** Conversation that used the computer in its current turn. */
  private using: SessionId | null = null
  private refusal: { readonly text: string; readonly reason: string } | undefined
  private opened = false
  private presented = ''
  private readonly unsubscribe: () => void

  constructor(private readonly native: NativeComputerUse, private readonly host: ComputerUseHost) {
    this.unsubscribe = native.subscribe((event) => { this.receive(event) })
    this.refresh()
  }

  /** Stop listening to the native side. */
  dispose(): void { this.unsubscribe() }

  /** Read the native state again, for example after a permission was granted outside the application. */
  readonly refresh = (): void => { this.update(this.native.read()) }

  /** @param on - whether conversations may control applications. */
  readonly set = (on: boolean): void => { this.update(this.native.set(on)) }

  /** @param shortcut - one of the offered combinations. */
  readonly setShortcut = (shortcut: string): void => { this.update(this.native.setShortcut(shortcut)) }

  /** @param permission - decision that macOS keeps for the user. */
  readonly requestPermission = (permission: 'input' | 'capture'): void => {
    this.update(this.native.requestPermission(permission).then(() => this.native.read()))
  }

  /** Open or close the floating bar. */
  readonly toggleBar = (): void => { this.request(this.native.toggleBar()) }

  /** Bring the bar up to date after a conversation, the language or the theme changed. */
  readonly sync = (): void => {
    if (this.using !== null && this.host.read(this.using)?.running !== true) {
      this.using = null
      this.request(this.native.finished())
    }
    if (!this.opened) return
    const id = this.target()
    this.host.watch(id)
    const conversation = id === null ? undefined : this.host.read(id)
    const question = conversation?.question
    const working = conversation?.running === true
    // The bar opens empty: an answer from before belongs to the conversation.
    const text = this.refusal?.reason ?? (working || id === this.bound ? conversation?.text ?? '' : '')
    const view: ComputerBarView = {
      ...this.host.appearance(),
      status: working ? 'working' : 'idle',
      text: text.length > shownText ? `…${text.slice(-shownText)}` : text,
      ...(this.refusal === undefined ? {} : { unsent: this.refusal.text }),
      ...(question === undefined ? {} : { question: { key: question.key, title: question.title } }),
    }
    const serialized = JSON.stringify(view)
    if (serialized === this.presented) return
    this.presented = serialized
    this.request(this.native.present(view))
  }

  /** A conversation that works keeps the bar until it ends, wherever the user looks. */
  private target(): SessionId | null {
    if (this.using !== null) return this.using
    if (this.bound !== null && this.host.read(this.bound) !== undefined) return this.bound
    return this.host.focused()
  }

  private receive(event: ComputerUseEvent): void {
    switch (event.type) {
      case 'opened':
        this.opened = true
        this.presented = ''
        // A finished request does not hold the bar: it opens on what the user looks at now.
        if (this.bound !== null && this.host.read(this.bound)?.running !== true) this.bound = null
        this.refusal = undefined
        break
      case 'active':
        this.using = event.sessionId as SessionId
        break
      case 'stop': {
        const id = this.target()
        if (id !== null && this.host.read(id)?.running === true) this.request(this.host.stop(id))
        return
      }
      case 'answer': {
        const id = this.target()
        const question = id === null ? undefined : this.host.read(id)?.question
        if (question?.key === event.key) question.answer(event.allowed)
        return
      }
      case 'submit':
        void this.submit(event.text)
        return
    }
    this.sync()
  }

  private async submit(text: string): Promise<void> {
    const outcome = await this.host.send(this.target(), text)
    if ('sent' in outcome) this.bound = outcome.sent
    this.refusal = 'refused' in outcome ? { text, reason: outcome.refused } : undefined
    this.sync()
  }

  private update(reading: Promise<ComputerUseState>): void {
    void reading.then(
      (state) => { this.state.set({ native: state.supported ? state : null, failed: false }) },
      () => { this.fail() },
    )
  }

  private request(sending: Promise<void>): void { void sending.catch(() => { this.fail() }) }

  private fail(): void { this.state.set({ ...this.state.getSnapshot(), failed: true }) }
}
