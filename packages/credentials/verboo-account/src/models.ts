/** Account-bound OpenAI-compatible model discovery using the existing pi-ai transport. */
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { z } from 'zod'
import { isAgentLoopRequest, LlmError } from '@deepseek-ai/dsh-llm'
import type {
  LlmModelInfo,
  LlmFailure,
  LlmResolvedModelInfo,
  PreparedAdapterCall,
  GenerateOptions,
  StreamChunk,
} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import type { PlatformSession } from '@deepseek-ai/dsh-deepseek-account'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { PiAiAdapter, resolveProfiles } from '@deepseek-ai/dsh-llm-pi-ai'
import type {
  PiAiModelProfile,
  ResolvedPiAiProviderProfile,
} from '@deepseek-ai/dsh-llm-pi-ai'
import {
  accountManagedAuth, accountRetryPolicy, classifyAccountFetchFailure, connectionInterrupted, connectUnavailable,
  inferenceRetryAfterMs, reasoningEffortsOf, resumeReplayCodes, tokenResolutionFailure, waitUnlessAborted,
} from './account-transport.ts'
import { inferenceConnection, REQUEST_IMAGE_LIMITS } from './inference-connection.ts'
import type { InferenceConnection } from './inference-connection.ts'
import { outputRecovery } from './output-recovery.ts'
import { Config, deploymentOf } from './config.ts'
import type { Deployment } from './config.ts'
import { AccountRequestError, observe, operation, VerbooHttp } from './http.ts'
import type { Operation } from './http.ts'
import { publicModelName } from './model-names.ts'
import { classifyTrialFailure, trialFailures, type TrialInferenceBlock } from './trial-inference.ts'
import { checkedContinuation, recoverTrialOutput, recoveryTools, trialOutputRecoveryPurpose, trialRecoveryRequest, trialRecoveryToolMode } from './trial-output-recovery.ts'

export { Config } from './config.ts'
export const name = 'llm-verboo-account'
export const inject = ['llm', 'deepseekAccount']

// Preserve the account route of saved sessions while changing its provider and display identity.
const PROVIDER = 'deepseek-account'
const number = z.number().positive().optional()
const listing = z.object({
  capabilities: z.object({ included_access: z.boolean().optional() }).optional().catch(undefined),
  data: z
    .array(
      z
        .object({
          id: z.string().min(1),
          name: z.string().optional(),
          display_name: z.string().optional(),
          displayName: z.string().optional(),
          context_length: number,
          context_window: number,
          contextWindow: number,
          max_output_tokens: number,
          output_recovery: z.boolean().optional().catch(false),
          trial_output_recovery: z.boolean().optional().catch(false),
          included_access: z.boolean().optional().catch(false),
          trial_only: z.boolean().optional().catch(false),
          trial_image_max_count: z.number().int().min(1).max(50).optional().catch(undefined),
          trial_image_max_side: z.number().int().min(1).max(8192).optional().catch(undefined),
          max_tokens: number,
          maxOutputTokens: number,
          vision: z.boolean().optional(),
          // Accepted as the router spells it and read defensively below: a
          // capability hint must never fail the whole listing, which would leave
          // the account with no models at all.
          reasoning: z.union([z.boolean(), z.object({}).loose()]).optional().catch(undefined),
        })
        .loose(),
    )
    .max(2000),
})

/**
 * Keep exact server model IDs, including plan prefixes; capabilities never depend on a name guess.
 * @param value - untrusted gateway response.
 * @param deployment - conservative defaults for legacy listings without capability metadata.
 * @returns transport model profiles in the server's order.
 */
export function parseModels(
  value: unknown,
  deployment: Deployment,
): PiAiModelProfile[] {
  return accountModels(value, deployment)
}

type TrialImageLimits = Readonly<{ maxCount: number; maxSide: number }>

interface RecoveryTurn {
  agent: Agent
  root: string
  model: string
  tried: boolean
  interrupted?: AbortSignal
}

const reconnectDelays = [1000, 2000, 4000, 8000, 16_000, 24_000]
const connectionFailures = new Set([connectionInterrupted, connectUnavailable, 'TRANSPORT', 'TIMEOUT'])

interface StreamInterruption {
  session: Agent['id']
  login: NonNullable<PlatformSession['sessionId']>
  trial: boolean
  deadline: number
  retries: number
  cancelled: AbortController
  tools: NonNullable<ReturnType<typeof recoveryTools>>
}

interface CatalogAccess {
  recovery: Map<string, { canDisableThinking: boolean }>
  included: Set<string>
  trialOnly: Set<string>
  trialOutputRecovery: Set<string>
  trialImageLimits: Map<string, TrialImageLimits>
  hasPlan: boolean
}

function accountModels(
  value: unknown, deployment: Deployment, access?: CatalogAccess, verifiedPlan = false,
): PiAiModelProfile[] {
  const response = listing.safeParse(value)
  if (!response.success) throw new AccountRequestError('contract_error')
  const { data, capabilities } = response.data
  const hasPlan = capabilities?.included_access === true || data.some(row => row.included_access === true)
  if (access !== undefined) access.hasPlan = hasPlan
  const hideTrial = deployment.hideTrialForSubscribers && (hasPlan || verifiedPlan)
  const ids = new Set<string>()
  const visible = data.filter((row) => {
    if (ids.has(row.id)) throw new AccountRequestError('contract_error')
    ids.add(row.id)
    const trialOnly = row.trial_only === true && row.included_access !== true
    if (trialOnly) {
      access?.trialOnly.add(row.id)
      if (row.trial_output_recovery === true) access?.trialOutputRecovery.add(row.id)
      if (row.vision && row.trial_image_max_count !== undefined && row.trial_image_max_side !== undefined) {
        access?.trialImageLimits.set(row.id, { maxCount: row.trial_image_max_count, maxSide: row.trial_image_max_side })
      }
    }
    return !hideTrial || !trialOnly
  })
  return visible.map((row) => {
    const efforts = reasoningEffortsOf(row.reasoning)
    if (row.output_recovery === true) access?.recovery.set(row.id, { canDisableThinking: efforts?.off === null })
    if (row.included_access === true) access?.included.add(row.id)
    const contextWindow =
      row.contextWindow ??
      row.context_length ??
      row.context_window ??
      deployment.fallbackContextWindow
    return {
      id: row.id,
      name: publicModelName(row.id, row.display_name ?? row.displayName ?? row.name),
      contextWindow,
      maxTokens: Math.min(
        row.maxOutputTokens ??
          row.max_output_tokens ??
          row.max_tokens ??
          deployment.fallbackMaxOutputTokens,
        contextWindow,
      ),
      input: row.vision ? ['text', 'image'] : ['text'],
      reasoning: row.reasoning === true || typeof row.reasoning === 'object',
      // Absent when the router named no levels, so the adapter keeps whatever
      // the installed catalog declares instead of inventing a set.
      ...efforts === undefined ? {} : { reasoningEfforts: efforts },
    }
  })
}

/** Login and bearer token captured together from the account service. */
interface CatalogSession {
  sessionId: NonNullable<PlatformSession['sessionId']>
  token: string
}

/** Suppress repeated failing refreshes across the model picker and chat. */
const CATALOG_RETRY_INTERVAL_MS = 10_000

/** The same transient failures are eligible for last-known-good catalog recovery. */
function isTransientCatalogFailure(error: AccountRequestError): boolean {
  return error.code === 'network_error' || error.code === 'request_timeout' ||
    error.status === 408 || error.status === 429 ||
    (error.status !== undefined && error.status >= 500)
}

/** The shared transport with discovery and each prepared request bound to one account credential. */
class VerbooAdapter extends PiAiAdapter {
  private loaded: (CatalogAccess & { sessionId: NonNullable<PlatformSession['sessionId']>; freshUntil: number; staleUntil: number }) | undefined
  private pending: { sessionId: string; generation: AbortSignal; work: Promise<boolean> } | undefined
  private readonly lifetime = new AbortController()
  private generation = new AbortController()
  private verifiedTrialPlan: { sessionId: PlatformSession['sessionId']; hasPlan: boolean } | undefined
  private blockedLogin: PlatformSession['sessionId']
  private readonly trialBlocks = new Map<string, TrialInferenceBlock['reason']>()
  // Keep the dispatch guard across sign-out. Clearing the login must never turn
  // an approved retry into a normal request on the next user's account.
  private readonly interruptions = new WeakMap<AbortSignal, StreamInterruption>()
  private readonly recoveryTurns = new Map<Agent['id'], RecoveryTurn>()

  /**
 * @param ctx - owning LLM and account services.
 * @param deployment - validated gateway configuration.
 */
  constructor(
    private readonly ctx: Context,
    private readonly deployment: Deployment,
    private readonly recovery: ReturnType<typeof outputRecovery>,
    private readonly recoveryTokens: number,
    private readonly outputRecoveryEnabled: boolean,
    connection: InferenceConnection,
  ) {
    const tokens = new WeakMap<ResolvedPiAiProviderProfile, string>()
    const imageLimits = new WeakMap<ResolvedPiAiProviderProfile, ReadonlyMap<string, TrialImageLimits>>()
    const state = { profiles: new Map<string, ResolvedPiAiProviderProfile>() }
    super({
      profiles: () => state.profiles,
      resolveApiKey: async (_provider, profile) => {
        const expected = tokens.get(profile)
        let current: string | undefined
        try {
          current = await ctx.deepseekAccount.resolveToken(
            deployment.routerBaseURL,
          )
        } catch (error: unknown) {
          throw tokenResolutionFailure(error)
        }
        const session = await ctx.deepseekAccount.getPlatformSession()
        if (
          expected === undefined ||
          current === undefined ||
          session?.sessionId !== expected
        )
          throw new LlmError(
            'Entre na sua conta Verboo para continuar.',
            'ACCOUNT_SIGN_IN_REQUIRED',
            { retainUnsentInput: true },
          )
        return session.token
      },
      auth: accountManagedAuth,
      fetch: connection.fetch,
      requestImageLimits: (model, profile) => imageLimits.get(profile)?.get(model),
      resolveAttachments: () => ctx.get('attachments'),
      onMalformedResponse: ({ provider, model, category, responseId }) => {
        ctx.logger.warn('Verboo model response rejected: %o', {
          provider, model, category, ...responseId === undefined ? {} : { responseId },
        })
      },
      prepareHeaders: (request, headers) => {
        const requestId = randomUUID()
        headers.set('X-Request-Id', requestId)
        const recoveringTrialOutput = request.purpose === trialOutputRecoveryPurpose
        if ((request.purpose === undefined || recoveringTrialOutput)
          && request.sessionId !== undefined && this.loaded?.trialOnly.has(request.model)) {
          const turnId = ctx.bail('verboo-account/trial-turn-id', request.sessionId)
          if (turnId !== undefined) headers.set('X-Verboo-Trial-Turn-Id', turnId)
        }
        if (recoveringTrialOutput) headers.set('X-Verboo-Trial-Output-Recovery', 'v1')
        if (request.purpose === undefined && request.sessionId !== undefined && request.retryAfterMalformedToolResponse && request.model.split('/')[1] === 'deepseek-v4.1-flash-1214') {
          headers.set('X-Verboo-Tool-Response-Retry', 'buffered-v1')
        }
        if (request.purpose === undefined && recovery.active(request.sessionId)) headers.set('X-Verboo-Output-Recovery', 'v1')
        ctx.logger.info('Verboo model request: %o', {
          requestId, provider: request.provider, model: request.model,
          ...request.sessionId === undefined ? {} : { sessionId: request.sessionId },
        })
        return headers
      },
      classifyHttpFailure: async (status, headers, response) => {
        const trialFailure = await classifyTrialFailure(response, deployment.trialConflictGuidance)
        if (trialFailure) return trialFailure
        if (status === 408 || status === 429 || status >= 500) {
          if (headers.get('x-should-retry') === 'false') return 'ACCOUNT_REQUEST_RETRY_STOPPED'
          const providerRetryAfterMs = inferenceRetryAfterMs(headers)
          if (status === 408 || providerRetryAfterMs > 0) {
            return {
              code: status === 408 ? 'TIMEOUT' : status === 429 ? 'RATE_LIMIT' : 'SERVER',
              message: 'O servidor pediu uma nova tentativa mais tarde.',
              providerRetryAfterMs,
            }
          }
        }
      },
      classifyFetchFailure: classifyAccountFetchFailure,
    })
    const replace = (models: PiAiModelProfile[], sessionId?: string, trialImageLimits?: ReadonlyMap<string, TrialImageLimits>) => {
      const profiles = resolveProfiles(
        {
          [PROVIDER]: {
            displayName: 'Verboo Code',
            api: 'openai-completions',
            baseURL: deployment.routerBaseURL,
            apiKeyEnv: 'VERBOO_ACCESS_TOKEN',
            models,
            compat: { thinkingFormat: 'deepseek' },
            ...REQUEST_IMAGE_LIMITS,
            retryPolicy: accountRetryPolicy(deployment.malformedResponseRetries),
          },
        },
        models.length === 0 ? 'deferred' : 'strict',
      )
      for (const profile of profiles.values()) {
        if (sessionId !== undefined) tokens.set(profile, sessionId)
        if (trialImageLimits?.size) imageLimits.set(profile, trialImageLimits)
      }
      state.profiles = profiles
    }
    replace([])
    this.replace = replace
    ctx.on('verboo-account/trial-blocks', (login, paidSlugs) => {
      if (login !== this.blockedLogin) return undefined
      for (const slug of paidSlugs ?? []) this.trialBlocks.delete(slug)
      return [...this.trialBlocks].map(([slug, reason]) => ({ slug, reason }))
    })
    ctx.on('verboo-account/trial-plan-status', (sessionId, hasPlan) => {
      if (!this.deployment.hideTrialForSubscribers) return
      const previous = this.verifiedTrialPlan
      if (previous?.sessionId === sessionId && previous.hasPlan === hasPlan) return
      this.verifiedTrialPlan = { sessionId, hasPlan }
      const catalog = this.loaded
      if (catalog?.sessionId === sessionId && catalog.hasPlan !== hasPlan) {
        catalog.freshUntil = 0
        ctx.emit('llm/models-updated', PROVIDER)
      }
    })
    ctx.on('credentials/record-updated', (key) => {
      if (key !== 'verboo-account/default') return
      this.generation.abort()
      this.generation = new AbortController()
    })
    const stopRecovery = (turn: RecoveryTurn | undefined) => {
      if (turn?.interrupted) this.interruptions.get(turn.interrupted)?.cancelled.abort()
    }
    ctx.on('deepseek-account/signed-out', () => {
      for (const turn of this.recoveryTurns.values()) stopRecovery(turn)
      this.recoveryTurns.clear()
      this.clearCatalog()
    })
    if (this.outputRecoveryEnabled) {
      ctx.on('agent/pre-step', async ({ agent, messages, modelSelection, step }, next): Promise<PreStepDecision> => {
        const decision = await next()
        const [root] = messages
        if (step === 1 && messages.length === 1 && root?.source.kind === 'user'
          && modelSelection.provider === PROVIDER && !agent.session.header.origin
          && decision.kind === 'enter' && decision.messages.some(message => message.id === root.id)) {
          this.recoveryTurns.set(agent.id, { agent, root: root.id, model: modelSelection.model, tried: false })
        }
        return decision
      })
      ctx.on('agent/request-error', async ({ agent, failure, signal }, next) => {
        const turn = this.recoveryTurns.get(agent.id)
        const interruption = this.interruptions.get(signal)
        if (!interruption) return next()
        // This step owns one retry window, including failures on a new connection.
        if (!turn || turn.agent !== agent || turn.interrupted !== signal || turn.tried) return
        if (!connectionFailures.has(failure.code) && failure.code !== 'SERVER' && failure.code !== 'RATE_LIMIT') return
        if (interruption.trial) {
          turn.tried = true
        } else {
          const backoff = reconnectDelays[interruption.retries]
          if (backoff === undefined) return
          const wait = Math.max(backoff, failure.providerRetryAfterMs ?? 0)
          if (performance.now() + wait >= interruption.deadline) return
          const pending = AbortSignal.any([signal, this.lifetime.signal, interruption.cancelled.signal])
          try {
            await delay(wait, undefined, { signal: pending })
          } catch (error) {
            if (pending.aborted) return
            throw error
          }
          if (pending.aborted || performance.now() >= interruption.deadline) return
        }
        interruption.retries++
        return { kind: 'retry' }
      }, { prepend: true })
      ctx.on('session/event', (session, event) => {
        if (event.type === 'turn/end') {
          stopRecovery(this.recoveryTurns.get(session.id))
          this.recoveryTurns.delete(session.id)
        }
        if (event.type === 'assistant/message') {
          const turn = this.recoveryTurns.get(session.id)
          if (turn?.interrupted) {
            this.interruptions.delete(turn.interrupted)
            delete turn.interrupted
          }
        }
      })
      ctx.on('session/disposed', (session) => {
        stopRecovery(this.recoveryTurns.get(session.id))
        this.recoveryTurns.delete(session.id)
      })
    }
    ctx.effect(
      () => () => {
        this.lifetime.abort()
        this.generation.abort()
      },
      'Verboo model discovery',
    )
  }

  private readonly replace: (
    models: PiAiModelProfile[], sessionId?: string, trialImageLimits?: ReadonlyMap<string, TrialImageLimits>,
  ) => void

  private clearCatalog(): void {
    this.loaded = undefined
    this.replace([])
  }

  private async load(signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted()
    const account = this.ctx.deepseekAccount
    let token: string | undefined
    try {
      token = await account.resolveToken(this.deployment.routerBaseURL)
    } catch (error: unknown) {
      throw tokenResolutionFailure(error)
    }
    const generation = this.generation.signal
    const session = await account.getPlatformSession()
    signal?.throwIfAborted()
    this.checkGeneration(generation)
    if (session?.sessionId === undefined) {
      this.clearCatalog()
      return false
    }
    if (token !== session.token)
      throw new LlmError('A sessão Verboo mudou durante a consulta de modelos.', 'ABORTED')

    const sessionId = session.sessionId
    if (this.loaded?.sessionId === sessionId) {
      if (Date.now() < this.loaded.freshUntil) return true
    } else {
      this.clearCatalog()
    }
    if (this.pending?.sessionId === sessionId && this.pending.generation === generation)
      return waitUnlessAborted(this.pending.work, signal)

    const pending = {
      sessionId,
      generation,
      work: this.refreshCatalog({ sessionId, token }, generation).finally(() => {
        if (this.pending === pending) this.pending = undefined
      }),
    }
    this.pending = pending
    return waitUnlessAborted(pending.work, signal)
  }

  private checkGeneration(generation: AbortSignal): void {
    if (generation.aborted || this.lifetime.signal.aborted)
      throw new LlmError('A consulta de modelos da conta Verboo foi interrompida.', 'ABORTED')
  }

  private requestCatalog(token: string, generation: AbortSignal, context: Operation): Promise<unknown> {
    return new VerbooHttp(this.deployment).request(
      `${this.deployment.routerBaseURL}/models`,
      {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.any([this.lifetime.signal, generation]),
      },
      context,
    )
  }

  private async refreshCatalog(session: CatalogSession, generation: AbortSignal): Promise<boolean> {
    const account = this.ctx.deepseekAccount
    const context = operation()
    let token = session.token
    observe(context, 'catalog', 'started')
    try {
      let response: unknown
      try {
        response = await this.requestCatalog(token, generation, context)
      } catch (error) {
        if (!(error instanceof AccountRequestError) || error.code !== 'authentication_invalid')
          throw error
        this.checkGeneration(generation)
        this.clearCatalog()
        const refreshed = await account.refreshRejectedToken(
          this.deployment.routerBaseURL, token, this.lifetime.signal,
        )
        const pending = this.pending
        if (pending?.generation !== generation || pending.sessionId !== session.sessionId)
          throw new LlmError('A consulta de modelos da conta Verboo foi interrompida.', 'ABORTED')
        generation = this.generation.signal
        pending.generation = generation
        const current = await account.getPlatformSession()
        this.checkGeneration(generation)
        if (current?.sessionId !== session.sessionId) {
          observe(context, 'catalog', 'failed', error)
          return false
        }
        if (refreshed === undefined || current.token !== refreshed) throw error
        token = refreshed
        response = await this.requestCatalog(token, generation, context)
      }

      const current = await account.getPlatformSession()
      this.checkGeneration(generation)
      if (current?.sessionId !== session.sessionId || current.token !== token) {
        observe(context, 'catalog', 'failed', new AccountRequestError('request_cancelled'))
        return false
      }
      const access: CatalogAccess = {
        recovery: new Map(), included: new Set(), trialOnly: new Set(),
        trialOutputRecovery: new Set(), trialImageLimits: new Map(), hasPlan: false,
      }
      const verified = this.verifiedTrialPlan
      const models = accountModels(response, this.deployment, access, verified?.sessionId === session.sessionId && verified.hasPlan)
      this.replace(models, session.sessionId, access.trialImageLimits)
      const now = Date.now()
      const maxAge = this.deployment.catalogMaxAgeMs
      this.loaded = { ...access, sessionId: session.sessionId, freshUntil: now + maxAge, staleUntil: now + 2 * maxAge }
      observe(context, 'catalog', 'succeeded')
      return true
    } catch (error) {
      const safe = error instanceof AccountRequestError ? error
        : new AccountRequestError(error instanceof LlmError && error.code === 'ABORTED'
          ? 'request_cancelled' : 'contract_error')
      observe(context, 'catalog', 'failed', safe)
      this.checkGeneration(generation)
      if (safe.code === 'request_cancelled') throw error
      const loaded = this.loaded
      const now = Date.now()
      if (
        isTransientCatalogFailure(safe) &&
        loaded?.sessionId === session.sessionId &&
        now < loaded.staleUntil
      ) {
        loaded.freshUntil = Math.min(now + CATALOG_RETRY_INTERVAL_MS, loaded.staleUntil)
        return true
      }
      this.clearCatalog()
      throw new LlmError(
        'Não foi possível carregar os modelos da sua conta Verboo. Tente novamente.',
        'MODEL_LISTING_FAILED',
        { cause: safe, ...(safe.status === undefined ? {} : { status: safe.status }) },
      )
    }
  }

  override async listModels(
    provider: string,
  ): Promise<readonly LlmModelInfo[]> {
    return (await this.load()) ? super.listModels(provider) : []
  }
  override async resolveModel(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    if (!(await this.load(signal)))
      throw new LlmError(
        'Entre na sua conta Verboo para continuar.',
        'ACCOUNT_SIGN_IN_REQUIRED',
      )
    this.assertVisibleModel(model)
    return super.resolveModel(provider, model, signal)
  }
  override async prepareCall(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<PreparedAdapterCall> {
    if (!(await this.load(signal)))
      throw new LlmError(
        'Entre na sua conta Verboo para continuar.',
        'ACCOUNT_SIGN_IN_REQUIRED',
        { retainUnsentInput: true },
      )
    this.assertVisibleModel(model)
    const prepared = this.preparePiAiCall(provider, model)
    return {
      ...prepared,
      stream: options => this.accountStream(options, prepared),
    }
  }
  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (!(await this.load(options.signal)))
      throw new LlmError(
        'Entre na sua conta Verboo para continuar.',
        'ACCOUNT_SIGN_IN_REQUIRED',
      )
    this.assertVisibleModel(options.model)
    const prepared = this.preparePiAiCall(options.provider, options.model)
    yield* this.accountStream(options, prepared)
  }

  private assertVisibleModel(model: string): void {
    const catalog = this.loaded
    if (!this.deployment.hideTrialForSubscribers || !catalog?.trialOnly.has(model)) return
    const verified = this.verifiedTrialPlan
    if (catalog.hasPlan || (verified?.sessionId === catalog.sessionId && verified.hasPlan)) {
      throw new LlmError('Choose a model in your active plan.', 'UNKNOWN_MODEL', { retainUnsentInput: true })
    }
  }

  private accountStream(
    options: GenerateOptions,
    { model, stream }: ReturnType<PiAiAdapter['preparePiAiCall']>,
  ) {
    this.assertVisibleModel(options.model)
    const current = this.loaded
    const recovery = current?.recovery.get(options.model)
    const grant = current && current.freshUntil > Date.now() && recovery
      ? {
        login: current.sessionId,
        limit: Math.min(this.recoveryTokens, model.defaultMaxTokens ?? Infinity, options.maxTokens ?? Infinity),
        canDisableThinking: recovery.canDisableThinking && model.reasoning?.efforts.some(effort => effort.id === 'off') === true,
      }
      : undefined
    const paid = this.recovery.stream(options, grant, stream)
    if (paid) return paid
    const interruption = options.signal && options.purpose === undefined && isAgentLoopRequest(options)
      ? this.interruptions.get(options.signal) : undefined
    if (interruption && interruption.retries > 0) {
      const { login, tools } = interruption
      const retry = { ...options }
      if (tools.textOnly) {
        retry.tools = []
        delete retry.toolHistory
      }
      const replay = stream(retry, async () => {
        await this.assertTrialLogin(login, options.signal)
        const turn = this.recoveryTurns.get(interruption.session)
        if (!turn || turn.interrupted !== options.signal || turn.model !== options.model ||
          interruption.cancelled.signal.aborted || this.lifetime.signal.aborted ||
          performance.now() >= interruption.deadline ||
          turn.agent.inbox.nextTurn.length || turn.agent.inbox.nextStep.length ||
          turn.agent.model.current()?.model !== turn.model || turn.agent.model.current()?.provider !== PROVIDER ||
          this.loaded?.sessionId !== login ||
          this.loaded.freshUntil <= Date.now() ||
          !(interruption.trial ? this.loaded.trialOnly : this.loaded.included).has(turn.model)) {
          throw new LlmError('O turno mudou durante a retomada.', 'ABORTED')
        }
      })
      return checkedContinuation({ stream: replay, ...tools })
    }
    const first = this.streamTrial(beforeDispatch => stream(options, beforeDispatch), options, options.model)
    if (!this.outputRecoveryEnabled || options.purpose !== undefined || !options.sessionId ||
      !current?.trialOutputRecovery.has(options.model) || current.freshUntil <= Date.now()) return first
    const sessionId = options.sessionId
    const turn = this.recoveryTurns.get(sessionId)
    if (!turn || turn.tried || turn.model !== options.model) return first
    const stillCurrent = () => this.recoveryTurns.get(sessionId) === turn &&
      !options.signal?.aborted && !turn.agent.inbox.nextTurn.length && !turn.agent.inbox.nextStep.length &&
      turn.agent.model.current()?.model === turn.model
    return recoverTrialOutput(first, () => {
      if (!stillCurrent() || turn.tried || this.loaded?.sessionId !== current.sessionId ||
        !this.loaded.trialOutputRecovery.has(options.model) || this.loaded.freshUntil <= Date.now()) return
      const textOnly = trialRecoveryToolMode(options.messages, turn.root)
      if (textOnly === undefined) return
      turn.tried = true
      const retry = trialRecoveryRequest(options, textOnly)
      return {
        textOnly,
        stream: this.streamTrial(beforeDispatch => stream(retry, async () => {
          await this.assertTrialLogin(current.sessionId, options.signal)
          await beforeDispatch?.()
          if (!stillCurrent()) throw new LlmError('O turno mudou durante a retomada.', 'ABORTED')
        }), retry, options.model),
      }
    })
  }

  private async *streamTrial(
    stream: (beforeDispatch?: () => Promise<void>) => AsyncIterable<StreamChunk>,
    options: GenerateOptions,
    model: string,
  ): AsyncIterable<StreamChunk> {
    const login = (await this.ctx.deepseekAccount.getPlatformSession())?.sessionId
    if (login !== this.blockedLogin) {
      this.trialBlocks.clear()
      this.blockedLogin = login
    }
    const separator = model.indexOf('/')
    const slug = separator > 0 ? model.slice(0, separator) : undefined
    const chatSession = options.purpose === undefined ? options.sessionId : undefined
    const resumeWindow = chatSession !== undefined && login !== undefined
      ? this.deployment.trialAccountingResumeWindowMs
      : 0
    // Start the window only on a Router accounting refusal. Once resuming,
    // a failed connection can also stay in the window if no request was sent.
    const interval = this.deployment.trialAccountingFinalRetryMs
    const delays = [this.deployment.trialAccountingFirstRetryMs, interval]
    if (resumeWindow > 0) delays.push(interval, interval * 1.5, interval * 2, interval * 2.5, interval * 3)
    let resume: { deadline: number; failure: LlmFailure } | undefined
    for (let attempt = 0; ; attempt++) {
      await this.assertTrialLogin(login, options.signal)
      this.assertVisibleModel(model)
      const catalog = this.loaded
      const limits = attempt === 0 && catalog?.sessionId === login ? catalog?.trialImageLimits.get(model) : undefined
      if (limits !== undefined) {
        const latest = options.messages.findLast(message => message.role === 'user'
          && (!('source' in message) || message.source.kind === 'user'))
        const images = latest?.content.filter(block => block.type === 'image' && !block.offloaded).length ?? 0
        if (images > limits.maxCount) {
          yield { type: 'finish', reason: { kind: 'error', failure: trialFailures.imageCountBeforeSend } }
          return
        }
      }
      if (resume !== undefined && performance.now() >= resume.deadline) {
        yield { type: 'finish', reason: { kind: 'error', failure: resume.failure } }
        return
      }
      const block = login === this.blockedLogin && slug !== undefined ? this.trialBlocks.get(slug) : undefined
      if (block) {
        yield { type: 'finish', reason: { kind: 'error', failure: trialFailures[block] } }
        return
      }
      const currentResume = resume
      const resumed = currentResume !== undefined
      const beforeDispatch = currentResume === undefined ? undefined : async () => {
        await this.assertTrialLogin(login, options.signal)
        if (performance.now() >= currentResume.deadline) {
          throw new LlmError(currentResume.failure.message, currentResume.failure.code, currentResume.failure)
        }
      }
      let receivedContent = false
      let hadOutput = false
      let emptyUsage: Extract<StreamChunk, { type: 'usage' }> | undefined
      let retryDelay: number | undefined
      try {
        for await (const chunk of this.observeAuthentication(() => stream(beforeDispatch), options, !resumed)) {
          // The SDK emits zero usage on HTTP errors before its finish event.
          if (chunk.type === 'usage' && !hadOutput && Object.values(chunk.usage).every(value => !value)) {
            emptyUsage = chunk
            continue
          }
          if (chunk.type !== 'finish') {
            if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta' || chunk.type === 'tool-call-delta') receivedContent = true
            hadOutput = true
            if (emptyUsage) yield emptyUsage
            emptyUsage = undefined
            yield chunk
            continue
          }
          if (chunk.reason.kind === 'error' && !hadOutput) {
            const failure = chunk.reason.failure
            const catalogue = this.loaded
            const trialPending = failure.code === trialFailures.pending.code
            const configuredDelay = delays[attempt]
            if (currentResume !== undefined && failure.code === connectUnavailable) {
              if (configuredDelay !== undefined && performance.now() + configuredDelay < currentResume.deadline) {
                retryDelay = configuredDelay
                break
              }
              yield { type: 'finish', reason: { kind: 'error', failure: currentResume.failure } }
              return
            }
            if (trialPending && resumeWindow > 0 && configuredDelay !== undefined) {
              const now = performance.now()
              resume = { deadline: resume?.deadline ?? now + resumeWindow, failure }
              const delayMs = Math.max(configuredDelay, failure.providerRetryAfterMs ?? 0)
              if (now + delayMs < resume.deadline) {
                retryDelay = delayMs
                break
              }
            }
            const checkAlternative = trialPending && (resumeWindow > 0 || attempt === 0)
              && this.deployment.trialConflictGuidance && chatSession !== undefined
            if (catalogue !== undefined && catalogue.sessionId === login && catalogue.freshUntil !== 0 &&
              (checkAlternative || failure.code === trialFailures.planUnavailable.code
                || failure.code === trialFailures.imageUnavailable.code
                || failure.code === trialFailures.authorizationConflict.code)) {
              const alternative = checkAlternative && slug !== undefined && catalogue.freshUntil > Date.now()
                && [...catalogue.included].some(route => route !== model && route.slice(route.indexOf('/')) === model.slice(separator))
              catalogue.freshUntil = 0
              this.ctx.emit('llm/models-updated', PROVIDER)
              if (alternative) {
                await this.assertTrialLogin(login, options.signal)
                yield { type: 'finish', reason: {
                  kind: 'error', failure: { ...failure, ...trialFailures.planAlternative },
                } }
                return
              }
            }
            if (login !== undefined && login === this.blockedLogin && slug !== undefined) {
              if (failure.code === trialFailures.exhausted.code) this.trialBlocks.set(slug, 'exhausted')
            }
            if (trialPending && resumeWindow === 0 && configuredDelay !== undefined
              && (failure.providerRetryAfterMs ?? 0) <= configuredDelay) {
              retryDelay = configuredDelay
              break
            }
          }
          if (!resumed && chunk.reason.kind === 'error') {
            this.captureInterruption(options, login, chunk.reason.failure, receivedContent)
          }
          if (emptyUsage) yield emptyUsage
          // After dispatch, a transport error can leave consumption uncertain.
          if (resumed && chunk.reason.kind === 'error' && resumeReplayCodes.has(chunk.reason.failure.code)) {
            yield { type: 'finish', reason: { kind: 'error', failure: { ...chunk.reason.failure, ...trialFailures.resumeUnconfirmed } } }
            return
          }
          yield chunk
        }
      } catch (error: unknown) {
        if (!resumed && error instanceof LlmError) this.captureInterruption(options, login, error.failure, receivedContent)
        if (!resumed || !(error instanceof LlmError) || !resumeReplayCodes.has(error.code) || options.signal?.aborted) throw error
        throw new LlmError(trialFailures.resumeUnconfirmed.message, trialFailures.resumeUnconfirmed.code, error.failure)
      }
      if (retryDelay === undefined) return
      if (attempt === 0 && chatSession !== undefined && !options.signal?.aborted) {
        this.ctx.emit('verboo-account/trial-retry-started', chatSession)
      }
      try {
        await delay(retryDelay, undefined, options.signal ? { signal: options.signal } : undefined)
      } catch {
        throw new LlmError('Verboo request cancelled.', 'ABORTED')
      }
    }
  }

  private captureInterruption(
    options: GenerateOptions,
    login: PlatformSession['sessionId'],
    failure: LlmFailure,
    receivedContent: boolean,
  ): void {
    const { sessionId, model, signal } = options
    if (!sessionId || !login || !signal || signal.aborted || options.purpose !== undefined ||
      !connectionFailures.has(failure.code) || !isAgentLoopRequest(options)) return
    const turn = this.recoveryTurns.get(sessionId)
    const catalog = this.loaded
    if (!turn || turn.tried || turn.model !== model || catalog?.sessionId !== login) return
    const trial = catalog.trialOnly.has(model)
    if (trial ? !receivedContent || failure.code !== 'TRANSPORT' : !catalog.included.has(model)) return
    const tools = recoveryTools(options.messages, turn.root, trial)
    if (!tools) return
    turn.interrupted = signal
    this.interruptions.set(signal, {
      session: sessionId, login, trial, tools, retries: 0,
      deadline: performance.now() + 60_000, cancelled: new AbortController(),
    })
  }

  private async assertTrialLogin(login: PlatformSession['sessionId'], signal?: AbortSignal): Promise<void> {
    const live = (await this.ctx.deepseekAccount.getPlatformSession())?.sessionId
    if (signal?.aborted) throw new LlmError('Verboo request cancelled.', 'ABORTED')
    if (live !== login) throw new LlmError('Your Verboo sign-in changed. Try again.', 'ACCOUNT_SIGN_IN_REQUIRED')
  }

  private async *observeAuthentication(
    stream: () => AsyncIterable<StreamChunk>,
    options: Pick<GenerateOptions, 'signal'>,
    allowRefresh: boolean,
  ): AsyncIterable<StreamChunk> {
    const session = allowRefresh ? await this.ctx.deepseekAccount.getPlatformSession() : null
    const pending: StreamChunk[] = []
    let outputStarted = false
    try {
      for await (const chunk of stream()) {
        if (chunk.type !== 'usage' && chunk.type !== 'finish') {
          outputStarted = true
          for (const buffered of pending) yield buffered
          pending.length = 0
          yield chunk
          continue
        }
        if (chunk.type === 'usage') {
          pending.push(chunk)
          continue
        }
        if (
          chunk.reason.kind === 'error' &&
          chunk.reason.failure.code === 'AUTH' &&
          !outputStarted &&
          session !== null &&
          session.sessionId === (await this.ctx.deepseekAccount.getPlatformSession())?.sessionId
        ) {
          let refreshed: string | undefined
          try {
            refreshed = await this.ctx.deepseekAccount.refreshRejectedToken(
              this.deployment.routerBaseURL,
              session.token,
              options.signal,
            )
          } catch (error: unknown) {
            throw tokenResolutionFailure(error)
          }
          if (options.signal?.aborted)
            throw new LlmError('Account token refresh was cancelled', 'ABORTED')
          if (refreshed !== undefined) {
            const current = await this.ctx.deepseekAccount.getPlatformSession()
            if (current?.sessionId === session.sessionId) {
              yield* stream()
              return
            }
          }
          if (await this.ctx.deepseekAccount.getPlatformSession() === null)
            throw new LlmError('Your Verboo sign-in expired. Sign in again.', 'ACCOUNT_SIGN_IN_REQUIRED')
        }
        for (const buffered of pending) yield buffered
        pending.length = 0
        yield chunk
        return
      }
      for (const buffered of pending) yield buffered
    } catch (error: unknown) {
      for (const buffered of pending) yield buffered
      pending.length = 0
      if (error instanceof LlmError && error.code === 'MALFORMED_RESPONSE') {
        throw new LlmError(
          'O modelo retornou uma chamada de ferramenta inválida. Tente novamente.',
          'MALFORMED_RESPONSE',
          error.failure.requestId === undefined ? undefined : { requestId: error.failure.requestId },
        )
      }
      throw error
    }
  }
}

/**
 * Register the account catalog without a second model engine or ambient provider credentials.
 * @param ctx - plugin context with account and LLM services.
 * @param config - public deployment configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const deployment = deploymentOf(config)
  const resolved = Config(config)
  const connection = inferenceConnection(launchEnvironmentOf(ctx), {
    enabled: deployment.compressRequests,
    onRefused: () => { ctx.logger.warn('Verboo refused a compressed model request; this route stops compressing until the app restarts') },
  })
  ctx.effect(() => () => { void connection.close() }, 'Verboo model connections')
  const adapter = new VerbooAdapter(
    ctx, deployment, outputRecovery(ctx, config), resolved.outputRecoveryTokens, resolved.outputRecovery, connection,
  )
  ctx.llm.registerConfigurableProviders([
    {
      provider: PROVIDER,
      displayName: 'Verboo Code',
      settingsNs: ctx.fiber.entry?.options.id ?? 'verboo-account',
      settingsPath: [],
    },
  ])
  ctx.llm.registerAdapter([PROVIDER], adapter)
}
