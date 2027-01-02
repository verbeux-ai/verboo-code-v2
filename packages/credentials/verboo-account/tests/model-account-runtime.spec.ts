import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TimerOptions } from 'node:timers'
import { Context } from '@deepseek-ai/cordis'
import { DeepSeekAccount, type PlatformSession } from '@deepseek-ai/dsh-deepseek-account'
import type { AccountSessionId } from '@deepseek-ai/dsh-deepseek-account/types'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import LlmRuntime, { createUserMessage, LlmError } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, ImageBlock, StreamChunk } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter, type PiAiAdapterOptions } from '@deepseek-ai/dsh-llm-pi-ai'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { AccountRequestError, VerbooHttp } from '../src/http.ts'
import type { RequestCompression } from '../src/inference-connection.ts'
import '../src/output-recovery.ts'
import * as Models from '../src/models.ts'
import { classifyTrialFailure, trialFailures } from '../src/trial-inference.ts'

const captures = vi.hoisted(() => ({
  wait: undefined as ((ms: number) => void) | undefined,
  options: [] as PiAiAdapterOptions[],
  transport: undefined as PiAiAdapter['stream'] | undefined,
  ownConnectionRequests: 0,
  compression: undefined as RequestCompression | undefined,
  omitDefaultMaxTokens: false,
}))
vi.mock(import('node:timers/promises'), async (original) => {
  const timers = await original()
  return {
    ...timers,
    async setTimeout<T = undefined>(ms = 1, value?: T, options?: TimerOptions): Promise<T> {
      if (!captures.wait) return timers.setTimeout(ms, value, options)
      captures.wait(ms)
      options?.signal?.throwIfAborted()
      return value as T
    },
  }
})
// The cases below script the router's answers on the global fetch; inference-connection.spec.ts covers the real connection.
vi.mock(import('../src/inference-connection.ts'), async original => ({
  ...await original(),
  inferenceConnection: (_environment, compression) => {
    captures.compression = compression
    return {
      fetch: async (input, init) => {
        captures.ownConnectionRequests += 1
        return await globalThis.fetch(input, init)
      },
      close: async () => {},
    }
  },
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
      const { defaultMaxTokens: _defaultMaxTokens, ...modelWithoutDefault } = prepared.model
      return {
        ...prepared,
        model: captures.omitDefaultMaxTokens ? modelWithoutDefault : prepared.model,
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
  captures.wait = undefined
  captures.options.length = 0
  captures.transport = undefined
  captures.ownConnectionRequests = 0
  captures.omitDefaultMaxTokens = false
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

async function fixture(trialAccountingResumeWindowMs = 0, outputRecovery = false, hideTrialForSubscribers = false, earlierRetry = false) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  let session: PlatformSession | null = initial
  const account = new ModelAccountFixture(ctx, () => session)
  await ctx.plugin(LlmRuntime)
  const registration = vi.spyOn(ctx.llm, 'registerAdapter')
  const http = vi.spyOn(VerbooHttp.prototype, 'request').mockResolvedValue(catalog)
  if (earlierRetry) {
    ctx.on('agent/request-error', async ({ failure }, next) => {
      if (failure.code === 'EMPTY_RESPONSE') return { kind: 'retry' }
      return next()
    })
  }
  await ctx.plugin(Models, {
    apiOrigin: origin,
    routerBaseURL: origin + '/v1',
    catalogMaxAgeMs: 20_000,
    trialAccountingResumeWindowMs,
    outputRecovery, outputRecoveryRead: outputRecovery, hideTrialForSubscribers,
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

it.each([false, true])('scopes trial-route removals to signed-in Desktop opt-in %s', async (enabled) => {
  const f = await fixture(0, false, enabled)
  const trial = 'pro/trial'
  f.http.mockResolvedValue({ data: [...catalog.data, { id: trial, trial_only: true }] })
  const prepared = await f.ctx.llm.prepareCall({ provider, model: trial })
  const updated = vi.fn()
  f.ctx.on('llm/models-updated', updated)
  f.ctx.emit('verboo-account/trial-plan-status', replacement.sessionId, true)
  expect(updated).not.toHaveBeenCalled()
  f.ctx.emit('verboo-account/trial-plan-status', initial.sessionId, true)
  f.ctx.emit('verboo-account/trial-plan-status', initial.sessionId, true)
  expect(updated).toHaveBeenCalledTimes(enabled ? 1 : 0)

  const transport = mockPreparedTransport().mockImplementation(streamFixture(text, stop))
  const chunks = await collect(prepared.stream({ ...prepared.config, messages: [] }))
  if (enabled) {
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'UNKNOWN_MODEL' } } })
    expect(transport).not.toHaveBeenCalled()
  } else {
    expect(chunks).toEqual([text, stop])
  }
})

it('leaves an ordinary request on the original route when an eligible catalog supplies the limit', async () => {
  const f = await fixture(0, true)
  f.http.mockResolvedValue({ data: [{ ...catalog.data[0], max_output_tokens: 8192, output_recovery: true }] })
  const transport = mockPreparedTransport().mockImplementation(streamFixture(text, stop))
  await expect(collect(f.adapter.stream(modelRequest))).resolves.toEqual([text, stop])
  expect(transport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ provider, model }))
  expect(f.options.prepareHeaders?.({ ...modelRequest, baseURL: origin }, new Headers()).has('X-Verboo-Output-Recovery')).toBe(false)
})

it('asks to leave out old images before a request exceeds the limit of the router', async () => {
  const f = await fixture()
  f.http.mockResolvedValue({ data: [{ ...catalog.data[0], vision: true }] })
  const bytes = 150_000
  f.ctx.provide('attachments', { readImageRequest: async () => ({ bytes }), imageHostPath: () => undefined } as never)
  const image: ImageBlock = { type: 'image', attachment: {
    attachmentId: `sha256:${'a'.repeat(64)}` as ImageBlock['attachment']['attachmentId'], mediaType: 'image/png', bytes, width: 1280, height: 800,
  } }
  const messages: GenerateOptions['messages'] = [{ role: 'user', content: Array.from({ length: 27 }, () => image) }]
  const chunks = await collect(f.ctx.llm.stream({ ...modelRequest, messages }))
  expect(chunks).toMatchObject([{ type: 'finish', reason: { kind: 'error', failure: { code: 'IMAGE_OFFLOAD_REQUIRED', offloadImages: 14 } } }])
  expect(captures.ownConnectionRequests).toBe(0)
})

it('leaves compression off by default and records a refusal', async () => {
  const f = await fixture()
  expect(captures.compression?.enabled).toBe(false)
  const warn = vi.spyOn(f.ctx.logger, 'warn')
  captures.compression?.onRefused()
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('stops compressing'))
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
  expect(headers.get('X-Verboo-Trial-Turn-Id')).toBeNull()
})

it('attaches the diagnostic turn ID only to ordinary conversation requests', async () => {
  const f = await fixture()
  const trial = 'pro/trial'
  f.http.mockResolvedValue({ data: [...catalog.data, { id: trial, trial_only: true }] })
  await f.ctx.llm.resolveModelInfo(provider, trial)
  const turnId = 'df468d0a-7727-4ffd-a7c8-ec523759cdf3'
  const sessionId = 'local-session' as NonNullable<GenerateOptions['sessionId']>
  const request = { provider, model: trial, baseURL: origin + '/v1', sessionId }
  expect(f.options.prepareHeaders?.(request, new Headers()).get('X-Verboo-Trial-Turn-Id')).toBeNull()
  const lookup = vi.fn(() => turnId)
  f.ctx.on('verboo-account/trial-turn-id', lookup)
  const first = f.options.prepareHeaders?.(request, new Headers())
  const retry = f.options.prepareHeaders?.(request, new Headers())
  const auxiliary = f.options.prepareHeaders?.({ ...request, purpose: 'title' }, new Headers())
  const paid = f.options.prepareHeaders?.({ ...request, model }, new Headers())
  expect(first?.get('X-Verboo-Trial-Turn-Id')).toBe(turnId)
  expect(retry?.get('X-Verboo-Trial-Turn-Id')).toBe(turnId)
  expect(first?.get('X-Request-Id')).not.toBe(retry?.get('X-Request-Id'))
  expect(auxiliary?.get('X-Verboo-Trial-Turn-Id')).toBeNull()
  expect(paid?.get('X-Verboo-Trial-Turn-Id')).toBeNull()
  expect(lookup.mock.calls).toEqual([[sessionId], [sessionId]])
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

it.each([true, false])('applies the media limit only to a trial-only route (%s)', async (trialOnly) => {
  const f = await fixture()
  f.http.mockResolvedValue({ data: [{ ...catalog.data[0], vision: true, trial_only: trialOnly,
    included_access: !trialOnly, trial_image_max_count: 2, trial_image_max_side: 2048 }] })
  const transport = mockPreparedTransport().mockImplementation(streamFixture(text, stop))
  const prepared = await f.ctx.llm.prepareCall({ provider, model })
  const image: ImageBlock = {
    type: 'image',
    attachment: {
      attachmentId: `sha256:${'a'.repeat(64)}` as ImageBlock['attachment']['attachmentId'],
      mediaType: 'image/png', bytes: 32, width: 4096, height: 400,
    },
  }
  const target = f.ctx.llm.imageRequestTarget(provider, model, image.attachment)
  expect(target).toMatchObject(trialOnly ? { width: 2048, height: 200 } : { width: 4096, height: 400 })
  const messages: GenerateOptions['messages'] = [{ role: 'user', content: [image, image, image] }]
  const result = await collect(prepared.stream({ ...prepared.config, messages }))
  if (trialOnly) {
    expect(result).toEqual([{ type: 'finish', reason: { kind: 'error', failure: trialFailures.imageCountBeforeSend } }])
    expect(transport).not.toHaveBeenCalled()

    const synthetic = createUserMessage({ source: { kind: 'test' }, content: [image, image, image] })
    const user = createUserMessage({ source: { kind: 'user' }, content: [image, image] })
    const next = await f.ctx.llm.prepareCall({ provider, model })
    expect(await collect(next.stream({ ...next.config, messages: [user, synthetic] }))).toEqual([text, stop])
    const internal = await f.ctx.llm.prepareCall({ provider, model })
    expect(await collect(internal.stream({ ...internal.config, messages: [synthetic] }))).toEqual([text, stop])
    expect(transport).toHaveBeenCalledTimes(2)
  } else {
    expect(result).toEqual([text, stop])
    expect(transport).toHaveBeenCalledTimes(1)
  }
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

it.each([
  ['pre-connect', 'UND_ERR_CONNECT_TIMEOUT', 'VERBOO_CONNECT_UNAVAILABLE', true],
  ['socket reset', 'ECONNRESET', 'VERBOO_CONNECTION_INTERRUPTED', false],
  ['all addresses refused', ['ECONNREFUSED', 'EHOSTUNREACH'], 'VERBOO_CONNECT_UNAVAILABLE', true],
  ['mixed address failures', ['ECONNREFUSED', 'ECONNRESET'], 'VERBOO_CONNECTION_INTERRUPTED', false],
  ['unknown multi-address failure', [], 'VERBOO_CONNECTION_INTERRUPTED', false],
  ['unknown multi-address failure', [], 'VERBOO_CONNECTION_INTERRUPTED', false],
] as const)('classifies a %s fetch rejection before the SDK flattens it', async (_stage, causeCode, code, retryable) => {
  const f = await fixture()
  const failure = (code: string) => Object.assign(new Error('local diagnostic'), { code })
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed', {
    cause: typeof causeCode === 'string' ? failure(causeCode) : new AggregateError(causeCode.map(failure)),
  }))
  const prepared = await f.ctx.llm.prepareCall({ provider, model })
  const result = await collect(prepared.stream({ ...prepared.config, messages: [] }))
  expect(result.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code } } })
  expect(JSON.stringify(result)).not.toContain('local diagnostic')
  expect(fetch).toHaveBeenCalledOnce()
  expect(captures.ownConnectionRequests).toBe(1)
  expect(fetch.mock.calls[0]?.[1]?.redirect).toBe('error')
  if (prepared.retryPolicy.mode !== 'normal') throw new Error('Expected the bounded account retry policy')
  expect(prepared.retryPolicy.retryableCodes.includes(code)).toBe(retryable)
  expect(prepared.retryPolicy.retryableCodes).not.toContain('TRANSPORT')
})

it.each(['connect timeout', 'socket reset', 'window expired'] as const)(
  'recovers a paused trial only with proof that the resume did not reach inference (%s)', async (scenario) => {
    const f = await fixture(2_000)
    f.http.mockResolvedValue({ data: [{ ...catalog.data[0], trial_only: true }] })
    const sessionId = 'connection-resume-session' as NonNullable<GenerateOptions['sessionId']>
    const turnId = 'df468d0a-7727-4ffd-a7c8-ec523759cdf3'
    f.ctx.on('verboo-account/trial-turn-id', () => turnId)
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
    const fetchedTurns: (string | null)[] = []
    let accepted = 0
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new Request(input, init)
      fetchedTurns.push(request.headers.get('X-Verboo-Trial-Turn-Id'))
      if (fetchedTurns.length === 1) {
        return Response.json({ error: { code: 'free_tokens_accounting_pending' } }, { status: 503 })
      }
      if (fetchedTurns.length === 2) {
        if (scenario === 'window expired') clock.mockReturnValue(2_000)
        if (scenario === 'socket reset') accepted++
        throw new TypeError('fetch failed', { cause: Object.assign(new Error('socket failed'), {
          code: scenario === 'socket reset' ? 'ECONNRESET' : 'UND_ERR_CONNECT_TIMEOUT',
        }) })
      }
      accepted++
      const event = {
        id: 'resume-local', object: 'chat.completion.chunk', model, created: 12345,
        choices: [{ index: 0, delta: { role: 'assistant', content: 'Resumed once' }, finish_reason: 'stop' }],
      }
      return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
    })
    const prepared = await f.ctx.llm.prepareCall({ provider, model })
    const result = await collect(prepared.stream({ ...prepared.config, messages: [], sessionId }))
    if (scenario === 'connect timeout') {
      expect(result.at(-1)).toMatchObject(stop)
      expect(result).toContainEqual({ type: 'text-delta', index: 0, text: 'Resumed once' })
      expect(fetchedTurns).toEqual([turnId, turnId, turnId])
    } else {
      const expected = scenario === 'socket reset' ? trialFailures.resumeUnconfirmed : trialFailures.pending
      expect(result.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: expected } })
      expect(fetchedTurns).toEqual([turnId, turnId])
    }
    expect(fetch).toHaveBeenCalledTimes(fetchedTurns.length)
    expect(accepted).toBe(scenario === 'window expired' ? 0 : 1)
  },
)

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

it.each([
  { scenario: 'blank reasoning cutoff', capability: true, postTool: false, recovered: true },
  { scenario: 'after a tool result', capability: true, postTool: true, recovered: true },
  { scenario: 'repeated tool attempted by provider', capability: true, postTool: true, recovered: false },
  { scenario: 'empty continuation', capability: true, postTool: false, recovered: false },
  { scenario: 'second cutoff', capability: true, postTool: false, recovered: false },
  { scenario: 'visible partial text', capability: true, postTool: false, recovered: false },
  { scenario: 'route capability absent', capability: false, postTool: false, recovered: false },
  { scenario: 'failed tool result', capability: true, postTool: true, recovered: false },
  { scenario: 'session disposed during cutoff', capability: true, postTool: false, recovered: false },
  { scenario: 'turn changed before dispatch', capability: true, postTool: false, recovered: false },
  { scenario: 'cutoff after recovered tool', capability: true, postTool: false, recovered: false },
])('handles a trial turn with $scenario through the Desktop agent and streaming adapter', async ({ scenario, capability, postTool, recovered }) => {
  const { default: Sessions, SessionId } = await import('@deepseek-ai/dsh-session')
  const { default: Projections } = await import('@deepseek-ai/dsh-session-projection')
  const { default: SystemPrompt } = await import('@deepseek-ai/dsh-system-prompt')
  const { default: Tools } = await import('@deepseek-ai/dsh-tools')
  const { default: Agents } = await import('@deepseek-ai/dsh-agent')
  const { default: Loop } = await import('@deepseek-ai/dsh-agent-loop')
  const { defineContentToolFixture } = await import('@deepseek-ai/dsh-tool-testkit')
  const f = await fixture(0, true)
  const route = 'trial/deepseek-v4.1-flash'
  f.http.mockResolvedValue({ data: [{ id: route, trial_only: true, trial_output_recovery: capability,
    context_window: 1_048_576, max_output_tokens: 8192 }] })
  const { ctx } = f
  await ctx.plugin(Sessions)
  await ctx.plugin(Projections)
  await ctx.plugin(SystemPrompt, { personaPrefix: '' })
  await ctx.plugin(Tools)
  await ctx.plugin(await import('@deepseek-ai/dsh-tool-executor-native'))
  await ctx.plugin(Agents)
  await ctx.plugin(Loop, { agents: [] })
  const execute = vi.fn(async () => {
    if (scenario === 'failed tool result') throw new Error('The write was rejected')
    return [{ type: 'text' as const, text: 'Confirmed write: report.md' }]
  })
  ctx.tools.register(defineContentToolFixture({ name: 'write', description: 'Write a file',
    parameters: { file_path: { type: 'string' } }, execute }))
  const session = SessionId('trial-cutoff')
  const agent = await ctx.agentLoop.create(session, { provider, model: route })
  const idle = new Promise<void>((resolve) => {
    ctx.on('agent/status', ({ status }) => { if (status === 'idle') resolve() })
  })
  ctx.on('verboo-account/trial-turn-id', () => 'trial-turn-fixture')
  const requests: { marker: string | null; turn: string | null; body: unknown }[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input, init)
    requests.push({ marker: request.headers.get('X-Verboo-Trial-Output-Recovery'),
      turn: request.headers.get('X-Verboo-Trial-Turn-Id'), body: await request.json() })
    const toolFirst = postTool && requests.length === 1
    const retry = requests.at(-1)?.marker === 'v1'
    if (scenario === 'session disposed during cutoff') ctx.emit('session/disposed', agent.session)
    if (scenario === 'turn changed before dispatch') {
      f.account.resolveToken.mockImplementationOnce(async () => {
        ctx.emit('deepseek-account/signed-out')
        return initial.token
      })
    }
    const retryTool = retry && (scenario === 'repeated tool attempted by provider' || scenario === 'cutoff after recovered tool')
    const toolCall = toolFirst || retryTool
    const cutoff = !toolCall && (!retry || scenario === 'second cutoff')
    const delta = toolCall ? { tool_calls: [{ index: 0, id: 'written-once', type: 'function',
      function: { name: 'write', arguments: '{"file_path":"report.md"}' } }] }
      : cutoff && scenario !== 'visible partial text' ? { reasoning_content: 'Analysis used the allowance.' }
        : { content: cutoff ? 'Visible partial text' : scenario === 'empty continuation' ? ' ' : 'Completed the requested report.' }
    const event = { id: 'trial-replay', object: 'chat.completion.chunk', model: route, created: 12345,
      choices: [{ index: 0, delta: { role: 'assistant', ...delta },
        finish_reason: toolCall ? 'tool_calls' : cutoff ? 'length' : 'stop' }] }
    const usageEvent = { ...event, choices: [], usage: { prompt_tokens: 79430, completion_tokens: cutoff ? 8192 : 26,
      completion_tokens_details: { reasoning_tokens: cutoff && scenario !== 'visible partial text' ? 8192 : 0 } } }
    return new Response(`data: ${JSON.stringify(event)}\n\ndata: ${JSON.stringify(usageEvent)}\n\ndata: [DONE]\n\n`,
      { headers: { 'Content-Type': 'text/event-stream' } })
  })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Finish the requested report.' }], source: { kind: 'user' } }))
  await idle

  const shouldRetry = capability && !['visible partial text', 'failed tool result',
    'session disposed during cutoff', 'turn changed before dispatch'].includes(scenario)
  expect(requests.map(({ marker, turn }) => [marker, turn])).toEqual([
    ...Array.from({ length: postTool ? 2 : 1 }, () => [null, 'trial-turn-fixture']),
    ...(shouldRetry ? [['v1', 'trial-turn-fixture']] : []),
    ...(scenario === 'cutoff after recovered tool' ? [[null, 'trial-turn-fixture']] : []),
  ])
  if (shouldRetry) {
    const { body } = requests.at(-1)!
    expect(body).toMatchObject({ model: route, max_completion_tokens: 8192 })
    if (postTool) {
      expect(body).toHaveProperty('tools', [])
      expect(JSON.stringify(body)).toContain('Confirmed write: report.md')
      expect(JSON.stringify(body)).toContain('Do not repeat completed actions')
    }
  }
  const events = agent.session.snapshotEvents()
  expect(events.filter(event => event.type === 'user/message' && event.data.source.kind === 'user')).toHaveLength(1)
  const terminal = recovered ? 'completed'
    : scenario === 'repeated tool attempted by provider' || scenario === 'empty continuation'
      || scenario === 'turn changed before dispatch' ? 'error' : 'max-tokens'
  expect(events.flatMap(event => event.type === 'turn/end' ? [event.data.reason.kind] : [])).toEqual([terminal])
  if (recovered) {
    const answer = events.findLast(event => event.type === 'assistant/message')
    expect(JSON.stringify(answer?.data.message.content)).toContain('Completed the requested report.')
    expect(answer?.data.usage).toMatchObject({ inputTokens: 79430, outputTokens: 26 })
  }
  expect(execute).toHaveBeenCalledTimes(postTool || scenario === 'cutoff after recovered tool' ? 1 : 0)
})

it.each([
  ['wire', 2], ['wire unavailable', 2], ['wire no default budget', 2],
  ['wire reasoning', 2], ['wire reasoning unsupported', 2], ['wire reasoning trial', 1],
  ['post tool', 3], ['post tool repair after read', 4], ['post tool trial', 2], ['post tool failed', 2],
  ['post tool storage error', 2], ['post tool no storage', 2],
  ['post tool repair empty then finish', 6], ['post tool repair repeated write', 6],
  ['post tool repair repeated write with stop', 6],
  ['post tool repair two empty then finish', 7], ['post tool repair exhausted', 6], ['post tool repair accounting refusal', 4],
  ['post tool account changed', 2], ['post tool mixed results', 2], ['post tool shell', 2],
  ['post tool repeated action', 3], ['post tool cut', 3], ['post tool compact closing', 4], ['post tool closing empty', 4], ['post tool truncated JSON', 3],
  ['post tool long result', 3], ['post tool oversized task', 2], ['post tool reasoning', 3],
  ['post tool empty result', 2], ['post tool long partial', 3],
  ['complete', 1], ['paid', 2], ['trial', 1], ['disabled', 1], ['reasoning', 2],
  ['second cut', 2], ['empty', 1], ['queued', 2], ['cut edit', 2], ['read', 3],
  ['file regenerate', 3], ['file path switch', 2], ['file incomplete again', 2],
  ['malformed read', 2], ['write instead', 2], ['cut shell', 1], ['no grant', 1],
  ['forbidden tool', 2], ['expired', 1], ['network error', 2],
  ['same id', 2], ['new input after queue', 2], ['cancel', 1], ['restored', 0],
  ['empty read path', 2], ['cut multiple tools', 1], ['multiple reads on replay', 2], ['stream without finish', 2],
] as const)('Desktop output recovery with %s', async (scenario, expected) => {
  const { default: Sessions, SessionId } = await import('@deepseek-ai/dsh-session')
  const { default: Projections } = await import('@deepseek-ai/dsh-session-projection')
  const { default: SystemPrompt } = await import('@deepseek-ai/dsh-system-prompt')
  const { default: Tools } = await import('@deepseek-ai/dsh-tools')
  const { default: Agents } = await import('@deepseek-ai/dsh-agent')
  const { default: Loop } = await import('@deepseek-ai/dsh-agent-loop')
  const { createUserMessage, ReasoningEffortId, ToolCallId } = await import('@deepseek-ai/dsh-llm')
  const { defineContentToolFixture } = await import('@deepseek-ai/dsh-tool-testkit')
  const postTool = scenario.startsWith('post tool')
  const noModelDefault = scenario === 'wire no default budget'
  captures.omitDefaultMaxTokens = noModelDefault
  const reasoningWire = scenario.startsWith('wire reasoning')
  const postToolReasoning = scenario === 'post tool reasoning'
  const repairAfterRead = scenario.startsWith('post tool repair ')
  const repairWithTools = repairAfterRead && scenario !== 'post tool repair after read'
  const compactClosing = scenario === 'post tool compact closing' || scenario === 'post tool closing empty'
  const reasoning = reasoningWire || postToolReasoning || repairWithTools
  const persisted = (postTool && scenario !== 'post tool no storage') || scenario === 'file regenerate'
  const f = await fixture(0, scenario !== 'disabled')
  f.http.mockResolvedValue({ data: [{ id: model, context_window: 65536, max_output_tokens: 8192,
    ...reasoning ? { reasoning: { effort_levels: scenario === 'wire reasoning unsupported' ? ['high'] : ['high', 'none'] } } : {},
    ...scenario === 'no grant' ? {} : { output_recovery: scenario !== 'trial' && scenario !== 'post tool trial'
      && scenario !== 'wire reasoning trial' } }] })
  const ctx = f.ctx
  await ctx.plugin(Sessions)
  await ctx.plugin(Projections)
  if (persisted) {
    const root = await mkdtemp(join(tmpdir(), 'verboo-recovery-'))
    onTestFinished(async () => { await rm(root, { force: true, recursive: true }) })
    await ctx.plugin(await import('@deepseek-ai/dsh-session-persistence-jsonl'), { root, compression: 'none' })
  }
  await ctx.plugin(SystemPrompt, { personaPrefix: '' })
  await ctx.plugin(Tools)
  await ctx.plugin(await import('@deepseek-ai/dsh-tool-executor-native'))
  await ctx.plugin(Agents)
  await ctx.plugin(Loop, { agents: [] })
  const executed: string[] = []
  for (const name of ['read', 'write', 'bash']) {
    ctx.tools.register(defineContentToolFixture({
      name, description: name, parameters: { file_path: { type: 'string' } },
      async execute(args) {
        executed.push(name)
        if (scenario === 'post tool failed' || args.file_path === 'bad.txt') throw new Error('fixture tool failure')
        const result = scenario === 'post tool long result'
          ? 'file contents ' + 'x'.repeat(2_000) + 'unneeded tail'
          : scenario === 'post tool empty result' ? ' ' : 'file contents'
        return [{ type: 'text', text: result }]
      },
    }))
  }
  const agent = await ctx.agentLoop.create(SessionId('test'), { provider, model,
    ...reasoning ? { reasoningEffort: ReasoningEffortId('high') } : {},
  })
  const ask = (value: string) => {
    agent.followup(createUserMessage({ content: [{ type: 'text', text: value }], source: { kind: 'user' } }))
  }
  const headers: (string | null)[] = []
  const idle = new Promise<void>((resolve) => {
    ctx.on('agent/status', ({ status }) => { if (status === 'idle') resolve() })
  })
  if (postTool) {
    const bodies: unknown[] = []
    if (scenario === 'post tool storage error') {
      ctx.on('session/flush', () => { throw new Error('fixture storage failure') })
    }
    if (scenario === 'post tool account changed') {
      ctx.on('session/flush', () => { f.setSession(replacement) })
    }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new Request(input, init)
      headers.push(request.headers.get('X-Verboo-Output-Recovery'))
      bodies.push(await request.json())
      const toolCall = {
        index: 0, id: 'once', type: 'function', function: { name: repairAfterRead ? 'read' : scenario === 'post tool shell' ? 'bash' : 'write', arguments: '{"file_path":"a.txt"}' },
      }
      const first = headers.length === 1
      const step = headers.length
      const numberedClosing = compactClosing && headers.length >= 3
      const repeat = headers.length === 3 && scenario === 'post tool repeated action'
      const calls = first && scenario === 'post tool mixed results'
        ? [toolCall, { ...toolCall, index: 1, id: 'twice', function: { ...toolCall.function, arguments: '{"file_path":"bad.txt"}' } }]
        : [toolCall]
      if (headers.length === 3 && persisted) {
        await using handle = await ctx.sessionPersistence.open(agent.id, 'read')
        const saved = (await handle.read()).events
        const result = saved.find(event => event.type === 'tool/result')
        expect(result?.data.message).toMatchObject({ toolCallId: 'once' })
        expect(saved.some(event => event.type === 'user/message'
          && event.data.source.kind === 'verboo-output-recovery')).toBe(true)
        expect(saved.some(event => event.type === 'agent/inbox/spliced'
          && event.data.inserted.some(message => message.source.kind === 'verboo-output-recovery'))).toBe(false)
        expect(JSON.stringify(saved)).not.toContain('Complete the remaining deliverable')
      }
      const truncated = headers.length === 2 && scenario === 'post tool truncated JSON'
      const repair = repairAfterRead && (headers.length === 2 || headers.length === 3)
      const writeCall = {
        index: 0, id: headers.length === 2 ? 'discard' : 'repaired', type: 'function',
        function: { name: 'write', arguments: headers.length === 2
          ? '{"file_path":"a.txt","content":"' : '{"file_path":"a.txt","content":"Verified result"}' },
      }
      if (repairWithTools && step === 4) {
        await using handle = await ctx.sessionPersistence.open(agent.id, 'read')
        const saved = (await handle.read()).events
        expect(saved.some(event => event.type === 'tool/result' && event.data.message.toolCallId === 'repaired')).toBe(true)
        if (scenario === 'post tool repair accounting refusal') return new Response(JSON.stringify({
          error: { code: 'free_tokens_accounting_pending', message: 'Trial accounting is pending' },
        }), { status: 503, headers: { 'Content-Type': 'application/json', 'x-should-retry': 'false' } })
      }
      const repeatWrite = repairWithTools && step === 4 && scenario.startsWith('post tool repair repeated write')
      const secondRepair = scenario === 'post tool repair two empty then finish' || scenario === 'post tool repair exhausted'
      const emptyStop = repairWithTools && (step === 4 && !repeatWrite || step === 5 && secondRepair
        || step === 6 && scenario === 'post tool repair exhausted')
      const finishDeliverable = repairWithTools && step === (secondRepair ? 6 : 5) && !emptyStop
      const resumedDelta = emptyStop ? { role: 'assistant' }
        : repeatWrite ? { role: 'assistant', tool_calls: [{ ...writeCall, id: 'repeated-write', function: {
          ...writeCall.function, arguments: '{"content":"Verified result","file_path":"a.txt"}',
        } }] }
          : finishDeliverable ? { role: 'assistant', tool_calls: [{ ...toolCall, id: 'finish-deliverable',
            function: { name: 'bash', arguments: '{"file_path":"result.xlsx"}' } }] }
            : undefined
      const event = {
        id: 'local-' + String(headers.length), object: 'chat.completion.chunk', model, created: 12345,
        choices: [{
          index: 0,
          delta: resumedDelta ?? (first || repeat ? { role: 'assistant', tool_calls: calls }
            : repair ? { role: 'assistant', tool_calls: [writeCall] }
              : truncated ? { role: 'assistant', tool_calls: [{ ...toolCall, id: 'truncated',
                function: { ...toolCall.function, arguments: '{"invalid_fragment"' } }] }
                : postToolReasoning && headers.length === 2 ? { role: 'assistant', reasoning_content: 'Analysis used the allowance' }
                  : numberedClosing ? { role: 'assistant', content: headers.length === 3 ? 'New verified section'
                    : scenario === 'post tool closing empty' ? ' ' : 'Completed the remaining result.' }
                    : { role: 'assistant', content: repairWithTools ? 'Verified result.xlsx.' : scenario === 'post tool long partial' && headers.length === 2
                      ? 'unneeded head' + 'x'.repeat(1_300) + 'visible tail' : 'partial answer' }),
          finish_reason: first || repeat || (repeatWrite && !scenario.endsWith('with stop')) || finishDeliverable || (repairAfterRead && headers.length === 3) ? 'tool_calls'
            : headers.length === 2 || scenario === 'post tool cut' || (compactClosing && headers.length === 3)
              ? 'length' : 'stop',
        }],
      }
      return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    })
    const task = repairWithTools ? 'Generate and verify result.xlsx after writing the script.' : 'Finish the fixture in text.'
    ask(scenario === 'post tool oversized task' ? task + 'x'.repeat(8_500) : task)
    await idle
    expect(headers).toEqual([null, null, ...Array.from({ length: expected - 2 }, () => 'v1')])
    if (compactClosing) {
      expect(bodies[3]).not.toHaveProperty('tools')
      expect(bodies[3]).toHaveProperty('max_completion_tokens', 8192)
      const wire = JSON.stringify(bodies[3])
      expect(wire).toContain('New verified section')
      expect(wire).toContain('file contents')
      expect(wire).toContain('Finish only the essential outstanding deliverable')
      expect(wire.lastIndexOf('partial answer')).toBeGreaterThan(wire.indexOf('Already visible answer'))
      expect(wire.indexOf('New verified section')).toBeGreaterThan(wire.lastIndexOf('partial answer'))
      expect(wire).not.toContain('tool_call_id')
    }
    if (repairAfterRead) {
      const finishedDeliverable = scenario === 'post tool repair empty then finish' || scenario.startsWith('post tool repair repeated write')
        || scenario === 'post tool repair two empty then finish'
      const completed = finishedDeliverable || !repairWithTools
      expect(executed).toEqual(finishedDeliverable ? ['read', 'write', 'bash'] : ['read', 'write'])
      expect(JSON.stringify(bodies[2])).toContain('file contents')
      expect(bodies[2]).toMatchObject({ tools: [{ function: { name: 'write' } }] })
      const wire = JSON.stringify(bodies[3])
      expect(wire).toContain(task)
      expect(wire).toContain('Confirmed file operation')
      expect(wire).toContain('Confirmed file results')
      expect(wire).not.toContain('Verified result')
      expect(wire).toContain('"function":{"name":"bash"')
      const events = agent.session.snapshotEvents()
      expect(events.findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe(completed ? 'completed' : 'error')
      if (repairWithTools && expected > 4) {
        expect(bodies[4]).toMatchObject({ max_completion_tokens: 8192, thinking: { type: 'disabled' } })
        expect(events.some(event => event.type === 'assistant/attempt' && event.data.step === 2)).toBe(true)
      }
      if (scenario === 'post tool repair two empty then finish' || scenario === 'post tool repair exhausted') {
        expect(bodies[5]).toMatchObject({ max_completion_tokens: 8192, thinking: { type: 'disabled' } })
        expect(JSON.stringify(bodies[5])).toContain('Take the smallest outstanding step now')
      }
      if (finishedDeliverable) {
        expect(events.filter(event => event.type === 'tool/result').map(event => event.data.message.toolCallId)).toEqual([
          'once', 'repaired', 'finish-deliverable',
        ])
        expect(JSON.stringify(events.findLast(event => event.type === 'assistant/message'))).toContain('Verified result.xlsx.')
      }
      return
    }
    expect(executed).toEqual(scenario === 'post tool mixed results' ? ['write', 'write']
      : [scenario === 'post tool shell' ? 'bash' : 'write'])
    if (expected === 3) {
      expect(bodies[2]).not.toHaveProperty('tools')
      if (postToolReasoning) {
        expect(bodies[1]).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'high' })
        expect(bodies[2]).toMatchObject({ thinking: { type: 'disabled' } })
        expect(bodies[2]).not.toHaveProperty('reasoning_effort')
      }
      const wire = JSON.stringify(bodies[2])
      expect(wire.match(/"role":"user"/g)).toHaveLength(1)
      expect(wire).toContain(task)
      expect(wire).toContain('Complete the remaining deliverable')
      expect(wire).toContain('Confirmed file results')
      expect(wire).toContain('file contents')
      if (scenario === 'post tool truncated JSON' || postToolReasoning) expect(wire).not.toContain('Already visible answer')
      else expect(wire).toContain('Already visible answer')
      expect(wire).not.toMatch(/tool_call_id|invalid_fragment|unneeded tail/)
      if (scenario === 'post tool long partial') {
        expect(wire).toContain('visible tail')
        expect(wire).not.toContain('unneeded head')
      }
      if (scenario === 'post tool long result') {
        expect(wire).toContain(JSON.stringify({ truncated: true }).slice(1, -1).replaceAll('"', '\\"'))
      }
    }
    const transcript = agent.session.snapshotEvents().flatMap((event) => {
      if (event.type === 'tool/call') return [event.type]
      if (event.type === 'tool/result') return [event.type]
      if (event.type === 'turn/end') return [event.data.reason.kind]
      return []
    })
    if (scenario === 'post tool' || postToolReasoning || scenario === 'post tool truncated JSON'
      || scenario === 'post tool long result' || scenario === 'post tool long partial') {
      expect(transcript).toMatchInlineSnapshot(`
        [
          "tool/call",
          "tool/result",
          "max-tokens",
          "completed",
        ]
      `)
    } else if (scenario === 'post tool repeated action' || scenario === 'post tool storage error'
      || scenario === 'post tool no storage' || scenario === 'post tool account changed'
      || scenario === 'post tool oversized task' || scenario === 'post tool empty result') {
      expect(transcript).toEqual(['tool/call', 'tool/result', 'max-tokens', 'error'])
    } else if (scenario === 'post tool mixed results') {
      expect(transcript.filter(item => item === 'tool/result')).toHaveLength(2)
      expect(transcript.at(-1)).toBe('max-tokens')
    } else if (scenario === 'post tool cut') {
      expect(transcript).toEqual(['tool/call', 'tool/result', 'max-tokens', 'max-tokens'])
    } else if (compactClosing) {
      expect(transcript).toEqual(['tool/call', 'tool/result', 'max-tokens', 'max-tokens',
        scenario === 'post tool closing empty' ? 'error' : 'completed'])
    } else {
      expect(transcript).toEqual(['tool/call', 'tool/result', 'max-tokens'])
    }
    return
  }
  if (scenario === 'wire' || scenario === 'wire unavailable' || noModelDefault || reasoningWire) {
    // Keep the production adapter and SDK. Intercept only the last fetch before the network.
    const bodies: unknown[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new Request(input, init)
      headers.push(request.headers.get('X-Verboo-Output-Recovery'))
      bodies.push(await request.json())
      if (headers.length > 1 && scenario === 'wire unavailable') {
        return Response.json({ error: { message: 'unavailable' } }, { status: 503 })
      }
      const first = headers.length === 1
      const delta = first && reasoningWire ? { role: 'assistant', reasoning_content: 'Analysis used the allowance' }
        : { role: 'assistant', content: first ? 'start' : 'end' }
      const event = {
        id: 'chatcmpl-local', object: 'chat.completion.chunk', model, created: 12345,
        choices: [{ index: 0, delta, finish_reason: first ? 'length' : 'stop' }],
      }
      return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
    })
    ask('go')
    await idle
    if (reasoningWire) expect(bodies[0]).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'high' })
    if (scenario === 'wire reasoning trial') {
      expect(headers).toEqual([null])
      expect(agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('max-tokens')
      expect(executed).toEqual([])
      return
    }
    expect(headers).toEqual([null, 'v1'])
    expect(bodies[1]).toMatchObject({ model, stream: true })
    expect(JSON.stringify(bodies[1])).toMatch(/"max_(?:completion_)?tokens":8192/)
    expect(JSON.stringify(bodies[1])).toContain(reasoningWire ? 'Answer the original request directly' : 'Continue exactly')
    if (scenario === 'wire reasoning') {
      expect(bodies[1]).toMatchObject({ thinking: { type: 'disabled' } })
      expect(bodies[1]).not.toHaveProperty('reasoning_effort')
    } else if (scenario === 'wire reasoning unsupported') {
      expect(bodies[1]).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'high' })
    }
    expect(bodies[1]).not.toHaveProperty('tools')
    const transcript: string[] = []
    for (const event of agent.session.snapshotEvents()) {
      if (event.type === 'user/message') transcript.push(event.data.source.kind)
      if (event.type === 'turn/end') transcript.push(event.data.reason.kind)
    }
    if (scenario !== 'wire unavailable') {
      expect(transcript).toMatchInlineSnapshot(`
        [
          "user",
          "max-tokens",
          "verboo-output-recovery",
          "completed",
        ]
      `)
    } else {
      expect(transcript).toEqual(['user', 'max-tokens', 'verboo-output-recovery', 'error'])
    }
    expect(executed).toEqual([])
    return
  }
  const readCase = ['read', 'write instead', 'malformed read', 'same id', 'empty read path',
    'cut multiple tools', 'multiple reads on replay'].includes(scenario)
  const fileCase = scenario.startsWith('file ')
  const toolCase = readCase || fileCase || scenario === 'cut edit' || scenario === 'cut shell'
  const finish: StreamChunk = { type: 'finish', reason: { kind: 'max-tokens' } }
  const transport = mockPreparedTransport().mockImplementation(async function* (options) {
    headers.push(f.options.prepareHeaders?.({ ...options, baseURL: origin }, new Headers()).get('X-Verboo-Output-Recovery') ?? null)
    if (headers.length === 1) {
      if (toolCase) {
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield {
          type: 'tool-call-delta', index: 0, id: ToolCallId('old'),
          name: readCase ? 'read' : fileCase ? 'write' : scenario === 'cut edit' ? 'edit' : 'bash',
          argumentsDelta: fileCase ? '{"file_path":"a.txt","content":"' : '{"invalid_fragment"',
        }
        if (scenario === 'cut multiple tools') {
          yield { type: 'block-end', index: 0, block: { type: 'tool-call', name: 'read', id: ToolCallId('old'), arguments: '{}' } }
          yield { type: 'block-start', index: 1, blockType: 'tool-call' }
        }
      } else if (scenario === 'reasoning') {
        yield { type: 'reasoning-delta', text: 'reason', index: 0 }
      } else if (scenario !== 'empty') yield text
      if (scenario === 'queued') ask('new message')
      if (scenario === 'expired') f.setSession(replacement)
      yield scenario === 'complete' ? stop : finish
      return
    }
    if (headers.length === 2 && fileCase) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      const id = ToolCallId('regenerated')
      const path = scenario === 'file path switch' ? 'other.txt' : 'a.txt'
      const argumentsValue = JSON.stringify({ file_path: path, content: 'Verified Markdown result.' })
      if (scenario === 'file incomplete again') {
        yield { type: 'tool-call-delta', index: 0, id, name: 'write', argumentsDelta: argumentsValue.slice(0, -2) }
        yield finish
        return
      }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', name: 'write', id, arguments: argumentsValue } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    if (headers.length === 2 && (readCase || scenario === 'forbidden tool')) {
      const name = scenario === 'write instead' || scenario === 'forbidden tool' ? 'write' : 'read'
      const args = scenario === 'malformed read' ? '{"file_path":'
        : scenario === 'empty read path' ? '{"file_path":" "}' : '{"file_path":"a.txt"}'
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', name, id: ToolCallId(scenario === 'same id' ? 'old' : 'fresh'), arguments: args } }
      if (scenario === 'multiple reads on replay') yield { type: 'block-start', index: 1, blockType: 'tool-call' }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    if (scenario === 'network error') throw new LlmError('failed', 'NETWORK')
    yield text
    if (scenario !== 'stream without finish') yield scenario === 'second cut' ? finish : stop
  })
  if (scenario === 'new input after queue' || scenario === 'cancel') {
    ctx.on('agent/inbox/inserted', ({ message }) => {
      if (message.source.kind !== 'verboo-output-recovery') return
      if (scenario === 'cancel') agent.cancel({ kind: 'user' })
      else ask('new human input')
    })
  }
  if (scenario === 'restored') {
    const root = createUserMessage({ content: [], source: { kind: 'user' } })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'stale' }],
      source: { kind: 'verboo-output-recovery', form: 'notice', summary: 'Interrupted answer', parentTurn: 1, root: root.id } }))
  } else ask('go')
  await idle
  if (scenario !== 'restored') {
    const events = agent.session.snapshotEvents()
    expect(events.some(event => event.type === 'agent/inbox/spliced'
      && event.data.inserted.some(message => message.source.kind === 'verboo-output-recovery'))).toBe(false)
  }
  expect(transport, JSON.stringify(agent.session.snapshotEvents().filter(e => e.type === 'turn/end'))).toHaveBeenCalledTimes(expected)
  expect(headers).toEqual(Array.from({ length: expected }, (_, i) => i && scenario !== 'queued' && scenario !== 'new input after queue' ? 'v1' : null))
  expect(executed).toEqual(scenario === 'read' ? ['read'] : scenario === 'file regenerate' ? ['write'] : [])
  if (fileCase) {
    const terminal = agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')?.data.reason.kind
    expect(terminal).toBe(scenario === 'file regenerate' ? 'completed'
      : scenario === 'file path switch' ? 'error' : 'max-tokens')
  }
  if (headers[1] === 'v1') {
    const second = transport.mock.calls[1]![0]
    expect(second.maxTokens).toBe(readCase ? 4096 : 8192)
    expect(second.tools?.map(t => t.name)).toEqual(readCase ? ['read'] : fileCase ? ['write'] : [])
    expect(JSON.stringify(second.messages)).not.toContain('invalid_fragment')
    expect(second.messages.some(m => m.source?.kind === 'verboo-output-recovery')).toBe(true)
  }
  if (scenario === 'read') {
    const final = transport.mock.calls[2]![0]
    expect(final.maxTokens).toBe(4096)
    expect(final.tools).toEqual([])
    expect(final.messages.some(m => m.role === 'tool')).toBe(true)
  }
})

it.each([
  { route: 'max/deepseek-v4.1-flash-1214', repaired: true },
  { route: 'trial/deepseek-v4.1-flash-1214', repaired: true },
  { route: 'max/deepseek-v4.1-flash-1214', repaired: false },
  { route: 'max/deepseek-v4.1-flash-1017', repaired: false },
])('requests complete tool results on the existing retry for $route (repaired=$repaired)', async ({ route, repaired }) => {
  const { ctx, http } = await fixture()
  const trial = route.startsWith('trial/')
  http.mockResolvedValue({ data: [{ id: route, trial_only: trial, included_access: !trial,
    context_window: 131_072, max_output_tokens: 8192 }] })
  const { default: Sessions, SessionId } = await import('@deepseek-ai/dsh-session')
  await ctx.plugin(Sessions)
  await ctx.plugin((await import('@deepseek-ai/dsh-session-projection')).default)
  await ctx.plugin((await import('@deepseek-ai/dsh-system-prompt')).default, { personaPrefix: '' })
  await ctx.plugin((await import('@deepseek-ai/dsh-tools')).default)
  await ctx.plugin(await import('@deepseek-ai/dsh-tool-executor-native'))
  await ctx.plugin((await import('@deepseek-ai/dsh-agent')).default)
  await ctx.plugin((await import('@deepseek-ai/dsh-agent-loop')).default, { agents: [] })

  const { defineContentToolFixture } = await import('@deepseek-ai/dsh-tool-testkit')
  const executed: string[] = []
  ctx.tools.register(defineContentToolFixture({
    name: 'subagent', description: 'Analyze a Markdown section', parameters: { topic: { type: 'string' } },
    async execute(args) {
      executed.push(String(args.topic))
      return [{ type: 'text', text: 'Confirmed ' + String(args.topic) }]
    },
  }))
  let retries = 0
  ctx.on('agent/request-error', ({ failure }, next) => {
    if (failure.code === 'MALFORMED_RESPONSE' && retries++ === 0) return Promise.resolve({ kind: 'retry' })
    return next()
  })
  const headers: (string | null)[] = []
  const bodies: unknown[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const req = new Request(input, init)
    const header = req.headers.get('X-Verboo-Tool-Response-Retry')
    headers.push(header)
    bodies.push(await req.json())
    const attempt = bodies.length
    const call = (index: number, id: string, name: string | null, topic: string) => ({
      index, id, type: 'function', function: { name, arguments: JSON.stringify({ topic }) },
    })
    const delta = attempt === 4 ? { role: 'assistant', content: 'Análise concluída.' }
      : { role: 'assistant', tool_calls: attempt === 1 ? [call(0, 'earlier', 'subagent', 'earlier')]
        : [call(0, 'first', 'subagent', 'first'), call(1, 'second', repaired && header ? 'subagent' : null, 'second')] }
    const event = {
      id: 'cheaper-replay-' + String(attempt), object: 'chat.completion.chunk', model: route, created: 12345,
      choices: [{ index: 0, delta, finish_reason: attempt === 4 ? 'stop' : 'tool_calls' }],
      usage: { prompt_tokens: 73_589, completion_tokens: attempt === 3 ? 328 : 310 },
    }
    return new Response('data: ' + JSON.stringify(event) + '\n\ndata: [DONE]\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    })
  })

  const agent = await ctx.agentLoop.create(SessionId('buffered-tool-retry'), { provider, model: route })
  const idle = new Promise<void>((resolve) => {
    ctx.on('agent/status', ({ status }) => { if (status === 'idle') resolve() })
  })
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Analise o documento Markdown.' }] }))
  await idle
  expect(headers).toEqual([
    null, null, route.endsWith('-1214') ? 'buffered-v1' : null, ...(repaired ? [null] : []),
  ])
  expect(bodies[2]).toEqual(bodies[1])
  expect(JSON.stringify(bodies[2])).toContain('Confirmed earlier')
  expect(executed).toEqual(repaired ? ['earlier', 'first', 'second'] : ['earlier'])
  const events = agent.session.snapshotEvents()
  expect(events.filter(event => event.type === 'tool/call')).toHaveLength(executed.length)
  expect(events.findLast(event => event.type === 'turn/end')).toMatchObject({
    data: { reason: { kind: repaired ? 'completed' : 'error' } },
  })
})

it.each([
  ['partial text', false, 2, 'completed'],
  ['trial', false, 2, 'completed'],
  ['trial reasoning', false, 2, 'completed'],
  ['partial tool', false, 3, 'completed'],
  ['after write', true, 3, 'completed'],
  ['trial after write', true, 3, 'completed'],
  ['duplicate write', true, 3, 'error'],
  ['failed write', true, 2, 'error'],
  ['empty reply', false, 2, 'error'],
  ['repeated cut', false, 7, 'error'],
  ['socket reset', false, 2, 'completed'],
  ['reset after write', true, 3, 'completed'],
  ['two separate steps', true, 5, 'completed'],
  ['cancel during backoff', false, 1, 'aborted'],
  ['sign out during backoff', false, 1, 'error'],
  ['switch before dispatch', false, 1, 'error'],
  ['trial reset before headers', false, 1, 'error'],
  ['retry after too long', false, 2, 'error'],
  ['router unavailable', false, 3, 'completed'],
  ['request timeout', false, 2, 'completed'],
  ['backoff failure', false, 1, 'error'],
  ['successive cuts', false, 4, 'completed'],
  ['changed login', false, 1, 'error'],
  ['expired window', false, 1, 'error'],
  ['server stopped retries', false, 2, 'error'],
  ['trial repeated cut', false, 2, 'error'],
  ['trial refusal', false, 2, 'error'],
  ['no content', false, 2, 'completed'],
  ['no access', false, 1, 'error'],
  ['disabled', false, 1, 'error'],
  ['signed out', false, 1, 'error'],
  ['disposed before retry', false, 1, 'error'],
] as const)('handles interrupted streams in one Desktop turn: %s', async (scenario, postTool, count, terminal) => {
  const { default: Sessions, SessionId } = await import('@deepseek-ai/dsh-session')
  const { default: Projections } = await import('@deepseek-ai/dsh-session-projection')
  const { default: SystemPrompt } = await import('@deepseek-ai/dsh-system-prompt')
  const { default: Tools } = await import('@deepseek-ai/dsh-tools')
  const { default: Agents } = await import('@deepseek-ai/dsh-agent')
  const { default: Loop } = await import('@deepseek-ai/dsh-agent-loop')
  const { defineContentToolFixture } = await import('@deepseek-ai/dsh-tool-testkit')
  const f = await fixture(0, scenario !== 'disabled', false, scenario === 'empty reply')
  const trial = scenario.startsWith('trial')
  const route = trial ? 'trial/fixture' : 'max/fixture'
  f.http.mockResolvedValue({ data: [{ id: route, trial_only: trial, trial_output_recovery: trial,
    included_access: !trial && scenario !== 'no access', output_recovery: !trial, max_output_tokens: 8192 }] })
  const { ctx } = f
  await ctx.plugin(Sessions)
  await ctx.plugin(Projections)
  await ctx.plugin(SystemPrompt, { personaPrefix: '' })
  await ctx.plugin(Tools)
  await ctx.plugin(await import('@deepseek-ai/dsh-tool-executor-native'))
  await ctx.plugin(Agents)
  await ctx.plugin(Loop, { agents: [] })
  const execute = vi.fn(async () => {
    if (scenario === 'failed write') throw new Error('Write failed')
    return [{ type: 'text' as const, text: 'confirmed receipt' }]
  })
  ctx.tools.register(defineContentToolFixture({ name: 'write', description: 'Write',
    parameters: { file_path: { type: 'string' } }, execute }))
  const agent = await ctx.agentLoop.create(SessionId('interrupted'), { provider, model: route })
  const waits: number[] = []
  let elapsed = 0
  vi.spyOn(performance, 'now').mockImplementation(() => elapsed)
  captures.wait = (ms) => {
    waits.push(ms)
    if (scenario === 'backoff failure') throw new Error('Timer unavailable')
    elapsed += scenario === 'expired window' ? 60_000 : ms
    if (scenario === 'changed login') f.setSession(replacement)
    if (scenario === 'cancel during backoff') agent.cancel({ kind: 'user' })
    if (scenario === 'sign out during backoff') ctx.emit('deepseek-account/signed-out')
    if (scenario === 'switch before dispatch') {
      f.account.resolveToken.mockImplementationOnce(async () => {
        f.setSession(replacement)
        return replacement.token
      })
    }
  }
  ctx.on('verboo-account/trial-turn-id', () => 'trial-stream-fixture')
  if (scenario === 'disposed before retry') {
    ctx.on('session/event', (session, event) => {
      if (event.type === 'assistant/attempt') ctx.emit('session/disposed', session)
    })
  }
  const requests: { headers: Headers; body: unknown }[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input, init)
    const index = requests.length
    requests.push({ headers: request.headers, body: await request.json() })
    const nextWrite = scenario === 'two separate steps' && index === 2
    const interrupted = index === Number(postTool) || scenario.endsWith('repeated cut') ||
      (scenario === 'two separate steps' && index === 3) ||
      (scenario === 'successive cuts' && index < 3)
    if (interrupted && (scenario === 'socket reset' || scenario === 'reset after write' || scenario === 'trial reset before headers' ||
      (scenario === 'successive cuts' && index < 2))) {
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }) })
    }
    if (scenario === 'server stopped retries' && index === 1) {
      return Response.json({ error: { message: 'unavailable' } }, { status: 503, headers: { 'x-should-retry': 'false' } })
    }
    if (scenario === 'retry after too long' && index === 1) {
      return Response.json({ error: { message: 'rate limit' } }, { status: 429, headers: { 'Retry-After': '90' } })
    }
    if (scenario === 'router unavailable' && index === 1) {
      return Response.json({ error: { message: 'busy' } }, { status: 503, headers: { 'Retry-After': '5' } })
    }
    if (scenario === 'request timeout' && index === 0) {
      return Response.json({ error: { message: 'timeout' } }, { status: 408 })
    }
    const tool = postTool && index === 0 || scenario === 'partial tool' && index < 2 || scenario === 'duplicate write' || nextWrite
    if (scenario === 'signed out') {
      f.account.resolveToken.mockImplementationOnce(async () => {
        ctx.emit('deepseek-account/signed-out')
        return initial.token
      })
    }
    if (scenario === 'trial refusal' && !interrupted) return Response.json({ error: {
      type: 'server_error', code: 'free_tokens_accounting_pending', message: 'refused',
    } }, { status: 503, headers: { 'x-should-retry': 'false' } })
    const delta = scenario === 'no content' && interrupted ? {} : tool ? {
      tool_calls: [{ index: 0, id: 'write-' + String(index), type: 'function', function: {
        name: 'write', arguments: interrupted ? '{"file_path":"' : nextWrite ? '{"file_path":"next.md"}' : '{"file_path":"report.md"}',
      } }],
    } : scenario === 'trial reasoning' && interrupted || scenario === 'empty reply' && index === 1
      ? { reasoning_content: 'thinking' } : { content: interrupted ? 'Discard this fragment' : 'Verified final answer.' }
    const event = { id: 'fixture-' + String(index), object: 'chat.completion.chunk', model: route, created: 12345,
      choices: [{ index: 0, delta: { role: 'assistant', ...delta }, finish_reason: interrupted ? null : tool ? 'tool_calls' : 'stop' }] }
    return new Response('data: ' + JSON.stringify(event) + '\n\n' + (interrupted ? '' : 'data: [DONE]\n\n'),
      { headers: { 'Content-Type': 'text/event-stream' } })
  })
  const idle = new Promise<void>((resolve) => {
    ctx.on('agent/status', ({ status }) => { if (status === 'idle') resolve() })
  })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Prepare report' }], source: { kind: 'user' } }))
  await idle
  const events = agent.session.snapshotEvents()
  expect(events.flatMap(event => event.type === 'turn/end' ? [event.data.reason.kind] : [])).toEqual([terminal])
  expect(requests).toHaveLength(count)
  if (scenario === 'repeated cut') expect(waits).toEqual([1000, 2000, 4000, 8000, 16000, 24000])
  if (scenario === 'successive cuts') expect(waits).toEqual([1000, 2000, 4000])
  if (scenario === 'router unavailable') expect(waits).toEqual([1000, 5000])
  if (scenario === 'expired window' || scenario === 'changed login') expect(waits).toEqual([1000])
  expect(new Set(requests.map(r => r.headers.get('X-Request-Id'))).size).toBe(count)
  expect(requests.every(r => r.headers.get('X-Verboo-Trial-Turn-Id') === (trial ? 'trial-stream-fixture' : null))).toBe(true)
  expect(requests.every(r => !r.headers.has('X-Verboo-Trial-Output-Recovery'))).toBe(true)
  if (postTool && count === 3) {
    if (trial) expect(requests[2]!.body).toHaveProperty('tools', [])
    expect(JSON.stringify(requests[2]!.body)).toContain('confirmed receipt')
  }
  if (scenario === 'two separate steps') {
    expect(waits).toEqual([1000, 1000])
    expect(execute).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(requests[4]!.body)).toContain('next.md')
  } else {
    expect(execute).toHaveBeenCalledTimes(postTool || scenario === 'partial tool' ? 1 : 0)
  }
  expect(events.filter(e => e.type === 'user/message' && e.data.source.kind === 'user')).toHaveLength(1)
  const messages = JSON.stringify(events.filter(e => e.type === 'assistant/message'))
  expect(messages).not.toContain('Discard this fragment')
  expect(messages.includes('Verified final answer.')).toBe(terminal === 'completed')
  expect(events.some(e => e.type === 'assistant/attempt')).toBe(true)
})
