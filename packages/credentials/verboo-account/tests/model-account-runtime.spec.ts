import { Context } from '@deepseek-ai/cordis'
import { DeepSeekAccount, type PlatformSession } from '@deepseek-ai/dsh-deepseek-account'
import type { AccountSessionId } from '@deepseek-ai/dsh-deepseek-account/types'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import LlmRuntime, { LlmError } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter, type PiAiAdapterOptions } from '@deepseek-ai/dsh-llm-pi-ai'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { AccountRequestError, VerbooHttp } from '../src/http.ts'
import * as Models from '../src/models.ts'
import { classifyTrialFailure, trialFailures } from '../src/trial-inference.ts'

const captures = vi.hoisted(() => ({
  options: [] as PiAiAdapterOptions[],
  transport: undefined as PiAiAdapter['stream'] | undefined,
}))
vi.mock(import('@deepseek-ai/dsh-llm-pi-ai'), async (importOriginal) => {
  const original = await importOriginal()
  class CapturingAdapter extends original.PiAiAdapter {
    constructor(options: PiAiAdapterOptions) {
      super(options)
      captures.options.push(options)
    }

    protected override preparePiAiCall(provider: string, model: string) {
      const prepared = super.preparePiAiCall(provider, model)
      return {
        ...prepared,
        async *stream(options: GenerateOptions, beforeDispatch?: () => Promise<void>) {
          const transport = captures.transport
          if (transport === undefined) {
            yield* prepared.stream(options, beforeDispatch)
            return
          }
          await beforeDispatch?.()
          yield* transport(options)
        },
      }
    }
  }
  return { ...original, PiAiAdapter: CapturingAdapter }
})

afterEach(() => {
  vi.restoreAllMocks()
  captures.options.length = 0
  captures.transport = undefined
})

const provider = 'deepseek-account'
const model = 'max/fixture'
const origin = 'https://gateway.example.invalid'
const modelRequest: GenerateOptions = { provider, model, messages: [] }
const initial = { origin, token: 'fixture-active', userId: null, sessionId: 'initial' as AccountSessionId }
const replacement = { ...initial, token: 'fixture-replacement', sessionId: 'replacement' as AccountSessionId }
const catalog = { data: [{ id: model, context_window: 4096 }] }
const primaryCredential = credentialKey('verboo-account', 'default')
const usage: StreamChunk = { type: 'usage', usage: { inputTokens: 3, outputTokens: 1 } }
const text: StreamChunk = { type: 'text-delta', index: 0, text: 'first token' }
const authError: StreamChunk = { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH', message: 'fixture rejected' } } }
const stop: StreamChunk = { type: 'finish', reason: { kind: 'stop' } }

class ModelAccountFixture extends DeepSeekAccount {
  override getState = vi.fn<DeepSeekAccount['getState']>()
  override getProfile = vi.fn<DeepSeekAccount['getProfile']>()
  override getBalance = vi.fn<DeepSeekAccount['getBalance']>()
  override getUnnotifiedBonuses = vi.fn<DeepSeekAccount['getUnnotifiedBonuses']>()
  override ackBonusNotified = vi.fn<DeepSeekAccount['ackBonusNotified']>()
  override startSignIn = vi.fn<DeepSeekAccount['startSignIn']>()
  override cancelSignIn = vi.fn<DeepSeekAccount['cancelSignIn']>()
  override signOut = vi.fn<DeepSeekAccount['signOut']>()
  override watch = vi.fn<DeepSeekAccount['watch']>()
  override rejectToken = vi.fn<DeepSeekAccount['rejectToken']>()
  override getDeviceIdentity = vi.fn<DeepSeekAccount['getDeviceIdentity']>()
  override getPlatformSession = vi.fn(async () => this.session())
  override resolveToken = vi.fn(async () => this.session()?.token)
  override refreshRejectedToken = vi.fn<DeepSeekAccount['refreshRejectedToken']>()

  constructor(ctx: Context, private readonly session: () => PlatformSession | null) {
    super(ctx)
  }
}

async function fixture(trialAccountingResumeWindowMs = 0) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  let session: PlatformSession | null = initial
  const account = new ModelAccountFixture(ctx, () => session)
  await ctx.plugin(LlmRuntime)
  const registration = vi.spyOn(ctx.llm, 'registerAdapter')
  const http = vi.spyOn(VerbooHttp.prototype, 'request').mockResolvedValue(catalog)
  await ctx.plugin(Models, {
    apiOrigin: origin,
    routerBaseURL: origin + '/v1',
    catalogMaxAgeMs: 20_000,
    trialAccountingResumeWindowMs,
    trialAccountingFirstRetryMs: 10,
    trialAccountingFinalRetryMs: 10,
  })
  const adapter = registration.mock.lastCall?.[1]
  const options = captures.options.at(-1)
  if (adapter === undefined || options === undefined) throw new Error('Expected a registered model adapter')
  return { account, adapter, ctx, http, options, setSession: (value: PlatformSession | null) => { session = value } }
}

async function collect(chunks: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const result: StreamChunk[] = []
  for await (const chunk of chunks) result.push(chunk)
  return result
}

it('resolves an exact account model through the registered route and requires a current login', async () => {
  const f = await fixture()
  const info = await f.ctx.llm.resolveModelInfo(provider, model)
  expect(info).toMatchObject({ id: model, context: { contextWindow: 4096 } })
  f.setSession(null)
  f.ctx.emit('deepseek-account/signed-out')
  await expect(f.ctx.llm.resolveModelInfo(provider, model)).rejects.toMatchObject({ code: 'ACCOUNT_SIGN_IN_REQUIRED' })
  await expect(f.ctx.llm.prepareCall({ provider, model })).rejects.toMatchObject({ code: 'ACCOUNT_SIGN_IN_REQUIRED' })
  await expect(collect(f.adapter.stream(modelRequest))).rejects.toMatchObject({ code: 'ACCOUNT_SIGN_IN_REQUIRED' })
})

it('keeps the generic transport bound to the account grant without ambient credentials', async () => {
  const f = await fixture()
  const { auth, profiles, resolveApiKey, onMalformedResponse, prepareHeaders } = f.options
  const profile = profiles().get(provider)
  if (profile === undefined || onMalformedResponse === undefined || prepareHeaders === undefined)
    throw new Error('Expected the account transport hooks')
  const update = vi.fn(async () => undefined)
  await expect(auth.credentials.list()).resolves.toEqual([])
  await expect(auth.credentials.read(provider)).resolves.toBeUndefined()
  await expect(auth.credentials.modify(provider, update)).rejects.toMatchObject({ code: 'ACCOUNT_SIGN_IN_REQUIRED' })
  expect(update).not.toHaveBeenCalled()
  await expect(auth.credentials.delete(provider)).resolves.toBeUndefined()
  await expect(auth.authContext.env('VERBOO_ACCESS_TOKEN')).resolves.toBeUndefined()
  await expect(auth.authContext.fileExists('fixture')).resolves.toBe(false)
  await expect(resolveApiKey(provider, profile)).rejects.toMatchObject({ code: 'ACCOUNT_SIGN_IN_REQUIRED' })
  expect(f.options.resolveAttachments?.()).toBeUndefined()
  onMalformedResponse({ provider, model, category: 'incomplete_call' })
  const headers = prepareHeaders({
    provider, model, baseURL: origin + '/v1', sessionId: 'opaque-session' as NonNullable<GenerateOptions['sessionId']>,
  }, new Headers())
  expect(headers.get('X-Request-Id')).toMatch(/^[0-9a-f-]{36}$/u)
})

it.each(['missing-token', 'other-login'] as const)('blocks a prepared call when its credential is stale: %s', async (changed) => {
  const f = await fixture()
  const prepared = await f.ctx.llm.prepareCall({ provider, model })
  if (changed === 'missing-token') f.account.resolveToken.mockResolvedValueOnce(undefined)
  else f.setSession(replacement)
  await expect(collect(prepared.stream({ ...prepared.config, messages: [] }))).resolves.toMatchObject([
    { type: 'finish', reason: { kind: 'error', failure: { code: 'ACCOUNT_SIGN_IN_REQUIRED' } } },
  ])
})

it('does not start model discovery when token resolution crossed into a different login', async () => {
  const f = await fixture()
  f.account.resolveToken.mockImplementationOnce(async () => {
    f.setSession(replacement)
    return initial.token
  })
  await expect(f.ctx.llm.listModels(provider)).rejects.toMatchObject({ code: 'ABORTED' })
  expect(f.http).not.toHaveBeenCalled()
})

it('does not let late discovery clear an in-flight refresh for the replacement login', async () => {
  const f = await fixture()
  const oldStarted = Promise.withResolvers<undefined>()
  const oldResponse = Promise.withResolvers<unknown>()
  const newStarted = Promise.withResolvers<undefined>()
  const newResponse = Promise.withResolvers<unknown>()
  f.http.mockImplementationOnce(async () => { oldStarted.resolve(undefined); return oldResponse.promise })
    .mockImplementationOnce(async () => { newStarted.resolve(undefined); return newResponse.promise })
  const old = expect(f.ctx.llm.listModels(provider)).rejects.toMatchObject({ code: 'ABORTED' })
  await oldStarted.promise
  f.setSession(replacement)
  f.ctx.emit('credentials/record-updated', primaryCredential)
  const fresh = f.ctx.llm.listModels(provider)
  await newStarted.promise
  oldResponse.resolve(catalog)
  await old
  const observer = f.ctx.llm.listModels(provider)
  newResponse.resolve({ data: [{ id: 'max/new-login' }] })
  expect(await fresh).toMatchObject([{ id: 'max/new-login' }])
  expect(await observer).toMatchObject([{ id: 'max/new-login' }])
  expect(f.http).toHaveBeenCalledTimes(2)
})

it.each(['session', 'token'] as const)('drops discovery when the %s changed before its receipt', async (changed) => {
  const f = await fixture()
  f.http.mockImplementationOnce(async () => {
    f.setSession(changed === 'session' ? replacement : { ...initial, token: 'fixture-rotated' })
    return catalog
  })
  await expect(f.ctx.llm.listModels(provider)).resolves.toEqual([])
})

it('requires a new account catalog if an earlier rejected grant recovers after an account swap', async () => {
  const f = await fixture()
  const started = Promise.withResolvers<undefined>()
  const rotated = Promise.withResolvers<string>()
  const rejected = new AccountRequestError('authentication_invalid', 401)
  f.http.mockRejectedValueOnce(rejected)
  f.account.refreshRejectedToken.mockImplementationOnce(async () => {
    started.resolve(undefined)
    return rotated.promise
  })
  const old = expect(f.ctx.llm.listModels(provider)).rejects.toMatchObject({ code: 'ABORTED' })
  await started.promise
  f.ctx.emit('credentials/record-updated', primaryCredential)
  f.setSession(replacement)
  await expect(f.ctx.llm.listModels(provider)).resolves.toMatchObject([{ id: model }])
  rotated.resolve(initial.token)
  await old
  expect(f.http).toHaveBeenCalledTimes(2)
})

it.each([undefined, 'uncommitted-token'])('fails closed when a rejected catalog grant cannot be renewed: %s', async (grant) => {
  const f = await fixture()
  f.http.mockRejectedValueOnce(new AccountRequestError('authentication_invalid', 401))
  f.account.refreshRejectedToken.mockResolvedValueOnce(grant)
  await expect(f.ctx.llm.listModels(provider)).rejects.toMatchObject({ code: 'MODEL_LISTING_FAILED' })
  expect(f.http).toHaveBeenCalledTimes(1)
})

it.each([
  new AccountRequestError('network_error'),
  new AccountRequestError('request_timeout'),
  new AccountRequestError('contract_error', 408),
  new AccountRequestError('contract_error', 429),
  new AccountRequestError('contract_error', 503),
])('keeps the current catalog during transient recovery: %s', async (error) => {
  const f = await fixture()
  const timestamp = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(timestamp)
  await expect(f.ctx.llm.listModels(provider)).resolves.toHaveLength(1)
  clock.mockReturnValue(timestamp + 20_001)
  f.http.mockRejectedValueOnce(error)
  await expect(f.ctx.llm.listModels(provider)).resolves.toHaveLength(1)
  expect(f.http).toHaveBeenCalledTimes(2)
})

it.each([new Error('bad adapter data'), new LlmError('fixture cancelled', 'ABORTED'), new AccountRequestError('request_cancelled')])(
  'classifies a catalog interruption without accepting provider details: %s', async (error) => {
    const f = await fixture()
    f.http.mockRejectedValueOnce(error)
    const listed = expect(f.ctx.llm.listModels(provider)).rejects
    if (error instanceof AccountRequestError || error instanceof LlmError) await listed.toBe(error)
    else await listed.toMatchObject({ code: 'MODEL_LISTING_FAILED' })
  },
)

function mockPreparedTransport() {
  const transport = vi.fn<PiAiAdapter['stream']>()
  captures.transport = transport
  return transport
}

function streamFixture(...chunks: StreamChunk[]) {
  return async function* () {
    for (const chunk of chunks) yield chunk
  }
}

it('forwards usage before visible output and never retries after output has started', async () => {
  const f = await fixture()
  mockPreparedTransport().mockImplementation(streamFixture(usage, text, authError))
  await expect(collect(f.adapter.stream(modelRequest))).resolves.toEqual([usage, text, authError])
  expect(f.account.refreshRejectedToken).not.toHaveBeenCalled()
})

it('keeps usage at the end of a stream that ends without a terminal frame', async () => {
  const f = await fixture()
  mockPreparedTransport().mockImplementation(streamFixture(usage))
  await expect(collect(f.adapter.stream(modelRequest))).resolves.toEqual([usage])
})

it.each(['cancelled', 'aborted', 'replaced', 'signed-out'] as const)(
  'handles an inference credential refresh that was %s', async (outcome) => {
    const f = await fixture()
    const request = new AbortController()
    const transport = mockPreparedTransport()
      .mockImplementation(streamFixture(usage, authError))
    f.account.refreshRejectedToken.mockImplementationOnce(async () => {
      if (outcome === 'cancelled') throw new AccountRequestError('request_cancelled')
      if (outcome === 'aborted') request.abort()
      if (outcome === 'signed-out') { f.setSession(null); return undefined }
      if (outcome === 'replaced') f.setSession(replacement)
      return initial.token
    })
    const streamed = collect(f.adapter.stream({ ...modelRequest, signal: request.signal }))
    if (outcome === 'replaced') await expect(streamed).resolves.toEqual([usage, authError])
    else await expect(streamed).rejects.toMatchObject({ code: outcome === 'signed-out' ? 'ACCOUNT_SIGN_IN_REQUIRED' : 'ABORTED' })
    expect(transport).toHaveBeenCalledTimes(1)
  },
)

it.each(['missing-session', 'replaced-session'] as const)('will not refresh inference under a %s', async (changed) => {
  const f = await fixture()
  const transport = mockPreparedTransport().mockImplementation(async function* () {
    f.setSession(replacement)
    yield authError
  })
  if (changed === 'missing-session') {
    // Trial inference verifies that the same account is present before the transport starts.
    f.account.getPlatformSession.mockResolvedValueOnce(initial).mockResolvedValueOnce(initial).mockResolvedValueOnce(null)
    await expect(collect(f.adapter.stream(modelRequest))).rejects.toMatchObject({ code: 'ACCOUNT_SIGN_IN_REQUIRED' })
    expect(transport).not.toHaveBeenCalled()
  } else {
    await expect(collect(f.adapter.stream(modelRequest))).resolves.toEqual([authError])
  }
  expect(f.account.refreshRejectedToken).not.toHaveBeenCalled()
})

it('preserves usage that precedes a response on a route without a trial group', async () => {
  const f = await fixture()
  f.http.mockResolvedValueOnce({ data: [{ id: 'fixture', context_window: 4096 }] })
  const emptyUsage: StreamChunk = { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } }
  const refusal: StreamChunk = { type: 'finish', reason: { kind: 'error', failure: { code: 'VERBOO_TRIAL_BALANCE', message: 'Fixture balance hold' } } }
  mockPreparedTransport().mockImplementationOnce(async function* () {
    yield refusal
  }).mockImplementation(async function* () {
    yield emptyUsage
    yield text
    yield stop
  })
  const groupless = { ...modelRequest, model: 'fixture' }
  await expect(collect(f.adapter.stream(groupless))).resolves.toEqual([refusal])
  await expect(collect(f.adapter.stream(groupless))).resolves.toEqual([emptyUsage, text, stop])
  expect(f.ctx.bail('verboo-account/trial-blocks', initial.sessionId)).toEqual([])
  expect(f.ctx.bail('verboo-account/trial-blocks', replacement.sessionId)).toBeUndefined()
})

it('cancels a trial request whose signal changes before the transport starts', async () => {
  const f = await fixture()
  const prepared = await f.ctx.llm.prepareCall({ provider, model })
  const cancellation = new AbortController()
  f.account.getPlatformSession.mockImplementationOnce(async () => {
    cancellation.abort()
    return initial
  })
  const transport = mockPreparedTransport()
  await expect(collect(prepared.stream({ ...prepared.config, messages: [], signal: cancellation.signal }))).resolves.toMatchObject([
    { type: 'finish', reason: { kind: 'aborted' } },
  ])
  expect(transport).not.toHaveBeenCalled()
})

it.each(['while queued', 'during request preparation'])('stops trial resume when the window expires %s', async (stage) => {
  const f = await fixture(2_000)
  const pending: StreamChunk = { type: 'finish', reason: { kind: 'error', failure: trialFailures.pending } }
  const transport = mockPreparedTransport().mockImplementationOnce(streamFixture(pending))
    .mockImplementation(streamFixture(text, stop))
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
  const sessionId = 'expiring-resume-session' as NonNullable<GenerateOptions['sessionId']>
  f.ctx.on('verboo-account/trial-retry-started', () => {
    if (stage === 'while queued') clock.mockReturnValue(2_000)
    else {
      f.account.getPlatformSession.mockResolvedValueOnce(initial).mockImplementationOnce(async () => {
        clock.mockReturnValue(2_000)
        return initial
      })
    }
  })

  const prepared = await f.ctx.llm.prepareCall({ provider, model })
  const chunks = await collect(prepared.stream({ ...prepared.config, messages: [], sessionId }))
  expect(chunks).toEqual([pending])
  expect(transport).toHaveBeenCalledOnce()
})

it('limits auxiliary requests to the standard retries even when they carry a session ID', async () => {
  const f = await fixture(2_000)
  const pending: StreamChunk = { type: 'finish', reason: { kind: 'error', failure: trialFailures.pending } }
  const transport = mockPreparedTransport().mockImplementation(streamFixture(pending))
  const sessionId = 'title-request-session' as NonNullable<GenerateOptions['sessionId']>
  const retry = vi.fn()
  f.ctx.on('verboo-account/trial-retry-started', retry)
  const chunks = await collect(f.adapter.stream({ ...modelRequest, sessionId, purpose: 'session-title' }))
  expect(chunks).toEqual([pending])
  expect(transport).toHaveBeenCalledTimes(3)
  expect(retry).not.toHaveBeenCalled()
})

it('accepts a future HTTP date and ignores expired or malformed trial retry dates', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2020-01-01T00:00:00Z'))
  const response = (value: string) => new Response(JSON.stringify({ error: { code: 'free_tokens_accounting_pending' } }), {
    status: 503,
    headers: { 'Retry-After': value },
  })
  await expect(classifyTrialFailure(response('Wed, 01 Jan 2020 00:00:03 GMT')))
    .resolves.toEqual({ ...trialFailures.pending, providerRetryAfterMs: 3_000 })
  for (const value of ['Tue, 31 Dec 2019 23:59:59 GMT', 'invalid']) {
    await expect(classifyTrialFailure(response(value))).resolves.toEqual(trialFailures.pending)
  }
})

it('leaves empty, oversized and broken error bodies to the normal transport', async () => {
  const broken = new ReadableStream({
    start(controller) { controller.error(new Error('fixture interrupted')) },
  })
  for (const body of [null, 'x'.repeat(8193), broken]) {
    await expect(classifyTrialFailure(new Response(body, { status: 503 }))).resolves.toBeUndefined()
  }
})

it('preserves buffered usage and classifies malformed output without a provider id', async () => {
  const f = await fixture()
  const failure = new LlmError('fixture private detail', 'MALFORMED_RESPONSE')
  mockPreparedTransport().mockImplementation(async function* () {
    yield usage
    throw failure
  })
  const rows = f.adapter.stream(modelRequest)[Symbol.asyncIterator]()
  await expect(rows.next()).resolves.toMatchObject({ value: usage })
  await expect(rows.next()).rejects.toMatchObject({
    code: 'MALFORMED_RESPONSE', message: 'O modelo retornou uma chamada de ferramenta inválida. Tente novamente.',
  })
})

it('replays the same inference transport exactly once after a same-account renewal', async () => {
  const f = await fixture()
  const request = mockPreparedTransport()
    .mockImplementationOnce(streamFixture(usage, authError)).mockImplementationOnce(streamFixture(text, stop))
  f.account.refreshRejectedToken.mockImplementationOnce(async () => {
    const token = 'fixture-renewed'
    f.setSession({ ...initial, token })
    return token
  })
  await expect(collect(f.adapter.stream(modelRequest))).resolves.toEqual([text, stop])
  expect(request.mock.calls).toEqual([[modelRequest], [modelRequest]])
})

it.each([
  [new AccountRequestError('network_error'), 'ACCOUNT_REFRESH_FAILED'],
  [new AccountRequestError('request_timeout'), 'ACCOUNT_REFRESH_FAILED'],
  [new AccountRequestError('contract_error'), 'ACCOUNT_REFRESH_FAILED'],
  [new Error('credential store unavailable'), 'ACCOUNT_REFRESH_FAILED'],
  [new AccountRequestError('authentication_invalid'), 'ACCOUNT_SIGN_IN_REQUIRED'],
  [new AccountRequestError('request_cancelled'), 'ABORTED'],
])('classifies a token renewal failure before preparation: %s', async (failure, code) => {
  const f = await fixture()
  f.account.resolveToken.mockRejectedValueOnce(failure)
  await expect(f.ctx.llm.prepareCall({ provider, model })).rejects.toMatchObject({ code })
})

it('classifies a token renewal failure while binding the request', async () => {
  const f = await fixture()
  const prepared = await f.ctx.llm.prepareCall({ provider, model })
  f.account.resolveToken.mockRejectedValueOnce(new AccountRequestError('network_error'))
  const chunks = await collect(prepared.stream({ ...prepared.config, messages: [] }))
  expect(chunks.at(-1)).toMatchObject({
    type: 'finish',
    reason: { kind: 'error', failure: { code: 'ACCOUNT_REFRESH_FAILED' } },
  })
})
