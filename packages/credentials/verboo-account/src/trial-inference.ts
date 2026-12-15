/** Inference refusals and blocked trial routes shared by the account and product plugins. */
import type { AccountSessionId } from '@deepseek-ai/dsh-deepseek-account/types'
import type { LlmFailure } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'

const trialFailureBody = z.object({ error: z.object({ code: z.string() }) })

/** Stable app failure codes and safe diagnostics for trial inference. */
export const trialFailures = {
  balance: { code: 'VERBOO_TRIAL_BALANCE', message: 'The free trial balance cannot cover this request. View plans to continue.' },
  exhausted: { code: 'VERBOO_TRIAL_EXHAUSTED', message: 'Your free trial has ended. View plans to continue with Verboo Code.' },
  pending: { code: 'VERBOO_TRIAL_ACCOUNTING_PENDING', message: 'We couldn’t send your message. Try again in a moment.' },
  resumeUnconfirmed: { code: 'VERBOO_TRIAL_RESUME_UNCONFIRMED', message: 'We couldn’t confirm the response after resuming.' },
} as const

/** A refusal that pauses new inference on an authenticated trial route. */
export type TrialInferenceBlock = {
  readonly slug: string
  readonly reason: 'balance' | 'exhausted'
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Read this login's blocked trial routes and release routes whose paid access was confirmed.
     * @param login - current platform login.
     * @param paidSlugs - routes with verified paid access from the product API.
     * @mode bail
     */
    'verboo-account/trial-blocks'(login: AccountSessionId, paidSlugs?: readonly string[]): TrialInferenceBlock[] | undefined
  }
}

/**
 * Recognize the Router's fixed status and error code pairs.
 * @param response - failed Router response, with its original body left readable.
 * @returns a normalized failure when both status and code match.
 */
export async function classifyTrialFailure(response: Response): Promise<Pick<LlmFailure, 'code' | 'message' | 'providerRetryAfterMs'> | undefined> {
  if (![402, 422, 503].includes(response.status)) return undefined
  const reader = response.clone().body?.getReader()
  if (!reader) return undefined
  const decoder = new TextDecoder()
  try {
    let length = 0
    let body = ''
    while (true) {
      const part = await reader.read()
      if (part.done) break
      length += part.value.byteLength
      if (length > 8_192) return undefined
      body += decoder.decode(part.value, { stream: true })
    }
    const code = trialFailureBody.safeParse(JSON.parse(body + decoder.decode())).data?.error.code
    if (response.status === 402 && code === 'free_tokens_exhausted') return trialFailures.exhausted
    if (response.status === 422 && code === 'free_tokens_request_too_large') return trialFailures.balance
    if (response.status === 503 && code === 'free_tokens_accounting_pending') {
      const retryAfter = response.headers.get('retry-after')
      if (retryAfter === null) return trialFailures.pending
      const delayMs = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now()
      return Number.isFinite(delayMs) && delayMs > 0
        ? { ...trialFailures.pending, providerRetryAfterMs: delayMs }
        : trialFailures.pending
    }
  } catch (_error) {
    // The normal adapter classifies responses outside the Verboo error format.
  } finally {
    void reader.cancel().catch(() => { /* The fetch stream can already be closed. */ })
  }
}
