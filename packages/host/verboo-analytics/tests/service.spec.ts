/** Real Loader, local credentials and HTTP collector: no product content crosses the wire. */
import { createHash, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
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
import type {} from '@deepseek-ai/dsh-verboo-account'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { createMessage, createToolResultMessage, type ToolResultMessage } from '@deepseek-ai/dsh-llm'
import VerbooAnalytics, { responseOperationId } from '../src/index.ts'
import { AnalyticsStorageStore, eventSchema } from '../src/storage.ts'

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
const cleanup: Array<() => Promise<unknown>> = []
const proof = (order: string) => `v1.${order}.${'a'.repeat(64)}`
afterEach(async () => { while (cleanup.length) await cleanup.pop()!() })

it('requires consent and sends only a completed root response through the real service', async () => {
  const home = await mkdtemp(join(tmpdir(), 'verboo-product-analytics-'))
  cleanup.push(() => rm(home, { recursive: true, force: true }))
  const events: Record<string, unknown>[] = []
  const installationSecrets = new Set<string>()
  let rejectEvents = false
  let includeServerProof = true
  let supportsTurnErrorReason = false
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
      res.end(JSON.stringify({ data: { ...consent, region: 'outside_europe', desktopAcquisitionSupported: true,
        ...(supportsTurnErrorReason && req.headers['x-verboo-analytics-turn-error-reason'] === '1'
          ? { desktopTurnErrorReasonSupported: true }
          : {}),
        ...(supportsTurnErrorReason && req.headers['x-verboo-analytics-detailed-usage'] === '1'
          ? { desktopDetailedUsageSupported: true }
          : {}),
        ...(consent.decision === 'unknown' && consent.revision === 0 ? { regionalDefault: true } : {}),
        serverTime: new Date(serverNow).toISOString(), serverOrder: issued,
        ...(includeServerProof ? { serverProof: proof(issued) } : {}) } }))
      return
    }
    if (req.url === '/api/analytics/product-events') {
      installationSecrets.add(String(req.headers['x-verboo-analytics-installation'] ?? ''))
      const event = eventSchema.parse(JSON.parse(body))
      events.push(event)
      if (rejectEvents) { res.statusCode = 503; res.end('{}'); return }
      res.statusCode = 202
      res.end(JSON.stringify({ data: { status: 'accepted', eventId: event.eventId,
        receipt: { eventId: event.eventId, payloadSha256: createHash('sha256').update(body).digest('hex') } } }))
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
  const agent = { session } as never
  ctx.emit('agent/assistant-stream', { agent, frame: { type: 'start', attemptId: 'attempt' as never, revision: 1, turn: 1, step: 1 } })
  ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', attemptId: 'attempt' as never, revision: 1, index: 0,
    time: Date.now(), chunk: { type: 'reasoning-delta', index: 0, text: 'SECRET THINKING' } } })
  ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', attemptId: 'attempt' as never, revision: 2, index: 1,
    time: Date.now() + 200_000, chunk: { type: 'text-delta', index: 1, text: 'SECRET STALE TEXT' } } })
  ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', attemptId: 'attempt' as never, revision: 1, index: 1,
    time: Date.now(), chunk: { type: 'text-delta', index: 1, text: '' } } })
  ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', attemptId: 'attempt' as never, revision: 1, index: 1,
    time: Date.now(), chunk: { type: 'text-delta', index: 1, text: 'SECRET FIRST TEXT' } } })
  ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', attemptId: 'attempt' as never, revision: 1, index: 2,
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
  for (let attempt = 0; attempt < 100 && !events.some(event => event.name === 'product_response_completed'); attempt++) await delay(50)
  const response = events.filter(event => event.name === 'product_response_completed')
  expect(response).toHaveLength(1)
  await vi.waitFor(() => { expect(events.filter(event => event.feature === 'desktop_response_attempt')).toHaveLength(1) })
  await vi.waitFor(() => { expect(events.filter(event => event.name === 'product_first_text_observed')).toHaveLength(1) })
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
  }, { timeout: 5_000 })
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
  }, { timeout: 3000 })
  expect(events.find(event => event.feature === 'desktop_response_error')).toMatchObject({ outcome: 'failed', surface: 'desktop', errorCategory: 'rate_limit' })
  expect(JSON.stringify(events)).not.toMatch(/SECRET|fixture-root/)
  session.append('turn/start', { turn: 3 })
  session.append('step/start', { turn: 3, step: 1 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'SECRET CANCELLED PROMPT' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 3, step: 2 })
  session.append('turn/end', { turn: 3, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  await vi.waitFor(() => {
    expect(events.filter(event => event.feature === 'desktop_response_attempt')).toHaveLength(3)
  }, { timeout: 5000 })
  expect(events.filter(event => event.feature === 'desktop_response_error')).toHaveLength(1)
  session.append('turn/start', { turn: 4 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'SECRET PROMPT' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 4, step: 1 })
  session.append('turn/end', { turn: 4, reason: { kind: 'error', error: { code: 'SECRET_PROVIDER_CODE', message: 'SECRET ERROR' } } })
  await vi.waitFor(() => {
    expect(events).toContainEqual(expect.objectContaining({ feature: 'desktop_response_error', errorCategory: 'unknown' }))
  }, { timeout: 5000 })
  expect(JSON.stringify(events)).not.toMatch(/SECRET|fixture-root/)
  const observeFailure = async (turn: number, code: string, message: string, status?: number) => {
    session.append('turn/start', { turn })
    session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'SECRET PROMPT' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('step/start', { turn, step: 1 })
    session.append('turn/end', { turn, reason: { kind: 'error', error: { code, message, ...(status === undefined ? {} : { status }) } } })
    const eventId = responseOperationId(`response-error:${session.id}`, turn)
    await vi.waitFor(() => {
      expect(events.some(item => item.eventId === eventId), `missing error telemetry for turn ${turn}`).toBe(true)
    }, { timeout: 5000 })
    return events.find(item => item.eventId === eventId)
  }
  const legacyError = await observeFailure(5, 'MODEL_LISTING_FAILED', 'SECRET ACCOUNT MESSAGE')
  expect(legacyError).toMatchObject({ errorCategory: 'service' })
  expect(legacyError).not.toHaveProperty('errorReason')
  supportsTurnErrorReason = true
  await ctx.verbooAnalytics.status()
  const catalogue = await observeFailure(6, 'MODEL_LISTING_FAILED', 'SECRET ACCOUNT MESSAGE')
  expect(catalogue).toMatchObject({ errorReason: 'model_listing_failed', errorCategory: 'service' })
  const stream = await observeFailure(7, 'PI_AI_ERROR', 'stream interrupted')
  expect(stream).toMatchObject({ errorReason: 'stream_interrupted', errorCategory: 'connection' })
  const timeout = await observeFailure(8, 'UNKNOWN', 'Verboo Code: request_timeout')
  expect(timeout).toMatchObject({ errorReason: 'request_timeout', errorCategory: 'timeout' })
  const unknown = await observeFailure(9, 'PI_AI_ERROR', 'SECRET error that mentions stream interrupted')
  expect(unknown).toMatchObject({ errorCategory: 'unknown' })
  expect(unknown).not.toHaveProperty('errorReason')
  const httpFailure = await observeFailure(10, 'UNKNOWN', 'SECRET HTTP BODY', 503)
  expect(httpFailure).toMatchObject({ errorCategory: 'service', httpStatus: 503 })
  expect(JSON.stringify(events)).not.toMatch(/SECRET|stream interrupted|Verboo Code:/)
  const queued = () => createMessage({ role: 'user', content: [{ type: 'text', text: 'SECRET QUEUE' }], source: { kind: 'user' } })
  const [automatic, steered, removed] = [queued(), queued(), queued()]
  session.append('turn/start', { turn: 11 })
  session.append('step/start', { turn: 11, step: 1 })
  session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [automatic, steered, removed] })
  const queueAgent = { session, inbox: { nextTurn: [], nextStep: [steered] } } as never
  ctx.emit('agent/inbox/discarded', { agent: queueAgent, message: steered })
  session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [steered] })
  ctx.emit('agent/inbox/claimed', { agent: queueAgent, message: steered, turn: 11 })
  ctx.emit('agent/inbox/discarded', { agent: queueAgent, message: removed })
  ctx.emit('agent/inbox/claimed', { agent: queueAgent, message: automatic, turn: 12 })
  ctx.emit('agent/inbox/claimed', { agent: queueAgent, message: automatic, turn: 12 })
  session.append('turn/end', { turn: 11, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  await vi.waitFor(() => {
    const outcomes = events.filter(event => String(event.feature).startsWith('queue_item_')).map(event => event.feature).sort()
    expect(outcomes).toEqual(['queue_item_removed', 'queue_item_sent_automatically', 'queue_item_sent_now'])
  }, { timeout: 5000 })
  expect(JSON.stringify(events)).not.toMatch(/SECRET|stream interrupted|Verboo Code:/)
  const oldProof = (await ctx.verbooAnalytics.status()).consent?.referenceProof ?? ''
  await ctx.verbooAnalytics.feature('message_enter', 'started', brandString<ProductAnalyticsSubject>(consent.subjectId), consent.revision, oldProof,
    { provider: 'verboo', model: 'max/qwen3.6-27b', effort: 'high', origin: 'effort_selected' })
  await vi.waitFor(() => {
    expect(events).toContainEqual(expect.objectContaining({ feature: 'message_enter', modelProvider: 'verboo', modelName: 'max/qwen3.6-27b', modelEffort: 'high', modelChoiceOrigin: 'effort_selected' }))
  }, { timeout: 3000 })
  await ctx.verbooAnalytics.feature('preference_coding_tools_on', 'completed', brandString<ProductAnalyticsSubject>(consent.subjectId), consent.revision, oldProof)
  await ctx.verbooAnalytics.feature('preference_preset_other', 'completed', brandString<ProductAnalyticsSubject>(consent.subjectId), consent.revision, oldProof)
  await vi.waitFor(() => {
    expect(events).toContainEqual(expect.objectContaining({ feature: 'preference_coding_tools_on' }))
    expect(events).toContainEqual(expect.objectContaining({ feature: 'preference_preset_other' }))
  }, { timeout: 3000 })
  const earlierBrowserCount = observations('browser').length
  const recentBrowserEvents = () => observations('browser').slice(earlierBrowserCount)
  await ctx.verbooAnalytics.feature('browser', 'completed', brandString<ProductAnalyticsSubject>('b'.repeat(64)), consent.revision, oldProof)
  await delay(1200)
  expect(recentBrowserEvents()).toHaveLength(0)
  rejectEvents = true
  const oldRevision = consent.revision
  await ctx.verbooAnalytics.feature('browser', 'completed', brandString<ProductAnalyticsSubject>(consent.subjectId), oldRevision, oldProof)
  for (let attempt = 0; attempt < 100 && recentBrowserEvents().length === 0; attempt++) await delay(50)
  const [failed] = recentBrowserEvents()
  expect(failed).toBeDefined()
  expect((await ctx.verbooAnalytics.choose('denied')).ok).toBe(true)
  rejectEvents = false
  expect((await ctx.verbooAnalytics.choose('granted')).ok).toBe(true)
  const newProof = (await ctx.verbooAnalytics.status()).consent?.referenceProof ?? ''
  // An action begun under the old grant, or before any grant, cannot borrow
  // the new revision just because it finished after the user re-enabled it.
  await ctx.verbooAnalytics.feature('browser', 'completed', brandString<ProductAnalyticsSubject>(consent.subjectId), oldRevision, oldProof)
  await ctx.verbooAnalytics.feature('browser', 'completed', brandString<ProductAnalyticsSubject>(consent.subjectId), 0, newProof)
  await delay(1500)
  expect(events.filter(event => event.eventId === failed?.eventId)).toHaveLength(1)
  expect(recentBrowserEvents()).toHaveLength(1)
  await ctx.verbooAnalytics.feature('browser', 'completed', brandString<ProductAnalyticsSubject>(consent.subjectId), consent.revision, newProof)
  for (let attempt = 0; attempt < 100 && recentBrowserEvents().length < 2; attempt++) await delay(50)
  expect(recentBrowserEvents()).toHaveLength(2)

  // The account can grant consent elsewhere while the Host is still reading
  // the owner for a turn that began with no grant. The local device is ahead.
  consent = { ...consent, decision: 'unknown', revision: consent.revision + 1 }
  serverNow = Date.now()
  await ctx.verbooAnalytics.status()
  const beforeResponses = events.filter(event => event.name === 'product_response_completed').length
  const beforeTools = events.filter(event => event.name === 'product_feature_used' && event.feature === 'tool').length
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
    await ctx.verbooAnalytics.status()
    release()
    await delay(1500)
    expect(events.filter(event => event.name === 'product_response_completed')).toHaveLength(beforeResponses)
    expect(events.filter(event => event.name === 'product_feature_used' && event.feature === 'tool')).toHaveLength(beforeTools)
  } finally { release(); clock.mockRestore(); account.getPlatformSession.mockResolvedValue(null) }

  // A compatible older server can still serve privacy settings, but it cannot
  // authorize a turn without a reference received before that turn started.
  includeServerProof = false
  consent = { ...consent, decidedAt: '2020-01-01T00:00:00Z' }
  await ctx.verbooAnalytics.status()
  session.append('turn/start', { turn: 3 })
  session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'PRIVATE' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 3, step: 1 })
  session.append('tool/result', { turn: 3, step: 1, message: createToolResultMessage({ callId: 'fixture' as never, content: [], isError: false }) }, { surfaceOp: 'append' })
  session.append('assistant/message', { turn: 3, step: 1, stream: [], message: createMessage({ role: 'assistant', content: [{ type: 'text', text: 'PRIVATE' }], source: { kind: 'model', provider: 'deepseek-account', model: 'fixture' } }) }, { surfaceOp: 'append' })
  session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
  await delay(1200)
  expect(events.filter(event => event.name === 'product_response_completed')).toHaveLength(beforeResponses)
  expect(events.filter(event => event.name === 'product_feature_used' && event.feature === 'tool')).toHaveLength(beforeTools)

  // A later server synchronization before user/message cannot replace the
  // reference already frozen at turn/start.
  includeServerProof = true
  consent = { ...consent, decision: 'unknown', revision: consent.revision + 1 }
  serverNow = Date.now()
  await ctx.verbooAnalytics.status()
  const nextClock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 60_000)
  try {
    session.append('turn/start', { turn: 4 })
    consent = { ...consent, decision: 'granted', revision: consent.revision + 1, decidedAt: new Date(serverNow - 60_000).toISOString(), decisionOrder: String(++serverOrder) }
    serverNow += 2000
    await ctx.verbooAnalytics.status()
    session.append('user/message', createMessage({ role: 'user', content: [{ type: 'text', text: 'PRIVATE' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('step/start', { turn: 4, step: 1 })
    session.append('tool/result', { turn: 4, step: 1, message: createToolResultMessage({ callId: 'fixture' as never, content: [], isError: false }) }, { surfaceOp: 'append' })
    session.append('assistant/message', { turn: 4, step: 1, stream: [], message: createMessage({ role: 'assistant', content: [{ type: 'text', text: 'PRIVATE' }], source: { kind: 'model', provider: 'deepseek-account', model: 'fixture' } }) }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 4, reason: { kind: 'completed' } })
    await delay(1500)
    expect(events.filter(event => event.name === 'product_response_completed')).toHaveLength(beforeResponses)
    expect(events.filter(event => event.name === 'product_feature_used' && event.feature === 'tool')).toHaveLength(beforeTools)
  } finally { nextClock.mockRestore() }

  const store = new AnalyticsStorageStore(ctx.credentials)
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
  }, { timeout: 5000 })
  const first = await store.select('fixture-account-one')
  const second = await store.select('fixture-account-two')
  expect(first.installationSecret).toBe(second.installationSecret)
  expect(second.installationSecret).toBe([...installationSecrets][0])
  expect(first.identity.anonymousLink).toBeNull()
  expect(second.identity.anonymousLink).toBeNull()
}, 45_000)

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
  let serverOrder = 10n
  let holdAccountAConsent = false
  let accountAConsentStarted = false
  let releaseAccountAConsent!: () => void
  const accountAConsentGate = new Promise<void>((resolve) => { releaseAccountAConsent = resolve })
  const server = createAnalyticsServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += String(part)
    res.setHeader('content-type', 'application/json')
    if (req.url === '/api/analytics/product-consent') {
      const authenticated = req.headers.authorization !== undefined
      if (req.headers.authorization === 'Bearer token-a' && holdAccountAConsent) {
        accountAConsentStarted = true
        await accountAConsentGate
      }
      const issued = String(++serverOrder)
      res.end(JSON.stringify({ data: { subjectId: (req.headers.authorization === 'Bearer token-b' ? 'b' : 'a').repeat(64),
        decision: authenticated ? 'granted' : 'unknown', revision: authenticated ? 1 : 0,
        policyVersion: 1, decidedAt: '2020-01-01T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z', enabled: true,
        serverTime: new Date().toISOString(), decisionOrder: authenticated ? '1' : '0', serverOrder: issued, serverProof: proof(issued) } }))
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
  const delayedAccountAStatus = ctx.verbooAnalytics.status()
  await vi.waitFor(() => { expect(accountAConsentStarted).toBe(true) })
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
  let accountAProfileStarted = false
  const accountAProfileGate = new Promise<void>((resolve) => { releaseProfile = resolve })
  account.getPlatformSession.mockResolvedValue(session('a'))
  account.resolveToken.mockResolvedValue('token-a')
  ctx.emit('credentials/record-updated', credentialKey('verboo-account', 'default'))
  account.getProfile.mockImplementationOnce(async () => {
    accountAProfileStarted = true
    await accountAProfileGate
    return null
  })
  const startedA = Date.now()
  const attemptA = brandString<SignInAttemptId>('attempt-a')
  ctx.emit('verboo-account/login-started', attemptA)
  ctx.emit('verboo-account/login-completed', brandString<AccountSessionId>('session-a'), attemptA, startedA, Date.now())
  await vi.waitFor(() => { expect(accountAProfileStarted).toBe(true) })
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

  // A later legitimate account switch remains the same installation: it may
  // open normally, but must not count another first installation opening.
  account.getPlatformSession.mockResolvedValue(session('a'))
  account.resolveToken.mockResolvedValue('token-a')
  ctx.emit('credentials/record-updated', credentialKey('verboo-account', 'default'))
  await ctx.verbooAnalytics.status()
  await vi.waitFor(() => {
    expect(events.some(event => event.authorization === 'Bearer token-a' && event.name === 'product_opened')).toBe(true)
  }, { timeout: 5000 })
  expect(events.filter(event => event.name === 'product_first_open_observed')).toHaveLength(1)
}, 15_000)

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
