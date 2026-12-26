/**
 * Client-safe surface of the Claude connection. Types only: no field carries
 * the API key or any part of it.
 *
 * @module @deepseek-ai/dsh-llm-anthropic-api-key/types
 */

/** Whether a usable API key is stored; it never claims that Anthropic still accepts the key. */
export interface ClaudeConnectionStatus {
  readonly connected: boolean
}

/**
 * Why a key was not stored.
 *
 * - `malformed`: the text is blank or contains characters no HTTP header can carry.
 * - `subscription-token`: a Claude subscription token, which Anthropic does not allow other applications to use.
 * - `rejected`: Anthropic refused the key.
 * - `unverified`: Anthropic could not be reached or did not answer with a model list.
 * - `no-models`: the key works but its workspace lists none of the offered models.
 * - `store-unavailable`: the operating-system credential store could not keep the key.
 */
export type ClaudeConnectFailure =
  | 'malformed'
  | 'subscription-token'
  | 'rejected'
  | 'unverified'
  | 'no-models'
  | 'store-unavailable'

/** Outcome of one connection attempt; a failed attempt leaves a previously stored key untouched. */
export type ClaudeConnectResult =
  | { readonly connected: true }
  | { readonly connected: false; readonly reason: ClaudeConnectFailure }
