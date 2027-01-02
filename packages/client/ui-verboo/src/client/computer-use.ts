/** Connects the native computer control and its floating bar to the conversations of this window. */
import type { ComputerBarView, ComputerUseEvent, ComputerUseState, NativeComputerUse } from '@deepseek-ai/dsh-client-external-links/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'

/** What the bar needs to know about one conversation. */
export interface ComputerConversation {
  readonly running: boolean
  /** A question of the conversation waits for the user there. */
  readonly waits: boolean
  /** Number of its current or last turn, once that turn is loaded. */
  readonly turn?: number
  /** Last answer in Markdown, or why the conversation waits. */
  readonly text: string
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

/** Most characters of an answer over the applications; the conversation holds the rest. */
const shownText = 140

/**
 * Shorten an answer to what a person reads at a glance over their applications.
 * @param markdown - answer of the conversation.
 * @returns whole sentences as plain text, or the question at the end of a long answer.
 */
export function brief(markdown: string): string {
  const text = markdown
    .replace(/```[\s\S]*?(?:```|$)/gu, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gmu, '')
    .replace(/\*\*|__|~~|`/gu, '')
    .replace(/(?<![\w*])[*_]([^*_\n]+)[*_](?![\w*])/gu, '$1')
    .replace(/\s+/gu, ' ').trim()
  if (text.length <= shownText) return text
  const question = /[^.!?。！？]*[?？]$/u.exec(text)?.[0].trim()
  if (question !== undefined && question.length <= shownText) return question
  // A character outside the basic plane takes two units, which stay together.
  const start = text.slice(0, shownText - 1).replace(/[\uD800-\uDBFF]$/u, '')
  const sentences = /^.*(?:[.!?](?=\s)|[。！？])/u.exec(start)?.[0]
  return sentences ?? `${start.slice(0, start.lastIndexOf(' ') + 1 || undefined).trimEnd()}…`
}

/** Window-wide owner of the switch and of the conversation behind the bar. */
export class ComputerUse {
  /** What the composer control shows. */
  readonly state = createSnapshotStore<ComputerUseSnapshot>({ native: null, failed: false })
  /** Conversation that received the last message of the bar; null while the bar follows the focused one. */
  private bound: SessionId | null = null
  /** Conversation that used the computer in its current turn. */
  private using: SessionId | null = null
  /** What its agent waits for the user to do, or empty. */
  private asked = ''
  /** A question of that conversation waits for the user. */
  private waits = false
  private stopped = false
  /** Conversation whose last turn ended in a question, which the user answers in the bar. */
  private told: SessionId | null = null
  /** Turn whose answer the user already read: they wrote the next message, and its turn did not begin yet. */
  private answered: { readonly id: SessionId; readonly turn: number | undefined } | null = null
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

  /**
   * Turn computer control on or off.
   * @param on - whether conversations may control the computer.
   */
  readonly set = (on: boolean): void => { this.update(this.native.set(on)) }

  /**
   * Choose the combination that opens the bar.
   * @param shortcut - one of the offered combinations.
   */
  readonly setShortcut = (shortcut: string): void => { this.update(this.native.setShortcut(shortcut)) }

  /**
   * Ask the system for a permission and read the state again.
   * @param permission - decision that the system keeps for the user.
   */
  readonly requestPermission = (permission: 'input' | 'capture'): void => {
    this.update(this.native.requestPermission(permission).then(() => this.native.read()))
  }

  /** Open or close the floating bar. */
  readonly toggleBar = (): void => { this.request(this.native.toggleBar()) }

  /** Bring the bar up to date after a conversation, the language or the theme changed. */
  readonly sync = (): void => {
    this.follow()
    if (!this.opened) return
    const id = this.target()
    this.host.watch(id)
    const conversation = id === null ? undefined : this.host.read(id)
    if (this.answered !== null && (this.answered.id !== id || this.answered.turn !== conversation?.turn)) this.answered = null
    const working = conversation?.running === true
    const waits = working && (conversation.waits || id === this.using && this.asked !== '')
    const view: ComputerBarView = {
      ...this.host.appearance(),
      status: waits ? 'waiting' : working ? 'working' : 'idle',
      text: brief(this.refusal?.reason ?? this.words(id, conversation)),
      ...(this.refusal === undefined ? {} : { unsent: this.refusal.text }),
    }
    const serialized = JSON.stringify(view)
    if (serialized === this.presented) return
    this.presented = serialized
    this.request(this.native.present(view))
  }

  /** Ask the user beside the pointer when the turn that uses the computer waits for them or ended in a question. */
  private follow(): void {
    const { using } = this
    if (using === null) {
      if (this.told !== null && this.host.read(this.told)?.running === true) this.told = null
      return
    }
    const conversation = this.host.read(using)
    if (conversation?.running !== true) {
      const text = this.stopped ? '' : brief(conversation?.text ?? '')
      const asks = /[?？]$/u.test(text)
      // The question comes first: it keeps the pointer of the agent, beside which it appears.
      if (this.balloons) this.request(this.native.say(asks ? text : '', true))
      if (asks) this.told = using
      this.request(this.native.finished())
      this.using = null
      this.asked = ''
      this.waits = this.stopped = false
    } else if (conversation.waits !== this.waits) {
      this.waits = conversation.waits
      if (this.balloons) this.request(this.native.say(this.waits ? conversation.text : '', false))
    }
  }

  private get balloons(): boolean { return this.state.getSnapshot().native?.balloons === true }

  /** What the bar says about a conversation. Nothing repeats a balloon, and work in progress needs no words. */
  private words(id: SessionId | null, conversation: ComputerConversation | undefined): string {
    if (conversation === undefined || this.answered !== null) return ''
    if (id === this.using) return this.balloons ? '' : conversation.waits ? conversation.text : this.asked
    // The bar opens empty: an answer from before belongs to the conversation, unless it asks something.
    return conversation.running || id === this.bound || id === this.told ? conversation.text : ''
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
      case 'access':
        this.refresh()
        return
      case 'active':
      case 'asked':
        this.using = event.sessionId as SessionId
        this.asked = event.type === 'asked' ? event.text : ''
        break
      case 'stop': {
        const id = this.target()
        if (id === null || this.host.read(id)?.running !== true) return
        this.stopped = id === this.using
        this.request(this.host.stop(id))
        return
      }
      case 'submit':
        void this.submit(event.text)
        return
    }
    this.sync()
  }

  private async submit(text: string): Promise<void> {
    const id = this.target()
    // The message that starts a turn is no answer to a later wait in it.
    const conversation = id === null ? undefined : this.host.read(id)
    const answers = conversation?.running === true
    this.refusal = undefined
    this.answered = id === null || conversation === undefined || answers ? null : { id, turn: conversation.turn }
    this.sync()
    const outcome = await this.host.send(id, text)
    if ('sent' in outcome) {
      this.bound = outcome.sent
      if (answers) this.request(this.native.answered())
    } else {
      this.answered = null
      this.refusal = { text, reason: outcome.refused }
    }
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
