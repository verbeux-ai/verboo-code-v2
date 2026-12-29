/** Explicit Verboo product measurements; no analytics SDK runs in the editor. */
import { createHash, randomUUID } from 'node:crypto'
import { platform } from 'node:os'
import { Context, Service } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { z } from 'zod'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { VerbooHttp, deploymentOf, operation, AccountRequestError } from '@deepseek-ai/dsh-verboo-account'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import type {} from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-agent'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { productResponseProjection, type ProductResponseState } from './projection.ts'
import { scheduleObservation, scheduleOutcome, type ScheduleObservation } from './schedule-observation.ts'
import { observesSidebarOutcome, toolOutcome, type ToolOutcome } from './sidebar-outcome.ts'
import {
  AnalyticsStorageStore, billingObservation, consentSchema, eventSchema, type AnalyticsIdentity, type AnalyticsStorage,
} from './storage.ts'
import { productIssueReason } from './issue-reason.ts'
import { PRODUCT_INTEGRATIONS, PRODUCT_ISSUE_REASONS } from './types.ts'
import type {
  ProductAnalyticsStatus, ProductAnalyticsSubject, ProductBillingActivity, ProductConsentResult,
  ProductFeature, ProductIntegrationClientFeature, ProductIssue, ProductModelDetails, ProductSurface,
} from './types.ts'
export type * from './types.ts'

/** Public collector configuration; all destination credentials stay on the server. */
export interface Config {
  /** Origin of the Verboo API that owns product consent and event receipts. */
  apiOrigin?: string
  /** Origin of the account router used by the shared deployment configuration. */
  routerBaseURL?: string
  /** Permit an HTTP loopback origin for isolated local tests. */
  allowLoopbackHttp?: boolean
  /** Product surface recorded on admitted events. */
  surface?: ProductSurface
  /** Public build version attached to admitted events. */
  appVersion?: string
  /** Delay in milliseconds between retries of pending deliveries. */
  retryIntervalMs?: number
}

/** Deployment-varying values are explicit in the application composition. */
export const Config = Schema.object({
  apiOrigin: Schema.string().default('https://code.verboo.ai'),
  routerBaseURL: Schema.string().default('https://code.verboo.ai/router/v1'),
  allowLoopbackHttp: Schema.boolean().default(false),
  surface: Schema.union(['desktop', 'cli', 'dashboard']).default('cli'),
  appVersion: Schema.string().default('development'),
  retryIntervalMs: Schema.number().step(1).min(1000).max(300000).default(15000),
})

declare module '@deepseek-ai/cordis' {
  interface Context { verbooAnalytics: VerbooAnalytics }
}

const clientIntegrationFeatures: ReadonlySet<string> = new Set<ProductIntegrationClientFeature>(['connection_suggestion_shown', 'integration_connected'])
const receiptSchema = z.object({ data: z.object({ status: z.literal('accepted'), receipt: z.object({ eventId: z.uuid(), payloadSha256: z.string().regex(/^[a-f0-9]{64}$/) }) }) })
const consentResponse = z.object({ data: consentSchema.extend({ serverTime: z.iso.datetime({ offset: true }).optional(),
  serverOrder: z.string().regex(/^(0|[1-9][0-9]{0,18})$/).optional(),
  serverProof: z.string().regex(/^v1\.[1-9][0-9]{0,18}\.[a-f0-9]{64}$/).optional(),
  region: z.enum(['europe', 'outside_europe', 'unknown']).optional(),
  regionalDefault: z.boolean().optional(),
  desktopAcquisitionSupported: z.boolean().optional(),
  desktopTurnErrorReasonSupported: z.boolean().optional(),
  desktopDetailedUsageSupported: z.boolean().optional(),
  desktopTrialTelemetrySupported: z.boolean().optional(),
  desktopBillingTelemetrySupported: z.boolean().optional(),
  desktopResponseDiagnosticsSupported: z.boolean().optional(),
  desktopTechnicalSupported: z.boolean().optional(),
  desktopIssueTrackingSupported: z.boolean().optional(),
  desktopConnectionsTelemetrySupported: z.boolean().optional(),
  desktopStaminaUpgradeTelemetrySupported: z.boolean().optional(),
}) })

interface Owner {
  identity: AnalyticsIdentity
  installationSecret: string
  token?: string
  sessionId?: string
  generation: number
}

interface TurnOwner {
  turn: number
  rootMessageId: MessageId
  owner: Promise<Owner | undefined>
  reference: OrderReference | undefined
  attempted: boolean
  trialRetryStartedAt?: number
  trialTrace?: { generation: number; revision: number; id?: string }
}

interface OutputRecoveryObservation {
  parent: TurnOwner
  startedAt: number
  firstTextReported: boolean
  previousTurn: number
  turn?: number
}

const trialTurnOutcomes = {
  desktop_trial_retry_recovered: 'retry_recovered',
  desktop_trial_retry_exhausted: 'retry_exhausted',
  desktop_trial_retry_other_failure: 'retry_failed',
  desktop_trial_retry_cancelled: 'retry_cancelled',
} as const
type TrialTurnOutcome = typeof trialTurnOutcomes[keyof typeof trialTurnOutcomes] | 'completed' | 'cancelled' | 'failed'

interface OrderReference {
  order: bigint
  serverTime: number
  proof: string
  turnErrorReasonSupported: boolean
  detailedUsageSupported: boolean
  trialTelemetrySupported: boolean
  billingTelemetrySupported: boolean
  responseDiagnosticsSupported: boolean
  technicalSupported: boolean
  issueTrackingSupported: boolean
  connectionsTelemetrySupported: boolean
  staminaUpgradeTelemetrySupported: boolean
}
interface TurnCheckpoint { turn: number; reference: OrderReference | undefined }
interface QueueCapture {
  owner: Promise<Owner | undefined>
  startedAt: number
  reference: OrderReference
  steered: boolean
}

type ToolCategory = 'shell' | 'file' | 'browser' | 'mcp' | 'schedule' | 'other'

interface ToolObservation {
  sidebarTool: string | undefined
  category: ToolCategory
  startedAt: number
}

function toolCategory(name: string): ToolCategory {
  if (name.startsWith('mcp__') || name.startsWith('mcp_')) return 'mcp'
  if (name.startsWith('sidebar_browser_') || name.startsWith('browser_')) return 'browser'
  if (name.startsWith('schedule_')) return 'schedule'
  if (name.startsWith('shell_') || /^(bash|sh|pwsh|powershell|terminal|exec_command|write_stdin)$/.test(name)) return 'shell'
  if (/^(read|write|edit|glob|grep|apply_patch|read_file|write_file|list_files)$/.test(name)) return 'file'
  return 'other'
}

function integrationDimension(toolkit: string): typeof PRODUCT_INTEGRATIONS[number] {
  const slug = toolkit === 'posthog_mcp' ? 'posthog' : toolkit
  return PRODUCT_INTEGRATIONS.find(allowed => allowed === slug) ?? 'other'
}

function durationMs(start: number, end: number): number {
  return Math.min(604800000, Math.max(0, Math.trunc(end - start)))
}

type ResponseFailure = {
  errorCategory: string
  errorReason?: z.infer<typeof eventSchema>['errorReason']
  httpStatus?: number
}

function responseFailure(code: string, issueReason: ReturnType<typeof productIssueReason>): ResponseFailure {
  switch (issueReason) {
    case 'model_listing_failed':
      return { errorCategory: 'service', errorReason: issueReason }
    case 'trial_request_too_large':
      return { errorCategory: 'quota', errorReason: issueReason, httpStatus: 422 }
    case 'trial_image_limits_exceeded':
      return code === 'VERBOO_TRIAL_IMAGE_COUNT_BEFORE_SEND'
        ? { errorCategory: 'request', errorReason: issueReason }
        : { errorCategory: 'request', errorReason: issueReason, httpStatus: 422 }
    case 'trial_exhausted':
      return { errorCategory: 'quota', errorReason: issueReason, httpStatus: 402 }
    case 'context_window_exceeded':
    case 'model_unavailable':
      return { errorCategory: 'request', errorReason: issueReason }
    case 'trial_accounting_pending':
      return { errorCategory: 'service', errorReason: issueReason, httpStatus: 503 }
    case 'request_timeout':
      return { errorCategory: 'timeout', errorReason: issueReason }
    case 'stream_interrupted':
      return { errorCategory: 'connection', errorReason: issueReason }
    case 'request':
      if (code === 'VERBOO_TRIAL_IMAGE_NOT_AVAILABLE' || code === 'VERBOO_TRIAL_PLAN_UNAVAILABLE' || code === 'VERBOO_TRIAL_AUTHORIZATION_CONFLICT') {
        return { errorCategory: issueReason, httpStatus: 409 }
      }
      return { errorCategory: issueReason }
    case 'authentication':
    case 'quota':
    case 'rate_limit':
    case 'connection':
    case 'timeout':
    case 'service':
    case 'empty_response':
    case 'tools':
      return { errorCategory: issueReason }
    default:
      return { errorCategory: 'unknown' }
  }
}

function positiveOrder(value: string | undefined): bigint | undefined {
  if (value === undefined || !/^[1-9][0-9]{0,18}$/.test(value)) return undefined
  const parsed = BigInt(value)
  return parsed <= 9223372036854775807n ? parsed : undefined
}

type GrantedIdentity = AnalyticsIdentity & { consent: NonNullable<AnalyticsIdentity['consent']> }

function allowed(identity: AnalyticsIdentity): identity is GrantedIdentity {
  const consent = identity.consent
  return identity.pendingDecision === null && consent?.enabled === true && consent.decision === 'granted' && Date.parse(consent.expiresAt) > Date.now()
}

function forgetOpening(state: AnalyticsStorage, identity: AnalyticsIdentity, eventId: string): boolean {
  if (eventId === identity.firstOpenEventId) identity.firstOpenEventId = null
  if (eventId !== state.installationFirstOpenEventId) return false
  state.installationFirstOpenEventId = null
  return true
}

function discardPendingForOwner(state: AnalyticsStorage, identity: AnalyticsIdentity): boolean {
  let firstOpenDiscarded = false
  state.pending = state.pending.filter((item) => {
    if (item.owner !== identity.owner) return true
    if (forgetOpening(state, identity, item.eventId)) firstOpenDiscarded = true
    return false
  })
  return firstOpenDiscarded
}

/**
 * Derive a stable opaque UUID for one response without exporting a session ID.
 * @param sessionId - local session identity.
 * @param turn - committed response turn.
 * @returns a deterministic occurrence identity, preserved across restart.
 */
export function responseOperationId(sessionId: string, turn: number): string {
  const b = createHash('sha256').update(`verboo-product-response:1:${sessionId}:${turn}`).digest().subarray(0, 16)
  b[6] = (b.readUInt8(6) & 15) | 80
  b[8] = (b.readUInt8(8) & 63) | 128
  const s = b.toString('hex')
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`
}

function issueOperationId(owner: Owner, sessionId: string, turn: number): string {
  return responseOperationId(`desktop-issue:${owner.identity.secret}:${sessionId}`, turn)
}

/** Host-owned consent, response observation and receipt-checked product outbox. */
export default class VerbooAnalytics extends TypertRemoteService {
  static inject = ['credentials', 'deepseekAccount', 'sessions', 'sessionProjections']
  static Config = Config
  private readonly store: AnalyticsStorageStore
  private readonly deployment
  private readonly http: VerbooHttp
  private readonly config
  private readonly lifetime = new AbortController()
  private readonly tasks = new Set<Promise<void>>()
  private failure: ProductAnalyticsStatus['failure'] = 'none'
  private generation = 0
  private trialTraceGrant: { generation: number; revision: number; expiresAt: number } | undefined
  private refreshing: Promise<void> | undefined
  private draining: Promise<void> | undefined
  private readonly openedOwners = new Set<string>()
  private readonly turnOwners = new WeakMap<Session, TurnOwner>()
  private readonly outputRecoveries = new WeakMap<Session, OutputRecoveryObservation>()
  private readonly turnCheckpoints = new WeakMap<Session, TurnCheckpoint>()
  private readonly firstTextTurns = new WeakMap<Session, {
    turn: number
    attempt?: { id: string; startRevision: number }
    reported: boolean
  }>()
  private readonly toolCalls = new WeakMap<Session, Map<string, ToolObservation>>()
  private readonly modelAttempts = new WeakMap<Session, {
    id: string
    startRevision: number
    startedAt: number
    capture: TurnOwner
  }>()
  private readonly scheduleCalls = new WeakMap<Session, Map<string, {
    feature: ScheduleObservation
    startedAt: number
    capture: TurnOwner
  }>>()
  private readonly loginOwners = new Set<string>()
  private lastReference: OrderReference | undefined
  private readonly queuedItems = new WeakMap<Session, Map<string, QueueCapture>>()
  private loginStart: { attemptId: string; reference: OrderReference | undefined } | undefined

  /** @param ctx - required Host services; no browser state or destination keys. @param config - public deployment configuration. */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'verbooAnalytics', { namespace: 'verbooAnalytics' })
    this.config = Config(config)
    this.deployment = deploymentOf(this.config)
    this.http = new VerbooHttp(this.deployment)
    this.store = new AnalyticsStorageStore(ctx.credentials)
    ctx.on('credentials/record-updated', (key) => {
      if (key !== 'verboo-account/default') return
      this.generation++
    })
    ctx.on('verboo-account/trial-turn-id', (sessionId) => {
      const session = ctx.sessions.get(sessionId)
      const capture = session === undefined ? undefined : this.turnOwners.get(session)
      const trace = capture?.trialTrace
      if (trace === undefined || !this.canTraceTrialTurn(trace)) return undefined
      return trace.id ??= randomUUID()
    })
    ctx.on('verboo-account/trial-retry-started', (sessionId) => {
      if (this.config.surface !== 'desktop') return
      const session = ctx.sessions.get(sessionId)
      const capture = session === undefined ? undefined : this.turnOwners.get(session)
      if (capture?.attempted && capture.reference?.trialTelemetrySupported) capture.trialRetryStartedAt ??= Date.now()
    })
    ctx.on('verboo-account/integration-used', (sessionId, callId, toolkit) => {
      if (this.config.surface !== 'desktop') return
      const session = ctx.sessions.get(sessionId)
      if (session === undefined) return
      const capture = this.turnOwners.get(session)
      if (!capture?.attempted || !capture.reference?.connectionsTelemetrySupported) return
      this.background(this.recordIntegrationUse(session, callId, toolkit, Date.now(), capture))
    }, { global: true })
    ctx.on('verboo-account/login-started', (attemptId) => {
      // Snapshot only a response already received before OAuth starts; a later
      // response must never authorize this attempt retroactively.
      this.loginStart = { attemptId, reference: this.lastReference }
    })
    ctx.on('verboo-account/login-completed', (sessionId, attemptId, startedAt, completedAt) => {
      if (this.loginStart?.attemptId !== attemptId) return
      const start = this.loginStart
      this.loginStart = undefined
      if (start.reference === undefined) return
      if (this.loginOwners.has(sessionId)) return
      this.loginOwners.add(sessionId)
      this.background(this.completedLogin(sessionId, startedAt, completedAt, start.reference)
        .finally(() => { this.loginOwners.delete(sessionId) }))
    })
    ctx.effect(() => async () => {
      this.generation++
      this.lifetime.abort()
      await Promise.all(this.tasks)
    }, 'Verboo optional analytics lifetime')
  }

  async [Service.init](): Promise<void> {
    const projection = await this.ctx.sessionProjections.register(productResponseProjection)
    this.ctx.on('agent/created', ({ agent, source }) => {
      if (source !== 'resume') return undefined
      const interruption = projection.stateOf(agent.session).interruptedTurn
      if (interruption !== null) this.observeInterruption(agent.session.id, interruption.turn, interruption.lastEventAt)
      return undefined
    }, { global: true })
    this.ctx.on('session/interruption-observed', ({ sessionId, turn, lastEventAt }) => {
      this.observeInterruption(sessionId, turn, lastEventAt)
    })
    this.ctx.on('session/event', (session, event) => {
      const facts = projection.stateOf(session)
      if (event.type === 'agent/inbox/spliced' && this.config.surface === 'desktop' && facts.root) {
        const reference = this.lastReference
        for (const message of event.data.inserted) {
          if (message.source.kind !== 'user') continue
          const items = this.queuedItems.get(session) ?? new Map<string, QueueCapture>()
          const existing = items.get(message.id)
          if (existing !== undefined) {
            if (event.data.target === 'next-step') existing.steered = true
            continue
          }
          if (event.data.target !== 'next-turn' || !facts.stepped || facts.turn === null ||
            reference?.detailedUsageSupported !== true) continue
          items.set(message.id, { owner: this.owner().catch(() => undefined),
            startedAt: event.time, reference, steered: false })
          this.queuedItems.set(session, items)
        }
      }
      if (event.type === 'turn/start') {
        this.turnCheckpoints.set(session, { turn: event.data.turn, reference: this.lastReference })
        this.firstTextTurns.set(session, { turn: event.data.turn, reported: false })
        this.scheduleCalls.set(session, new Map())
        if (this.config.surface === 'desktop') this.toolCalls.set(session, new Map())
        return
      }
      if (event.type === 'user/message' && event.data.source.kind === 'verboo-output-recovery') {
        const recovery = this.outputRecoveries.get(session)
        const { parentTurn, root } = event.data.source
        if (recovery && facts.turn === recovery.previousTurn + 1
          && parentTurn === recovery.previousTurn && root === recovery.parent.rootMessageId) {
          recovery.turn = facts.turn
        }
        return
      }
      if (event.type === 'user/message' && event.data.source.kind === 'user' && facts.root && facts.turn !== null) {
        this.outputRecoveries.delete(session)
        if (this.turnOwners.get(session)?.turn !== facts.turn) {
          const checkpoint = this.turnCheckpoints.get(session)
          const owner = this.owner().catch((_error: unknown) => {
            this.failure = 'storage'
            this.ctx.logger.warn('Optional product analytics could not capture response identity', { code: 'identity_unavailable' })
            return undefined
          })
          this.background(owner.then(() => {}))
          const capture: TurnOwner = { turn: facts.turn, rootMessageId: event.data.id, owner, attempted: false,
            reference: checkpoint?.turn === facts.turn ? checkpoint.reference : undefined }
          const grant = this.trialTraceGrant
          if (grant !== undefined && capture.reference?.trialTelemetrySupported && this.canTraceTrialTurn(grant)) {
            capture.trialTrace = { generation: grant.generation, revision: grant.revision }
          }
          this.turnOwners.set(session, capture)
          // The live agent opens the step before it writes the admitted user message.
          if (facts.stepped) this.background(this.responseAttempt(session, facts.turn, facts.startedAt, event.time, capture))
        }
        return
      }
      if (event.type === 'step/start' && facts.root && facts.human) {
        const capture = this.turnOwners.get(session)
        if (capture?.turn === event.data.turn) {
          this.background(this.responseAttempt(session, event.data.turn, facts.startedAt, event.time, capture))
        }
        return
      }
      if (event.type === 'tool/call' && this.config.surface === 'desktop' && facts.root && facts.human && facts.stepped && event.data.turn === facts.turn) {
        const capture = this.turnOwners.get(session)
        const tools = this.toolCalls.get(session)
        const sidebarTool = observesSidebarOutcome(event.data.name) ? event.data.name : undefined
        if (tools !== undefined && tools.size < 1000 && (sidebarTool !== undefined || capture?.reference?.technicalSupported)) {
          tools.set(event.data.callId, { sidebarTool, category: toolCategory(event.data.name), startedAt: event.time })
        }
        const feature = scheduleObservation(event.data.name, event.data.arguments)
        const calls = this.scheduleCalls.get(session)
        if (feature !== undefined && capture?.turn === facts.turn && calls !== undefined &&
          calls.size < 1000 && !calls.has(event.data.callId)) {
          calls.set(event.data.callId, { feature, startedAt: facts.startedAt, capture })
          this.background(this.scheduleEvent(session, event.seq, event.time, facts.startedAt, feature, 'started', capture))
        }
        return
      }
      if (event.type === 'tool/result' && this.config.surface !== 'dashboard' && facts.root && facts.human && facts.stepped && event.data.turn === facts.turn) {
        const calls = this.scheduleCalls.get(session)
        const scheduled = calls?.get(event.data.message.toolCallId)
        if (scheduled !== undefined) {
          calls?.delete(event.data.message.toolCallId)
          const outcome = scheduleOutcome(event.data.message)
          if (outcome !== undefined) {
            this.background(this.scheduleEvent(session, event.seq, event.time,
              scheduled.startedAt, scheduled.feature, outcome, scheduled.capture))
          }
        }
        const capture = this.turnOwners.get(session)
        const tools = this.toolCalls.get(session)
        const observation = tools?.get(event.data.message.toolCallId)
        tools?.delete(event.data.message.toolCallId)
        if (capture?.turn === event.data.turn) {
          const outcome = toolOutcome(event.data.message, observation?.sidebarTool)
          this.background(this.completedTool(session, event.seq, event.time, facts.startedAt, outcome, capture, observation))
        }
        return
      }
      if (event.type !== 'turn/end') return
      const capture = this.turnOwners.get(session)
      const recovery = this.outputRecoveries.get(session)
      const firstTextReported = this.firstTextTurns.get(session)?.reported === true
      this.outputRecoveries.delete(session)
      this.turnOwners.delete(session)
      this.turnCheckpoints.delete(session)
      this.firstTextTurns.delete(session)
      this.scheduleCalls.delete(session)
      this.toolCalls.delete(session)
      this.modelAttempts.delete(session)
      if (this.config.surface === 'desktop' && facts.root && facts.human && capture?.turn === event.data.turn) {
        const { reason, turn } = event.data
        if (reason.kind === 'error' && (facts.stepped || capture.reference?.issueTrackingSupported)) {
          const { code, message, status } = reason.error
          const issueReason = productIssueReason(code, message)
          const failure = responseFailure(code, issueReason)
          if (status !== undefined && Number.isInteger(status) && status >= 400 && status <= 599) {
            failure.httpStatus = status
            if (failure.errorCategory === 'unknown') {
              failure.errorCategory = status === 429 ? 'rate_limit' : status >= 500 ? 'service' : 'request'
            }
          }
          this.background(this.failedResponse(session, turn, facts.startedAt, event.time, capture, failure, issueReason))
        } else if (reason.kind === 'max-tokens' && facts.stepped) {
          this.outputRecoveries.set(session, { parent: capture, startedAt: facts.startedAt, firstTextReported, previousTurn: turn })
          if (capture.reference?.responseDiagnosticsSupported) {
            this.background(this.outputLimited(session, turn, facts.startedAt, event.time, capture))
          }
        } else if (capture.reference?.technicalSupported && (reason.kind === 'aborted' || reason.kind === 'blocked')) {
          const feature = reason.kind === 'aborted' ? 'desktop_turn_cancelled' : 'desktop_turn_blocked'
          this.background(this.technicalTiming(session, turn, feature,
            reason.kind === 'aborted' ? 'cancelled' : 'failed', facts.startedAt, event.time, capture))
        }
      }
      if (capture?.turn === event.data.turn) {
        const { reason } = event.data
        const completed = facts.completedTurn === event.data.turn
        let outcome: TrialTurnOutcome = completed ? 'completed' : reason.kind === 'aborted' ? 'cancelled' : 'failed'
        if (capture.trialRetryStartedAt !== undefined) {
          const feature = completed ? 'desktop_trial_retry_recovered'
            : reason.kind === 'aborted' ? 'desktop_trial_retry_cancelled'
              : reason.kind === 'error' && reason.error.code === 'VERBOO_TRIAL_ACCOUNTING_PENDING' ? 'desktop_trial_retry_exhausted'
                : 'desktop_trial_retry_other_failure'
          this.background(this.trialRetryOutcome(session, facts.startedAt, capture.trialRetryStartedAt, event.time, capture, feature))
          outcome = trialTurnOutcomes[feature]
        }
        const trace = capture.trialTrace
        if (trace?.id !== undefined) this.background(this.reportTrialTurn(capture, { ...trace, id: trace.id }, outcome))
      }
      if (this.config.surface === 'dashboard') return
      if (facts.completedTurn === event.data.turn && capture?.turn === event.data.turn) {
        this.background(this.completed(session, event.data.turn, facts, event.time, capture))
      } else if (recovery?.turn === event.data.turn && facts.stepped) {
        if (event.data.reason.kind === 'max-tokens') {
          delete recovery.turn
          recovery.previousTurn = event.data.turn
          this.outputRecoveries.set(session, recovery)
        } else if (event.data.reason.kind === 'completed' && facts.response && facts.modality === 'verboo_gateway') {
          this.background(this.completed(session, recovery.parent.turn, {
            modality: facts.modality, startedAt: recovery.startedAt, durationMs: durationMs(recovery.startedAt, event.time),
          }, event.time, recovery.parent))
        }
      }
    })
    this.ctx.on('agent/inbox/claimed', ({ agent, message }) => {
      this.finishQueueItem(agent.session, message.id, 'claimed')
    }, { global: true })
    this.ctx.on('agent/inbox/discarded', ({ agent, message }) => {
      if (!this.queuedItems.get(agent.session)?.has(message.id)) return
      // Editing or promoting a queue item can remove and reinsert the same ID
      // synchronously. Only an item that is still absent was removed.
      queueMicrotask(() => {
        if (this.lifetime.signal.aborted ||
          [...agent.inbox.nextTurn, ...agent.inbox.nextStep].some(item => item.id === message.id)) return
        this.finishQueueItem(agent.session, message.id, 'discarded')
      })
    }, { global: true })
    this.ctx.on('agent/assistant-stream', ({ agent, frame }) => {
      if (this.config.surface !== 'desktop') return
      const session = agent.session
      if (frame.type === 'start') {
        const capture = this.turnOwners.get(session)
        if (capture?.turn === frame.turn && capture.reference?.technicalSupported) {
          this.modelAttempts.set(session, { id: frame.attemptId, startRevision: frame.revision, startedAt: Date.now(), capture })
        }
      } else if (frame.type === 'end') {
        const attempt = this.modelAttempts.get(session)
        if (attempt?.id === frame.attemptId && frame.revision > attempt.startRevision) {
          this.modelAttempts.delete(session)
          const outcome = frame.outcome.kind === 'abandoned' ? 'cancelled'
            : frame.outcome.eventType === 'assistant/message' ? 'completed' : 'failed'
          this.background(this.technicalTiming(session, attempt.startRevision, 'desktop_model_attempt', outcome,
            attempt.startedAt, Date.now(), attempt.capture))
        }
      }
      const state = this.firstTextTurns.get(session)
      if (state === undefined || state.reported) return
      if (frame.type === 'start') {
        if (frame.turn === state.turn) state.attempt = { id: frame.attemptId, startRevision: frame.revision }
        return
      }
      // A revision orders individual frames. Only the attempt ID stays fixed.
      if (frame.type !== 'chunk' || frame.attemptId !== state.attempt?.id || frame.revision <= state.attempt.startRevision ||
        frame.chunk.type !== 'text-delta' || frame.chunk.text.length === 0) return
      const facts = projection.stateOf(session)
      const capture = this.turnOwners.get(session)
      if (!facts.root || !facts.stepped || facts.turn !== state.turn) return
      if (facts.human && capture?.turn === state.turn) {
        state.reported = true
        this.background(this.firstText(session, state.turn, facts.startedAt, frame.time, capture))
      } else {
        const recovery = this.outputRecoveries.get(session)
        if (recovery?.turn === state.turn && !recovery.firstTextReported) {
          state.reported = true
          recovery.firstTextReported = true
          this.background(this.firstText(session, recovery.parent.turn, recovery.startedAt, frame.time, recovery.parent))
        }
      }
    }, { global: true })
    this.ctx.effect(() => {
      const timer = setInterval(() => { this.background(this.tick()) }, this.config.retryIntervalMs)
      timer.unref()
      return () => { clearInterval(timer) }
    }, 'Verboo optional analytics retry')
    this.background(this.tick())
  }

  private background(work: Promise<void>): void {
    const task = work.catch((error: unknown) => {
      this.failure = error instanceof AccountRequestError ? 'unavailable' : 'storage'
      this.ctx.logger.warn('Optional product analytics unavailable', { code: this.failure })
    }).finally(() => { this.tasks.delete(task) })
    this.tasks.add(task)
  }

  private async owner(): Promise<Owner | undefined> {
    const generation = this.generation
    const session = await this.ctx.deepseekAccount.getPlatformSession()
    if (!this.isGenerationCurrent(generation)) return undefined
    if (session !== null && session.userId === null) return undefined
    const { identity, installationSecret } = await this.store.select(session?.userId ?? undefined)
    if (!this.isGenerationCurrent(generation)) return undefined
    const token = session === null ? undefined : await this.ctx.deepseekAccount.resolveToken(this.deployment.routerBaseURL)
    if (session !== null && token === undefined) return undefined
    if (!this.isGenerationCurrent(generation)) return undefined
    return {
      identity, installationSecret, generation,
      ...(token === undefined ? {} : { token }),
      ...(session?.sessionId === undefined ? {} : { sessionId: session.sessionId }),
    }
  }

  private async current(owner: Owner): Promise<boolean> {
    if (!this.isGenerationCurrent(owner.generation)) return false
    const session = await this.ctx.deepseekAccount.getPlatformSession()
    return this.isGenerationCurrent(owner.generation) && owner.sessionId === session?.sessionId &&
      (session === null ? owner.identity.owner.startsWith('anonymous:') : session.userId === owner.identity.owner)
  }

  private isGenerationCurrent(generation: number): boolean {
    return generation === this.generation && !this.lifetime.signal.aborted
  }

  private headers(owner: Owner): Headers {
    const headers = new Headers({ 'Content-Type': 'application/json', 'X-Verboo-Analytics-Scope': owner.identity.secret })
    if (this.config.surface !== 'dashboard') headers.set('X-Verboo-Analytics-Installation', owner.installationSecret)
    if (owner.token !== undefined) headers.set('Authorization', `Bearer ${owner.token}`)
    return headers
  }

  private async request(owner: Owner, path: string, method = 'GET', body?: string): Promise<unknown> {
    if (!(await this.current(owner))) throw new AccountRequestError('request_cancelled')
    const headers = this.headers(owner)
    if (this.config.surface === 'desktop' && path === '/api/analytics/product-consent') {
      headers.set('X-Verboo-Analytics-Turn-Error-Reason', '1')
      headers.set('X-Verboo-Analytics-Detailed-Usage', '1')
      headers.set('X-Verboo-Analytics-Desktop-Trial-Telemetry', '1')
      headers.set('X-Verboo-Analytics-Desktop-Billing-Telemetry', '1')
      headers.set('X-Verboo-Analytics-Desktop-Response-Diagnostics', '1')
      headers.set('X-Verboo-Analytics-Desktop-Technical', '1')
      headers.set('X-Verboo-Analytics-Desktop-Issues', '1')
      headers.set('X-Verboo-Analytics-Desktop-Connections-Telemetry', '1')
      headers.set('X-Verboo-Analytics-Desktop-Stamina-Upgrade-Telemetry', '1')
    }
    const value = await this.http.request(this.deployment.apiOrigin + path, {
      method, headers, signal: AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(8000)]),
      ...(body === undefined ? {} : { body }),
    }, operation())
    if (!(await this.current(owner))) throw new AccountRequestError('request_cancelled')
    return value
  }

  private async synchronize(): Promise<void> {
    const owner = await this.owner()
    if (owner === undefined) return
    let response = consentResponse.parse(await this.request(owner, '/api/analytics/product-consent')).data
    const decision = owner.identity.pendingDecision
    if (decision !== null) {
      const revision = owner.identity.pendingRevision ?? 0
      // An offline grant cannot overwrite a newer refusal from another client.
      // A refusal may adopt a fresh revision because it only restricts collection.
      if (decision === 'denied' || response.revision === revision) {
        const confirmed = consentResponse.parse(await this.request(owner, '/api/analytics/product-consent', 'PUT', JSON.stringify({
          decision, revision: decision === 'denied' ? response.revision : revision, policyVersion: 1,
        }))).data
        if (confirmed.decision !== decision) throw new AccountRequestError('contract_error')
        response = confirmed
      }
    }
    const {
      serverTime, serverOrder, serverProof, region: _region, regionalDefault: _regionalDefault,
      desktopAcquisitionSupported: _desktopAcquisitionSupported, desktopTurnErrorReasonSupported,
      desktopDetailedUsageSupported, desktopTrialTelemetrySupported, desktopBillingTelemetrySupported, desktopResponseDiagnosticsSupported,
      desktopTechnicalSupported, desktopIssueTrackingSupported, desktopConnectionsTelemetrySupported,
      desktopStaminaUpgradeTelemetrySupported,
      ...consent
    } = response
    // The server supplies this separately from the persisted consent. Missing
    // or invalid references disable login observation on older backends.
    const order = positiveOrder(serverOrder)
    const reference = serverTime === undefined || order === undefined || serverProof === undefined ||
      serverProof.split('.')[1] !== String(order) ? undefined : {
        order, serverTime: Date.parse(serverTime), proof: serverProof,
        turnErrorReasonSupported: desktopTurnErrorReasonSupported === true,
        detailedUsageSupported: desktopDetailedUsageSupported === true,
        trialTelemetrySupported: desktopTrialTelemetrySupported === true,
        billingTelemetrySupported: desktopBillingTelemetrySupported === true,
        responseDiagnosticsSupported: desktopResponseDiagnosticsSupported === true,
        technicalSupported: desktopTechnicalSupported === true,
        issueTrackingSupported: desktopIssueTrackingSupported === true,
        connectionsTelemetrySupported: desktopConnectionsTelemetrySupported === true,
        staminaUpgradeTelemetrySupported: desktopStaminaUpgradeTelemetrySupported === true,
      }
    const next = { ...consent, ...(reference === undefined ? {} : { referenceProof: reference.proof }) }
    const outcome = { committed: false, firstOpenDiscarded: false }
    await this.store.update((state) => {
      const identity = state.contexts.find(item => item.owner === owner.identity.owner)
      if (identity === undefined || identity.pendingDecision !== decision || owner.generation !== this.generation) return
      outcome.committed = true
      identity.consent = next
      identity.pendingDecision = null
      identity.pendingRevision = null
      if (next.decision !== 'granted') outcome.firstOpenDiscarded = discardPendingForOwner(state, identity)
      else state.pending = state.pending.filter((item) => {
        if (item.owner !== identity.owner) return true
        try {
          const raw: unknown = JSON.parse(item.json)
          if (raw !== null && typeof raw === 'object' && !Array.isArray(raw) &&
            (raw as { schemaVersion?: unknown }).schemaVersion === 1 && !('consentProof' in raw)) {
            // Events from an older collector cannot prove prior consent.
            if (forgetOpening(state, identity, item.eventId)) outcome.firstOpenDiscarded = true
            state.lost++
            return false
          }
          const retained = eventSchema.parse(raw).consentRevision === next.revision
          if (!retained && forgetOpening(state, identity, item.eventId)) outcome.firstOpenDiscarded = true
          return retained
        }
        catch (_error) { return true } // Invalid pending bytes remain visible and are never sent.
      })
    })
    // Use the proof for a turn or a login only after the corresponding consent
    // belongs to the current owner and has been committed.
    if (!outcome.committed || !(await this.current(owner))) return
    this.lastReference = reference
    this.trialTraceGrant = this.config.surface === 'desktop' && owner.token !== undefined &&
      next.decision === 'granted' && next.enabled && reference?.trialTelemetrySupported
      ? { generation: owner.generation, revision: next.revision, expiresAt: Date.parse(next.expiresAt) }
      : undefined
    if (outcome.firstOpenDiscarded || next.decision !== 'granted' || !next.enabled) this.openedOwners.delete(owner.identity.owner)
    this.failure = 'none'
    if (next.decision !== 'granted' || !next.enabled) return
    // Re-read the stored grant after synchronization, but never adopt a new
    // account or login session that appeared while the request was in flight.
    const captured = await this.owner()
    if (captured === undefined || captured.generation !== owner.generation ||
      captured.identity.owner !== owner.identity.owner || captured.sessionId !== owner.sessionId ||
      captured.identity.consent?.revision !== next.revision || !allowed(captured.identity)) return
    const identity = captured.identity.owner
    if (this.openedOwners.has(identity)) return
    this.openedOwners.add(identity)
    this.background(this.recordOpening(captured, reference))
  }

  private async recordOpening(owner: Owner, reference: OrderReference | undefined): Promise<void> {
    let opened = false
    try {
      opened = await this.opened(owner, reference)
    } finally {
      if (!opened) this.openedOwners.delete(owner.identity.owner)
    }
  }

  private async completedLogin(sessionId: string, startedAt: number, completedAt: number, reference: OrderReference): Promise<void> {
    if (!Number.isFinite(startedAt) || !Number.isFinite(completedAt) || startedAt < 0 ||
      !Number.isFinite(reference.serverTime) || completedAt < startedAt || completedAt > Date.now()) return
    const initial = await this.ctx.deepseekAccount.getPlatformSession()
    if (initial?.sessionId !== sessionId) return
    // The profile supplies the canonical account; this remains background work
    // and never delays or changes the committed OAuth result.
    await this.ctx.deepseekAccount.getProfile({ version: this.config.appVersion, locale: 'en', timezoneOffsetSeconds: 0 })
    const original = await this.owner()
    if (original === undefined || original.sessionId !== sessionId) return
    await this.refresh()
    const current = await this.owner()
    if (current === undefined || current.generation !== original.generation || current.sessionId !== sessionId ||
      current.identity.owner !== original.identity.owner || !allowed(current.identity) ||
      !this.consentPrecedesReference(current.identity, reference) ||
      Date.parse(current.identity.consent.decidedAt) >= startedAt ||
      Date.parse(current.identity.consent.expiresAt) <= completedAt) return
    await this.enqueue('product_login_completed',
      reference.technicalSupported ? { durationMs: durationMs(startedAt, completedAt) } : {},
      completedAt, responseOperationId(`login:${sessionId}`, 0), startedAt, current, reference.proof)
  }

  private async refresh(): Promise<void> {
    this.refreshing ??= this.synchronize().finally(() => { this.refreshing = undefined })
    await this.refreshing
  }

  /**
   * Read the product analytics preference and queue status for the current identity.
   * @returns preference for the current identity; unavailable does not grant collection.
   */
  @Remote
  async status(): Promise<ProductAnalyticsStatus> {
    try { await this.refresh() } catch (error) {
      this.failure = error instanceof AccountRequestError ? 'unavailable' : 'storage'
    }
    try { return await this.localStatus() }
    catch (_error) { return { consent: null, pending: 0, lost: 0, failure: 'storage' } }
  }

  /**
   * Persist an explicit choice. Refusal blocks locally before any network call.
   * @param decision - product-only choice, independent of advertising.
   * @returns confirmed preference, or a fixed failure without credentials.
   */
  @Remote
  async choose(decision: 'granted' | 'denied'): Promise<ProductConsentResult> {
    try {
      const owner = await this.owner()
      if (owner === undefined || !(await this.current(owner))) return { ok: false, code: 'account_changed' }
      // Fence any in-flight grant before persisting a newer explicit choice.
      owner.generation = ++this.generation
      const discarded = { firstOpen: false }
      const previousRefresh = this.refreshing
      await this.store.update((state) => {
        if (owner.generation !== this.generation) return
        const identity = state.contexts.find(item => item.owner === owner.identity.owner)
        if (identity === undefined) throw new Error('product_analytics_identity_unavailable')
        identity.pendingDecision = decision
        identity.pendingRevision = identity.consent?.revision ?? 0
        // New consent cannot resurrect an older pending grant's events.
        discarded.firstOpen = discardPendingForOwner(state, identity)
      })
      if (discarded.firstOpen || decision === 'denied') this.openedOwners.delete(owner.identity.owner)
      if (previousRefresh) await previousRefresh.catch(() => {}) // Its result is fenced; the new choice still needs a fresh read.
      if (!(await this.current(owner))) return { ok: false, code: 'account_changed' }
      await this.refresh()
      if (!(await this.current(owner))) return { ok: false, code: 'account_changed' }
      const selected = await this.store.read()
      if (selected.contexts.find(item => item.owner === owner.identity.owner)?.pendingDecision != null) await this.refresh()
      const status = await this.localStatus(owner)
      if (!(await this.current(owner))) return { ok: false, code: 'account_changed' }
      if (status.consent?.decision !== decision) return { ok: false, code: 'unavailable' }
      return { ok: true, status }
    } catch (error) {
      this.failure = error instanceof AccountRequestError ? 'unavailable' : 'storage'
      return { ok: false, code: this.failure }
    }
  }

  private async localStatus(captured?: Owner): Promise<ProductAnalyticsStatus> {
    const owner = captured ?? await this.owner()
    const state = await this.store.read()
    const identity = state.contexts.find(item => item.owner === owner?.identity.owner)
    const consent = identity?.pendingDecision === 'denied' && identity.consent !== null
      ? { ...identity.consent, decision: 'denied' as const }
      : identity?.consent ?? null
    return {
      consent, pending: state.pending.filter(item => item.owner === owner?.identity.owner).length,
      lost: state.lost, failure: this.failure,
    }
  }

  private async enqueue(
    name: z.infer<typeof eventSchema>['name'], details: Record<string, string | number>, occurrence: number, eventId: string,
    startedAt: number, owner: Owner, consentProof: string, observedIssue?: string,
  ): Promise<void> {
    if (!allowed(owner.identity)) return
    const consent = owner.identity.consent
    if (startedAt < Date.parse(consent.decidedAt) ||
      !/^v1\.[1-9][0-9]{0,18}\.[a-f0-9]{64}$/.test(consentProof)) return
    const loginSessionId = name === 'product_login_completed' ? owner.sessionId : undefined
    const json = JSON.stringify({ schemaVersion: 1, eventId, name, consentRevision: consent.revision, consentProof,
      occurredAt: new Date(occurrence).toISOString(), surface: this.config.surface,
      os: platform() === 'darwin' ? 'macos' : platform() === 'win32' ? 'windows' : platform() === 'linux' ? 'linux' : 'other',
      appVersion: this.config.appVersion, ...details })
    eventSchema.parse(JSON.parse(json))
    await this.store.update((state) => {
      const identity = state.contexts.find(item => item.owner === owner.identity.owner)
      if (identity === undefined || !allowed(identity) || identity.consent.revision !== consent.revision ||
        owner.generation !== this.generation) return
      // The shared credentials lock makes first-open and login idempotent even
      // when multiple Hosts observe the same installation at the same time.
      if (name === 'product_first_open_observed' && state.installationFirstOpenEventId !== null && state.installationFirstOpenEventId !== undefined) return
      if (loginSessionId !== undefined && identity.observedLogin === loginSessionId) return
      const resumedInterruption = details.feature === 'desktop_turn_interrupted'
      if (resumedInterruption && identity.observedInterruptions?.includes(eventId)) return
      if (observedIssue !== undefined && identity.observedIssues?.includes(observedIssue)) return
      if (state.pending.some(item => item.eventId === eventId)) return
      if (state.pending.length === 1000) { state.lost++; this.failure = 'storage'; return }
      state.pending.push({ eventId, owner: identity.owner, json, attempts: 0, nextAttemptAt: 0 })
      if (resumedInterruption) identity.observedInterruptions = [...(identity.observedInterruptions ?? []).slice(-255), eventId]
      if (observedIssue !== undefined) identity.observedIssues = [...(identity.observedIssues ?? []).slice(-511), observedIssue]
      if (name === 'product_first_open_observed') {
        identity.firstOpenEventId = eventId
        state.installationFirstOpenEventId = eventId
      }
      if (loginSessionId !== undefined) identity.observedLogin = loginSessionId
    })
  }

  private async currentCaptureOwner(capture: Pick<TurnOwner, 'owner' | 'reference'>): Promise<{ owner: Owner; reference: OrderReference } | undefined> {
    const reference = capture.reference
    if (reference === undefined) return undefined
    const original = await capture.owner
    const current = await this.owner()
    if (original === undefined || current === undefined || !allowed(original.identity) ||
      original.generation !== current.generation || original.identity.owner !== current.identity.owner ||
      original.sessionId !== current.sessionId || original.identity.consent.revision !== current.identity.consent?.revision ||
      !this.consentPrecedesReference(original.identity, reference)) return undefined
    return { owner: current, reference }
  }

  private canTraceTrialTurn(trace: { generation: number; revision: number }): boolean {
    const grant = this.trialTraceGrant
    return grant !== undefined && this.isGenerationCurrent(trace.generation) &&
      grant.generation === trace.generation && grant.revision === trace.revision && grant.expiresAt > Date.now()
  }

  private async reportTrialTurn(
    capture: TurnOwner, trace: { generation: number; revision: number; id: string }, outcome: TrialTurnOutcome,
  ): Promise<void> {
    if (!this.canTraceTrialTurn(trace)) return
    const current = await this.currentCaptureOwner(capture)
    if (current?.owner.token === undefined || !this.canTraceTrialTurn(trace)) return
    // This endpoint writes diagnostic logs only. It does not receive the
    // product event, installation identifier or any local Session identity.
    await this.http.request(this.deployment.routerBaseURL.replace(/\/$/, '') + '/client-diagnostics/trial-turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${current.owner.token}` },
      body: JSON.stringify({ turnId: trace.id, outcome }),
      signal: this.lifetime.signal,
    }, operation(), true, 1500).catch(() => {})
  }

  private async completed(session: Session, turn: number,
    facts: Pick<ProductResponseState, 'modality' | 'startedAt' | 'durationMs'>, at: number, capture: TurnOwner,
  ): Promise<void> {
    const current = await this.currentCaptureOwner(capture)
    if (current === undefined) return
    const id = responseOperationId(session.id, turn)
    await this.enqueue('product_response_completed', {
      operationId: id, modality: facts.modality, outcome: 'completed', durationMs: facts.durationMs,
    }, at, id, facts.startedAt, current.owner, current.reference.proof)
  }

  private async firstText(session: Session, turn: number, startedAt: number, at: number, capture: TurnOwner): Promise<void> {
    const current = await this.currentCaptureOwner(capture)
    if (current === undefined) return
    const id = responseOperationId(`first-text:${session.id}`, turn)
    const durationMs = Math.min(604800000, Math.max(0, Math.trunc(at - startedAt)))
    await this.enqueue('product_first_text_observed', { operationId: id, outcome: 'completed', durationMs }, at, id, startedAt, current.owner, current.reference.proof)
  }

  private async trialRetryOutcome(
    session: Session, startedAt: number, retryStartedAt: number, at: number, capture: TurnOwner, feature: ProductFeature,
  ): Promise<void> {
    const current = await this.currentCaptureOwner(capture)
    if (current === undefined) return
    const outcome = feature === 'desktop_trial_retry_recovered' ? 'completed'
      : feature === 'desktop_trial_retry_cancelled' ? 'cancelled' : 'failed'
    const id = responseOperationId(`trial-retry:${session.id}`, capture.turn)
    await this.enqueue('product_feature_used', { feature, outcome }, at, id, startedAt, current.owner, current.reference.proof)
    if (current.reference.technicalSupported) {
      await this.technicalTiming(session, capture.turn, 'desktop_trial_retry_wait', outcome, retryStartedAt, at, capture)
    }
  }

  private async recordIntegrationUse(session: Session, callId: string, toolkit: string, at: number, capture: TurnOwner): Promise<void> {
    const current = await this.currentCaptureOwner(capture)
    if (!current?.owner.sessionId) return
    const id = responseOperationId(`integration:${session.id}:${callId}`, capture.turn)
    const integration = integrationDimension(toolkit)
    await this.enqueue('product_feature_used', { feature: 'integration_used', outcome: 'completed', integration },
      at, id, at, current.owner, current.reference.proof)
  }

  private async completedTool(
    session: Session, seq: number, at: number, startedAt: number, outcome: ToolOutcome, capture: TurnOwner,
    observation: ToolObservation | undefined,
  ): Promise<void> {
    const current = await this.currentCaptureOwner(capture)
    if (current === undefined) return
    const id = responseOperationId(`tool:${session.id}`, seq)
    await this.enqueue('product_feature_used', { feature: 'tool', outcome,
      ...(current.reference.technicalSupported && observation !== undefined ? {
        toolCategory: observation.category, durationMs: durationMs(observation.startedAt, at),
      } : {}),
    },
    at, id, startedAt, current.owner, current.reference.proof)
    if (observation?.sidebarTool !== undefined) {
      const browserId = responseOperationId(`browser-tool:${session.id}`, seq)
      await this.enqueue('product_feature_used', { feature: 'browser', outcome },
        at, browserId, startedAt, current.owner, current.reference.proof)
    }
  }

  private async scheduleEvent(session: Session, seq: number, at: number, startedAt: number, feature: ScheduleObservation,
    outcome: 'started' | 'completed' | 'failed', capture: TurnOwner): Promise<void> {
    const current = await this.currentCaptureOwner(capture)
    if (current === undefined) return
    const id = responseOperationId(`schedule:${session.id}`, seq)
    await this.enqueue('product_feature_used', { feature, outcome }, at, id, startedAt, current.owner, current.reference.proof)
    if (feature === 'schedule_create') {
      const timingId = responseOperationId(`schedule-rrule:${session.id}`, seq)
      await this.enqueue('product_feature_used', { feature: 'schedule_rrule', outcome }, at, timingId, startedAt, current.owner, current.reference.proof)
    }
  }

  private finishQueueItem(session: Session, messageId: string, disposition: 'claimed' | 'discarded'): void {
    const items = this.queuedItems.get(session)
    if (items === undefined) return
    const item = items.get(messageId)
    if (item === undefined) return
    items.delete(messageId)
    const feature = disposition === 'discarded' ? 'queue_item_removed'
      : item.steered ? 'queue_item_sent_now' : 'queue_item_sent_automatically'
    const at = Date.now()
    this.background((async () => {
      const current = await this.currentCaptureOwner(item)
      if (current === undefined) return
      await this.enqueue('product_feature_used', { feature, outcome: 'completed' }, at,
        responseOperationId(`queue-outcome:${session.id}:${messageId}`, 0), item.startedAt, current.owner, current.reference.proof)
      if (current.reference.technicalSupported) {
        const id = responseOperationId(`queue-wait:${session.id}:${messageId}`, 0)
        await this.enqueue('product_feature_used', {
          feature: 'desktop_queue_wait', outcome: disposition === 'claimed' ? 'completed' : 'cancelled',
          operationId: id, durationMs: durationMs(item.startedAt, at),
        }, at, id, item.startedAt, current.owner, current.reference.proof)
      }
    })())
  }

  private async responseAttempt(session: Session, turn: number, startedAt: number, at: number, capture: TurnOwner): Promise<void> {
    if (this.config.surface !== 'desktop' || capture.attempted) return
    capture.attempted = true
    const current = await this.currentCaptureOwner(capture)
    if (current === undefined) return
    const id = responseOperationId(`response-attempt:${session.id}`, turn)
    await this.enqueue('product_feature_used', { feature: 'desktop_response_attempt', outcome: 'started' },
      at, id, startedAt, current.owner, current.reference.proof)
  }

  private async outputLimited(session: Session, turn: number, startedAt: number, at: number, capture: TurnOwner): Promise<void> {
    const current = await this.currentCaptureOwner(capture)
    if (current === undefined) return
    const id = responseOperationId(`response-output-limit:${session.id}`, turn)
    await this.enqueue('product_feature_used', { feature: 'desktop_response_output_limit', outcome: 'completed',
      ...(current.reference.technicalSupported ? { durationMs: durationMs(startedAt, at) } : {}),
      ...(current.reference.issueTrackingSupported ? {
        issueReason: 'output_limit', operationId: issueOperationId(current.owner, session.id, turn),
      } : {}),
    },
    at, id, startedAt, current.owner, current.reference.proof)
  }

  private observeInterruption(sessionId: SessionId, turn: number, lastEventAt: number): void {
    const reference = this.lastReference
    const at = Date.now()
    if (this.config.surface !== 'desktop' || !reference?.technicalSupported || at - lastEventAt > 604800000) return
    this.background(this.interruptedTurn(sessionId, turn, at, reference))
  }

  private async interruptedTurn(sessionId: SessionId, turn: number, at: number, reference: OrderReference): Promise<void> {
    const current = await this.currentCaptureOwner({ owner: this.owner(), reference })
    if (current === undefined) return
    const id = responseOperationId(`interrupted:${current.owner.identity.secret}:${sessionId}`, turn)
    await this.enqueue('product_feature_used', {
      feature: 'desktop_turn_interrupted', outcome: 'failed',
      ...(current.reference.issueTrackingSupported
        ? { issueReason: 'process_interrupted', operationId: issueOperationId(current.owner, sessionId, turn) }
        : { operationId: id }),
    },
    at, id, at, current.owner, current.reference.proof)
  }

  private async technicalTiming(
    session: Session, sequence: number,
    feature: 'desktop_model_attempt' | 'desktop_turn_cancelled' | 'desktop_turn_blocked' | 'desktop_trial_retry_wait',
    outcome: ToolOutcome, startedAt: number, at: number, capture: TurnOwner,
  ): Promise<void> {
    const current = await this.currentCaptureOwner(capture)
    if (current === undefined) return
    const id = responseOperationId(`${feature}:${session.id}:${capture.turn}`, sequence)
    await this.enqueue('product_feature_used', { feature, outcome, operationId: id, durationMs: durationMs(startedAt, at) },
      at, id, startedAt, current.owner, current.reference.proof)
  }

  private async failedResponse(
    session: Session, turn: number, startedAt: number, at: number, capture: TurnOwner, failure: ResponseFailure,
    issueReason: ProductIssue['reason'],
  ): Promise<void> {
    const current = await this.currentCaptureOwner(capture)
    if (current === undefined) return
    const id = responseOperationId(`response-error:${session.id}`, turn)
    const { errorCategory, errorReason, httpStatus } = failure
    const reasonSupported = errorReason === 'trial_accounting_pending'
      ? current.reference.trialTelemetrySupported
      : errorReason === 'model_listing_failed' || errorReason === 'stream_interrupted' || errorReason === 'request_timeout'
        ? current.reference.turnErrorReasonSupported
        : current.reference.responseDiagnosticsSupported
    await this.enqueue('product_feature_used', {
      feature: 'desktop_response_error', outcome: 'failed', errorCategory,
      ...(current.reference.issueTrackingSupported
        ? { issueReason, operationId: issueOperationId(current.owner, session.id, turn) } : {}),
      ...(reasonSupported && errorReason !== undefined ? { errorReason } : {}),
      ...(current.reference.detailedUsageSupported && httpStatus !== undefined ? { httpStatus } : {}),
      ...(current.reference.technicalSupported ? { durationMs: durationMs(startedAt, at) } : {}),
    }, at, id, startedAt, current.owner, current.reference.proof)
  }

  /**
   * Save a renderer observation using the current signed grant and discrete reasons.
   * @param issue - local occurrence identity and allowlisted diagnostic reason.
   * @param subjectId - consent owner observed when the notice became visible.
   * @param consentRevision - grant revision observed at the same time.
   * @param consentProof - signed reference observed by the renderer.
   */
  @Remote
  async desktopIssue(
    issue: ProductIssue, subjectId: ProductAnalyticsSubject, consentRevision: number, consentProof: string,
  ): Promise<void> {
    const reference = this.lastReference
    if (this.config.surface !== 'desktop' || !reference?.issueTrackingSupported || !PRODUCT_ISSUE_REASONS.includes(issue.reason)) return
    const at = Date.now()
    const current = await this.currentCaptureOwner({ owner: this.owner(), reference })
    if (current === undefined || current.owner.identity.consent?.subjectId !== subjectId ||
      current.owner.identity.consent.revision !== consentRevision) return
    if (issue.kind === 'turn' && (!Number.isSafeInteger(issue.turn) || issue.turn < 0 ||
      issue.sessionId.length === 0 || issue.sessionId.length > 128)) return
    const operationId = issue.kind === 'turn'
      ? issueOperationId(current.owner, issue.sessionId, issue.turn)
      : responseOperationId(`desktop-interface-issue:${current.owner.identity.secret}:${issue.id}`, 0)
    const rendererFailure = issue.kind === 'renderer'
    const observedIssue = responseOperationId(`desktop-observation:${operationId}`, rendererFailure ? 1 : 0)
    await this.enqueue('product_feature_used', {
      feature: rendererFailure ? 'desktop_renderer_error' : 'desktop_notice_shown',
      outcome: rendererFailure ? 'failed' : 'completed', issueReason: issue.reason, operationId,
    }, at, randomUUID(), at, current.owner, consentProof, observedIssue)
  }

  private consentPrecedesReference(identity: GrantedIdentity, reference: OrderReference): boolean {
    const consent = identity.consent
    const decisionOrder = positiveOrder(consent.decisionOrder)
    return decisionOrder !== undefined && decisionOrder < reference.order && Date.parse(consent.expiresAt) > reference.serverTime
  }

  private async opened(owner: Owner, reference: OrderReference | undefined): Promise<boolean> {
    if (reference === undefined || !(await this.current(owner)) || !allowed(owner.identity) ||
      !this.consentPrecedesReference(owner.identity, reference)) return false
    const first = owner.identity.firstOpenEventId === null
    const id = owner.identity.firstOpenEventId ?? randomUUID()
    const now = Date.now()
    if (first) {
      await this.enqueue('product_first_open_observed', {}, now, id, now, owner, reference.proof)
    }
    await this.enqueue('product_opened', {}, now, randomUUID(), now, owner, reference.proof)
    if (this.config.surface === 'desktop' && reference.issueTrackingSupported) {
      await this.enqueue('product_feature_used', { feature: 'desktop_issue_tracking_ready', outcome: 'completed' },
        now, randomUUID(), now, owner, reference.proof)
    }
    if (this.config.surface === 'desktop' && owner.sessionId !== undefined) {
      await this.enqueue('product_authenticated_observed', {}, now, randomUUID(), now, owner, reference.proof)
    }
    return await this.current(owner)
  }

  /**
   * Observe an authenticated desktop billing interaction under the grant captured before the action.
   * @param activity - bounded UI dimensions and a random local correlation, without financial identifiers.
   * @param subjectId - subject owning the observed UI.
   * @param consentRevision - granted revision at the start of the interaction.
   * @param consentProof - signed consent reference at the start of the interaction.
   * @returns after the eligible event has been submitted to the local queue.
   */
  @Remote
  billing(
    activity: ProductBillingActivity, subjectId: ProductAnalyticsSubject, consentRevision: number, consentProof: string,
  ): Promise<void> {
    const at = Date.now()
    const work = (async () => {
      const parsed = billingObservation.safeParse(activity)
      if (!parsed.success || this.config.surface !== 'desktop') return
      const owner = await this.owner()
      if (!owner?.sessionId || !this.lastReference?.billingTelemetrySupported ||
        owner.identity.consent?.subjectId !== subjectId || owner.identity.consent.revision !== consentRevision) return
      const details: Record<string, string> = {}
      for (const [key, value] of Object.entries(parsed.data)) if (value !== undefined) details[key] = value
      await this.enqueue('product_feature_used', details, at, randomUUID(), at, owner, consentProof)
    })()
    this.background(work)
    return work
  }

  /**
   * Observe one allowlisted feature without tool names, arguments or page data.
   * @param feature - fixed product category.
   * @param outcome - fixed observation outcome.
   * @param subjectId - consent subject observed when the user initiated the action.
   * @param consentRevision - granted revision observed when the action began.
   * @param consentProof - signed reference observed when the action began.
   * @param model - bounded model and effort dimensions for a message attempt.
   * @param operationId - random correlation for a CTA impression and click.
   * @returns after the eligible observation's local queue attempt settles.
   */
  @Remote
  feature(feature: ProductFeature, outcome: 'started' | 'completed' | 'failed' | 'cancelled', subjectId: ProductAnalyticsSubject, consentRevision: number, consentProof: string, model?: ProductModelDetails, operationId?: string): Promise<void> {
    const at = Date.now()
    const work = (async () => {
      const owner = await this.owner()
      if (owner?.identity.consent?.subjectId !== subjectId || owner.identity.consent.revision !== consentRevision) return
      if (feature.startsWith('desktop_trial_retry_')) return
      if ((feature.startsWith('desktop_trial_modal_') || feature.startsWith('desktop_trial_composer_')) &&
        (this.config.surface !== 'desktop' || !this.lastReference?.trialTelemetrySupported)) return
      const trialCta = feature === 'desktop_trial_modal_cta_impression' || feature === 'desktop_trial_modal_cta_clicked' ||
        feature === 'desktop_trial_composer_cta_impression' || feature === 'desktop_trial_composer_cta_clicked'
      const staminaCta = feature === 'desktop_stamina_upgrade_impression' || feature === 'desktop_stamina_upgrade_clicked'
      if (staminaCta && (this.config.surface !== 'desktop' || !this.lastReference?.staminaUpgradeTelemetrySupported ||
        outcome !== 'completed' || model !== undefined)) return
      const cta = trialCta || staminaCta
      const correlation = cta ? operationId : undefined
      if (cta && correlation === undefined) return
      await this.enqueue('product_feature_used', { feature, outcome,
        ...(correlation === undefined ? {} : { operationId: correlation }),
        ...(model === undefined ? {} : { modelProvider: model.provider, modelName: model.model, modelEffort: model.effort }),
        ...(model?.origin !== undefined && this.lastReference?.detailedUsageSupported ? { modelChoiceOrigin: model.origin } : {}),
      }, at, randomUUID(), at, owner, consentProof)
    })()
    this.background(work)
    if (feature.startsWith('desktop_signin_')) {
      // The browser can finish before the periodic drain. Try promptly while
      // this anonymous grant and scope still own the queued observation.
      this.background(work.then(async () => { await this.draining; await this.tick() }))
    }
    return work
  }

  /**
   * Queue a visible suggestion or server-confirmed authorization from the desktop UI.
   * @param feature - observed stage of the connection flow.
   * @param toolkit - public catalog slug, reduced to a fixed category before collection.
   * @param subjectId - consent subject for the current signed-in account.
   * @param consentRevision - consent revision captured for the observation.
   * @param consentProof - signed reference captured for the observation.
   * @returns after the queue attempt settles.
   */
  @Remote
  integrationFeature(
    feature: ProductIntegrationClientFeature,
    toolkit: string,
    subjectId: ProductAnalyticsSubject,
    consentRevision: number,
    consentProof: string,
  ): Promise<void> {
    const at = Date.now()
    const work = (async () => {
      if (this.config.surface !== 'desktop' || !this.lastReference?.connectionsTelemetrySupported ||
        !clientIntegrationFeatures.has(feature)) return
      const owner = await this.owner()
      if (!owner?.sessionId || owner.identity.consent?.subjectId !== subjectId ||
        owner.identity.consent.revision !== consentRevision) return
      const integration = integrationDimension(toolkit)
      await this.enqueue('product_feature_used', { feature, outcome: 'completed', integration },
        at, randomUUID(), at, owner, consentProof)
    })()
    this.background(work)
    return work
  }

  private async flush(): Promise<void> {
    const owner = await this.owner()
    if (owner === undefined || !allowed(owner.identity)) return
    const state = await this.store.read()
    const batch = state.pending.filter(item => item.owner === owner.identity.owner && item.nextAttemptAt <= Date.now()).slice(0, 12)
    for (const item of batch) {
      if (!(await this.current(owner))) return
      try {
        const queued = eventSchema.parse(JSON.parse(item.json))
        if (queued.eventId !== item.eventId) throw new AccountRequestError('contract_error')
        const response = receiptSchema.parse(await this.request(owner, '/api/analytics/product-events', 'POST', item.json)).data
        const digest = createHash('sha256').update(item.json).digest('hex')
        if (response.receipt.eventId !== item.eventId || response.receipt.payloadSha256 !== digest) throw new AccountRequestError('contract_error')
        await this.store.update((state) => {
          state.pending = state.pending.filter(pending => pending.eventId !== item.eventId || pending.json !== item.json)
        })
      } catch (error) {
        this.failure = error instanceof AccountRequestError && error.status !== undefined && error.status >= 400 && error.status < 500 ? 'rejected' : 'unavailable'
        await this.store.update((state) => {
          const pending = state.pending.find(pending => pending.eventId === item.eventId && pending.json === item.json)
          if (pending !== undefined) {
            pending.attempts++
            pending.nextAttemptAt = Date.now() + Math.min(300000, this.config.retryIntervalMs * 2 ** Math.min(pending.attempts, 5))
          }
        })
      }
    }
  }

  private async tick(): Promise<void> {
    if (this.draining !== undefined) return this.draining
    this.draining = (async () => { await this.refresh(); await this.flush() })().finally(() => { this.draining = undefined })
    return this.draining
  }
}
