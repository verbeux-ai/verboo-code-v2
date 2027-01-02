/** Client-safe request that only the user can fulfil. @module @deepseek-ai/dsh-browser-use-verboo-server/types */
import type { Agent } from '@deepseek-ai/dsh-agent/types'
import type { Scoped } from '@deepseek-ai/dsh-scope'

/** Kind of step that a page needs from the user. */
export type PageStep = 'sign-in' | 'captcha' | 'verification-code' | 'payment' | 'choice' | 'other'

/** What a conversation on a server needs from the user. The assistant wrote every text of it. */
export type ServerRequest = {
  /** A sign-in or an API key for the vault of the server. */
  readonly kind: 'login' | 'key'
  /** Name of the service. */
  readonly name: string
  /** Address where it is used, or an empty text. */
  readonly site: string
  /** Why the task needs it. */
  readonly reason: string
  /** Variable of a program that must have the key itself, or an empty text. */
  readonly variable: string
} | {
  /** A step in the page that the browser of the server shows. */
  readonly kind: 'page'
  readonly step: PageStep
  /** What the user has to do. */
  readonly message: string
}

/** What the user did. A secret never travels in this answer: it goes to the vault of the server on its own. */
export type ServerRequestOutcome = 'done' | 'declined'

/** Request as it travels to the windows of the user. */
export interface ServerRequestEvent {
  /** What the user is asked for. */
  request: ServerRequest
  /** Conversation that waits, projected to the corresponding Client Context in transit. */
  agent?: Agent
  /** Ends the request when the user answered elsewhere or the assistant no longer waits. */
  signal?: AbortSignal
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Show a request of a conversation on a server to the user. Return what
     * the user did, or call `next()` to leave the request to another listener.
     * Scope-filtered dispatch (`@deepseek-ai/dsh-scope`).
     * @param event - request, the conversation that waits, and its lifetime.
     * @mode waterfall
     */
    'verboo-server/request'(
      this: Scoped<Agent>,
      event: ServerRequestEvent,
      next: () => Promise<ServerRequestOutcome | null>,
    ): Promise<ServerRequestOutcome | null>
  }
}
