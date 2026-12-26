/** Verboo Code accounts and the account-authorized inference gateway. */
import type { Context } from '@deepseek-ai/cordis'
import { VerbooAccount } from './account.ts'
import * as Models from './models.ts'
import type { Config } from './config.ts'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { AccountSessionId, SignInAttemptId } from '@deepseek-ai/dsh-deepseek-account/types'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Get the anonymous diagnostic ID of an eligible live Desktop turn.
     * @param sessionId - local identity used only to look up the live turn.
     * @returns the turn ID if diagnostic collection is active.
     * @mode bail
     */
    'verboo-account/trial-turn-id'(sessionId: NonNullable<GenerateOptions['sessionId']>): string | undefined

    /**
     * A conversation request entered the automatic trial accounting retry.
     * @param sessionId - local session identity used by live telemetry observers.
     * @mode emit
     */
    'verboo-account/trial-retry-started'(sessionId: NonNullable<GenerateOptions['sessionId']>): void
    /**
     * A provider confirmed a live conversation's integration action.
     * @param sessionId - local session identity for live consent lookup.
     * @param callId - local tool invocation identity for deduplication.
     * @param toolkit - canonical provider catalog slug.
     * @mode emit
     */
    'verboo-account/integration-used'(sessionId: NonNullable<GenerateOptions['sessionId']>, callId: string, toolkit: string): void
    /**
     * The account service verified whether this login has a plan.
     * @param sessionId - local login identity.
     * @param hasPlan - the trial status for this login confirms an active plan.
     * @mode emit
     */
    'verboo-account/trial-plan-status'(sessionId: AccountSessionId, hasPlan: boolean): void
    /**
     * A new local OAuth attempt is starting.
     * @param attemptId - opaque local attempt identity.
     * @mode emit
     */
    'verboo-account/login-started'(attemptId: SignInAttemptId): void
    /**
     * A local OAuth grant was committed; the opaque session ID stays in the Host.
     * @param sessionId - local login identity.
     * @param attemptId - local attempt identity.
     * @param startedAt - UTC timestamp when the user started OAuth, in milliseconds.
     * @param completedAt - UTC timestamp in milliseconds.
     * @mode emit
     */
    'verboo-account/login-completed'(sessionId: AccountSessionId, attemptId: SignInAttemptId, startedAt: number, completedAt: number): void
  }
}

export { Config } from './config.ts'
export const name = 'verboo-account'
export const inject = ['credentials', 'authorization', 'llm']

/**
 * Mount the Verboo OAuth account provider and its shared OpenAI-compatible model transport.
 * @param ctx - owning product context.
 * @param config - public account and gateway deployment configuration.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.plugin(VerbooAccount, config)
  ctx.plugin(Models, config)
}

export { VerbooHttp, AccountRequestError, operation, observe } from './http.ts'
export { deploymentOf } from './config.ts'
export type { TrialInferenceBlock } from './trial-inference.ts'
// Type consumers can recognize the persisted continuation message.
export type {} from './output-recovery.ts'
