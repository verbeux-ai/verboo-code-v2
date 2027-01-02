/** Deployment configuration for Verboo's public OAuth client and inference gateway. */
import Schema from '@deepseek-ai/schemastery'

/** Public endpoints and bounded account request lifetimes. */
export interface Config {
  /** Run without a login: the router is a trusted local proxy that authenticates each request. */
  machine?: boolean
  /** Recover interrupted Desktop steps and allow bounded output continuations. */
  outputRecovery?: boolean
  /** Permit one bounded, freshly validated read before the final answer. */
  outputRecoveryRead?: boolean
  /** Total additional output budget, shared by the read and its answer. */
  outputRecoveryTokens?: number
  /** Origin of the Verboo account and OAuth API. */
  apiOrigin?: string
  /** Trusted inference gateway for account grant resolution. */
  routerBaseURL?: string
  /** Registered public OAuth client identifier. */
  clientId?: string
  /** Allow cleartext loopback endpoints for local integration fixtures. */
  allowLoopbackHttp?: boolean
  /** Maximum duration in milliseconds of one account HTTP attempt. */
  requestTimeoutMs?: number
  /** Maximum duration in milliseconds of one browser login attempt. */
  attemptTimeoutMs?: number
  /** Maximum age in milliseconds of a validated model catalog. */
  catalogMaxAgeMs?: number
  /** Context window used when the model catalog omits the limit. */
  fallbackContextWindow?: number
  /** Output token limit used when the model catalog omits the limit. */
  fallbackMaxOutputTokens?: number
  /** Additional requests allowed after a malformed model tool-call response. */
  malformedResponseRetries?: number
  /** Send model requests with zstd compression. Enable it only for a router that accepts `Content-Encoding: zstd`. */
  compressRequests?: boolean
  /** Delay before the first retry of a refusal for unconfirmed trial usage. */
  trialAccountingFirstRetryMs?: number
  /** Delay before the second retry of a refusal for unconfirmed trial usage. */
  trialAccountingFinalRetryMs?: number
  /** Time from the first refusal to resume a conversational turn. Zero keeps the two standard retries. */
  trialAccountingResumeWindowMs?: number
  /** Surface structured trial conflicts and refresh the catalog after a plan or authorization refusal. */
  trialConflictGuidance?: boolean
  /** Hide trial-only model routes whenever the account has an active included plan. */
  hideTrialForSubscribers?: boolean
  /** Lifetime in milliseconds of the key that pays with credits. A replacement is created during its last tenth. */
  creditsKeyLifetimeMs?: number
}

/** Validated defaults for the production Verboo deployment. */
export const Config = Schema.object({
  machine: Schema.boolean().default(false),
  outputRecovery: Schema.boolean().default(false),
  outputRecoveryRead: Schema.boolean().default(false),
  outputRecoveryTokens: Schema.number().step(1).min(2).max(8192).default(8192),
  apiOrigin: Schema.string().default('https://code.verboo.ai'),
  routerBaseURL: Schema.string().default('https://code.verboo.ai/router/v1'),
  clientId: Schema.string().default('verboo-code-cli'),
  allowLoopbackHttp: Schema.boolean().default(false),
  requestTimeoutMs: Schema.number().min(1).max(10_000).default(10_000),
  attemptTimeoutMs: Schema.number().min(1).max(600_000).default(600_000),
  catalogMaxAgeMs: Schema.number().min(1).max(600_000).default(600_000),
  fallbackContextWindow: Schema.number()
    .min(4096)
    .max(2_000_000)
    .step(1)
    .default(32_768),
  fallbackMaxOutputTokens: Schema.number()
    .min(1)
    .max(128_000)
    .step(1)
    .default(8192),
  malformedResponseRetries: Schema.number().step(1).min(0).max(1).default(1),
  compressRequests: Schema.boolean().default(false),
  trialAccountingFirstRetryMs: Schema.number().step(1).min(1).max(30_000).default(2_000),
  trialAccountingFinalRetryMs: Schema.number().step(1).min(1).max(30_000).default(5_000),
  trialAccountingResumeWindowMs: Schema.number().step(1).min(0).max(60_000).default(0),
  trialConflictGuidance: Schema.boolean().default(false),
  hideTrialForSubscribers: Schema.boolean().default(false),
  creditsKeyLifetimeMs: Schema.number().step(1).min(3_600_000).max(31_536_000_000).default(2_592_000_000),
})

/** Resolved endpoints; no secret is configuration. */
export interface Deployment {
  machine: boolean
  apiOrigin: string
  routerBaseURL: string
  /** Gateway of the requests paid with credits. A machine's proxy authenticates them apart from those of the plan. */
  creditsBaseURL: string
  clientId: string
  requestTimeoutMs: number
  attemptTimeoutMs: number
  catalogMaxAgeMs: number
  fallbackContextWindow: number
  fallbackMaxOutputTokens: number
  malformedResponseRetries: number
  compressRequests: boolean
  trialAccountingFirstRetryMs: number
  trialAccountingFinalRetryMs: number
  trialAccountingResumeWindowMs: number
  trialConflictGuidance: boolean
  hideTrialForSubscribers: boolean
  creditsKeyLifetimeMs: number
}

/**
 * Resolve one deployment, allowing cleartext HTTP only for an explicit loopback fixture.
 * @param config - parsed or plain deployment configuration.
 * @returns endpoints with credentials, queries and fragments rejected.
 */
export function deploymentOf(config: Config): Deployment {
  const resolved = Config(config)
  const check = (value: string, origin: boolean): string => {
    const url = new URL(value)
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (origin && url.pathname !== '/') ||
      (url.protocol !== 'https:' &&
        !(url.protocol === 'http:' && loopback && resolved.allowLoopbackHttp))
    ) {
      throw new Error('Verboo Code: invalid account deployment endpoint')
    }
    return origin ? url.origin : url.href.replace(/\/$/, '')
  }
  const routerBaseURL = check(resolved.routerBaseURL, false)
  return {
    ...resolved,
    apiOrigin: check(resolved.apiOrigin, true),
    routerBaseURL,
    creditsBaseURL: resolved.machine ? new URL('/credits/v1', routerBaseURL).href : routerBaseURL,
  }
}

/**
 * Whether one URL belongs to this deployment's router, which is the only
 * destination an account hands a token to.
 * @param deployment - resolved endpoints.
 * @param url - the requesting URL.
 * @returns true when the router owns the origin and path prefix.
 */
export function routesToRouter(deployment: Deployment, url: string): boolean {
  const target = new URL(url)
  const router = new URL(deployment.routerBaseURL)
  const prefix = router.pathname.replace(/\/$/, '')
  return target.origin === router.origin
    && !target.username
    && !target.password
    && (target.pathname === prefix || target.pathname.startsWith(`${prefix}/`))
}
