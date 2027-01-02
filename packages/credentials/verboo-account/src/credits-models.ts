/**
 * Pay-as-you-go models of the signed-in account, or of the account that owns this server.
 * They are never merged with the plan's models or used in their place.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import type { AccountSessionId } from '@deepseek-ai/dsh-deepseek-account/types'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type {
  GenerateOptions, LlmModelBadge, LlmModelInfo, LlmResolvedModelInfo, LlmTokenPrices, PreparedAdapterCall, StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { PiAiAdapter, resolveProfiles } from '@deepseek-ai/dsh-llm-pi-ai'
import type { PiAiModelProfile, ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { z } from 'zod'
import {
  accountManagedAuth, accountRetryPolicy, classifyAccountFetchFailure, reasoningEffortsOf, tokenResolutionFailure, waitUnlessAborted,
} from './account-transport.ts'
import { Config, deploymentOf } from './config.ts'
import type { Deployment } from './config.ts'
import { CreditsKey, creditFailures } from './credits-key.ts'
import type { CreditsSession } from './credits-key.ts'
import { AccountRequestError, observe, operation, VerbooHttp } from './http.ts'
import { inferenceConnection, REQUEST_IMAGE_LIMITS } from './inference-connection.ts'
import type { InferenceConnection } from './inference-connection.ts'
import { publicModelName } from './model-names.ts'
import { accountVault } from './vault.ts'

export { Config } from './config.ts'
export const name = 'llm-verboo-credits'
export const inject = ['llm', 'deepseekAccount', 'credentials']

/** Provider route whose requests are paid with the account's credits. */
export const CREDITS_PROVIDER = 'verboo-credits'

/** Marks the selected model in the composer, so a paid conversation is recognizable before sending. */
const creditsBadge: LlmModelBadge = {
  tone: 'neutral',
  text: {
    en: 'Credits', pt: 'Créditos', zh: '余额', ja: 'クレジット', es: 'Créditos', fr: 'Crédits', de: 'Guthaben', ru: 'Кредиты',
  },
}

const usd = z.string().regex(/^-?\d+(\.\d+)?$/)
const wallet = z.object({ data: z.object({ balanceUsd: usd }) })
const listing = z.object({ data: z.array(z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  inputUsdPerMillion: usd,
  cachedInputUsdPerMillion: usd,
  outputUsdPerMillion: usd,
  contextWindow: z.number().int().nonnegative(),
  // Older account servers omit the capabilities below; the model then accepts text only, at its own default effort.
  maxOutputTokens: z.number().int().positive().optional().catch(undefined),
  vision: z.boolean().optional().catch(undefined),
  reasoning: z.object({}).loose().nullish().catch(undefined),
})).max(500) })

/** One served model and its list prices. */
interface CreditsModel {
  profile: PiAiModelProfile & Required<Pick<PiAiModelProfile, 'input'>> & { name: string }
  prices: LlmTokenPrices
}

function creditsModels(value: unknown, deployment: Deployment): CreditsModel[] {
  const ids = new Set<string>()
  return listing.parse(value).data
    // The server also lists a model that no active endpoint serves; it reports no context window for it.
    .filter(row => row.contextWindow > 0)
    .map((row) => {
      if (ids.has(row.id)) throw new AccountRequestError('contract_error')
      ids.add(row.id)
      const efforts = reasoningEffortsOf(row.reasoning ?? undefined)
      return {
        profile: {
          id: row.id,
          name: publicModelName(row.id, row.name),
          contextWindow: row.contextWindow,
          maxTokens: Math.min(row.maxOutputTokens ?? deployment.fallbackMaxOutputTokens, row.contextWindow),
          input: row.vision ? ['text', 'image'] : ['text'],
          reasoning: efforts !== undefined,
          ...efforts === undefined ? {} : { reasoningEfforts: efforts },
        },
        prices: {
          inputUsdPerMillion: row.inputUsdPerMillion,
          cachedInputUsdPerMillion: row.cachedInputUsdPerMillion,
          outputUsdPerMillion: row.outputUsdPerMillion,
        },
      }
    })
}

/** Models offered to one login. An account whose balance is exactly zero has none. */
interface CreditsCatalog {
  sessionId: AccountSessionId
  models: readonly CreditsModel[]
  freshUntil: number
}

function signInRequired(): LlmError {
  return new LlmError('Entre na sua conta Verboo para continuar.', 'ACCOUNT_SIGN_IN_REQUIRED', { retainUnsentInput: true })
}

/** The shared transport paid with the account's credits key instead of its plan token. */
class CreditsAdapter extends PiAiAdapter {
  private loaded: CreditsCatalog | undefined
  private pending: { sessionId: AccountSessionId; work: Promise<readonly CreditsModel[]> } | undefined
  private readonly http: VerbooHttp

  /**
   * @param ctx - owning LLM, credential and account services.
   * @param deployment - validated account and gateway configuration.
   * @param key - gives the bearer of a paid request and replaces one that the gateway refused.
   * @param lifetime - ends when the plugin is disposed.
   * @param connection - connections that carry the model requests.
   */
  constructor(
    private readonly ctx: Context,
    private readonly deployment: Deployment,
    private readonly key: Pick<CreditsKey, 'resolve' | 'reject'>,
    private readonly lifetime: AbortSignal,
    connection: InferenceConnection,
  ) {
    const state = { profiles: new Map<string, ResolvedPiAiProviderProfile>() }
    const logins = new WeakMap<ResolvedPiAiProviderProfile, AccountSessionId>()
    super({
      profiles: () => state.profiles,
      resolveApiKey: (_provider, profile) => this.bearer(logins.get(profile)),
      auth: accountManagedAuth,
      fetch: connection.fetch,
      resolveAttachments: () => ctx.get('attachments'),
      onMalformedResponse: ({ provider, model, category }) => {
        ctx.logger.warn('Verboo model response rejected: %o', { provider, model, category })
      },
      prepareHeaders: (request, headers) => {
        const requestId = randomUUID()
        headers.set('X-Request-Id', requestId)
        ctx.logger.info('Verboo model request: %o', { requestId, provider: request.provider, model: request.model })
        return headers
      },
      classifyHttpFailure: (status, headers) => {
        if (status === 401) return creditFailures.keyRejected
        if (status === 402) return creditFailures.balance
        if (status === 428) return creditFailures.terms
        if (status === 404) return 'UNKNOWN_MODEL'
        if ((status === 429 || status >= 500) && headers.get('x-should-retry') === 'false') return 'ACCOUNT_REQUEST_RETRY_STOPPED'
        return undefined
      },
      classifyFetchFailure: classifyAccountFetchFailure,
    })
    this.http = new VerbooHttp(deployment)
    this.publish = (models, sessionId) => {
      state.profiles = resolveProfiles({
        [CREDITS_PROVIDER]: {
          displayName: 'Verboo credits',
          api: 'openai-completions',
          baseURL: deployment.creditsBaseURL,
          apiKeyEnv: 'VERBOO_CREDITS_KEY',
          models: models.map(model => model.profile),
          compat: { thinkingFormat: 'deepseek' },
          ...REQUEST_IMAGE_LIMITS,
          retryPolicy: accountRetryPolicy(deployment.malformedResponseRetries),
        },
      }, models.length === 0 ? 'deferred' : 'strict')
      if (sessionId === undefined) return
      for (const profile of state.profiles.values()) logins.set(profile, sessionId)
    }
    this.publish([])
  }

  private readonly publish: (models: readonly CreditsModel[], sessionId?: AccountSessionId) => void

  /** Withdraw the models of an ended login. */
  clear(): void {
    this.loaded = undefined
    this.publish([])
  }

  /**
   * Reload the models when this login starts or stops having credits.
   * @param sessionId - login whose balance was read.
   * @param available - whether its balance differs from zero.
   */
  availabilityChanged(sessionId: AccountSessionId, available: boolean): void {
    if (this.loaded?.sessionId !== sessionId || (this.loaded.models.length > 0) === available) return
    this.loaded.freshUntil = 0
    this.ctx.emit('llm/models-updated', CREDITS_PROVIDER)
  }

  private async session(): Promise<CreditsSession | undefined> {
    let token: string | undefined
    try {
      token = await this.ctx.deepseekAccount.resolveToken(this.deployment.routerBaseURL)
    } catch (error: unknown) {
      throw tokenResolutionFailure(error)
    }
    const session = await this.ctx.deepseekAccount.getPlatformSession()
    if (token === undefined || session?.sessionId === undefined) return undefined
    return { sessionId: session.sessionId, token: session.token }
  }

  private async bearer(expected: AccountSessionId | undefined): Promise<string> {
    const session = await this.session()
    if (session === undefined || session.sessionId !== expected) throw signInRequired()
    try {
      return await this.key.resolve(session)
    } catch (error) {
      if (!(error instanceof AccountRequestError)) throw error
    }
    // The account token expired between its local check and the server's.
    try {
      const token = await this.ctx.deepseekAccount.refreshRejectedToken(this.deployment.routerBaseURL, session.token, this.lifetime)
      if (token === undefined) throw signInRequired()
      return await this.key.resolve({ sessionId: session.sessionId, token })
    } catch (error) {
      throw error instanceof LlmError ? error : tokenResolutionFailure(error)
    }
  }

  /** Models of the current login, or undefined while signed out. */
  private async load(signal?: AbortSignal): Promise<readonly CreditsModel[] | undefined> {
    signal?.throwIfAborted()
    const session = await this.session()
    if (session === undefined) {
      this.clear()
      return undefined
    }
    if (this.loaded?.sessionId !== session.sessionId) this.clear()
    else if (Date.now() < this.loaded.freshUntil) return this.loaded.models
    if (this.pending?.sessionId !== session.sessionId) {
      const pending = {
        sessionId: session.sessionId,
        work: this.refresh(session).finally(() => { if (this.pending === pending) this.pending = undefined }),
      }
      this.pending = pending
    }
    return waitUnlessAborted(this.pending.work, signal)
  }

  private async refresh(session: CreditsSession): Promise<readonly CreditsModel[]> {
    const context = operation()
    const read = (path: string) => this.http.request(this.deployment.apiOrigin + path, {
      headers: { authorization: `Bearer ${session.token}` }, signal: this.lifetime,
    // The picker waits for every provider, so this optional one gets a single bounded attempt.
    }, context, false, this.deployment.requestTimeoutMs)
    observe(context, 'catalog', 'started')
    try {
      const balance = await read('/api/me/token-wallet').then(value => Number(wallet.parse(value).data.balanceUsd), (error: unknown) => {
        // A server without wallets has no pay-as-you-go models; that is not a failed listing.
        if (error instanceof AccountRequestError && error.status === 404) return 0
        throw error
      })
      // A negative balance keeps the models listed: the conversation stays open and the refusal explains how to continue.
      const models = balance === 0 ? [] : creditsModels(await read('/api/me/token-wallet/token-models'), this.deployment)
      if ((await this.ctx.deepseekAccount.getPlatformSession())?.sessionId !== session.sessionId)
        throw new AccountRequestError('request_cancelled')
      this.publish(models, session.sessionId)
      // Nothing tells a machine that credits were added, so it looks again each time while there are none.
      const age = this.deployment.machine && models.length === 0 ? 0 : this.deployment.catalogMaxAgeMs
      this.loaded = { sessionId: session.sessionId, models, freshUntil: Date.now() + age }
      observe(context, 'catalog', 'succeeded')
      return models
    } catch (error) {
      const safe = error instanceof AccountRequestError ? error : new AccountRequestError('contract_error')
      observe(context, 'catalog', 'failed', safe)
      if (safe.code === 'request_cancelled')
        throw new LlmError('A consulta de modelos da conta Verboo foi interrompida.', 'ABORTED', { cause: safe })
      throw new LlmError('Não foi possível carregar os modelos pagos com créditos. Tente novamente.', 'MODEL_LISTING_FAILED',
        { cause: safe, ...(safe.status === undefined ? {} : { status: safe.status }) })
    }
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const models = await this.load()
    return (models ?? []).map(({ profile, prices }) => ({
      provider,
      id: profile.id,
      name: profile.name,
      inputModalities: [...profile.input],
      badge: creditsBadge,
      tokenPrices: prices,
    }))
  }

  override async resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    if (await this.load(signal) === undefined) throw signInRequired()
    return super.resolveModel(provider, model, signal)
  }

  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    if (await this.load(signal) === undefined) throw signInRequired()
    const prepared = this.preparePiAiCall(provider, model)
    return { ...prepared, stream: options => this.paid(options, () => prepared.stream(options)) }
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield* (await this.prepareCall(options.provider, options.model, options.signal)).stream(options)
  }

  /** The gateway checks the key before inference, so one refused key is replaced and the request sent again. */
  private async *paid(options: GenerateOptions, stream: () => AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
    for (let replaced = false; ; replaced = true) {
      // Creating the first key continues after a cancellation, so a stored key always matches the server's.
      const key = await waitUnlessAborted(this.bearer(this.loaded?.sessionId), options.signal).catch((error: unknown) => {
        if (options.signal?.aborted) throw new LlmError('Verboo request cancelled.', 'ABORTED')
        throw error
      })
      let refused = false
      const usage: StreamChunk[] = []
      for await (const chunk of stream()) {
        if (chunk.type === 'usage') {
          usage.push(chunk)
          continue
        }
        refused = !replaced && chunk.type === 'finish' && chunk.reason.kind === 'error'
          && chunk.reason.failure.code === creditFailures.keyRejected.code
        if (refused) break
        yield* usage.splice(0)
        yield chunk
      }
      if (!refused) {
        yield* usage
        return
      }
      await this.key.reject(key)
    }
  }
}

/**
 * Register the pay-as-you-go models and own the key that pays for them, except on a server, which has none.
 * @param ctx - plugin context with account, credential and LLM services.
 * @param config - public deployment configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const deployment = deploymentOf(Config(config))
  const lifetime = new AbortController()
  const connection = inferenceConnection(launchEnvironmentOf(ctx), {
    enabled: deployment.compressRequests,
    onRefused: () => { ctx.logger.warn('Verboo refused a compressed model request; this route stops compressing until the app restarts') },
  })
  ctx.effect(() => () => { lifetime.abort() }, 'Verboo credits model discovery')
  ctx.effect(() => () => { void connection.close() }, 'Verboo credits model connections')
  if (deployment.machine) {
    // The proxy beside the engine holds the key and renews it by itself.
    const proxied = { resolve: ({ token }: CreditsSession) => Promise.resolve(token), reject: () => Promise.resolve() }
    ctx.llm.registerAdapter([CREDITS_PROVIDER], new CreditsAdapter(ctx, deployment, proxied, lifetime.signal, connection))
    return
  }
  const key = new CreditsKey(ctx, deployment, accountVault(ctx, deployment.apiOrigin), new VerbooHttp(deployment))
  const adapter = new CreditsAdapter(ctx, deployment, key, lifetime.signal, connection)
  ctx.on('deepseek-account/signed-out', () => { adapter.clear() })
  ctx.on('deepseek-account/session-expired', () => {
    void key.forget().catch((_error: unknown) => { console.error('[verboo-account] credits_key_discard_failed') })
  })
  ctx.on('verboo-account/session-revoking', session => key.revoke(session))
  ctx.on('verboo-account/credits-availability', (sessionId, available) => { adapter.availabilityChanged(sessionId, available) })
  ctx.llm.registerAdapter([CREDITS_PROVIDER], adapter)
}
