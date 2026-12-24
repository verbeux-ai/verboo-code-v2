/** Durable product preferences and immutable queued event bytes. */
import { randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { brandString } from '@deepseek-ai/dsh-brand'
import { BILLING_FEATURES, INTEGRATION_FEATURES, PRODUCT_FEATURES, PRODUCT_INTEGRATIONS, PRODUCT_ISSUE_REASONS, type ProductAnalyticsSubject } from './types.ts'
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'

/** Stored preference response is checked before it can authorize collection. */
export const consentSchema = z.object({
  subjectId: z.string().regex(/^[a-f0-9]{64}$/).transform(value => brandString<ProductAnalyticsSubject>(value)),
  decision: z.enum(['unknown', 'granted', 'denied']), revision: z.number().int().nonnegative(), policyVersion: z.literal(1),
  decisionOrder: z.string().regex(/^(0|[1-9][0-9]{0,18})$/).optional(),
  referenceProof: z.string().regex(/^v1\.[1-9][0-9]{0,18}\.[a-f0-9]{64}$/).optional(),
  decidedAt: z.iso.datetime({ offset: true }), expiresAt: z.iso.datetime({ offset: true }), enabled: z.boolean(),
}).strict()

const tier = z.enum(['lite', 'pro', 'max', 'ultra', 'other'])
const interval = z.enum(['month', 'quarter', 'year'])
const billingFields = {
  billingFlow: z.enum(['purchase', 'change']),
  fromPlan: tier.optional(), toPlan: tier.optional(),
  fromInterval: interval.optional(), toInterval: interval,
  billingStatus: z.enum(['pending', 'requires_action', 'scheduled', 'confirmed', 'failed', 'cancelled', 'unconfirmed']).optional(),
}

/** Reject free text, cross-flow dimensions and invalid step/outcome pairs before enqueue and again on delivery. */
export const billingObservation = z.object({
  ...billingFields, feature: z.enum(BILLING_FEATURES), operationId: z.uuidv4(),
  outcome: z.enum(['started', 'completed', 'failed', 'cancelled']),
}).strict().refine(({ billingFlow, feature, outcome, fromPlan, fromInterval, toPlan, billingStatus }) => {
  if (billingFlow === 'purchase' && (fromPlan || fromInterval)) return false
  if (feature !== 'billing_interval_selected' && !toPlan) return false
  if (feature === 'billing_result') {
    if (!billingStatus) return false
    if (billingStatus === 'failed' || billingStatus === 'cancelled') return outcome === billingStatus
    return outcome === (billingStatus === 'confirmed' || billingStatus === 'scheduled' ? 'completed' : 'started')
  }
  if (billingStatus) return false
  if (feature === 'billing_preview') return outcome === 'completed' || outcome === 'failed'
  if (feature === 'billing_confirm') return outcome === 'started'
  if (feature === 'billing_cancelled') return outcome === 'cancelled'
  return outcome === 'completed'
})

const integrationDetails = z.object({
  feature: z.enum(INTEGRATION_FEATURES), outcome: z.literal('completed'), integration: z.enum(PRODUCT_INTEGRATIONS),
}).strict()

/** Queue JSON is validated again before transmission, without reconstructing it. */
export const eventSchema = z.object({
  schemaVersion: z.literal(1), eventId: z.uuid(),
  name: z.enum(['product_response_completed', 'product_first_text_observed', 'product_first_open_observed', 'product_opened', 'product_login_completed', 'product_authenticated_observed', 'product_feature_used']),
  consentRevision: z.number().int().positive(), occurredAt: z.iso.datetime({ offset: true }),
  consentProof: z.string().regex(/^v1\.[1-9][0-9]{0,18}\.[a-f0-9]{64}$/),
  surface: z.enum(['desktop', 'cli', 'dashboard']), os: z.enum(['macos', 'windows', 'linux', 'other']),
  appVersion: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.+_-]{0,63}$/),
  ...z.object(billingFields).partial().shape,
  operationId: z.uuid().optional(), modality: z.enum(['verboo_gateway', 'external']).optional(),
  outcome: z.enum(['started', 'completed', 'failed', 'cancelled']).optional(),
  feature: z.enum([
    ...BILLING_FEATURES, ...PRODUCT_FEATURES, ...INTEGRATION_FEATURES, 'desktop_response_attempt', 'desktop_response_output_limit', 'queue_item_sent_automatically',
    'queue_item_sent_now', 'queue_item_removed',
    'desktop_turn_interrupted', 'desktop_turn_cancelled', 'desktop_turn_blocked', 'desktop_model_attempt',
    'desktop_queue_wait', 'desktop_trial_retry_wait', 'desktop_notice_shown', 'desktop_renderer_error', 'desktop_issue_tracking_ready',
  ]).optional(),
  errorCategory: z.enum(['authentication', 'quota', 'rate_limit', 'connection', 'timeout', 'service',
    'request', 'empty_response', 'tools', 'unknown']).optional(),
  errorReason: z.enum([
    'model_listing_failed', 'stream_interrupted', 'request_timeout', 'trial_accounting_pending',
    'trial_image_limits_exceeded', 'trial_request_too_large', 'trial_exhausted', 'context_window_exceeded', 'model_unavailable',
  ]).optional(),
  issueReason: z.enum(PRODUCT_ISSUE_REASONS).optional(),
  httpStatus: z.number().int().min(400).max(599).optional(),
  durationMs: z.number().int().min(0).max(604800000).optional(),
  toolCategory: z.enum(['shell', 'file', 'browser', 'mcp', 'schedule', 'other']).optional(),
  modelProvider: z.enum(['verboo', 'openai', 'deepseek', 'other']).optional(),
  modelName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/).optional(),
  modelEffort: z.enum(['default', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'other']).optional(),
  modelChoiceOrigin: z.enum(['inherited', 'model_selected', 'effort_selected']).optional(),
  integration: z.enum(PRODUCT_INTEGRATIONS).optional(),
}).strict().refine((event) => {
  const integrationEvent = INTEGRATION_FEATURES.some(feature => feature === event.feature)
  if (integrationEvent) {
    const { name, surface, schemaVersion: _schema, eventId: _id, consentRevision: _revision, consentProof: _proof,
      occurredAt: _at, os: _os, appVersion: _version, ...details } = event
    return name === 'product_feature_used' && surface === 'desktop' && integrationDetails.safeParse(details).success
  }
  if (event.integration !== undefined) return false
  if (!event.feature?.startsWith('billing_')) return !Object.keys(billingFields).some(key => Object.hasOwn(event, key))
  const { name, surface, schemaVersion: _schema, eventId: _id, consentRevision: _revision, consentProof: _proof,
    occurredAt: _at, os: _os, appVersion: _version, ...details } = event
  return name === 'product_feature_used' && surface === 'desktop' && billingObservation.safeParse(details).success
})

const identitySchema = z.object({
  owner: z.string().max(100), secret: z.string().regex(/^[a-f0-9]{64}$/),
  consent: consentSchema.nullable(), pendingDecision: z.enum(['granted', 'denied']).nullable(),
  pendingRevision: z.number().int().nonnegative().nullable(),
  firstOpenEventId: z.uuid().nullable(),
  anonymousLink: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  linked: z.boolean(),
  observedLogin: z.string().max(100).nullable(),
  observedInterruptions: z.array(z.uuid()).max(256).optional(),
  observedIssues: z.array(z.uuid()).max(512).optional(),
}).strict()

const itemSchema = z.object({
  eventId: z.uuid(), owner: z.string().max(100), json: z.string().max(4096),
  attempts: z.number().int().nonnegative(), nextAttemptAt: z.number().nonnegative(),
}).strict()

const storageSchema = z.object({
  version: z.literal(1), activeOwner: z.string().max(100),
  installationSecret: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  installationFirstOpenEventId: z.uuid().nullable().optional(),
  contexts: z.array(identitySchema).max(32), pending: z.array(itemSchema).max(1000), lost: z.number().int().nonnegative(),
}).strict()

/** Account/session-independent queue owner. Secrets remain in Host storage. */
export type AnalyticsIdentity = z.infer<typeof identitySchema>
/** Immutable event bytes plus discardable delivery scheduling metadata. */
export type AnalyticsItem = z.infer<typeof itemSchema>
/** Versioned local persistence, separate from released session formats. */
export type AnalyticsStorage = z.infer<typeof storageSchema>

const key = credentialKey('verboo-product-analytics', 'state')

/** Credentials-backed mutation serializes preference and queue changes. */
export class AnalyticsStorageStore {
  /** @param credentials - Host-owned durable record provider. */
  constructor(private readonly credentials: CredentialProvider) {}

  /**
   * Read the versioned analytics state from the credentials provider.
   * @returns validated durable state; malformed state never enables collection.
   */
  async read(): Promise<AnalyticsStorage> {
    const record = await this.credentials.readRecord(key)
    return record?.kind === 'grant' ? storageSchema.parse(record.payload) : {
      version: 1, activeOwner: '', contexts: [], pending: [], lost: 0,
    }
  }

  /**
   * Apply one serialized mutation without re-encoding pending event JSON.
   * @param change - synchronous mutation of the validated local state.
   */
  async update(change: (state: AnalyticsStorage) => void): Promise<void> {
    await this.credentials.modifyRecord(key, (current) => {
      const state: AnalyticsStorage = current?.kind === 'grant' ? storageSchema.parse(current.payload) : {
        version: 1, activeOwner: '', contexts: [], pending: [], lost: 0,
      }
      change(state)
      return Promise.resolve({ kind: 'grant' as const, payload: storageSchema.parse(state) })
    })
  }

  /**
   * Select one canonical account, or mint a fresh anonymous context after logout.
   * @param userId - validated current account ID, absent while signed out.
   * @returns the selected durable identity and an account-independent installation secret.
   */
  async select(userId: string | undefined): Promise<{ identity: AnalyticsIdentity; installationSecret: string }> {
    let selected: AnalyticsIdentity | undefined
    let installationSecret: string | undefined
    await this.update((state) => {
      state.installationSecret ??= randomBytes(32).toString('hex')
      if (state.installationFirstOpenEventId === undefined) {
        state.installationFirstOpenEventId = state.contexts.find(context => context.firstOpenEventId !== null)?.firstOpenEventId ?? null
      }
      installationSecret = state.installationSecret
      const owner = userId ?? (state.activeOwner.startsWith('anonymous:') ? state.activeOwner : `anonymous:${randomUUID()}`)
      selected = state.contexts.find(context => context.owner === owner)
      if (selected === undefined) {
        if (state.contexts.length === 32) throw new Error('product_analytics_context_capacity')
        selected = { owner, secret: randomBytes(32).toString('hex'), consent: null, pendingDecision: null, pendingRevision: null, firstOpenEventId: null, anonymousLink: null, linked: false, observedLogin: null }
        state.contexts.push(selected)
      }
      // Keep legacy fields readable while discarding any previously staged
      // anonymous-to-account link; product measurement does not identify users.
      selected.anonymousLink = null
      selected.linked = false
      state.activeOwner = owner
    })
    if (selected === undefined || installationSecret === undefined) throw new Error('product_analytics_identity_unavailable')
    return { identity: selected, installationSecret }
  }
}
