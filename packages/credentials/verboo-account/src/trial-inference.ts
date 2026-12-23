/** Inference refusals and blocked trial routes shared by the account and product plugins. */
import type { AccountSessionId } from '@deepseek-ai/dsh-deepseek-account/types'
import type { LlmFailure } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'

const trialFailureBody = z.object({ error: z.object({ code: z.string() }) })

/** Stable app failure codes and safe diagnostics for trial inference. */
export const trialFailures = {
  balance: {
    code: 'VERBOO_TRIAL_BALANCE',
    message: 'This request is too large for the remaining trial balance or the model context. Shorten the conversation or start a new one.',
  },
  exhausted: { code: 'VERBOO_TRIAL_EXHAUSTED', message: 'Your free trial has ended. View plans to continue with Verboo Code.' },
  pending: { code: 'VERBOO_TRIAL_ACCOUNTING_PENDING', message: 'We couldn’t send your message. Try again in a moment.' },
  planAlternative: {
    code: 'VERBOO_TRIAL_PLAN_ALTERNATIVE',
    message: 'The trial is temporarily blocked. Choose the same model under your active plan in the model picker, then try again.',
  },
  resumeUnconfirmed: { code: 'VERBOO_TRIAL_RESUME_UNCONFIRMED', message: 'We couldn’t confirm the response after resuming.' },
  imageUnavailable: {
    code: 'VERBOO_TRIAL_IMAGE_NOT_AVAILABLE',
    message: 'This model cannot use images in your trial. Choose another model or start a text-only conversation.',
  },
  imageLimitsExceeded: {
    code: 'VERBOO_TRIAL_IMAGE_LIMITS_EXCEEDED',
    message: 'Reduce the number or size of the images, or start a new conversation. The trial allows up to two images per request, each up to 2048 pixels per side and 2 MiB.',
  },
  imageCountBeforeSend: {
    code: 'VERBOO_TRIAL_IMAGE_COUNT_BEFORE_SEND',
    message: 'This message has too many images for the trial model. Remove an image or send the images in separate messages.',
  },
  planUnavailable: {
    code: 'VERBOO_TRIAL_PLAN_UNAVAILABLE',
    message: 'This model or conversation content is unavailable in your trial. Check the available models or start a text-only conversation.',
  },
  authorizationConflict: {
    code: 'VERBOO_TRIAL_AUTHORIZATION_CONFLICT',
    message: 'Your current trial access could not authorize this message. Check the available models before sending again.',
  },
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
 * @param trialConflictGuidance - opt in to recognizing structured trial HTTP 409 refusals.
 * @returns a normalized failure when both status and code match.
 */
export async function classifyTrialFailure(
  response: Response,
  trialConflictGuidance = false,
): Promise<Pick<LlmFailure, 'code' | 'message' | 'providerRetryAfterMs' | 'contextReduction'> | undefined> {
  if (response.status === 409 ? !trialConflictGuidance : ![402, 422, 503].includes(response.status)) return undefined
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
    if (response.status === 409) {
      if (code === 'free_tokens_trial_image_not_available') return trialFailures.imageUnavailable
      if (code === 'free_tokens_plan_unavailable') return trialFailures.planUnavailable
      if (code === 'free_tokens_conflict') return trialFailures.authorizationConflict
    }
    if (response.status === 422) {
      if (code === 'free_tokens_request_too_large') return { ...trialFailures.balance, contextReduction: true }
      if (code === 'free_tokens_trial_image_limits_exceeded') return trialFailures.imageLimitsExceeded
    }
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
