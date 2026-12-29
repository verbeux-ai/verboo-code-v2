/** Real Loader, local credentials and HTTP collector: no product content crosses the wire. */
import { createHash, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { platform, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ProductAnalyticsSubject } from '../src/types.ts'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { DeepSeekAccount } from '@deepseek-ai/dsh-deepseek-account'
import type { AccountSessionId, AccountUserId, SignInAttemptId } from '@deepseek-ai/dsh-deepseek-account/types'
import { AccountRequestError, VerbooHttp } from '@deepseek-ai/dsh-verboo-account'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import { createMessage, createToolResultMessage, LlmAttemptId, MessageId, type ToolResultMessage } from '@deepseek-ai/dsh-llm'
import VerbooAnalytics, { responseOperationId } from '../src/index.ts'
import { productIssueReason } from '../src/issue-reason.ts'
import { AnalyticsStorageStore, eventSchema, type AnalyticsIdentity, type AnalyticsItem } from '../src/storage.ts'

vi.mock(import('node:os'), async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, platform: vi.fn(actual.platform) }
})

function createAnalyticsServer(handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>) {
  return createServer((req, res) => {
    void handler(req, res).catch((error: unknown) => {
      res.destroy(error instanceof Error ? error : new Error('analytics fixture request failed'))
    })
  })
}

class AnonymousAccount extends DeepSeekAccount {
  getState = vi.fn<DeepSeekAccount['getState']>()
  getProfile = vi.fn<DeepSeekAccount['getProfile']>()
  getBalance = vi.fn<DeepSeekAccount['getBalance']>()
  getUnnotifiedBonuses = vi.fn<DeepSeekAccount['getUnnotifiedBonuses']>()
  ackBonusNotified = vi.fn<DeepSeekAccount['ackBonusNotified']>()
  startSignIn = vi.fn<DeepSeekAccount['startSignIn']>()
  cancelSignIn = vi.fn<DeepSeekAccount['cancelSignIn']>()
  signOut = vi.fn<DeepSeekAccount['signOut']>()
  watch = vi.fn<DeepSeekAccount['watch']>()
  resolveToken = vi.fn<DeepSeekAccount['resolveToken']>().mockResolvedValue(undefined)
  rejectToken = vi.fn<DeepSeekAccount['rejectToken']>()
  getPlatformSession = vi.fn<DeepSeekAccount['getPlatformSession']>().mockResolvedValue(null)
  getDeviceIdentity = vi.fn<DeepSeekAccount['getDeviceIdentity']>()
}

class SerializedCredentials extends MemoryCredentials {
  private writes = Promise.resolve<undefined>(undefined)

  override modifyRecord(...args: Parameters<MemoryCredentials['modifyRecord']>): ReturnType<MemoryCredentials['modifyRecord']> {
    const change = this.writes.then(() => super.modifyRecord(...args))
    this.writes = change.then(() => undefined, () => undefined)
    return change
  }
}
const cleanup: Array<() => Promise<unknown>> = []
const proof = (order: string) => `v1.${order}.${'a'.repeat(64)}`
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!()
  vi.mocked(platform).mockReset()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const subject = brandString<ProductAnalyticsSubject>('a'.repeat(64))
const authorization = credentialKey('verboo-account', 'default')
const fixtureOrigin = 'https://collector.example.invalid'

function readyConsent(overrides: Record<string, unknown> = {}) {
  return {
    subjectId: subject, decision: 'granted' as const, revision: 1, policyVersion: 1,
    decidedAt: '2000-01-01T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z',
    enabled: true, decisionOrder: '1', serverOrder: '2', serverProof: proof('2'),
    serverTime: new Date().toISOString(), ...overrides,
  }
}

function queuedObservation(owner: string, options: { stale?: boolean; eventId?: string } = {}): AnalyticsItem {
  const eventId = randomUUID()
  const event = {
    schemaVersion: 1, eventId, name: 'product_feature_used', consentRevision: options.stale ? 2 : 1,
    consentProof: proof('2'), appVersion: 'fixture', surface: 'desktop', os: 'linux',
    occurredAt: new Date().toISOString(), feature: 'goal', outcome: 'completed',
  }
  return { owner, eventId: options.eventId ?? eventId, json: JSON.stringify(event), attempts: 0, nextAttemptAt: 0 }
}

async function runtime(surface: 'desktop' | 'cli' | 'dashboard' = 'desktop', consent = readyConsent(), prepare?: (ctx: Context) => void) {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const ctx = new Context()
  cleanup.push(() => ctx.fiber.dispose())
  await ctx.plugin(SerializedCredentials)
  await ctx.plugin(AnonymousAccount)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  prepare?.(ctx)
  const account = ctx.deepseekAccount
  if (!(account instanceof AnonymousAccount)) throw new Error('Expected the fixture account')
  const consentRead = vi.fn<() => Promise<unknown>>().mockResolvedValue({ data: consent })
  const decisionWrites: Array<{ decision: 'granted' | 'denied'; revision: number }> = []
  const changed = z.object({ decision: z.enum(['granted', 'denied']), revision: z.number() })
  const receipt = vi.fn(async (event: z.infer<typeof eventSchema>, body: string, _headers: Headers) => ({
    data: { status: 'accepted', receipt: { eventId: event.eventId, payloadSha256: createHash('sha256').update(body).digest('hex') } },
  }))
  const http = vi.spyOn(VerbooHttp.prototype, 'request').mockImplementation(async (url, init) => {
    if (url === fixtureOrigin + '/api/analytics/product-consent') {
      if (init?.method !== 'PUT') return consentRead()
      if (typeof init.body !== 'string') throw new Error('Expected a consent decision')
      const decision = changed.parse(JSON.parse(init.body))
      decisionWrites.push(decision)
      const response = { data: readyConsent({ decision: decision.decision, revision: decision.revision + 1 }) }
      consentRead.mockResolvedValue(response)
      return response
    }
    if (url === fixtureOrigin + '/api/analytics/product-events' && typeof init?.body === 'string') {
      return receipt(eventSchema.parse(JSON.parse(init.body)), init.body, new Headers(init.headers))
    }
    throw new Error('Unexpected analytics fixture request')
  })
  await ctx.plugin(VerbooAnalytics, {
    apiOrigin: fixtureOrigin, routerBaseURL: fixtureOrigin + '/router/v1', surface, appVersion: 'fixture',
    retryIntervalMs: 1_000,
  })
  const analytics = ctx.verbooAnalytics
  await analytics.status()
  const store = new AnalyticsStorageStore(ctx.credentials)
  const identity = async (): Promise<AnalyticsIdentity> => {
    const state = await store.read()
    const current = state.contexts.find(item => item.owner === state.activeOwner)
    if (current === undefined) throw new Error('Expected a durable active identity')
    return current
  }
  const goalReceipts = () => receipt.mock.calls.filter(([event]) => event.feature === 'goal')
  return { ctx, analytics, account, consentRead, decisionWrites, receipt, goalReceipts, http, store, identity }
}

const billingChoice = {
  feature: 'billing_plan_selected', outcome: 'completed', billingFlow: 'change',
  fromPlan: 'max', toPlan: 'ultra', fromInterval: 'quarter', toInterval: 'year',
} as const

async function billingAccount(f: Awaited<ReturnType<typeof runtime>>) {
  f.account.getPlatformSession.mockResolvedValue({
    origin: fixtureOrigin, token: 'fixture-token', userId: brandString<AccountUserId>('billing-owner'),
    sessionId: brandString<AccountSessionId>('billing-session'),
  })
  f.account.resolveToken.mockResolvedValue('fixture-token')
  f.ctx.emit('credentials/record-updated', authorization)
  await f.analytics.status()
}

it('negotiates billing telemetry, validates the exact grant and sends bounded desktop interactions to the existing collector', async () => {
  const f = await runtime('desktop', readyConsent({ desktopBillingTelemetrySupported: true }))
  const choice = { ...billingChoice, operationId: randomUUID() }
  const report = () => f.analytics.billing(choice, subject, 1, proof('2'))
  await report()
  expect((await f.store.read()).pending.some(item => item.json.includes(choice.operationId))).toBe(false)
  await billingAccount(f)
  const consentHeaders = f.http.mock.calls.filter(([url]) => url.endsWith('/product-consent'))
  expect(consentHeaders.length).toBeGreaterThan(0)
  for (const [, init] of consentHeaders)
    expect(new Headers(init?.headers).get('X-Verboo-Analytics-Desktop-Billing-Telemetry')).toBe('1')
  await f.analytics.billing(choice, subject, 2, proof('2'))
  await f.analytics.billing(choice, subject, 1, 'invalid')
  const invalid = { ...choice, subscriptionId: 'private', priceCents: 123 }
  await f.analytics.billing(invalid, subject, 1, proof('2'))
  await f.analytics.billing({ ...choice, billingFlow: 'purchase' }, subject, 1, proof('2'))
  await f.analytics.billing({ ...choice, feature: 'billing_confirm' }, subject, 1, proof('2'))
  const filter = { operationId: randomUUID(), billingFlow: 'purchase', toInterval: 'month',
    feature: 'billing_interval_selected', outcome: 'completed' } as const
  // Remote transports may preserve an unset optional property in memory.
  Object.defineProperty(filter, 'toPlan', { value: undefined, enumerable: true })
  await f.analytics.billing(filter, subject, 1, proof('2'))
  await report()
  await f.analytics.billing({ ...choice, feature: 'billing_result', billingStatus: 'scheduled' }, subject, 1, proof('2'))
  await vi.advanceTimersByTimeAsync(1000)
  const billing = () => f.receipt.mock.calls.filter(([event]) => event.feature?.startsWith('billing_'))
  await vi.waitFor(() => { expect(billing()).toHaveLength(3) })
  const events = billing().map(([event]) => event)
  expect(events[0]).not.toHaveProperty('toPlan')
  expect(events).toMatchObject([{ feature: 'billing_interval_selected' }, { ...choice, name: 'product_feature_used', surface: 'desktop' },
    { ...choice, feature: 'billing_result', billingStatus: 'scheduled' }])
  expect(events[1]?.eventId).not.toBe(events[2]?.eventId)
  expect((await f.store.read()).pending.some(item => item.json.includes(choice.operationId))).toBe(false)
  expect(await f.analytics.choose('denied')).toMatchObject({ ok: true })
  await report()
  await vi.advanceTimersByTimeAsync(1000)
  expect(billing()).toHaveLength(3)
  const put = f.http.mock.calls.find(([, init]) => init?.method === 'PUT')
  expect(new Headers(put?.[1]?.headers).get('X-Verboo-Analytics-Desktop-Billing-Telemetry')).toBe('1')
})

it.each(['desktop', 'dashboard', 'cli'] as const)('skips unsupported desktop billing telemetry on %s', async (surface) => {
  const f = await runtime(surface, readyConsent({ desktopBillingTelemetrySupported: surface !== 'desktop' }))
  await billingAccount(f)
  await f.analytics.billing({ ...billingChoice, operationId: randomUUID() }, subject, 1, proof('2'))
  await vi.advanceTimersByTimeAsync(1000)
  expect(f.receipt.mock.calls.some(([event]) => event.feature?.startsWith('billing_'))).toBe(false)
  expect((await f.store.read()).pending.some(item => item.json.includes('billing_'))).toBe(false)
  if (surface !== 'desktop') expect(new Headers(f.http.mock.calls[0]?.[1]?.headers)
    .has('X-Verboo-Analytics-Desktop-Billing-Telemetry')).toBe(false)
})

it('delivers only bounded Connections stages for a consented current desktop account', async () => {
  const f = await runtime('desktop', readyConsent({ desktopConnectionsTelemetrySupported: true }))
  await f.analytics.integrationFeature('integration_connected', 'github', subject, 1, proof('2'))
  await billingAccount(f)
  expect(new Headers(f.http.mock.calls[0]?.[1]?.headers).get('X-Verboo-Analytics-Desktop-Connections-Telemetry')).toBe('1')
  await f.analytics.integrationFeature('integration_connected', 'github', subject, 2, proof('2'))
  await f.analytics.integrationFeature('connection_suggestion_shown', 'gmail', subject, 1, proof('2'))
  await f.analytics.integrationFeature('integration_connected', 'github', subject, 1, proof('2'))
  const session = f.ctx.sessions.create(SessionId('fixture-connections-private'))
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'Private request' }],
    source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 1, step: 1 })
  const report = (call: string, toolkit: string) => { f.ctx.emit('verboo-account/integration-used', session.id, call, toolkit) }
  report('private-call-id', 'github')
  report('private-call-id', 'github')
  report('public-provider-alias', 'posthog_mcp')
  report('another-call', 'private-catalog-label@example.invalid')
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  report('too-late', 'github')
  const observations = () => f.receipt.mock.calls.map(([event]) => event).filter(event => event.integration !== undefined)
  await vi.advanceTimersByTimeAsync(1_000)
  await vi.waitFor(() => { expect(observations()).toHaveLength(5) })
  expect(observations().map(({ feature, integration }) => [feature, integration])).toEqual(expect.arrayContaining([
    ['connection_suggestion_shown', 'gmail'], ['integration_connected', 'github'],
    ['integration_used', 'github'], ['integration_used', 'posthog'], ['integration_used', 'other'],
  ]))
  expect(JSON.stringify(observations())).not.toMatch(/private-call|private-catalog|fixture-connections/)
  await f.analytics.choose('denied')
  await f.analytics.integrationFeature('integration_connected', 'github', subject, 1, proof('2'))
  await vi.advanceTimersByTimeAsync(1_000)
  expect(observations()).toHaveLength(5)
})

it.each(['desktop', 'dashboard', 'cli'] as const)('skips unsupported Connections telemetry on %s', async (surface) => {
  const f = await runtime(surface, readyConsent({ desktopConnectionsTelemetrySupported: surface !== 'desktop' }))
  await billingAccount(f)
  await f.analytics.integrationFeature('integration_connected', 'github', subject, 1, proof('2'))
  f.ctx.emit('verboo-account/integration-used', SessionId('missing'), 'call', 'github')
  const session = f.ctx.sessions.create(SessionId('no-telemetry'))
  session.append('turn/start', { turn: 1 })
  f.ctx.emit('verboo-account/integration-used', session.id, 'call', 'github')
  await vi.advanceTimersByTimeAsync(1_000)
  expect(f.receipt.mock.calls.some(([event]) => event.integration !== undefined)).toBe(false)
})

it.each(['no session', 'account changed'] as const)('discards an integration event with %s before delivery', async (caseName) => {
  const f = await runtime('desktop', readyConsent({ desktopConnectionsTelemetrySupported: true }))
  if (caseName === 'account changed') await billingAccount(f)
  const session = f.ctx.sessions.create(SessionId('stale-connection'))
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'Fixture' }],
    source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 1, step: 1 })
  f.ctx.emit('verboo-account/integration-used', session.id, 'call', 'github')
  if (caseName === 'account changed') {
    f.account.getPlatformSession.mockResolvedValue(null)
    f.ctx.emit('credentials/record-updated', authorization)
  }
  await vi.advanceTimersByTimeAsync(1_000)
  expect(f.receipt.mock.calls.some(([event]) => event.integration !== undefined)).toBe(false)
})

it.each([false, true])('collects the correlated Stamina CTA when backend support is %s', async (supported) => {
  const f = await runtime('desktop', readyConsent({ desktopStaminaUpgradeTelemetrySupported: supported }))
  await billingAccount(f)
  expect(new Headers(f.http.mock.calls[0]?.[1]?.headers).get('X-Verboo-Analytics-Desktop-Stamina-Upgrade-Telemetry')).toBe('1')
  const id = randomUUID()
  await f.analytics.feature('desktop_stamina_upgrade_impression', 'completed', subject, 1, proof('2'), undefined)
  await f.analytics.feature('desktop_stamina_upgrade_impression', 'completed', subject, 1, proof('2'), undefined, id)
  await f.analytics.feature('desktop_stamina_upgrade_clicked', 'completed', subject, 1, proof('2'), undefined, id)
  await vi.advanceTimersByTimeAsync(1000)
  const observed = () => f.receipt.mock.calls.map(([event]) => event).filter(event => event.feature?.startsWith('desktop_stamina_upgrade_'))
  await vi.waitFor(() => {
    expect(observed().map(({ feature, operationId }) => [feature, operationId])).toEqual(supported ? [
      ['desktop_stamina_upgrade_impression', id], ['desktop_stamina_upgrade_clicked', id],
    ] : [])
  })
})

it('rejects Connections payloads with private labels, extra dimensions or incompatible stages', () => {
  const seed = eventSchema.parse(JSON.parse(queuedObservation('owner').json))
  const wire = { ...seed, feature: 'integration_used', integration: 'github' }
  expect(eventSchema.safeParse(wire).success).toBe(true)
  for (const patch of [
    { surface: 'dashboard' }, { feature: 'integration_connect' }, { integration: 'Team name' },
    { integration: undefined }, { outcome: 'failed' }, { modelName: 'private-model' },
    { label: 'personal' }, { name: 'product_opened' },
  ]) expect(eventSchema.safeParse({ ...wire, ...patch }).success).toBe(false)
})

it('rejects invalid or mixed billing dimensions and admits only the defined step and outcome matrix', () => {
  const seed = eventSchema.parse(JSON.parse(queuedObservation('owner').json))
  const choice = { ...seed, ...billingChoice, operationId: randomUUID() }
  const accepts = (overrides: Record<string, unknown>) => eventSchema.safeParse({ ...choice, ...overrides }).success
  expect(accepts({})).toBe(true)
  expect(accepts({ feature: 'billing_interval_selected', toPlan: undefined })).toBe(true)
  for (const [feature, outcome] of [
    ['billing_preview', 'failed'], ['billing_preview', 'completed'], ['billing_confirm', 'started'],
    ['billing_cancelled', 'cancelled'],
  ]) expect(accepts({ feature, outcome })).toBe(true)
  for (const [billingStatus, outcome] of [
    ['pending', 'started'], ['requires_action', 'started'], ['unconfirmed', 'started'],
    ['confirmed', 'completed'], ['scheduled', 'completed'], ['cancelled', 'cancelled'], ['failed', 'failed'],
  ]) expect(accepts({ feature: 'billing_result', outcome, billingStatus })).toBe(true)
  for (const fields of [
    { feature: 'billing_result' }, { operationId: 'checkout-id' }, { name: 'product_opened' }, { surface: 'cli' },
    { feature: 'billing_result', billingStatus: 'failed' }, { feature: 'billing_preview', outcome: 'cancelled' },
    { feature: 'billing_cancelled' }, { outcome: 'failed' }, { toPlan: 'private-label' }, { toPlan: undefined },
    { billingStatus: 'confirmed' }, { toInterval: 'custom' }, { feature: 'goal' }, { modelName: 'private' },
  ]) expect(accepts(fields)).toBe(false)
})

it('blocks optional delivery locally when the server cannot confirm an explicit refusal', async () => {
  const f = await runtime()
  const grant = await f.identity()
  const reference = grant.consent?.referenceProof ?? ''
  await f.analytics.feature('goal', 'completed', subject, 1, reference)
  const queued = queuedObservation(grant.owner)
  await f.store.update((state) => {
    state.pending = [queued, queuedObservation('another-account')]
    state.installationFirstOpenEventId = queued.eventId
    const active = state.contexts.find(item => item.owner === grant.owner)
    if (active !== undefined) active.firstOpenEventId = queued.eventId
  })
  f.consentRead.mockRejectedValue(new AccountRequestError('network_error'))
  expect(await f.analytics.choose('denied')).toEqual({ ok: false, code: 'unavailable' })
  expect(await f.analytics.status()).toMatchObject({ failure: 'unavailable', consent: { decision: 'denied' }, pending: 0 })
  await f.analytics.feature('goal', 'completed', subject, 1, reference)
  expect((await f.store.read()).pending.map(item => item.owner)).toEqual(['another-account'])
  expect((await f.store.read()).installationFirstOpenEventId).toBeNull()
  expect(f.goalReceipts()).toHaveLength(0)
})

it('keeps an explicit refusal active when the collector returns the old grant', async () => {
  const f = await runtime()
  const request = f.http.getMockImplementation()
  if (request === undefined) throw new Error('Missing collector fixture implementation')
  f.http.mockImplementation(async (url, init, ...args) => init?.method === 'PUT'
    ? { data: readyConsent() } : request(url, init, ...args))
  expect(await f.analytics.choose('denied')).toEqual({ ok: false, code: 'unavailable' })
  expect(await f.analytics.status()).toMatchObject({ consent: { decision: 'denied' } })
  expect((await f.identity()).pendingDecision).toBe('denied')
  await f.analytics.feature('goal', 'completed', subject, 1, proof('2'))
  expect(f.goalReceipts()).toHaveLength(0)
})

it('uses revision zero for a choice made before this account has a stored preference', async () => {
  const f = await runtime()
  const userId = brandString<AccountUserId>('first-consent-account')
  f.account.getPlatformSession.mockResolvedValue({ origin: fixtureOrigin, token: 'fixture-token', userId,
    sessionId: brandString<AccountSessionId>('first-consent-session') })
  f.account.resolveToken.mockResolvedValue('fixture-token')
  f.ctx.emit('credentials/record-updated', authorization)
  f.consentRead.mockResolvedValue({ data: readyConsent({ decision: 'unknown', revision: 0, decisionOrder: '0' }) })
  expect(await f.analytics.choose('granted')).toMatchObject({ ok: true, status: { consent: { decision: 'granted', revision: 1 } } })
  expect(f.decisionWrites).toEqual([{ decision: 'granted', revision: 0 }])
  expect((await f.identity()).owner).toBe(userId)
})

it.each(['changed-owner', 'removed-record'] as const)('does not apply a choice after %s', async (change) => {
  const f = await runtime()
  await vi.advanceTimersByTimeAsync(0)
  const modify = f.ctx.credentials.modifyRecord.bind(f.ctx.credentials)
  const records = vi.spyOn(f.ctx.credentials, 'modifyRecord')
  records.mockImplementationOnce((key, update) => {
    records.mockImplementationOnce((writeKey, choose) => modify(writeKey, (record) => {
      if (change === 'removed-record') return choose(undefined)
      f.ctx.emit('credentials/record-updated', authorization)
      return choose(record)
    }))
    return modify(key, update)
  })
  expect(await f.analytics.choose('denied')).toEqual({ ok: false, code: change === 'changed-owner' ? 'account_changed' : 'storage' })
  expect(f.decisionWrites).toEqual([])
})

it('refreshes a concurrent refusal before returning a successful grant', async () => {
  const f = await runtime()
  await vi.advanceTimersByTimeAsync(0)
  const request = f.http.getMockImplementation()
  if (request === undefined) throw new Error('Missing collector fixture implementation')
  const readRecord = f.ctx.credentials.readRecord.bind(f.ctx.credentials)
  const records = vi.spyOn(f.ctx.credentials, 'readRecord')
  let wroteChoice = false
  f.http.mockImplementation(async (url, init, ...args) => {
    const response = await request(url, init, ...args)
    if (init?.method === 'PUT' && !wroteChoice) {
      wroteChoice = true
      records.mockImplementationOnce(async (key) => {
        await f.store.update((state) => {
          const current = state.contexts.find(item => item.owner === state.activeOwner)
          if (current === undefined) throw new Error('Expected the current fixture account')
          current.pendingDecision = 'denied'
          current.pendingRevision = 2
        })
        return readRecord(key)
      })
    }
    return response
  })
  expect(await f.analytics.choose('granted')).toEqual({ ok: false, code: 'unavailable' })
  expect(f.decisionWrites).toEqual([{ decision: 'granted', revision: 1 }, { decision: 'denied', revision: 2 }])
  expect((await f.identity()).consent?.decision).toBe('denied')
})

it.each(['after-confirmation', 'before-return'] as const)('does not return another owner’s preference %s', async (stage) => {
  const f = await runtime()
  await vi.advanceTimersByTimeAsync(0)
  const request = f.http.getMockImplementation()
  if (request === undefined) throw new Error('Missing collector fixture implementation')
  const rotate = () => { f.ctx.emit('credentials/record-updated', authorization) }
  f.http.mockImplementation(async (url, init, ...args) => {
    const response = await request(url, init, ...args)
    if (init?.method !== 'PUT') return response
    if (stage === 'after-confirmation') {
      const modify = f.ctx.credentials.modifyRecord.bind(f.ctx.credentials)
      vi.spyOn(f.ctx.credentials, 'modifyRecord').mockImplementationOnce((key, change) => modify(key, (record) => {
        rotate()
        return change(record)
      }))
    } else {
      const read = f.ctx.credentials.readRecord.bind(f.ctx.credentials)
      vi.spyOn(f.ctx.credentials, 'readRecord').mockImplementationOnce(read).mockImplementationOnce(async (key) => {
        rotate()
        return read(key)
      })
    }
    return response
  })
  expect(await f.analytics.choose('denied')).toEqual({ ok: false, code: 'account_changed' })
  expect(f.decisionWrites).toEqual([{ decision: 'denied', revision: 1 }])
})

it('keeps the current refusal when an offline grant references an older consent revision', async () => {
  const f = await runtime()
  await f.store.update((state) => {
    const identity = state.contexts.find(item => item.owner === state.activeOwner)
    if (identity === undefined) throw new Error('Expected an initialized consent record')
    identity.pendingDecision = 'granted'
    identity.pendingRevision = null
  })
  f.consentRead.mockResolvedValue({ data: readyConsent({ decision: 'denied', revision: 2 }) })
  expect(await f.analytics.status()).toMatchObject({ consent: { decision: 'denied', revision: 2 } })
  expect(f.decisionWrites).toEqual([])
  expect((await f.identity()).pendingDecision).toBeNull()
})

it('fences an in-flight consent refresh when another choice becomes locally authoritative', async () => {
  const f = await runtime()
  const started = Promise.withResolvers<undefined>()
  const server = Promise.withResolvers<unknown>()
  cleanup.push(async () => { server.resolve({ data: readyConsent() }) })
  f.consentRead.mockImplementationOnce(async () => { started.resolve(undefined); return server.promise })
  const stale = f.analytics.status()
  await started.promise
  const refusing = f.analytics.choose('denied')
  await vi.waitFor(async () => { expect((await f.identity()).pendingDecision).toBe('denied') })
  server.resolve({ data: readyConsent() })
  await stale
  expect(await refusing).toMatchObject({ ok: true, status: { consent: { decision: 'denied' } } })
  expect(f.decisionWrites).toEqual([{ decision: 'denied', revision: 1 }])
})

it('uses the last committed proof if the account changes before a new proof can be stored', async () => {
  const f = await runtime('desktop', readyConsent({ desktopTechnicalSupported: true }))
  const accountSession = {
    origin: fixtureOrigin, token: 'fixture-grant', userId: brandString<AccountUserId>('fixture-account'),
    sessionId: brandString<AccountSessionId>('fixture-account-session'),
  }
  const modify = f.ctx.credentials.modifyRecord.bind(f.ctx.credentials)
  const writes = vi.spyOn(f.ctx.credentials, 'modifyRecord')
  f.consentRead.mockImplementationOnce(async () => {
    writes.mockImplementationOnce((key, update) => modify(key, (record) => {
      f.account.getPlatformSession.mockResolvedValue(accountSession)
      f.account.resolveToken.mockResolvedValue(accountSession.token)
      f.ctx.emit('credentials/record-updated', authorization)
      return update(record)
    }))
    return { data: readyConsent({ serverOrder: '9', serverProof: proof('9') }) }
  })
  expect(await f.analytics.status()).toMatchObject({ consent: null })
  const attempt = brandString<SignInAttemptId>('fixture-login')
  const startedAt = Date.now()
  f.ctx.emit('verboo-account/login-started', attempt)
  f.ctx.emit('verboo-account/login-completed', accountSession.sessionId, attempt, startedAt, Date.now())
  const queuedLogin = async () => (await f.store.read()).pending
    .map(item => eventSchema.parse(JSON.parse(item.json)))
    .find(event => event.name === 'product_login_completed')
  await vi.waitFor(async () => {
    const login = await queuedLogin()
    expect(login).toMatchObject({ consentProof: proof('2') })
    expect(typeof login?.durationMs).toBe('number')
  })
  expect((await f.identity()).owner).toBe(accountSession.userId)
})

it('preserves other owners and reconciles legacy queued observations without an eligible proof', async () => {
  const f = await runtime()
  const owner = (await f.identity()).owner
  const legacy = queuedObservation(owner)
  const other = queuedObservation('other-account')
  const current = queuedObservation(owner)
  const stale = queuedObservation(owner, { stale: true })
  const invalid = { ...queuedObservation(owner), json: 'unrecognized historical data' }
  await f.store.update((state) => {
    state.installationFirstOpenEventId = stale.eventId
    const active = state.contexts.find(item => item.owner === owner)
    if (active === undefined) throw new Error('Expected the active outbox owner')
    active.firstOpenEventId = stale.eventId
    state.pending = [other, current, stale, invalid, { ...legacy, json: '{"schemaVersion":1}' }]
  })
  expect(await f.analytics.status()).toMatchObject({ lost: 1 })
  const stored = await f.store.read()
  expect(stored.pending).toEqual(expect.arrayContaining([other, current, invalid]))
  expect(stored.pending.some(item => item.eventId === stale.eventId || item.eventId === legacy.eventId)).toBe(false)
  expect(f.goalReceipts()).toHaveLength(0)
})

it('records a loss when the outbox is at capacity without replacing the original observations', async () => {
  const f = await runtime()
  const owner = (await f.identity()).owner
  const existing = Array.from({ length: 1000 }, () => queuedObservation(owner))
  await f.store.update((state) => {
    state.pending = existing
  })
  await f.analytics.feature('goal', 'completed', subject, 1, proof('2'))
  const stored = await f.store.read()
  expect(stored.lost).toBe(1)
  expect(stored.pending).toEqual(existing)
})

it.each([
  ['darwin', 'macos'], ['win32', 'windows'], ['linux', 'linux'], ['freebsd', 'other'],
] as const)('projects the allowlisted platform name for %s', async (system, expected) => {
  vi.mocked(platform).mockReturnValue(system)
  const f = await runtime('dashboard')
  await f.analytics.feature('goal', 'completed', subject, 1, proof('2'))
  await vi.advanceTimersByTimeAsync(1_000)
  await vi.waitFor(() => {
    expect(f.goalReceipts()).toHaveLength(1)
  })
  const [delivery] = f.goalReceipts()
  expect(delivery?.[0]).toMatchObject({ surface: 'dashboard', os: expected })
  expect(delivery?.[2].get('X-Verboo-Analytics-Installation')).toBeNull()
})

it.each([
  { decisionOrder: undefined },
  { decisionOrder: '9223372036854775808' },
  { serverProof: proof('4') },
  { serverProof: undefined },
  { serverTime: undefined },
])('does not queue opening observations for incomplete consent ordering %o', async (overrides) => {
  const f = await runtime('desktop', readyConsent(overrides))
  expect(await f.analytics.status()).toMatchObject({ consent: { decision: 'granted' } })
  await vi.advanceTimersByTimeAsync(1_000)
  expect((await f.store.read()).pending).toEqual([])
  expect(f.receipt).not.toHaveBeenCalled()
})

it.each(['wrong-event', 'wrong-digest', 'rejected', 'stored-mismatch'] as const)('keeps an unconfirmed delivery pending: %s', async (outcome) => {
  const f = await runtime()
  const owner = (await f.identity()).owner
  const item = queuedObservation(owner, outcome === 'stored-mismatch' ? { eventId: randomUUID() } : {})
  const expected = outcome === 'stored-mismatch' ? 0 : 1
  await f.store.update((state) => { state.pending = [item] })
  const accepted = f.receipt.getMockImplementation()
  if (accepted === undefined) throw new Error('Expected the default collector receipt')
  f.receipt.mockImplementation(async (event, body, headers) => {
    if (event.feature !== 'goal') return accepted(event, body, headers)
    if (outcome === 'rejected') throw new AccountRequestError('contract_error', 400)
    return {
      data: { status: 'accepted', receipt: {
        eventId: outcome === 'wrong-event' ? randomUUID() : event.eventId,
        payloadSha256: outcome === 'wrong-digest' ? 'a'.repeat(64) : createHash('sha256').update(body).digest('hex'),
      } },
    }
  })
  await vi.advanceTimersByTimeAsync(1_000)
  await vi.waitFor(async () => {
    const stored = await f.store.read()
    expect(stored.pending.find(row => row.eventId === item.eventId)).toMatchObject({ json: item.json, attempts: 1 })
  })
  expect(f.goalReceipts()).toHaveLength(expected)
})

it('reports storage failures through the remote preference and leaves optional work isolated', async () => {
  const f = await runtime()
  const key = credentialKey('verboo-product-analytics', 'state')
  await f.ctx.credentials.modifyRecord(key, async () => ({ kind: 'grant', payload: { version: 42 } }))
  expect(await f.analytics.status()).toEqual({ consent: null, pending: 0, lost: 0, failure: 'storage' })
  expect(await f.analytics.choose('granted')).toEqual({ ok: false, code: 'storage' })
})

it('disallows account-scoped observations while the account identity is unavailable', async () => {
  const f = await runtime()
  f.account.getPlatformSession.mockResolvedValue({
    origin: fixtureOrigin, token: 'fixture-grant', userId: null, sessionId: 'incomplete' as AccountSessionId,
  })
  f.ctx.emit('credentials/record-updated', authorization)
  expect(await f.analytics.choose('granted')).toEqual({ ok: false, code: 'account_changed' })
  expect(await f.analytics.status()).toMatchObject({ consent: null, pending: 0 })
  expect(f.goalReceipts()).toHaveLength(0)
})

it('flushes a desktop sign-in milestone before the periodic delivery timer', async () => {
  const f = await runtime()
  await f.analytics.feature('desktop_signin_prepare', 'started', subject, 1, proof('2'))
  await vi.waitFor(() => {
    const callback = f.receipt.mock.calls.find(([event]) => event.feature === 'desktop_signin_prepare')
    expect(callback?.[0]).toMatchObject({ outcome: 'started', consentProof: proof('2') })
    expect(callback?.[2].get('Authorization')).toBeNull()
  })
})

it.each([
  { expiresAt: '2001-01-01T00:00:00Z' }, { enabled: false }, { decidedAt: '2098-01-01T00:00:00Z' },
])('does not queue an optional event outside an enabled grant %o', async (consent) => {
  const f = await runtime('cli', readyConsent(consent))
  await f.analytics.feature('goal', 'completed', subject, 1, proof('2'))
  expect((await f.store.read()).pending).toEqual([])
  expect(f.goalReceipts()).toEqual([])
})

it('does not queue an optional event bearing a malformed proof', async () => {
  const f = await runtime()
  await f.analytics.feature('goal', 'completed', subject, 1, 'invalid')
  expect((await f.store.read()).pending.map(item => eventSchema.parse(JSON.parse(item.json)).feature)).not.toContain('goal')
})

it('counts one OAuth completion across concurrent and repeated notifications of the same login', async () => {
  const f = await runtime()
  const sessionId = brandString<AccountSessionId>('fixture-oauth-session')
  const userId = brandString<AccountUserId>('fixture-oauth-user')
  f.account.getPlatformSession.mockResolvedValue({ origin: fixtureOrigin, token: 'fixture-grant', userId, sessionId })
  f.account.resolveToken.mockResolvedValue('fixture-grant')
  f.ctx.emit('credentials/record-updated', authorization)
  const release = Promise.withResolvers<null>()
  cleanup.push(async () => { release.resolve(null) })
  f.account.getProfile.mockImplementationOnce(() => release.promise).mockResolvedValue(null)
  const notifyLogin = (id: string, startedAt = Date.now(), completedAt = Date.now()) => {
    const attempt = brandString<SignInAttemptId>(id)
    f.ctx.emit('verboo-account/login-started', attempt)
    f.ctx.emit('verboo-account/login-completed', sessionId, attempt, startedAt, completedAt)
  }
  const recent = Date.now()
  f.ctx.emit('verboo-account/login-completed', sessionId, brandString<SignInAttemptId>('missing-start'), recent, recent)
  const replaced = brandString<SignInAttemptId>('replaced-login')
  f.ctx.emit('verboo-account/login-started', replaced)
  f.ctx.emit('verboo-account/login-completed', brandString<AccountSessionId>('previous-login'), replaced, recent, recent)
  notifyLogin('invalid-time', recent, recent - 1000)
  await vi.advanceTimersByTimeAsync(0)
  expect(f.account.getProfile).not.toHaveBeenCalled()
  notifyLogin('original')
  await vi.waitFor(() => { expect(f.account.getProfile).toHaveBeenCalledTimes(1) })
  notifyLogin('concurrent')
  await vi.advanceTimersByTimeAsync(0)
  expect(f.account.getProfile).toHaveBeenCalledTimes(1)
  release.resolve(null)
  await vi.waitFor(async () => { expect((await f.identity()).observedLogin).toBe(sessionId) })
  await vi.advanceTimersByTimeAsync(1000)
  const logins = () => f.receipt.mock.calls.filter(([event]) => event.name === 'product_login_completed')
  expect(logins()).toHaveLength(1)
  notifyLogin('repeated')
  await vi.waitFor(() => { expect(f.account.getProfile).toHaveBeenCalledTimes(2) })
  await vi.advanceTimersByTimeAsync(1000)
  expect(logins()).toHaveLength(1)
  expect(logins()[0]?.[2].get('Authorization')).toBe('Bearer fixture-grant')
})

it('collects only recognized outcomes for locally observed schedules', async () => {
  const f = await runtime()
  const session = f.ctx.sessions.create(SessionId('fixture-schedule'))
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'Private request' }],
    source: { kind: 'user' } }), { surfaceOp: 'append' })
  for (const [name, id, argumentsText, resultText] of [
    ['schedule_create', 'created', '{"label":"Private name"}', '{"kind":"rrule","label":"Private name"}'],
    ['schedule_edit', 'pending', '{"action":"delete"}', 'Unrecognized result'],
  ] as const) {
    const callId = id as never
    session.append('tool/call', { turn: 1, step: 1, callId, name, arguments: argumentsText })
    session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({
      callId, content: [{ type: 'text', text: resultText }], isError: false,
    }) }, { surfaceOp: 'append' })
  }
  const observed = async () => (await f.store.read()).pending
    .map(item => eventSchema.parse(JSON.parse(item.json))).filter(event => event.feature?.startsWith('schedule_') === true)
  await vi.waitFor(async () => { expect(await observed()).toHaveLength(5) })
  const events = await observed()
  expect(events.map(event => [event.feature, event.outcome])).toEqual(expect.arrayContaining([
    ['schedule_create', 'started'], ['schedule_create', 'completed'], ['schedule_rrule', 'started'],
    ['schedule_rrule', 'completed'], ['schedule_delete', 'started'],
  ]))
  expect(JSON.stringify(events)).not.toMatch(/Private|Unrecognized/)
})

it.each(['session', 'storage', 'token', 'missing-token'] as const)(
  'fences optional observations while capturing %s', async (stage) => {
    const f = await runtime()
    await vi.advanceTimersByTimeAsync(0)
    const rotate = () => { f.ctx.emit('credentials/record-updated', authorization) }
    const session = {
      origin: fixtureOrigin, token: 'fixture-token', userId: brandString<AccountUserId>('fixture-user'),
      sessionId: brandString<AccountSessionId>('fixture-session'),
    }
    if (stage === 'session') f.account.getPlatformSession.mockImplementationOnce(async () => { rotate(); return null })
    if (stage === 'storage') {
      const modify = f.ctx.credentials.modifyRecord.bind(f.ctx.credentials)
      vi.spyOn(f.ctx.credentials, 'modifyRecord').mockImplementationOnce(async (key, update) => {
        const record = await modify(key, update)
        rotate()
        return record
      })
    }
    if (stage === 'token' || stage === 'missing-token') {
      f.account.getPlatformSession.mockResolvedValue(session)
      f.account.resolveToken.mockResolvedValue(session.token)
      await f.analytics.status()
      await vi.advanceTimersByTimeAsync(0)
      if (stage === 'token') f.account.resolveToken.mockImplementationOnce(async () => { rotate(); return session.token })
      else f.account.resolveToken.mockResolvedValueOnce(undefined)
    }
    await f.analytics.feature('goal', 'completed', subject, 1, proof('2'))
    expect((await f.store.read()).pending.map(item => eventSchema.parse(JSON.parse(item.json)).feature)).not.toContain('goal')
    expect(f.goalReceipts()).toHaveLength(0)
  },
)

it('drops an observation whose owner generation changes while its outbox write is waiting', async () => {
  const f = await runtime()
  await vi.advanceTimersByTimeAsync(0)
  const change = f.ctx.credentials.modifyRecord.bind(f.ctx.credentials)
  const records = vi.spyOn(f.ctx.credentials, 'modifyRecord')
  records.mockImplementationOnce((key, mutate) => {
    records.mockImplementationOnce((queueKey, enqueue) => change(queueKey, (record) => {
      f.ctx.emit('credentials/record-updated', authorization)
      return enqueue(record)
    }))
    return change(key, mutate)
  })
  await f.analytics.feature('goal', 'completed', subject, 1, proof('2'))
  expect((await f.store.read()).pending.map(item => eventSchema.parse(JSON.parse(item.json)).feature)).not.toContain('goal')
  await f.analytics.feature('goal', 'completed', subject, 1, proof('2'))
  expect((await f.store.read()).pending.map(item => eventSchema.parse(JSON.parse(item.json)).feature)).toContain('goal')
})

it('does not fetch consent for the account replaced between selection and network admission', async () => {
  const f = await runtime()
  await vi.advanceTimersByTimeAsync(0)
  const calls = f.consentRead.mock.calls.length
  f.account.getPlatformSession.mockResolvedValueOnce(null).mockResolvedValue({
    origin: fixtureOrigin, token: 'fixture-token', userId: brandString<AccountUserId>('fixture-user'),
    sessionId: brandString<AccountSessionId>('fixture-session'),
  })
  f.account.resolveToken.mockResolvedValue('fixture-token')
  expect(await f.analytics.status()).toMatchObject({ consent: null, failure: 'unavailable' })
  expect(f.consentRead).toHaveBeenCalledTimes(calls)
})

it('does not resurrect an in-flight observation discarded by another Host', async () => {
  const f = await runtime()
  await vi.advanceTimersByTimeAsync(0)
  const owner = (await f.identity()).owner
  const item = queuedObservation(owner)
  await f.store.update((state) => { state.pending = [item] })
  const original = f.receipt.getMockImplementation()
  if (original === undefined) throw new Error('Missing collector fixture implementation')
  f.receipt.mockImplementation(async (event, body, headers) => {
    if (event.eventId !== item.eventId) return original(event, body, headers)
    await f.store.update((state) => {
      state.pending = state.pending.filter(row => row.eventId !== item.eventId)
    })
    throw new AccountRequestError('network_error')
  })
  await vi.advanceTimersByTimeAsync(1_000)
  expect((await f.store.read()).pending).toEqual([])
  expect(f.goalReceipts()).toHaveLength(1)
})

it.each(['desktop', 'cli'] as const)('does not observe a reopened or unauthorized turn on %s', async (surface) => {
  const id = SessionId('fixture-reopened-turn')
  const user = createMessage({ role: 'user', content: [{ type: 'text', text: 'Private request' }], source: { kind: 'user' } })
  const f = await runtime(surface, readyConsent({ serverProof: undefined }), (ctx) => {
    const session = ctx.sessions.create(id)
    session.append('turn/start', { turn: 1 })
    session.append('user/message', user, { surfaceOp: 'append' })
  })
  const session = f.ctx.sessions.get(id)!
  const receipt = createToolResultMessage({ callId: 'started-tool' as never,
    content: [{ type: 'text', text: 'Private result' }], isError: false })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('tool/result', { turn: 1, step: 1, message: receipt }, { surfaceOp: 'append' })
  session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createMessage({ role: 'assistant',
    content: [{ type: 'text', text: 'Private result' }], source: { kind: 'model', provider: 'fixture', model: 'fixture' } }),
  }, { surfaceOp: 'append' })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  session.append('turn/start', { turn: 2 })
  const agent = { session } as never
  const startFrame = { type: 'start', attemptId: 'current' as never, revision: 1, turn: 2, step: 1 } as const
  const chunk = { type: 'chunk', attemptId: startFrame.attemptId, revision: 2, index: 0,
    time: Date.now(), chunk: { type: 'text-delta', index: 0, text: 'Private partial response' } } as const
  f.ctx.emit('agent/assistant-stream', { agent, frame: { ...startFrame, turn: 1 } })
  f.ctx.emit('agent/assistant-stream', { agent, frame: startFrame })
  f.ctx.emit('agent/assistant-stream', { agent, frame: chunk })
  session.append('user/message', user, { surfaceOp: 'append' })
  session.append('user/message', user, { surfaceOp: 'append' })
  session.append('step/start', { turn: 2, step: 1 })
  const pending = 'fresh-tool' as never
  session.append('tool/call', { turn: 2, step: 1, callId: pending, name: 'schedule_create', arguments: '{}' })
  f.ctx.emit('agent/assistant-stream', { agent, frame: chunk })
  session.append('turn/end', { turn: 2, reason: { kind: 'error', error: { code: 'UNKNOWN', message: 'Private error' } } })
  await vi.advanceTimersByTimeAsync(0)
  expect((await f.store.read()).pending).toEqual([])
  expect(f.receipt).not.toHaveBeenCalled()
})

it('does not grant a restored turn a proof if only its later user message is new', async () => {
  const id = SessionId('fixture-restored-turn')
  const f = await runtime('desktop', readyConsent({ desktopResponseDiagnosticsSupported: true }), (ctx) => {
    ctx.sessions.create(id).append('turn/start', { turn: 1 })
  })
  const session = f.ctx.sessions.get(id)!
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'Private request' }],
    source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'max-tokens' } })
  await vi.advanceTimersByTimeAsync(0)
  const events = (await f.store.read()).pending.map(item => eventSchema.parse(JSON.parse(item.json)))
  expect(events.some(event => event.feature === 'desktop_response_attempt')).toBe(false)
  expect(events.some(event => event.feature === 'desktop_response_output_limit')).toBe(false)
})

it.each(['desktop', 'cli'] as const)('omits an output ceiling outside a consented desktop turn on %s', async (surface) => {
  const f = await runtime(surface, readyConsent({ desktopResponseDiagnosticsSupported: true }))
  const session = f.ctx.sessions.create(SessionId('fixture-output-ceiling'))
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'Private input' }],
    source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 1, step: 1 })
  if (surface === 'desktop') expect(await f.analytics.choose('denied')).toMatchObject({ ok: true })
  session.append('turn/end', { turn: 1, reason: { kind: 'max-tokens' } })
  await vi.advanceTimersByTimeAsync(1_000)
  const pending = (await f.store.read()).pending.map(item => eventSchema.parse(JSON.parse(item.json)))
  expect([...pending, ...f.receipt.mock.calls.map(([event]) => event)]
    .some(event => event.feature === 'desktop_response_output_limit')).toBe(false)
})

it('reports a resumed interruption once and leaves its execution duration unknown', async () => {
  const f = await runtime('desktop', readyConsent({ desktopTechnicalSupported: true }))
  const session = f.ctx.sessions.create(SessionId('fixture-interruption-reopened'))
  const agent = { session } as never
  f.ctx.emit('agent/created', { agent, source: 'resume' })
  f.ctx.emit('session/interruption-observed', { sessionId: session.id, turn: 1, lastEventAt: Date.now() - 604800001 })
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'Private input' }],
    source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'interrupted' } })
  f.ctx.emit('agent/created', { agent, source: 'startup' })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(f.receipt.mock.calls.filter(([event]) => event.feature === 'desktop_turn_interrupted')).toHaveLength(0)
  f.ctx.emit('session/interruption-observed', { sessionId: session.id, turn: 1, lastEventAt: Date.now() })
  await vi.advanceTimersByTimeAsync(1_000)
  f.ctx.emit('agent/created', { agent, source: 'resume' })
  await vi.advanceTimersByTimeAsync(1_000)
  const reports = f.receipt.mock.calls.filter(([event]) => event.feature === 'desktop_turn_interrupted')
  expect(reports).toHaveLength(1)
  expect(reports[0]![0].outcome).toBe('failed')
  expect(typeof reports[0]![0].operationId).toBe('string')
  expect(reports[0]![0]).not.toHaveProperty('durationMs')
  expect(reports[0]![1]).not.toContain('Private input')
})

it.each([
  ['completed continuation', 1, 1],
  ['original with partial text', 1, 1],
  ['completed compact continuation after a second cut', 1, 1],
  ['wrong root', 0, 0],
  ['wrong parent', 0, 0],
  ['nonadjacent turn', 0, 0],
  ['cancelled continuation', 1, 0],
  ['continuation without saved text', 1, 0],
  ['continuation without a step', 0, 0],
  ['external model', 0, 0],
  ['revoked consent', 0, 0],
] as const)('observes a Desktop output recovery under its human turn: %s', async (scenario, firstTexts, completions) => {
  const f = await runtime('desktop', readyConsent({ desktopResponseDiagnosticsSupported: true }))
  const startedAt = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(startedAt)
  const session = f.ctx.sessions.create(SessionId('fixture-paid-recovery'))
  const input = createMessage({ role: 'user', content: [{ type: 'text', text: 'Private input' }],
    source: { kind: 'user' } })
  const dispatch = agentEvents(f.ctx, { session } as Agent)
  const streamText = (turn: number) => {
    const attemptId = LlmAttemptId(`fixture-paid-continuation-${turn}`)
    dispatch.emit('agent/assistant-stream', { frame: { type: 'start', attemptId, revision: 1, turn, step: 1 } })
    dispatch.emit('agent/assistant-stream', { frame: { type: 'chunk', attemptId, revision: 2, index: 0,
      time: Date.now(), chunk: { type: 'text-delta', index: 0, text: 'Private continuation' } } })
  }
  const beginRecovery = (turn: number, parentTurn: number) => {
    session.append('turn/start', { turn })
    if (scenario !== 'continuation without a step') session.append('step/start', { turn, step: 1 })
    session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'Private recovery context' }],
      source: { kind: 'verboo-output-recovery', parentTurn, root: scenario === 'wrong root' ? MessageId('unrelated-input') : input.id,
        form: 'notice', summary: 'Private recovery' },
    }), { surfaceOp: 'append' })
  }
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('user/message', input, { surfaceOp: 'append' })
  if (scenario === 'original with partial text') streamText(1)
  session.append('turn/end', { turn: 1, reason: { kind: 'max-tokens' } })
  await vi.advanceTimersByTimeAsync(2_000)
  clock.mockReturnValue(startedAt + 2_000)
  if (scenario === 'revoked consent') expect(await f.analytics.choose('denied')).toMatchObject({ ok: true })
  const turn = scenario === 'nonadjacent turn' || scenario === 'completed compact continuation after a second cut' ? 3 : 2
  if (scenario === 'completed compact continuation after a second cut') {
    beginRecovery(2, 1)
    streamText(2)
    session.append('turn/end', { turn: 2, reason: { kind: 'max-tokens' } })
  }
  beginRecovery(turn, scenario === 'wrong parent' ? 0 : scenario === 'completed compact continuation after a second cut' ? 2 : 1)
  if (scenario !== 'external model') streamText(turn)
  session.append('assistant/message', { turn, step: 1, stream: [], message: createMessage({ role: 'assistant',
    content: scenario === 'continuation without saved text' ? [] : [{ type: 'text', text: 'Private continuation' }],
    source: { kind: 'model', provider: scenario === 'external model' ? 'fixture-provider' : 'deepseek-account', model: 'fixture' },
  }) }, { surfaceOp: 'append' })
  session.append('turn/end', { turn, reason: scenario === 'cancelled continuation'
    ? { kind: 'aborted', reason: { kind: 'user' } } : { kind: 'completed' } })

  await vi.advanceTimersByTimeAsync(1_000)
  const events = f.receipt.mock.calls.map(([event]) => event)
  expect(events.filter(event => event.feature === 'desktop_response_attempt')).toHaveLength(1)
  expect(events.filter(event => event.feature === 'desktop_response_output_limit')).toHaveLength(1)
  expect(events.filter(event => event.name === 'product_first_text_observed')).toEqual(firstTexts === 0 ? [] : [expect.objectContaining({
    operationId: responseOperationId(`first-text:${session.id}`, 1),
    durationMs: scenario === 'original with partial text' ? 0 : 2_000,
  })])
  expect(events.filter(event => event.name === 'product_response_completed')).toEqual(completions === 0 ? [] : [expect.objectContaining({
    operationId: responseOperationId(session.id, 1), modality: 'verboo_gateway', outcome: 'completed', durationMs: 2_000,
  })])
  expect(JSON.stringify(events)).not.toMatch(/Private|fixture-paid-recovery/)
})

it('measures model attempts, bounded tool categories and blocked turn duration', async () => {
  const f = await runtime('desktop', readyConsent({ desktopTechnicalSupported: true, desktopResponseDiagnosticsSupported: true }))
  const session = f.ctx.sessions.create(SessionId('fixture-technical-operations'))
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'Private input' }],
    source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 1, step: 1 })
  const dispatch = agentEvents(f.ctx, { session } as Agent)
  const attemptId = LlmAttemptId('fixture-abandoned-attempt')
  dispatch.emit('agent/assistant-stream', { frame: { type: 'start', attemptId, revision: 1, turn: 1, step: 1 } })
  dispatch.emit('agent/assistant-stream', { frame: { type: 'end', attemptId: LlmAttemptId('stale-attempt'), revision: 2,
    index: 0, outcome: { kind: 'abandoned' },
  } })
  dispatch.emit('agent/assistant-stream', { frame: { type: 'end', attemptId, revision: 1, index: 0, outcome: { kind: 'abandoned' } } })
  dispatch.emit('agent/assistant-stream', { frame: { type: 'end', attemptId, revision: 3, index: 0, outcome: { kind: 'abandoned' } } })
  for (const [index, eventType] of (['assistant/message', 'assistant/attempt'] as const).entries()) {
    const revision = 4 + index * 3
    const id = LlmAttemptId(`fixture-${eventType}`)
    dispatch.emit('agent/assistant-stream', { frame: { type: 'start', attemptId: id, revision, turn: 1, step: 1 } })
    dispatch.emit('agent/assistant-stream', { frame: { type: 'end', attemptId: id, revision: revision + 2, index: 0,
      outcome: { kind: 'committed', eventType, seq: 2 as never },
    } })
  }
  const names = ['bash', 'read', 'browser_open', 'mcp__fixture__example', 'schedule_create', 'private_custom_name']
  for (const [index, name] of names.entries()) {
    const callId = `fixture-tool-${index}` as never
    session.append('tool/call', { turn: 1, step: 1, callId, name, arguments: '{"private":"command payload"}' })
    session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({
      callId, content: [{ type: 'text', text: 'Private tool output' }], isError: true,
    }) }, { surfaceOp: 'append' })
  }
  session.append('turn/end', { turn: 1, reason: { kind: 'blocked' } })
  session.append('turn/start', { turn: 2 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'Private second input' }],
    source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 2, step: 1 })
  session.append('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  session.append('turn/start', { turn: 3 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'Private third input' }],
    source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 3, step: 1 })
  session.append('turn/end', { turn: 3, reason: { kind: 'max-tokens' } })
  const observed = async () => {
    const pending = (await f.store.read()).pending.map(item => eventSchema.parse(JSON.parse(item.json)))
    const delivered = f.receipt.mock.calls.map(([event]) => event)
    return [...new Map([...pending, ...delivered].map(event => [event.eventId, event] as const)).values()]
  }
  await vi.waitFor(async () => {
    expect((await observed()).filter(event => event.feature?.startsWith('desktop_turn_'))).toHaveLength(2)
    expect((await observed()).some(event => event.feature === 'desktop_response_output_limit')).toBe(true)
  })
  const events = await observed()
  const attempts = events.filter(event => event.feature === 'desktop_model_attempt')
  expect(attempts.map(event => event.outcome).sort()).toEqual(['cancelled', 'completed', 'failed'])
  expect(attempts.every(event => typeof event.durationMs === 'number')).toBe(true)
  const expectedTurnOutcomes = [
    ['desktop_turn_blocked', 'failed'],
    ['desktop_turn_cancelled', 'cancelled'],
    ['desktop_response_output_limit', 'completed'],
  ] as const
  for (const [feature, outcome] of expectedTurnOutcomes) {
    const event = events.find(event => event.feature === feature)
    expect(event?.outcome).toBe(outcome)
    expect(typeof event?.durationMs).toBe('number')
  }
  const tools = events.filter(event => event.feature === 'tool')
  expect(tools.map(event => event.toolCategory).sort()).toEqual(['browser','file','mcp','other','schedule','shell'])
  expect(tools.every(event => event.outcome === 'failed' && typeof event.durationMs === 'number')).toBe(true)
  expect(JSON.stringify(events)).not.toMatch(/Private|command payload|private_custom_name|mcp__fixture/)
})

it.each([
  ['desktop', true, 'denied'], ['desktop', false, 'granted'], ['cli', true, 'granted'],
] as const)('does not send interruption telemetry on %s with capability %s and decision %s', async (surface, capability, decision) => {
  const f = await runtime(surface, readyConsent({ desktopTechnicalSupported: capability, decision }))
  const session = f.ctx.sessions.create(SessionId('fixture-unavailable-interruption'))
  f.ctx.emit('session/interruption-observed', { sessionId: session.id, turn: 1, lastEventAt: Date.now() })
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'Private input' }],
    source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(f.receipt.mock.calls.some(([event]) => event.feature === 'desktop_turn_interrupted' || event.feature === 'desktop_turn_cancelled')).toBe(false)
})

it('isolates an optional storage failure from a live conversation', async () => {
  const f = await runtime()
  await vi.advanceTimersByTimeAsync(0)
  vi.spyOn(f.ctx.credentials, 'modifyRecord').mockRejectedValueOnce(new Error('Fixture disk unavailable'))
  const session = f.ctx.sessions.create(SessionId('fixture-storage-failure'))
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'Private request' }],
    source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await vi.advanceTimersByTimeAsync(0)
  const queued = (await f.store.read()).pending.map(item => eventSchema.parse(JSON.parse(item.json)))
  expect(queued.some(event => event.feature === 'desktop_response_attempt')).toBe(false)
  expect(f.ctx.sessions.get(session.id)).toBe(session)
})

it.each(['dashboard', 'desktop'] as const)('does not deliver trial retry outcomes after the grant becomes invalid on %s', async (surface) => {
  const f = await runtime(surface, readyConsent({ desktopTrialTelemetrySupported: true }))
  const session = f.ctx.sessions.create(SessionId('fixture-ineligible-retry'))
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'Fixture request' }],
    source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 1, step: 1 })
  f.ctx.emit('verboo-account/trial-retry-started', session.id)
  if (surface === 'dashboard') {
    await f.analytics.feature('desktop_trial_modal_manual', 'completed', subject, 1, proof('2'))
  } else {
    expect(await f.analytics.choose('denied')).toMatchObject({ ok: true })
  }
  session.append('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  await vi.advanceTimersByTimeAsync(1000)
  const pending = (await f.store.read()).pending.map(item => eventSchema.parse(JSON.parse(item.json)))
  expect([...pending, ...f.receipt.mock.calls.map(([event]) => event)]
    .some(event => event.feature?.startsWith('desktop_trial_'))).toBe(false)
})

it('captures queue outcomes only for eligible user messages with a stable owner', async () => {
  const f = await runtime('desktop', readyConsent({ desktopDetailedUsageSupported: true }))
  await vi.advanceTimersByTimeAsync(0)
  const session = f.ctx.sessions.create(SessionId('fixture-queued-observations'))
  const agent = { session, inbox: { nextTurn: [], nextStep: [] } } as never
  const message = () => createMessage({ role: 'user', content: [{ type: 'text', text: 'Private queue item' }], source: { kind: 'user' } })
  const ignored = createMessage({ role: 'user', content: [{ type: 'text', text: 'Generated request' }],
    source: { kind: 'model', provider: 'fixture', model: 'fixture' } })
  const early = message()
  const kept = message()
  const unavailable = message()
  session.append('turn/start', { turn: 1 })
  session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [early, ignored] })
  f.ctx.emit('agent/inbox/claimed', { agent, message: early, turn: 1 })
  f.ctx.emit('agent/inbox/discarded', { agent, message: ignored })
  session.append('step/start', { turn: 1, step: 1 })
  f.account.getPlatformSession.mockRejectedValueOnce(new Error('Fixture identity unavailable'))
  session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [unavailable, kept] })
  session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 2, inserted: [kept] })
  f.ctx.emit('agent/inbox/claimed', { agent, message: unavailable, turn: 1 })
  f.ctx.emit('agent/inbox/discarded', { agent, message: kept })
  f.ctx.emit('agent/inbox/claimed', { agent, message: kept, turn: 1 })
  f.ctx.emit('agent/inbox/claimed', { agent, message: kept, turn: 1 })
  await vi.advanceTimersByTimeAsync(0)
  const pending = (await f.store.read()).pending.map(item => eventSchema.parse(JSON.parse(item.json)))
  expect(pending.filter(event => event.feature?.startsWith('queue_item_'))).toMatchObject([{
    feature: 'queue_item_sent_automatically', eventId: responseOperationId(`queue-outcome:${session.id}:${kept.id}`, 0),
  }])
  expect(JSON.stringify(pending)).not.toMatch(/Private queue item|Generated request/)
})

it('coalesces the consent refresh while a delivery tick is still waiting for the API', async () => {
  const f = await runtime()
  await vi.advanceTimersByTimeAsync(0)
  const pending = Promise.withResolvers<unknown>()
  cleanup.push(async () => { pending.resolve({ data: readyConsent() }) })
  const initial = f.consentRead.mock.calls.length
  f.consentRead.mockImplementationOnce(() => pending.promise)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(f.consentRead).toHaveBeenCalledTimes(initial + 1)
  pending.reject(new AccountRequestError('network_error'))
  await vi.advanceTimersByTimeAsync(0)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(f.consentRead).toHaveBeenCalledTimes(initial + 2)
})

it('preserves the first queued bytes when another Host observed the same response', async () => {
  const f = await runtime()
  const session = f.ctx.sessions.create(SessionId('fixture-shared-response'))
  const eventId = responseOperationId(session.id, 1)
  const row = queuedObservation((await f.identity()).owner, { eventId })
  const original = { ...row, json: JSON.stringify({ ...eventSchema.parse(JSON.parse(row.json)),
    eventId, name: 'product_response_completed', outcome: 'completed', durationMs: 42, operationId: eventId }) }
  await f.store.update((state) => { state.pending.push(original) })
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'Private request' }],
    source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createMessage({ role: 'assistant',
    content: [{ type: 'text', text: 'Private response' }], source: { kind: 'model', provider: 'fixture', model: 'fixture' } }),
  }, { surfaceOp: 'append' })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await vi.advanceTimersByTimeAsync(0)
  expect((await f.store.read()).pending.filter(item => item.eventId === eventId)).toEqual([original])
})

it('stops an already selected delivery batch when its account generation changes', async () => {
  const f = await runtime()
  await vi.advanceTimersByTimeAsync(0)
  const owner = (await f.identity()).owner
  const first = queuedObservation(owner)
  const second = queuedObservation(owner)
  await f.store.update((state) => { state.pending = [first, second] })
  const accept = f.receipt.getMockImplementation()
  if (accept === undefined) throw new Error('Missing collector fixture implementation')
  f.receipt.mockImplementation(async (event, body, headers) => {
    if (event.eventId === first.eventId) f.ctx.emit('credentials/record-updated', authorization)
    return accept(event, body, headers)
  })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(f.goalReceipts().map(([event]) => event.eventId)).toEqual([first.eventId])
  expect((await f.store.read()).pending).toContainEqual(second)
})

it('does not start a delivery loop when the Host stops during projection registration', async () => {
  const ctx = new Context()
  cleanup.push(() => ctx.fiber.dispose())
  await ctx.plugin(SerializedCredentials)
  await ctx.plugin(AnonymousAccount)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  const hook = ctx.sessionProjections.register.bind(ctx.sessionProjections)
  const waiting = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  cleanup.push(async () => { release.resolve(undefined) })
  vi.spyOn(ctx.sessionProjections, 'register').mockImplementation(async (definition) => {
    const handle = await hook(definition)
    waiting.resolve(undefined)
    await release.promise
    return handle
  })
  const request = vi.spyOn(VerbooHttp.prototype, 'request').mockRejectedValue(new Error('Application stopped'))
  const fiber = ctx.plugin(VerbooAnalytics, { apiOrigin: fixtureOrigin, routerBaseURL: fixtureOrigin + '/router/v1' })
  await waiting.promise
  const stopped = fiber.dispose()
  release.resolve(undefined)
  await stopped
  expect(ctx.get('verbooAnalytics')).toBeUndefined()
  expect(request).not.toHaveBeenCalled()
})

it('requires consent and sends only a completed root response through the real service', async () => {
  const home = await mkdtemp(join(tmpdir(), 'verboo-product-analytics-'))
  cleanup.push(() => rm(home, { recursive: true, force: true }))
  const events: Record<string, unknown>[] = []
  const responseDeliveries: string[] = []
  const rejectedDeliveries: string[] = []
  const receipts = new Map<string, { scope: string; payloadSha256: string }>()
  const receiptConflicts: string[] = []
  const advertisedCapabilities = new Map<string, Record<string, boolean>>()
  const installationSecrets = new Set<string>()
  let rejectEvents = false
  let includeServerProof = true
  let supportsTurnErrorReason = false
  let supportsTrialTelemetry = false
  let supportsResponseDiagnostics = false
  let supportsTechnical = false
  let nextConsentReply: { captured: PromiseWithResolvers<undefined>; release: PromiseWithResolvers<undefined> } | undefined
  let serverNow = Date.now()
  let serverOrder = 9007199254740992n // Above Number.MAX_SAFE_INTEGER.
  let consent = { subjectId: 'a'.repeat(64), decision: 'unknown', revision: 0, policyVersion: 1,
    decidedAt: '2020-01-01T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z', enabled: true, decisionOrder: '0' }
  const server = createAnalyticsServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += String(part)
    res.setHeader('content-type', 'application/json')
    if (req.url === '/api/analytics/product-consent') {
      if (req.method === 'PUT') {
        const decision = z.object({ decision: z.enum(['granted', 'denied']) }).parse(JSON.parse(body)).decision
        consent = { ...consent, decision, revision: consent.revision + 1, decisionOrder: String(++serverOrder) }
      }
      const issued = String(++serverOrder)
      const serverProof = proof(issued)
      const capabilities = {
        desktopTurnErrorReasonSupported: supportsTurnErrorReason && req.headers['x-verboo-analytics-turn-error-reason'] === '1',
        desktopDetailedUsageSupported: supportsTurnErrorReason && req.headers['x-verboo-analytics-detailed-usage'] === '1',
        desktopTrialTelemetrySupported: supportsTrialTelemetry && req.headers['x-verboo-analytics-desktop-trial-telemetry'] === '1',
        desktopResponseDiagnosticsSupported: supportsResponseDiagnostics && req.headers['x-verboo-analytics-desktop-response-diagnostics'] === '1',
        desktopTechnicalSupported: supportsTechnical && req.headers['x-verboo-analytics-desktop-technical'] === '1',
      }
      if (includeServerProof) advertisedCapabilities.set(serverProof, capabilities)
      const data = { ...consent, region: 'outside_europe', desktopAcquisitionSupported: true,
        ...capabilities,
        ...(consent.decision === 'unknown' && consent.revision === 0 ? { regionalDefault: true } : {}),
        serverTime: new Date(serverNow).toISOString(), serverOrder: issued,
        ...(includeServerProof ? { serverProof } : {}) }
      const held = nextConsentReply
      if (held !== undefined) {
        nextConsentReply = undefined
        held.captured.resolve(undefined)
        await held.release.promise
      }
      res.end(JSON.stringify({ data }))
      return
    }
    if (req.url === '/api/analytics/product-events') {
      installationSecrets.add(String(req.headers['x-verboo-analytics-installation'] ?? ''))
      const event = eventSchema.parse(JSON.parse(body))
      if (rejectEvents) {
        if (event.feature === 'browser') rejectedDeliveries.push(event.eventId)
        res.statusCode = 503
        res.end('{}')
        return
      }
      const scope = String(req.headers['x-verboo-analytics-scope'] ?? '')
      const payloadSha256 = createHash('sha256').update(body).digest('hex')
      const previous = receipts.get(event.eventId)
      if (previous === undefined) {
        receipts.set(event.eventId, { scope, payloadSha256 })
        events.push(event)
      } else if (previous.scope !== scope || previous.payloadSha256 !== payloadSha256) {
        receiptConflicts.push(event.eventId)
        res.statusCode = 409
        res.end('{}')
        return
      }
      if (event.name === 'product_response_completed') {
        responseDeliveries.push(event.eventId)
        // A stored event can be retried when its acknowledgement is lost.
        if (responseDeliveries.length === 1) {
          res.destroy()
          return
        }
      }
      res.statusCode = 202
      res.end(JSON.stringify({ data: { status: 'accepted', eventId: event.eventId,
        receipt: { eventId: event.eventId, payloadSha256 } } }))
      return
    }
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => { resolve() }) })
  cleanup.push(() => new Promise<void>((resolve, reject) => {
    server.close((error) => { if (error) reject(error); else resolve() })
  }))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('server missing address')
  const origin = `http://127.0.0.1:${address.port}`
  const config = join(home, 'cordis.yml')
  await writeFile(config, [
    '- name: cordis:credentials', '  config:', `    path: ${JSON.stringify(join(home, 'credentials.yml'))}`, '    watch: false',
    '- name: cordis:account', '- name: cordis:sessions', '- name: cordis:projections',
    '- name: cordis:analytics', '  config:', `    apiOrigin: ${origin}`, `    routerBaseURL: ${origin}/router/v1`,
    '    allowLoopbackHttp: true', '    surface: desktop', '    appVersion: fixture', '    retryIntervalMs: 1000', '',
  ].join('\n'))
  const ctx = new Context()
  cleanup.push(() => ctx.fiber.dispose())
  ctx.baseUrl = pathToFileURL(config).href
  await ctx.plugin(Loader)
  Object.assign(ctx.loader.builtins, { include: Include, credentials: LocalCredentialProvider, account: AnonymousAccount,
    sessions: SessionStore, projections: SessionProjectionRegistry, analytics: VerbooAnalytics })
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href } })
  await ctx.loader.await()
  const initialStatus = await ctx.verbooAnalytics.status()
  expect(initialStatus.consent?.decision).toBe('unknown')
  expect(initialStatus.consent).not.toHaveProperty('region')
  expect(initialStatus.consent).not.toHaveProperty('regionalDefault')
  expect(initialStatus.consent).not.toHaveProperty('desktopAcquisitionSupported')
  expect(events).toEqual([])
  expect((await ctx.verbooAnalytics.choose('granted')).ok).toBe(true)
  const session = ctx.sessions.create(SessionId('fixture-root'))
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'SECRET PROMPT' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  const dispatch = agentEvents(ctx, { session } as Agent)
  const attemptId = LlmAttemptId('attempt')
  dispatch.emit('agent/assistant-stream', { frame: { type: 'start', attemptId, revision: 1, turn: 1, step: 1 } })
  dispatch.emit('agent/assistant-stream', { frame: { type: 'chunk', attemptId, revision: 2, index: 0,
    time: Date.now(), chunk: { type: 'reasoning-delta', index: 0, text: 'SECRET THINKING' } } })
  dispatch.emit('agent/assistant-stream', { frame: { type: 'chunk', attemptId: LlmAttemptId('stale-attempt'), revision: 3, index: 0,
    time: Date.now() + 200_000, chunk: { type: 'text-delta', index: 1, text: 'SECRET STALE TEXT' } } })
  dispatch.emit('agent/assistant-stream', { frame: { type: 'chunk', attemptId, revision: 1, index: 1,
    time: Date.now() + 200_000, chunk: { type: 'text-delta', index: 1, text: 'SECRET EARLY TEXT' } } })
  dispatch.emit('agent/assistant-stream', { frame: { type: 'chunk', attemptId, revision: 3, index: 1,
    time: Date.now(), chunk: { type: 'text-delta', index: 1, text: '' } } })
  dispatch.emit('agent/assistant-stream', { frame: { type: 'chunk', attemptId, revision: 4, index: 2,
    time: Date.now(), chunk: { type: 'text-delta', index: 1, text: 'SECRET FIRST TEXT' } } })
  dispatch.emit('agent/assistant-stream', { frame: { type: 'chunk', attemptId, revision: 5, index: 3,
    time: Date.now(), chunk: { type: 'text-delta', index: 1, text: 'SECRET MORE TEXT' } } })
  const toolResults = [
    { name: 'sidebar_browser_open', status: 'unavailable', outcome: 'failed' },
    { name: 'sidebar_browser_open', status: 'attached', outcome: 'completed' },
    { name: 'sidebar_browser_observe', status: 'observed', outcome: 'completed' },
    { name: 'sidebar_browser_tabs', status: 'listed', outcome: 'completed' },
    { name: 'sidebar_browser_downloads', status: 'tab-unavailable', outcome: 'failed' },
    { name: 'sidebar_browser_downloads', status: 'listed', outcome: 'completed' },
    { name: 'sidebar_browser_screenshot', status: 'needs-human-input', outcome: 'cancelled' },
    { name: 'sidebar_browser_screenshot', status: 'viewport-captured', outcome: 'failed' },
    { name: 'sidebar_browser_screenshot', status: 'viewport-captured', screenshot: true, outcome: 'completed' },
    { name: 'sidebar_browser_check_styles', status: 'style-mismatch', outcome: 'failed' },
    { name: 'sidebar_browser_act', status: 'interrupted', outcome: 'cancelled' },
    { name: 'sidebar_browser_act', status: 'unverified', dispatched: true, outcome: 'failed' },
    { name: 'sidebar_browser_act', status: 'verified', dispatched: false, outcome: 'cancelled' },
    { name: 'sidebar_browser_act', status: 'applied', dispatched: false, outcome: 'failed' },
    { name: 'sidebar_browser_act', status: 'applied', dispatched: true, outcome: 'completed' },
    { name: 'fixture_other_tool', status: 'unavailable', outcome: 'completed' },
  ]
  const observedToolResults = toolResults.map(({ name, status, dispatched, screenshot, outcome }, index) => {
    const callId = `tool-fixture-${index}` as never
    session.append('tool/call', { turn: 1, step: 1, callId, name, arguments: '{"path":"SECRET SOURCE"}' })
    const metadata = { type: 'text' as const, text: JSON.stringify({ status, dispatched, url: 'https://SECRET.invalid' }) }
    const content: ToolResultMessage['content'] = screenshot ? [metadata, {
      type: 'image', attachment: { attachmentId: 'SECRET_ATTACHMENT' as never, mediaType: 'image/png', bytes: 12, width: 1, height: 1 },
    }] : [metadata]
    const event = session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({
      callId, content, isError: false,
    }) }, { surfaceOp: 'append' })
    return { name, seq: event.seq, outcome }
  })
  session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createMessage({ role: 'assistant', content: [{ type: 'text', text: 'SECRET RESPONSE' }], source: { kind: 'model', provider: 'deepseek-account', model: 'SECRET MODEL' } }) }, { surfaceOp: 'append' })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  // A completed response follows the tool burst in the persistent queue.
  // Observe the receiver, including all three root signals, before inspecting it.
  const delivery = { timeout: 20_000 }
  const synchronizeCapabilities = async (expected: Record<string, boolean>) => {
    await vi.waitFor(async () => {
      const { consent: observed } = await ctx.verbooAnalytics.status()
      expect(advertisedCapabilities.get(observed?.referenceProof ?? '')).toMatchObject(expected)
    }, delivery)
  }
  const store = new AnalyticsStorageStore(ctx.credentials)
  const firstResponseId = responseOperationId(session.id, 1)
  await vi.waitFor(async () => {
    expect(responseDeliveries.length).toBeGreaterThanOrEqual(2)
    expect(new Set(responseDeliveries)).toEqual(new Set([firstResponseId]))
    expect((await store.read()).pending.some(item => item.eventId === firstResponseId)).toBe(false)
    expect(events.filter(event => event.name === 'product_response_completed')).toHaveLength(1)
    expect(events.filter(event => event.feature === 'desktop_response_attempt')).toHaveLength(1)
    expect(events.filter(event => event.name === 'product_first_text_observed')).toHaveLength(1)
  }, delivery)
  const response = events.filter(event => event.name === 'product_response_completed')
  const firstText = events.find(event => event.name === 'product_first_text_observed')
  expect(firstText).toMatchObject({ surface: 'desktop', outcome: 'completed' })
  expect(typeof firstText?.durationMs).toBe('number')
  expect(firstText?.durationMs).toBeLessThan(10_000)
  const observations = (feature: 'browser' | 'tool') => events.filter(event => event.name === 'product_feature_used' && event.feature === feature)
  const expectedToolEvents = observedToolResults.map(({ seq, outcome }) => ({ eventId: responseOperationId(`tool:${session.id}`, seq), outcome }))
  const expectedBrowserEvents = observedToolResults.filter(({ name }) => name.startsWith('sidebar_browser_'))
    .map(({ seq, outcome }) => ({ eventId: responseOperationId(`browser-tool:${session.id}`, seq), outcome }))
  await vi.waitFor(() => {
    expect(observations('tool')).toHaveLength(expectedToolEvents.length)
    expect(observations('browser')).toHaveLength(expectedBrowserEvents.length)
  }, delivery)
  expect(observations('tool').map(({ eventId, outcome }) => ({ eventId, outcome }))).toEqual(expect.arrayContaining(expectedToolEvents))
  expect(observations('browser').map(({ eventId, outcome }) => ({ eventId, outcome }))).toEqual(expect.arrayContaining(expectedBrowserEvents))
  expect(JSON.stringify([...observations('browser'), ...observations('tool')])).not.toMatch(/sidebar_browser_|fixture_other_tool|unavailable|SECRET/)
  expect(response[0]).toMatchObject({ surface: 'desktop', appVersion: 'fixture', modality: 'verboo_gateway', outcome: 'completed', consentRevision: 1 })
  expect([...installationSecrets]).toHaveLength(1)
  expect([...installationSecrets][0]).toMatch(/^[a-f0-9]{64}$/)
  expect(JSON.stringify(events)).not.toMatch(/SECRET|fixture-root/)
  session.append('turn/start', { turn: 2 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'SECRET FAILURE PROMPT' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 2, step: 1 })
  session.append('tool/call', { turn: 2, step: 1, callId: 'schedule-call' as never, name: 'schedule_create', arguments: '{"title":"SECRET TASK"}' })
  session.append('tool/result', { turn: 2, step: 1, message: createToolResultMessage({ callId: 'schedule-call' as never,
    content: [{ type: 'text', text: '{"kind":"rrule","title":"SECRET TASK"}' }], isError: false }) }, { surfaceOp: 'append' })
  session.append('turn/end', { turn: 2, reason: { kind: 'error', error: { code: 'RATE_LIMIT', message: 'SECRET ERROR' } } })
  await vi.waitFor(() => {
    expect(events.filter(event => event.feature === 'desktop_response_error')).toHaveLength(1)
    expect(events).toContainEqual(expect.objectContaining({ feature: 'schedule_create', outcome: 'started' }))
    expect(events).toContainEqual(expect.objectContaining({ feature: 'schedule_create', outcome: 'completed' }))
    expect(events).toContainEqual(expect.objectContaining({ feature: 'schedule_rrule', outcome: 'completed' }))
  }, delivery)
  expect(events.find(event => event.feature === 'desktop_response_error')).toMatchObject({ outcome: 'failed', surface: 'desktop', errorCategory: 'rate_limit' })
  expect(JSON.stringify(events)).not.toMatch(/SECRET|fixture-root/)
  session.append('turn/start', { turn: 3 })
  session.append('step/start', { turn: 3, step: 1 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'SECRET CANCELLED PROMPT' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 3, step: 2 })
  session.append('turn/end', { turn: 3, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  await vi.waitFor(() => {
    expect(events.filter(event => event.feature === 'desktop_response_attempt')).toHaveLength(3)
  }, delivery)
  expect(events.filter(event => event.feature === 'desktop_response_error')).toHaveLength(1)
  session.append('turn/start', { turn: 4 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'SECRET PROMPT' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 4, step: 1 })
  session.append('turn/end', { turn: 4, reason: { kind: 'error', error: { code: 'SECRET_PROVIDER_CODE', message: 'SECRET ERROR' } } })
  await vi.waitFor(() => {
    expect(events).toContainEqual(expect.objectContaining({ feature: 'desktop_response_error', errorCategory: 'unknown' }))
  }, delivery)
  expect(JSON.stringify(events)).not.toMatch(/SECRET|fixture-root/)
  const startRequest = (turn: number) => {
    session.append('turn/start', { turn })
    session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'SECRET PROMPT' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('step/start', { turn, step: 1 })
  }
  const publishFailure = (turn: number, code: string, message: string, status?: number) => {
    startRequest(turn)
    session.append('turn/end', { turn, reason: { kind: 'error', error: { code, message, ...(status === undefined ? {} : { status }) } } })
    return responseOperationId(`response-error:${session.id}`, turn)
  }
  const observeFailure = async (turn: number, code: string, message: string, status?: number) => {
    const eventId = publishFailure(turn, code, message, status)
    await vi.waitFor(() => {
      expect(events.some(item => item.eventId === eventId), `missing error telemetry for turn ${turn}`).toBe(true)
    }, delivery)
    return events.find(item => item.eventId === eventId)
  }
  const legacyError = await observeFailure(5, 'MODEL_LISTING_FAILED', 'SECRET ACCOUNT MESSAGE')
  expect(legacyError).toMatchObject({ errorCategory: 'service' })
  expect(legacyError).not.toHaveProperty('errorReason')
  supportsTurnErrorReason = true
  supportsTechnical = true
  await synchronizeCapabilities({
    desktopTurnErrorReasonSupported: true, desktopDetailedUsageSupported: true, desktopTechnicalSupported: true,
  })
  const catalogue = await observeFailure(6, 'MODEL_LISTING_FAILED', 'SECRET ACCOUNT MESSAGE')
  expect(catalogue).toMatchObject({ errorReason: 'model_listing_failed', errorCategory: 'service' })
  expect(typeof catalogue?.durationMs).toBe('number')
  const stream = await observeFailure(7, 'PI_AI_ERROR', 'stream interrupted')
  expect(stream).toMatchObject({ errorReason: 'stream_interrupted', errorCategory: 'connection' })
  const timeout = await observeFailure(8, 'UNKNOWN', 'Verboo Code: request_timeout')
  expect(timeout).toMatchObject({ errorReason: 'request_timeout', errorCategory: 'timeout' })
  const unknown = await observeFailure(9, 'PI_AI_ERROR', 'SECRET error that mentions stream interrupted')
  expect(unknown).toMatchObject({ errorCategory: 'unknown' })
  expect(unknown).not.toHaveProperty('errorReason')
  const httpFailure = await observeFailure(10, 'UNKNOWN', 'SECRET HTTP BODY', 503)
  expect(httpFailure).toMatchObject({ errorCategory: 'service', httpStatus: 503 })
  const rejectedRequest = await observeFailure(11, 'UNKNOWN', 'SECRET HTTP BODY', 422)
  expect(rejectedRequest).toMatchObject({ errorCategory: 'request', httpStatus: 422 })
  const throttled = await observeFailure(12, 'RATE_LIMIT', 'SECRET HTTP BODY', 429)
  expect(throttled).toMatchObject({ errorCategory: 'rate_limit', httpStatus: 429 })
  expect(JSON.stringify(events)).not.toMatch(/SECRET|stream interrupted|Verboo Code:/)
  const queued = () => createMessage({ role: 'user', content: [{ type: 'text', text: 'SECRET QUEUE' }], source: { kind: 'user' } })
  const [automatic, steered, removed] = [queued(), queued(), queued()]
  session.append('turn/start', { turn: 13 })
  session.append('step/start', { turn: 13, step: 1 })
  session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [automatic, steered, removed] })
  const queueAgent = { session, inbox: { nextTurn: [], nextStep: [steered] } } as never
  ctx.emit('agent/inbox/discarded', { agent: queueAgent, message: steered })
  session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [steered] })
  ctx.emit('agent/inbox/claimed', { agent: queueAgent, message: steered, turn: 13 })
  ctx.emit('agent/inbox/discarded', { agent: queueAgent, message: removed })
  ctx.emit('agent/inbox/claimed', { agent: queueAgent, message: automatic, turn: 14 })
  session.append('turn/end', { turn: 13, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  await vi.waitFor(() => {
    const outcomes = events.filter(event => String(event.feature).startsWith('queue_item_')).map(event => event.feature).sort()
    expect(outcomes).toEqual(['queue_item_removed', 'queue_item_sent_automatically', 'queue_item_sent_now'])
    const waits = events.filter(event => event.feature === 'desktop_queue_wait')
    expect(waits.map(event => event.outcome).sort()).toEqual(['cancelled', 'completed', 'completed'])
    expect(waits.every(event => typeof event.durationMs === 'number')).toBe(true)
    // This burst persists each retry and receipt through the local credential store.
  }, delivery)
  expect(JSON.stringify(events)).not.toMatch(/SECRET|stream interrupted|Verboo Code:/)
  const legacyPending = await observeFailure(14, 'VERBOO_TRIAL_ACCOUNTING_PENDING', 'SECRET HTTP BODY')
  expect(legacyPending).toMatchObject({ errorCategory: 'service', httpStatus: 503 })
  expect(legacyPending).not.toHaveProperty('errorReason')
  const recordTrialAppearance = async () => {
    const reference = (await ctx.verbooAnalytics.status()).consent?.referenceProof ?? ''
    await ctx.verbooAnalytics.feature('desktop_trial_modal_balance_refused', 'completed', subject, consent.revision, reference)
  }
  await recordTrialAppearance()
  expect(events).not.toContainEqual(expect.objectContaining({ feature: 'desktop_trial_modal_balance_refused' }))
  ctx.emit('verboo-account/trial-retry-started', 'unknown-session' as typeof session.id)
  ctx.emit('verboo-account/trial-retry-started', session.id)
  const heldReply = { captured: Promise.withResolvers<undefined>(), release: Promise.withResolvers<undefined>() }
  cleanup.push(async () => { heldReply.release.resolve(undefined) })
  nextConsentReply = heldReply
  const staleConsent = ctx.verbooAnalytics.status()
  try {
    await heldReply.captured.promise
    supportsTrialTelemetry = true
    const synchronized = synchronizeCapabilities({ desktopTrialTelemetrySupported: true })
    heldReply.release.resolve(undefined)
    await synchronized
  } finally {
    heldReply.release.resolve(undefined)
    await staleConsent
  }
  const pending = await observeFailure(15, 'VERBOO_TRIAL_ACCOUNTING_PENDING', 'SECRET HTTP BODY')
  expect(pending).toMatchObject({ errorCategory: 'service', errorReason: 'trial_accounting_pending', httpStatus: 503 })
  expect(await observeFailure(16, 'VERBOO_TRIAL_BALANCE', 'SECRET HTTP BODY')).toMatchObject({ errorCategory: 'quota', httpStatus: 422 })
  expect(await observeFailure(17, 'VERBOO_TRIAL_EXHAUSTED', 'SECRET HTTP BODY')).toMatchObject({ errorCategory: 'quota', httpStatus: 402 })
  await recordTrialAppearance()
  await vi.waitFor(() => {
    expect(events.filter(event => event.feature === 'desktop_trial_modal_balance_refused')).toEqual([
      expect.objectContaining({ outcome: 'completed', surface: 'desktop' }),
    ])
  }, delivery)
  const ctaOperationId = randomUUID()
  const ctaProof = (await ctx.verbooAnalytics.status()).consent?.referenceProof ?? ''
  await ctx.verbooAnalytics.feature('desktop_trial_retry_recovered', 'completed', subject, consent.revision, ctaProof)
  for (const feature of [
    'desktop_trial_modal_cta_impression', 'desktop_trial_modal_cta_clicked',
    'desktop_trial_composer_cta_impression', 'desktop_trial_composer_cta_clicked',
  ] as const) {
    await ctx.verbooAnalytics.feature(feature, 'completed', subject, consent.revision, ctaProof)
    await ctx.verbooAnalytics.feature(feature, 'completed', subject, consent.revision, ctaProof, undefined, ctaOperationId)
  }
  const retryTurns = [
    { turn: 18, reason: { kind: 'completed' }, response: true },
    { turn: 19, reason: { kind: 'error', error: { code: 'VERBOO_TRIAL_ACCOUNTING_PENDING', message: 'SECRET HTTP BODY' } } },
    { turn: 20, reason: { kind: 'error', error: { code: 'RATE_LIMIT', message: 'SECRET HTTP BODY' } } },
    { turn: 21, reason: { kind: 'aborted', reason: { kind: 'user' } } },
  ] as const
  for (const { turn, reason, ...result } of retryTurns) {
    session.append('turn/start', { turn })
    session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'SECRET PROMPT' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('step/start', { turn, step: 1 })
    ctx.emit('verboo-account/trial-retry-started', session.id)
    ctx.emit('verboo-account/trial-retry-started', session.id)
    if ('response' in result) {
      session.append('assistant/message', { turn, step: 1, stream: [], message: createMessage({
        role: 'assistant', content: [{ type: 'text', text: 'SECRET RECOVERED RESPONSE' }],
        source: { kind: 'model', provider: 'deepseek-account', model: 'max/qwen3.6-27b' },
      }) }, { surfaceOp: 'append' })
    }
    session.append('turn/end', { turn, reason })
  }
  await vi.waitFor(() => {
    const cta = events.filter(event => typeof event.feature === 'string' && /^desktop_trial_(modal|composer)_cta_/.test(event.feature))
    expect(cta.map(({ feature, operationId }) => ({ feature, operationId }))).toEqual([
      { feature: 'desktop_trial_modal_cta_impression', operationId: ctaOperationId },
      { feature: 'desktop_trial_modal_cta_clicked', operationId: ctaOperationId },
      { feature: 'desktop_trial_composer_cta_impression', operationId: ctaOperationId },
      { feature: 'desktop_trial_composer_cta_clicked', operationId: ctaOperationId },
    ])
    const retries = events.filter(event => typeof event.feature === 'string' &&
      event.feature.startsWith('desktop_trial_retry_') && event.feature !== 'desktop_trial_retry_wait')
    expect(retries.map(({ feature, outcome, operationId }) => ({ feature, outcome, operationId }))).toEqual([
      { feature: 'desktop_trial_retry_recovered', outcome: 'completed', operationId: undefined },
      { feature: 'desktop_trial_retry_exhausted', outcome: 'failed', operationId: undefined },
      { feature: 'desktop_trial_retry_other_failure', outcome: 'failed', operationId: undefined },
      { feature: 'desktop_trial_retry_cancelled', outcome: 'cancelled', operationId: undefined },
    ])
    const waits = events.filter(event => event.feature === 'desktop_trial_retry_wait')
    expect(waits.map(event => event.outcome).sort()).toEqual(['cancelled', 'completed', 'failed', 'failed'])
    expect(waits.every(event => typeof event.durationMs === 'number')).toBe(true)
    // This burst persists each retry and receipt through the local credential store.
  }, delivery)
  expect(JSON.stringify(events)).not.toMatch(/SECRET|trial-history/)
  const trialConflicts = [
    'VERBOO_TRIAL_IMAGE_NOT_AVAILABLE',
    'VERBOO_TRIAL_PLAN_UNAVAILABLE',
    'VERBOO_TRIAL_AUTHORIZATION_CONFLICT',
  ]
  for (const [index, code] of trialConflicts.entries()) {
    const failure = await observeFailure(22 + index, code, 'SECRET TRIAL CONFLICT BODY')
    expect(failure).toMatchObject({
      feature: 'desktop_response_error', outcome: 'failed', surface: 'desktop', errorCategory: 'request', httpStatus: 409,
    })
    expect(failure).not.toHaveProperty('errorReason')
    expect(JSON.stringify(failure)).not.toContain(code)
  }
  expect(JSON.stringify(events)).not.toContain('SECRET TRIAL CONFLICT BODY')
  const imageLimit = await observeFailure(25, 'VERBOO_TRIAL_IMAGE_LIMITS_EXCEEDED', 'SECRET TRIAL IMAGE LIMIT BODY')
  expect(imageLimit).toMatchObject({ errorCategory: 'request', httpStatus: 422 })
  expect(imageLimit).not.toHaveProperty('errorReason')
  expect(JSON.stringify(events)).not.toContain('SECRET TRIAL IMAGE LIMIT BODY')

  startRequest(26)
  supportsTechnical = false
  supportsResponseDiagnostics = true
  await synchronizeCapabilities({ desktopResponseDiagnosticsSupported: true, desktopTechnicalSupported: false })
  session.append('turn/end', { turn: 26, reason: { kind: 'max-tokens' } })
  startRequest(27)
  session.append('assistant/message', { turn: 27, step: 1, stream: [], message: createMessage({
    role: 'assistant', content: [{ type: 'text', text: 'SECRET TRUNCATED RESPONSE' }],
    source: { kind: 'model', provider: 'deepseek-account', model: 'private-model' },
  }) }, { surfaceOp: 'append' })
  session.append('turn/end', { turn: 27, reason: { kind: 'max-tokens' } })
  session.append('turn/end', { turn: 27, reason: { kind: 'max-tokens' } })
  const diagnostics = [
    ['VERBOO_TRIAL_IMAGE_LIMITS_EXCEEDED', 'trial_image_limits_exceeded', 'request', 422],
    ['VERBOO_TRIAL_IMAGE_COUNT_BEFORE_SEND', 'trial_image_limits_exceeded', 'request', undefined],
    ['STREAM_CLOSED', 'stream_interrupted', 'connection', undefined],
    ['MALFORMED_RESPONSE', 'stream_interrupted', 'connection', undefined],
    ['TRANSPORT', 'stream_interrupted', 'connection', undefined, 'Stream ended without finish_reason'],
    ['VERBOO_TRIAL_BALANCE', 'trial_request_too_large', 'quota', 422],
    ['VERBOO_TRIAL_EXHAUSTED', 'trial_exhausted', 'quota', 402],
    ['CONTEXT_WINDOW_EXCEEDED', 'context_window_exceeded', 'request', 400],
    ['UNKNOWN_MODEL', 'model_unavailable', 'request', undefined],
    ['UNSUPPORTED_MODEL', 'model_unavailable', 'request', undefined],
    ['MODEL_UNSUPPORTED', 'model_unavailable', 'request', undefined],
    ['ACCOUNT_REQUEST_RETRY_STOPPED', undefined, 'rate_limit', 429],
    ['AUTH_FORBIDDEN', undefined, 'authentication', 429],
    ['INVALID_REQUEST', undefined, 'request', undefined],
    ['VERBOO_TRIAL_PLAN_ALTERNATIVE', 'trial_accounting_pending', 'service', 503],
  ] as const
  const expectedDiagnostics = diagnostics.map(([code, errorReason, errorCategory, httpStatus, message], index) => ({
    eventId: publishFailure(28 + index, code, message ?? 'SECRET DIAGNOSTIC DETAIL', httpStatus), errorReason, errorCategory, httpStatus,
  }))
  await vi.waitFor(() => {
    for (const { eventId, errorReason, errorCategory, httpStatus } of expectedDiagnostics) {
      const event = events.find(item => item.eventId === eventId)
      expect(event).toMatchObject({ feature: 'desktop_response_error', errorCategory })
      expect(event?.errorReason).toBe(errorReason)
      expect(event?.httpStatus).toBe(httpStatus)
    }
  }, delivery)
  const legacyRetryTurn = 28 + diagnostics.length
  startRequest(legacyRetryTurn)
  ctx.emit('verboo-account/trial-retry-started', session.id)
  session.append('turn/end', { turn: legacyRetryTurn, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  await vi.waitFor(() => {
    expect(events).toContainEqual(expect.objectContaining({
      eventId: responseOperationId(`trial-retry:${session.id}`, legacyRetryTurn),
      feature: 'desktop_trial_retry_cancelled', outcome: 'cancelled',
    }))
  }, delivery)
  expect(events.filter(event => event.feature === 'desktop_trial_retry_wait')).toHaveLength(4)
  const outputLimits = events.filter(event => event.feature === 'desktop_response_output_limit')
  expect(outputLimits).toEqual([expect.objectContaining({
    eventId: responseOperationId(`response-output-limit:${session.id}`, 27),
    name: 'product_feature_used', outcome: 'completed', surface: 'desktop',
  })])
  expect(Object.keys(outputLimits[0]!).sort()).toEqual([
    'appVersion', 'consentProof', 'consentRevision', 'eventId', 'feature', 'name', 'occurredAt', 'os', 'outcome', 'schemaVersion', 'surface',
  ])
  expect(events.some(event => event.eventId === responseOperationId(session.id, 27) ||
    event.eventId === responseOperationId(`response-error:${session.id}`, 27))).toBe(false)
  expect(JSON.stringify(events)).not.toMatch(/SECRET DIAGNOSTIC DETAIL|SECRET TRUNCATED RESPONSE|private-model|finish_reason/)
  const oldProof = (await ctx.verbooAnalytics.status()).consent?.referenceProof ?? ''
  await ctx.verbooAnalytics.feature('message_enter', 'started', brandString<ProductAnalyticsSubject>(consent.subjectId), consent.revision, oldProof,
    { provider: 'verboo', model: 'max/qwen3.6-27b', effort: 'high', origin: 'effort_selected' })
  await vi.waitFor(() => {
    expect(events).toContainEqual(expect.objectContaining({ feature: 'message_enter', modelProvider: 'verboo', modelName: 'max/qwen3.6-27b', modelEffort: 'high', modelChoiceOrigin: 'effort_selected' }))
  }, delivery)
  await ctx.verbooAnalytics.feature('preference_coding_tools_on', 'completed', brandString<ProductAnalyticsSubject>(consent.subjectId), consent.revision, oldProof)
  await ctx.verbooAnalytics.feature('preference_preset_other', 'completed', brandString<ProductAnalyticsSubject>(consent.subjectId), consent.revision, oldProof)
  await vi.waitFor(() => {
    expect(events).toContainEqual(expect.objectContaining({ feature: 'preference_coding_tools_on' }))
    expect(events).toContainEqual(expect.objectContaining({ feature: 'preference_preset_other' }))
  }, delivery)
  const earlierBrowserCount = observations('browser').length
  const recentBrowserEvents = () => observations('browser').slice(earlierBrowserCount)
  await ctx.verbooAnalytics.feature('browser', 'completed', brandString<ProductAnalyticsSubject>('b'.repeat(64)), consent.revision, oldProof)
  await delay(1200)
  expect(recentBrowserEvents()).toHaveLength(0)
  rejectEvents = true
  const oldRevision = consent.revision
  await ctx.verbooAnalytics.feature('browser', 'completed', brandString<ProductAnalyticsSubject>(consent.subjectId), oldRevision, oldProof)
  await vi.waitFor(() => { expect(rejectedDeliveries.length).toBeGreaterThan(0) }, delivery)
  const [failedId] = rejectedDeliveries
  expect(failedId).toBeDefined()
  expect((await ctx.verbooAnalytics.choose('denied')).ok).toBe(true)
  expect((await store.read()).pending.some(item => item.eventId === failedId)).toBe(false)
  rejectEvents = false
  expect((await ctx.verbooAnalytics.choose('granted')).ok).toBe(true)
  const newProof = (await ctx.verbooAnalytics.status()).consent?.referenceProof ?? ''
  // An action begun under the old grant, or before any grant, cannot borrow
  // the new revision just because it finished after the user re-enabled it.
  await ctx.verbooAnalytics.feature('browser', 'completed', brandString<ProductAnalyticsSubject>(consent.subjectId), oldRevision, oldProof)
  await ctx.verbooAnalytics.feature('browser', 'completed', brandString<ProductAnalyticsSubject>(consent.subjectId), 0, newProof)
  await delay(1500)
  expect(events.some(event => event.eventId === failedId)).toBe(false)
  expect(recentBrowserEvents()).toHaveLength(0)
  await ctx.verbooAnalytics.feature('browser', 'completed', brandString<ProductAnalyticsSubject>(consent.subjectId), consent.revision, newProof)
  await vi.waitFor(() => { expect(recentBrowserEvents()).toHaveLength(1) }, delivery)

  const synchronizeConsent = async () => {
    const { decision, revision, decidedAt } = consent
    await vi.waitFor(async () => {
      const { consent: observed } = await ctx.verbooAnalytics.status()
      expect(observed).toMatchObject({ decision, revision, decidedAt })
      expect(typeof observed?.referenceProof).toBe(includeServerProof ? 'string' : 'undefined')
    }, delivery)
  }
  const completedResponseIds = () => events.filter(event => event.name === 'product_response_completed').map(event => event.eventId)
  const toolObservationIds = () => observations('tool').map(event => event.eventId)
  // The account can grant consent elsewhere while the Host is still reading
  // the owner for a turn that began with no grant. The local device is ahead.
  consent = { ...consent, decision: 'unknown', revision: consent.revision + 1 }
  serverNow = Date.now()
  await synchronizeConsent()
  const beforeResponses = completedResponseIds()
  const beforeTools = toolObservationIds()
  const account = ctx.deepseekAccount as AnonymousAccount
  let release!: () => void
  const barrier = new Promise<void>((resolve) => { release = resolve })
  let captured = false
  account.getPlatformSession.mockImplementationOnce(async () => {
    captured = true
    await barrier
    return null
  })
  const realNow = Date.now.bind(Date)
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 60_000)
  try {
    session.append('turn/start', { turn: 2 })
    session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'PRIVATE' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('step/start', { turn: 2, step: 1 })
    session.append('tool/result', { turn: 2, step: 1, message: createToolResultMessage({ callId: 'fixture' as never, content: [], isError: false }) }, { surfaceOp: 'append' })
    session.append('assistant/message', { turn: 2, step: 1, stream: [], message: createMessage({ role: 'assistant', content: [{ type: 'text', text: 'PRIVATE' }], source: { kind: 'model', provider: 'deepseek-account', model: 'fixture' } }) }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    await vi.waitFor(() => { expect(captured).toBe(true) })
    consent = { ...consent, decision: 'granted', revision: consent.revision + 1, decidedAt: new Date(serverNow - 60_000).toISOString(), decisionOrder: String(++serverOrder) }
    serverNow += 2000
    await synchronizeConsent()
    release()
    await delay(1500)
    expect(completedResponseIds()).toEqual(beforeResponses)
    expect(toolObservationIds()).toEqual(beforeTools)
  } finally { release(); clock.mockRestore(); account.getPlatformSession.mockResolvedValue(null) }

  // A compatible older server can still serve privacy settings, but it cannot
  // authorize a turn without a reference received before that turn started.
  includeServerProof = false
  consent = { ...consent, decidedAt: '2020-01-01T00:00:00Z' }
  await synchronizeConsent()
  session.append('turn/start', { turn: 3 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'PRIVATE' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 3, step: 1 })
  session.append('tool/result', { turn: 3, step: 1, message: createToolResultMessage({ callId: 'fixture' as never, content: [], isError: false }) }, { surfaceOp: 'append' })
  session.append('assistant/message', { turn: 3, step: 1, stream: [], message: createMessage({ role: 'assistant', content: [{ type: 'text', text: 'PRIVATE' }], source: { kind: 'model', provider: 'deepseek-account', model: 'fixture' } }) }, { surfaceOp: 'append' })
  session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
  await delay(1200)
  expect(completedResponseIds()).toEqual(beforeResponses)
  expect(toolObservationIds()).toEqual(beforeTools)

  // A later server synchronization before user/message cannot replace the
  // reference already frozen at turn/start.
  includeServerProof = true
  consent = { ...consent, decision: 'unknown', revision: consent.revision + 1 }
  serverNow = Date.now()
  await synchronizeConsent()
  const nextClock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 60_000)
  try {
    session.append('turn/start', { turn: 4 })
    consent = { ...consent, decision: 'granted', revision: consent.revision + 1, decidedAt: new Date(serverNow - 60_000).toISOString(), decisionOrder: String(++serverOrder) }
    serverNow += 2000
    await synchronizeConsent()
    session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'PRIVATE' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('step/start', { turn: 4, step: 1 })
    session.append('tool/result', { turn: 4, step: 1, message: createToolResultMessage({ callId: 'fixture' as never, content: [], isError: false }) }, { surfaceOp: 'append' })
    session.append('assistant/message', { turn: 4, step: 1, stream: [], message: createMessage({ role: 'assistant', content: [{ type: 'text', text: 'PRIVATE' }], source: { kind: 'model', provider: 'deepseek-account', model: 'fixture' } }) }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 4, reason: { kind: 'completed' } })
    await delay(1500)
    expect(completedResponseIds()).toEqual(beforeResponses)
    expect(toolObservationIds()).toEqual(beforeTools)
  } finally { nextClock.mockRestore() }

  const beforeLost = (await store.read()).lost
  const legacyId = randomUUID()
  await store.update((state) => {
    const identity = state.contexts.find(item => item.owner === state.activeOwner)
    if (!identity) throw new Error('fixture identity missing')
    identity.firstOpenEventId = legacyId
    state.installationFirstOpenEventId = legacyId
    state.pending.push({ eventId: legacyId, owner: identity.owner, attempts: 0, nextAttemptAt: 0,
      json: JSON.stringify({ schemaVersion: 1, eventId: legacyId, name: 'product_first_open_observed',
        consentRevision: consent.revision, occurredAt: new Date().toISOString(), surface: 'desktop', os: 'linux', appVersion: 'fixture' }) })
  })
  await ctx.verbooAnalytics.status()
  const cleaned = await store.read()
  expect(cleaned.pending.some(item => item.eventId === legacyId)).toBe(false)
  expect(cleaned.contexts.find(item => item.owner === cleaned.activeOwner)?.firstOpenEventId).not.toBe(legacyId)
  expect(cleaned.installationFirstOpenEventId).not.toBe(legacyId)
  expect(cleaned.lost).toBe(beforeLost + 1)
  expect(events.some(event => event.eventId === legacyId)).toBe(false)
  // A first-open event discarded before delivery must not suppress the next
  // eligible first opening after the preference is granted again.
  const pendingFirst = randomUUID()
  await store.update((state) => {
    const identity = state.contexts.find(item => item.owner === state.activeOwner)
    if (!identity) throw new Error('fixture identity missing')
    identity.firstOpenEventId = pendingFirst
    state.installationFirstOpenEventId = pendingFirst
    state.pending.push({ eventId: pendingFirst, owner: identity.owner, attempts: 0,
      nextAttemptAt: Date.now() + 60_000, json: '{}' })
  })
  expect((await ctx.verbooAnalytics.choose('denied')).ok).toBe(true)
  const denied = await store.read()
  expect(denied.installationFirstOpenEventId).toBeNull()
  expect(denied.pending.some(item => item.eventId === pendingFirst)).toBe(false)
  const firstOpenCount = events.filter(event => event.name === 'product_first_open_observed').length
  expect((await ctx.verbooAnalytics.choose('granted')).ok).toBe(true)
  await vi.waitFor(() => {
    expect(events.filter(event => event.name === 'product_first_open_observed').length).toBeGreaterThan(firstOpenCount)
  }, delivery)
  const first = await store.select('fixture-account-one')
  const second = await store.select('fixture-account-two')
  expect(first.installationSecret).toBe(second.installationSecret)
  expect(second.installationSecret).toBe([...installationSecrets][0])
  expect(first.identity.anonymousLink).toBeNull()
  expect(second.identity.anonymousLink).toBeNull()
  expect(receiptConflicts).toEqual([])
}, Math.max(45_000, Number(process.env.DSH_COVERAGE_TEST_TIMEOUT_MS ?? 0)))

it('retries the same queued observation after a Host restart', async () => {
  const home = await mkdtemp(join(tmpdir(), 'verboo-product-analytics-restart-'))
  cleanup.push(() => rm(home, { recursive: true, force: true }))
  const attempts: Array<{ body: string; installation: string }> = []
  let unavailable = true
  let serverOrder = 0
  const server = createAnalyticsServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += String(part)
    res.setHeader('content-type', 'application/json')
    if (req.url === '/api/analytics/product-consent') {
      const issued = String(++serverOrder)
      res.end(JSON.stringify({ data: { subjectId: 'a'.repeat(64), decision: 'granted', revision: 1,
        policyVersion: 1, decisionOrder: '1', decidedAt: '2020-01-01T00:00:00Z',
        expiresAt: '2099-01-01T00:00:00Z', enabled: true, serverTime: new Date().toISOString(),
        serverOrder: issued, serverProof: proof(issued) } }))
      return
    }
    if (req.url === '/api/analytics/product-events') {
      const event = eventSchema.parse(JSON.parse(body))
      if (event.feature === 'goal') attempts.push({ body, installation: String(req.headers['x-verboo-analytics-installation'] ?? '') })
      if (unavailable) { res.statusCode = 503; res.end('{}'); return }
      res.statusCode = 202
      res.end(JSON.stringify({ data: { status: 'accepted', receipt: { eventId: event.eventId,
        payloadSha256: createHash('sha256').update(body).digest('hex') } } }))
      return
    }
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  cleanup.push(() => new Promise<void>((resolve, reject) => {
    server.close((error) => { if (error) reject(error); else resolve() })
  }))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('server missing address')
  const origin = `http://127.0.0.1:${address.port}`
  const config = join(home, 'cordis.yml')
  await writeFile(config, [
    '- name: cordis:credentials', '  config:', `    path: ${JSON.stringify(join(home, 'credentials.yml'))}`, '    watch: false',
    '- name: cordis:account', '- name: cordis:sessions', '- name: cordis:projections',
    '- name: cordis:analytics', '  config:', `    apiOrigin: ${origin}`, `    routerBaseURL: ${origin}/router/v1`,
    '    allowLoopbackHttp: true', '    surface: desktop', '    appVersion: fixture', '    retryIntervalMs: 1000', '',
  ].join('\n'))
  const start = async () => {
    const ctx = new Context()
    let closed = false
    const close = async () => { if (!closed) { closed = true; await ctx.fiber.dispose() } }
    cleanup.push(close)
    ctx.baseUrl = pathToFileURL(config).href
    await ctx.plugin(Loader)
    Object.assign(ctx.loader.builtins, { include: Include, credentials: LocalCredentialProvider, account: AnonymousAccount,
      sessions: SessionStore, projections: SessionProjectionRegistry, analytics: VerbooAnalytics })
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href } })
    await ctx.loader.await()
    return { ctx, close }
  }
  const first = await start()
  const consent = (await first.ctx.verbooAnalytics.status()).consent
  expect(consent?.decision).toBe('granted')
  await first.ctx.verbooAnalytics.feature('goal', 'started', brandString<ProductAnalyticsSubject>('a'.repeat(64)), 1, consent?.referenceProof ?? '')
  await vi.waitFor(() => { expect(attempts).toHaveLength(1) }, { timeout: 10_000 })
  await vi.waitFor(async () => {
    const state = await new AnalyticsStorageStore(first.ctx.credentials).read()
    expect(state.pending.some(item => item.json === attempts[0]?.body && item.attempts > 0)).toBe(true)
  }, { timeout: 10_000 })
  await first.close()
  unavailable = false
  const second = await start()
  await vi.waitFor(() => { expect(attempts).toHaveLength(2) }, { timeout: 15_000 })
  expect(attempts[1]).toEqual(attempts[0])
  await vi.waitFor(async () => {
    const state = await new AnalyticsStorageStore(second.ctx.credentials).read()
    expect(state.pending.some(item => item.json === attempts[0]?.body)).toBe(false)
  }, { timeout: 10_000 })
}, 35_000)

it('does not attribute delayed opening or login observations to a replacement account', async () => {
  const home = await mkdtemp(join(tmpdir(), 'verboo-product-analytics-account-race-'))
  cleanup.push(() => rm(home, { recursive: true, force: true }))
  const events: Array<{ eventId: string; name: string; authorization: string | undefined }> = []
  const trialReports: Array<{ body: unknown; authorization: string | undefined; installation: unknown }> = []
  let serverOrder = 10n
  let holdAccountAConsent = false
  const accountAConsentStarted = Promise.withResolvers<undefined>()
  let releaseAccountAConsent!: () => void
  const accountAConsentGate = new Promise<void>((resolve) => { releaseAccountAConsent = resolve })
  const server = createAnalyticsServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += String(part)
    res.setHeader('content-type', 'application/json')
    if (req.url === '/api/analytics/product-consent') {
      const authenticated = req.headers.authorization !== undefined
      if (req.headers.authorization === 'Bearer token-a' && holdAccountAConsent) {
        accountAConsentStarted.resolve(undefined)
        await accountAConsentGate
      }
      const issued = String(++serverOrder)
      res.end(JSON.stringify({ data: { subjectId: (req.headers.authorization === 'Bearer token-b' ? 'b' : 'a').repeat(64),
        decision: authenticated ? 'granted' : 'unknown', revision: authenticated ? 1 : 0,
        policyVersion: 1, decidedAt: '2020-01-01T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z', enabled: true,
        serverTime: new Date().toISOString(), decisionOrder: authenticated ? '1' : '0', serverOrder: issued, serverProof: proof(issued),
        desktopTrialTelemetrySupported: true } }))
      return
    }
    if (req.url === '/router/v1/client-diagnostics/trial-turn') {
      trialReports.push({ body: JSON.parse(body), authorization: req.headers.authorization,
        installation: req.headers['x-verboo-analytics-installation'] })
      res.statusCode = body.includes('"outcome":"retry_exhausted"') ? 503 : 202
      res.end()
      return
    }
    if (req.url === '/api/analytics/product-events') {
      const event = eventSchema.parse(JSON.parse(body))
      events.push({ ...event, authorization: req.headers.authorization })
      res.statusCode = 202
      res.end(JSON.stringify({ data: { status: 'accepted', eventId: event.eventId,
        receipt: { eventId: event.eventId, payloadSha256: createHash('sha256').update(body).digest('hex') } } }))
      return
    }
    res.statusCode = 404; res.end('{}')
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => { resolve() }) })
  cleanup.push(() => new Promise<void>((resolve, reject) => {
    server.close((error) => { if (error) reject(error); else resolve() })
  }))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('server missing address')
  const origin = `http://127.0.0.1:${address.port}`
  const config = join(home, 'cordis.yml')
  await writeFile(config, [
    '- name: cordis:credentials', '  config:', `    path: ${JSON.stringify(join(home, 'credentials.yml'))}`, '    watch: false',
    '- name: cordis:account', '- name: cordis:sessions', '- name: cordis:projections',
    '- name: cordis:analytics', '  config:', `    apiOrigin: ${origin}`, `    routerBaseURL: ${origin}/router/v1`,
    '    allowLoopbackHttp: true', '    surface: desktop', '    appVersion: fixture', '    retryIntervalMs: 1000', '',
  ].join('\n'))
  const ctx = new Context()
  cleanup.push(() => ctx.fiber.dispose())
  ctx.baseUrl = pathToFileURL(config).href
  await ctx.plugin(Loader)
  Object.assign(ctx.loader.builtins, { include: Include, credentials: LocalCredentialProvider, account: AnonymousAccount,
    sessions: SessionStore, projections: SessionProjectionRegistry, analytics: VerbooAnalytics })
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href } })
  await ctx.loader.await()
  await ctx.verbooAnalytics.status() // Settle the initial anonymous synchronization.
  const account = ctx.deepseekAccount as AnonymousAccount
  const session = (user: string) => ({ origin, token: `token-${user}`,
    userId: brandString<AccountUserId>(`user-${user}`), sessionId: brandString<AccountSessionId>(`session-${user}`) })
  account.getPlatformSession.mockResolvedValue(session('a'))
  account.resolveToken.mockResolvedValue('token-a')
  ctx.emit('credentials/record-updated', credentialKey('verboo-account', 'default'))
  holdAccountAConsent = true
  cleanup.push(async () => { releaseAccountAConsent() })
  const delayedAccountAStatus = ctx.verbooAnalytics.status()
  await accountAConsentStarted.promise
  account.getPlatformSession.mockResolvedValue(session('b'))
  account.resolveToken.mockResolvedValue('token-b')
  ctx.emit('credentials/record-updated', credentialKey('verboo-account', 'default'))
  const coalescedAccountBStatus = ctx.verbooAnalytics.status()
  holdAccountAConsent = false
  releaseAccountAConsent()
  await Promise.all([delayedAccountAStatus, coalescedAccountBStatus])
  await ctx.verbooAnalytics.status() // The delayed A refresh had been coalesced with B's first status call.
  await vi.waitFor(() => {
    expect(events.filter(event => event.authorization === 'Bearer token-b' && event.name === 'product_opened')).toHaveLength(1)
  }, { timeout: 5000 })
  expect(events.some(event => event.authorization === 'Bearer token-a')).toBe(false)

  // A login observation blocked in an account-owned dependency cannot be
  // attributed to whichever account replaces it before the profile completes.
  let releaseProfile!: () => void
  const accountAProfileStarted = Promise.withResolvers<undefined>()
  const accountAProfileGate = new Promise<void>((resolve) => { releaseProfile = resolve })
  cleanup.push(async () => { releaseProfile() })
  account.getPlatformSession.mockResolvedValue(session('a'))
  account.resolveToken.mockResolvedValue('token-a')
  ctx.emit('credentials/record-updated', credentialKey('verboo-account', 'default'))
  account.getProfile.mockImplementationOnce(async () => {
    accountAProfileStarted.resolve(undefined)
    await accountAProfileGate
    return null
  })
  const startedA = Date.now()
  const attemptA = brandString<SignInAttemptId>('attempt-a')
  ctx.emit('verboo-account/login-started', attemptA)
  ctx.emit('verboo-account/login-completed', brandString<AccountSessionId>('session-a'), attemptA, startedA, Date.now())
  await accountAProfileStarted.promise
  account.getPlatformSession.mockResolvedValue(session('b'))
  account.resolveToken.mockResolvedValue('token-b')
  ctx.emit('credentials/record-updated', credentialKey('verboo-account', 'default'))
  await ctx.verbooAnalytics.status()
  const startedB = Date.now()
  const attemptB = brandString<SignInAttemptId>('attempt-b')
  ctx.emit('verboo-account/login-started', attemptB)
  ctx.emit('verboo-account/login-completed', brandString<AccountSessionId>('session-b'), attemptB, startedB, Date.now())
  releaseProfile()
  await vi.waitFor(() => {
    expect(events.filter(event => event.authorization === 'Bearer token-b' && event.name === 'product_login_completed')).toHaveLength(1)
  }, { timeout: 5000 })
  await delay(1200)
  const bEvents = events.filter(event => event.authorization === 'Bearer token-b')
  expect(bEvents.filter(event => event.name === 'product_opened')).toHaveLength(1)
  expect(bEvents.filter(event => event.name === 'product_login_completed')).toHaveLength(1)
  expect(events.some(event => event.authorization === 'Bearer token-a')).toBe(false)

  const chat = ctx.sessions.create(SessionId('fixture-local-chat'))
  expect(ctx.bail('verboo-account/trial-turn-id', SessionId('missing-chat'))).toBeUndefined()
  const beginTurn = (turn: number) => {
    chat.append('turn/start', { turn })
    chat.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'Private prompt' }],
      source: { kind: 'user' } }), { surfaceOp: 'append' })
    chat.append('step/start', { turn, step: 1 })
    return ctx.bail('verboo-account/trial-turn-id', chat.id)
  }
  const turnId = beginTurn(1)
  expect(turnId).toMatch(/^[0-9a-f-]{36}$/)
  expect(ctx.bail('verboo-account/trial-turn-id', chat.id)).toBe(turnId)
  ctx.emit('verboo-account/trial-retry-started', chat.id)
  chat.append('assistant/message', { turn: 1, step: 1, stream: [], message: createMessage({
    role: 'assistant', content: [{ type: 'text', text: 'Private response' }],
    source: { kind: 'model', provider: 'deepseek-account', model: 'fixture' },
  }) }, { surfaceOp: 'append' })
  chat.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await vi.waitFor(() => {
    expect(trialReports).toEqual([{ body: { turnId, outcome: 'retry_recovered' },
      authorization: 'Bearer token-b', installation: undefined }])
  }, { timeout: 10_000 })
  expect(ctx.bail('verboo-account/trial-turn-id', chat.id)).toBeUndefined()
  const nextTurnId = beginTurn(2)
  expect(nextTurnId).toMatch(/^[0-9a-f-]{36}$/)
  expect(nextTurnId).not.toBe(turnId)
  ctx.emit('verboo-account/trial-retry-started', chat.id)
  chat.append('turn/end', { turn: 2, reason: { kind: 'error', error: {
    code: 'VERBOO_TRIAL_ACCOUNTING_PENDING', message: 'Private error detail',
  } } })
  await vi.waitFor(() => {
    expect(trialReports[1]).toEqual({ body: { turnId: nextTurnId, outcome: 'retry_exhausted' },
      authorization: 'Bearer token-b', installation: undefined })
  }, { timeout: 10_000 })
  expect(beginTurn(3)).toMatch(/^[0-9a-f-]{36}$/)

  // A later legitimate account switch remains the same installation: it may
  // open normally, but must not count another first installation opening.
  account.getPlatformSession.mockResolvedValue(session('a'))
  account.resolveToken.mockResolvedValue('token-a')
  ctx.emit('credentials/record-updated', credentialKey('verboo-account', 'default'))
  expect(ctx.bail('verboo-account/trial-turn-id', chat.id)).toBeUndefined()
  chat.append('turn/end', { turn: 3, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  await ctx.verbooAnalytics.status()
  await vi.waitFor(() => {
    expect(events.some(event => event.authorization === 'Bearer token-a' && event.name === 'product_opened')).toBe(true)
  }, { timeout: 5000 })
  expect(events.filter(event => event.name === 'product_first_open_observed')).toHaveLength(1)

  expect(beginTurn(4)).toMatch(/^[0-9a-f-]{36}$/)
  chat.append('turn/end', { turn: 4, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  ctx.emit('credentials/record-updated', credentialKey('verboo-account', 'default'))
  await ctx.verbooAnalytics.status()
  expect(trialReports).toHaveLength(2)
  expect(JSON.stringify(events)).not.toContain(turnId)
}, Math.max(35_000, Number(process.env.DSH_COVERAGE_TEST_TIMEOUT_MS ?? 0)))

it('deduplicates the first observed opening across simultaneous Hosts sharing credentials', async () => {
  const home = await mkdtemp(join(tmpdir(), 'verboo-product-analytics-concurrent-'))
  cleanup.push(() => rm(home, { recursive: true, force: true }))
  const events: Array<{ eventId: string; name: string }> = []
  let release!: () => void
  const bothReading = new Promise<void>((resolve) => { release = resolve })
  let reads = 0
  const server = createAnalyticsServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += String(part)
    res.setHeader('content-type', 'application/json')
    if (req.url === '/api/analytics/product-consent') {
      if (++reads === 2) release()
      if (reads <= 2) await bothReading
      res.end(JSON.stringify({ data: { subjectId: 'a'.repeat(64), decision: 'granted', revision: 1,
        policyVersion: 1, decidedAt: '2020-01-01T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z', enabled: true,
        decisionOrder: '1', serverOrder: '2', serverTime: new Date().toISOString(), serverProof: proof('2') } }))
      return
    }
    if (req.url === '/api/analytics/product-events') {
      const event = eventSchema.parse(JSON.parse(body))
      events.push(event)
      res.statusCode = 202
      res.end(JSON.stringify({ data: { status: 'accepted', eventId: event.eventId,
        receipt: { eventId: event.eventId, payloadSha256: createHash('sha256').update(body).digest('hex') } } }))
      return
    }
    res.statusCode = 404; res.end('{}')
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => { resolve() }) })
  cleanup.push(() => new Promise<void>((resolve, reject) => {
    server.close((error) => { if (error) reject(error); else resolve() })
  }))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('server missing address')
  const origin = `http://127.0.0.1:${address.port}`
  const config = join(home, 'cordis.yml')
  await writeFile(config, [
    '- name: cordis:credentials', '  config:', `    path: ${JSON.stringify(join(home, 'credentials.yml'))}`, '    watch: false',
    '- name: cordis:account', '- name: cordis:sessions', '- name: cordis:projections',
    '- name: cordis:analytics', '  config:', `    apiOrigin: ${origin}`, `    routerBaseURL: ${origin}/router/v1`,
    '    allowLoopbackHttp: true', '    surface: desktop', '    appVersion: fixture', '    retryIntervalMs: 1000', '',
  ].join('\n'))
  async function boot() {
    const ctx = new Context()
    cleanup.push(() => ctx.fiber.dispose())
    ctx.baseUrl = pathToFileURL(config).href
    await ctx.plugin(Loader)
    Object.assign(ctx.loader.builtins, { include: Include, credentials: LocalCredentialProvider, account: AnonymousAccount,
      sessions: SessionStore, projections: SessionProjectionRegistry, analytics: VerbooAnalytics })
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href } })
    await ctx.loader.await()
    return ctx
  }
  await Promise.all([boot(), boot()])
  for (let attempt = 0; attempt < 100 && !events.some(event => event.name === 'product_first_open_observed'); attempt++) await delay(50)
  await delay(1200)
  const firstOpenIds = new Set(events.filter(event => event.name === 'product_first_open_observed').map(event => event.eventId))
  expect(firstOpenIds.size).toBe(1)
})

it('classifies fixed failure codes and retains unknown code-free failures', () => {
  expect(productIssueReason('REQUEST_TIMEOUT', 'fixture detail')).toBe('request_timeout')
  expect(productIssueReason('VERBOO_CONNECT_UNAVAILABLE', 'fixture detail')).toBe('connection')
  expect(productIssueReason('VERBOO_CONNECTION_INTERRUPTED', 'fixture detail')).toBe('connection')
  expect(productIssueReason('TOOL_BATCH_INTERRUPTED', 'fixture detail')).toBe('tools')
  expect(productIssueReason(undefined, 'fixture detail')).toBe('unclassified')
})

it.each([
  ['VERBOO_CREDITS_BALANCE', 'quota'], ['VERBOO_CREDITS_KEY_LIMIT', 'quota'], ['VERBOO_CREDITS_TERMS', 'request'],
  ['VERBOO_CREDITS_KEY_REJECTED', 'authentication'], ['VERBOO_CREDITS_UNAVAILABLE', 'service'],
])('classifies the credits refusal %s as %s', (code, reason) => {
  expect(productIssueReason(code, 'fixture detail')).toBe(reason)
})

it.each([
  ['UNKNOWN', 'Stored attachment metadata does not match its reference.', 'attachment_metadata_mismatch', 'unknown'],
  ['VERBOO_CONNECT_UNAVAILABLE', 'Private network diagnostic', 'connection', 'connection'],
  ['VERBOO_CONNECTION_INTERRUPTED', 'Private socket diagnostic', 'connection', 'connection'],
  ['TOOL_BATCH_INTERRUPTED', 'Private tool diagnostic', 'tools', 'tools'],
  ['NEW_EXECUTOR_FAILURE', 'Private unclassified diagnostic', 'unclassified', 'unknown'],
] as const)('correlates a %s failure and its visible notice without raw diagnostics or duplicates', async (code, message, reason, errorCategory) => {
  const f = await runtime('desktop', readyConsent({ desktopIssueTrackingSupported: true }))
  const session = f.ctx.sessions.create(SessionId('private-session'))
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'Private prompt' }],
    source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { code, message } } })
  const visible = { kind: 'turn', sessionId: session.id, turn: 1, reason } as const
  await f.analytics.desktopIssue(visible, subject, 1, proof('2'))
  await f.analytics.desktopIssue(visible, subject, 1, proof('2'))
  await f.analytics.desktopIssue({ ...visible, turn: 2 }, subject, 2, proof('2'))
  const observations = async () => (await f.store.read()).pending.map(item => eventSchema.parse(JSON.parse(item.json)))
  await vi.waitFor(async () => {
    expect((await observations()).filter(event => event.feature === 'desktop_response_error')).toHaveLength(1)
  })
  const events = await observations()
  const failure = events.find(event => event.feature === 'desktop_response_error')
  const shown = events.filter(event => event.feature === 'desktop_notice_shown')
  expect(failure).toMatchObject({ outcome: 'failed', issueReason: reason, errorCategory })
  expect(failure?.operationId).toEqual(expect.any(String))
  expect(shown).toHaveLength(1)
  expect(shown[0]).toMatchObject({ operationId: failure?.operationId, outcome: 'completed', issueReason: reason })
  const serialized = JSON.stringify(events)
  expect(serialized).not.toMatch(/Private prompt|private-session/)
  expect(serialized).not.toContain(message)
})

it('leaves issue-specific measurements disabled with an older collector', async () => {
  const f = await runtime()
  await f.analytics.desktopIssue({ kind: 'interface', id: randomUUID(), reason: 'ui_alert' }, subject, 1, proof('2'))
  const events = (await f.store.read()).pending.map(item => eventSchema.parse(JSON.parse(item.json)))
  expect(events.map(event => event.feature)).not.toContain('desktop_notice_shown')
})

it('uses the same opaque operation for an output-limit warning and a recovered interruption', async () => {
  const f = await runtime('desktop', readyConsent({
    desktopIssueTrackingSupported: true, desktopResponseDiagnosticsSupported: true, desktopTechnicalSupported: true,
  }))
  const session = f.ctx.sessions.create(SessionId('fixture-correlated-notice'))
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'Request' }],
    source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'max-tokens' } })
  f.ctx.emit('session/interruption-observed', { sessionId: session.id, turn: 2, lastEventAt: Date.now() })
  await f.analytics.desktopIssue({ kind: 'turn', sessionId: session.id, turn: 1, reason: 'output_limit' }, subject, 1, proof('2'))
  await f.analytics.desktopIssue({ kind: 'turn', sessionId: session.id, turn: 2, reason: 'process_interrupted' }, subject, 1, proof('2'))
  await f.analytics.desktopIssue({ kind: 'turn', sessionId: '', turn: -1, reason: 'unclassified' }, subject, 1, proof('2'))
  await f.analytics.desktopIssue({ kind: 'renderer', id: randomUUID(), reason: 'renderer_rejection' }, subject, 1, proof('2'))
  const events = (await f.store.read()).pending.map(item => eventSchema.parse(JSON.parse(item.json)))
  expect(events.filter(event => event.feature === 'desktop_notice_shown')).toHaveLength(2)
  for (const [feature, reason] of [
    ['desktop_response_output_limit', 'output_limit'],
    ['desktop_turn_interrupted', 'process_interrupted'],
  ] as const) {
    const occurrence = events.find(event => event.feature === feature)
    expect(occurrence?.operationId).toEqual(expect.any(String))
    expect(events).toContainEqual(expect.objectContaining({
      feature: 'desktop_notice_shown', issueReason: reason, operationId: occurrence?.operationId,
    }))
  }
  expect(events).toContainEqual(expect.objectContaining({ feature: 'desktop_renderer_error', issueReason: 'renderer_rejection' }))
})
