/** Transport rules shared by every model route served with the signed-in Verboo account. */
import { addAbortListener } from 'node:events'
import { CONTEXT_WINDOW_EXCEEDED_CODE, LlmError, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import type { LlmFailure, RetryPolicyConfig } from '@deepseek-ai/dsh-llm'
import type { PiAiAdapterOptions } from '@deepseek-ai/dsh-llm-pi-ai'
import { AccountRequestError } from './http.ts'

const normalRetry = resolveRetryPolicy(undefined, 'verboo-account retryPolicy')
/** The request never reached Verboo, so sending it again is safe. */
export const connectUnavailable = 'VERBOO_CONNECT_UNAVAILABLE'
/** The connection closed before the client could confirm a result. */
export const connectionInterrupted = 'VERBOO_CONNECTION_INTERRUPTED'
const retryableCodes = [...normalRetry.retryableCodes.filter(code => code !== 'TRANSPORT'), connectUnavailable, 'MALFORMED_RESPONSE']
/** Failures after which a resumed request may already have been processed. */
export const resumeReplayCodes: ReadonlySet<string> = new Set([
  ...retryableCodes, 'TRANSPORT', connectionInterrupted, CONTEXT_WINDOW_EXCEEDED_CODE,
])
const preConnectCodes = new Set(['EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'])

/**
 * Parse the Router's minimum wait for another inference attempt.
 * @param headers - headers of the rejected request.
 * @returns the remaining wait in milliseconds, or zero for missing or expired dates.
 */
export function inferenceRetryAfterMs(headers: Headers): number {
  const value = headers.get('retry-after')
  if (value === null) return 0
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isFinite(ms) && ms > 0 ? ms : 0
}

function failedBeforeConnecting(error: unknown): boolean {
  if (error instanceof AggregateError) return error.errors.length > 0 && error.errors.every(failedBeforeConnecting)
  return error instanceof Error && 'code' in error && typeof error.code === 'string' && preConnectCodes.has(error.code)
}

/**
 * Separate a request that never connected from one Verboo may have received.
 * @param error - fetch rejection.
 * @returns the failure to report.
 */
export function classifyAccountFetchFailure(error: unknown): Pick<LlmFailure, 'code' | 'message'> {
  if (error instanceof Error && failedBeforeConnecting(error.cause)) {
    return { code: connectUnavailable, message: 'Could not establish a connection to Verboo.' }
  }
  // Only the Desktop turn owner can authorize a new inference after dispatch.
  return { code: connectionInterrupted, message: 'The connection to Verboo was interrupted.' }
}

/**
 * Read the body of a refusal without consuming it.
 * @param response - failed response, with its original body left readable.
 * @returns the body, or `undefined` when it is missing, interrupted or longer than 8 KiB.
 */
export async function refusalBody(response: Response): Promise<string | undefined> {
  const reader = response.clone().body?.getReader()
  if (!reader) return undefined
  const decoder = new TextDecoder()
  try {
    let length = 0
    let body = ''
    while (true) {
      const part = await reader.read()
      if (part.done) return body + decoder.decode()
      length += part.value.byteLength
      if (length > 8_192) return undefined
      body += decoder.decode(part.value, { stream: true })
    }
  } catch (_error) {
    // An interrupted body names no refusal; the caller classifies the response by its status.
    return undefined
  } finally {
    void reader.cancel().catch(() => { /* The fetch stream can already be closed. */ })
  }
}

/**
 * Retry policy of an account route.
 * @param malformedResponseRetries - additional requests after a malformed tool call.
 * @returns the profile's retry policy.
 */
export function accountRetryPolicy(malformedResponseRetries: number): RetryPolicyConfig {
  return {
    mode: 'normal',
    maxRetries: normalRetry.maxRetries,
    retryableCodes,
    maxRetriesByCode: { MALFORMED_RESPONSE: malformedResponseRetries },
  }
}

/** The transport reads no ambient credential: the account supplies each request's bearer. */
export const accountManagedAuth: PiAiAdapterOptions['auth'] = {
  credentials: {
    list: () => Promise.resolve([]),
    read: () => Promise.resolve(undefined),
    modify: () => Promise.reject(new LlmError(
      'A sessão é gerenciada pelo Verboo Code.',
      'ACCOUNT_SIGN_IN_REQUIRED',
    )),
    delete: () => Promise.resolve(undefined),
  },
  authContext: {
    env: () => Promise.resolve(undefined),
    fileExists: () => Promise.resolve(false),
  },
}

/**
 * Wait for shared work without passing one consumer's cancellation to the others.
 * @param work - operation that continues when this consumer leaves.
 * @param signal - this consumer's cancellation.
 * @returns the work's value, or a rejection with the abort reason.
 */
export async function waitUnlessAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return work
  const aborted = Promise.withResolvers<never>()
  const listener = addAbortListener(signal, () => { aborted.reject(signal.reason) })
  try {
    return await Promise.race([work, aborted.promise])
  } finally {
    listener[Symbol.dispose]()
  }
}

/** The thinking levels the pi-ai adapter can name on the wire, in escalation order. */
const DISPATCH_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

/** One level the pi-ai adapter can spell. */
type DispatchLevel = typeof DISPATCH_LEVELS[number]

/**
 * Translate the levels the router accepts into the map pi-ai dispatches through.
 *
 * The router names its levels in its own vocabulary and sends the level itself
 * as the wire value. The adapter reads a level absent from the map as
 * unsupported, so only the offered levels appear; pinning the rest to `null`
 * would instead mean "offered, sends nothing", which the adapter refuses for
 * every level but `off` and which fails the whole listing. `off` is the one
 * level that legitimately sends nothing, so it alone carries `null`.
 *
 * A listing offering nothing beyond `off` leaves the field absent: the adapter
 * refuses a declaration with no thinking level, and absence keeps whatever the
 * installed catalog says instead of naming a capability the route lacks.
 * @param reasoning - the listing's reasoning field, a bare flag or the level object.
 * @returns the offered levels keyed by name, or `undefined` when the router named none.
 */
export function reasoningEffortsOf(
  reasoning: boolean | Record<string, unknown> | undefined,
): Partial<Record<DispatchLevel, string | null>> | undefined {
  if (typeof reasoning !== 'object') return undefined
  const named = [reasoning['effort_levels'], reasoning['effortLevels']].find(Array.isArray)
  if (named === undefined) return undefined
  const offered = named
    // Anything that is not a string names no level this adapter can spell.
    .filter((level): level is string => typeof level === 'string')
    .map(level => level.trim().toLowerCase())
    // The Router names the disabled effort "none"; pi-ai calls it "off".
    .map(level => level === 'none' ? 'off' : level)
    .filter((level): level is DispatchLevel => DISPATCH_LEVELS.some(known => known === level))
  if (!offered.some(level => level !== 'off')) return undefined
  return Object.fromEntries(
    offered.map(level => [level, level === 'off' ? null : level]),
  )
}

/**
 * Classify a failure to resolve or renew the account grant.
 *
 * A grant the backend rejected definitively is a revoked sign-in, so the route
 * asks for a new login. Transport failures are temporary: the account store
 * keeps the stored sign-in and the route reports a renewable session failure
 * instead of the raw account code. Cancellation keeps its own code so the loop
 * records an interruption rather than an error.
 * @param error - failure raised while resolving the account token.
 * @returns the route failure to throw.
 */
export function tokenResolutionFailure(error: unknown): LlmError {
  if (error instanceof AccountRequestError && error.code === 'request_cancelled') {
    return new LlmError('Account token refresh was cancelled', 'ABORTED', { cause: error })
  }
  if (error instanceof AccountRequestError && error.code === 'authentication_invalid') {
    return new LlmError(
      'Your Verboo sign-in expired. Sign in again.',
      'ACCOUNT_SIGN_IN_REQUIRED',
      { cause: error, retainUnsentInput: true },
    )
  }
  return new LlmError(
    'Could not refresh the account session. Your sign-in was kept; try the request again.',
    'ACCOUNT_REFRESH_FAILED',
    { cause: error, retainUnsentInput: true },
  )
}
