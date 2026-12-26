/**
 * Client-safe surface of the Claude connection. Types only: no field carries
 * an access token or any part of one.
 *
 * @module @deepseek-ai/dsh-llm-anthropic-console/types
 */

/** The sign-in this computer holds; it never claims that Anthropic still accepts it. */
export interface ClaudeConnectionStatus {
  /** Whether a Claude Console sign-in is stored. */
  readonly connected: boolean
  /** Whether Anthropic's `ant` program, which owns the sign-in, was found. */
  readonly installed: boolean
  /** Anthropic's one-line installer for this system; absent once installed, and on Windows, which has none. */
  readonly installCommand?: string
}

/**
 * Why a sign-in did not connect.
 *
 * - `not-installed`: Anthropic's `ant` program was not found.
 * - `not-completed`: the browser step was refused, abandoned, or timed out.
 * - `rejected`: Anthropic refused the new sign-in.
 * - `no-models`: the chosen workspace lists none of the offered models.
 */
export type ClaudeSignInFailure = 'not-installed' | 'not-completed' | 'rejected' | 'no-models'

/** Progress of one sign-in: at most one page to approve, then exactly one outcome. */
export type ClaudeSignInStep =
  | { readonly phase: 'approve'; readonly url: string }
  | { readonly phase: 'connected' }
  | { readonly phase: 'failed'; readonly reason: ClaudeSignInFailure }
