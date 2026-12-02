/**
 * The route composes over the installed Codex catalog: it offers the GPT
 * models only while a session is stored, classifies a subscription refusal
 * into the harness quota codes, and reads usage without ever throwing.
 */
import { Context } from '@deepseek-ai/cordis'
import { BlockAssembler, LlmRuntime } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import { OpenAiAccountAdapter } from '../src/adapter.ts'
import * as piAi from '@deepseek-ai/dsh-llm-pi-ai'
import { resolveProfiles } from '@deepseek-ai/dsh-llm-pi-ai'
import { CATALOG_PROVIDER } from '../src/index.ts'
import OpenAiAccountRoute from '../src/index.ts'
import type { OpenAiAccountService } from '../src/types.ts'
import { cheapestFirst } from '../src/availability.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.restoreAllMocks()
})

/** A JWT-shaped fixture access token carrying the account claim the backend reads. */
function accessTokenFor(accountId: string): string {
  const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${encode({ alg: 'RS256' })}.${encode({ 'https://api.openai.com/auth': { chatgpt_account_id: accountId } })}.signature`
}

/** A stored session double: one token and its account, no provider call. */
function session(options: { accountId?: string; signedOut?: boolean; throws?: boolean } = {}): OpenAiAccountService {
  const accountId = options.accountId ?? 'acct-1'
  return {
    accessToken: async () => {
      if (options.throws === true) throw new Error('refresh rejected')
      return options.signedOut === true ? undefined : accessTokenFor(accountId)
    },
    status: async () => ({
      signedIn: options.signedOut !== true,
      accountId,
      planType: 'plus',
    }),
  }
}

/** Mount the shared runtime and this route with an optional stored session. */
async function harness(stored: OpenAiAccountService | undefined): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  if (stored !== undefined) ctx.provide('openaiAccount', stored)
  await ctx.plugin(OpenAiAccountRoute)
  return ctx
}

/** Drive one streamed request through the runtime and return its terminal reason. */
async function finishOf(ctx: Context, options: Partial<GenerateOptions> = {}) {
  const assembler = new BlockAssembler()
  const request = { provider: 'openai-account', model: 'gpt-5.5', messages: [], ...options }
  for await (const chunk of ctx.llm.stream(request)) assembler.push(chunk)
  return assembler.finish
}

/** Answer every request with one status and body, recording what was sent. */
function backend(status: number, body: unknown, headers: Record<string, string> = {}) {
  const requests: Array<{ url: string; headers: Headers }> = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    requests.push({ url: url.href, headers: new Headers(init?.headers) })
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    })
  })
  return requests
}

/** The reading the route's Remote method returns, or `undefined`. */
async function readingOf(ctx: Context, signal = new AbortController().signal) {
  return ctx.get('llmOpenaiAccount')?.usage(signal)
}

function discoveryOrder(): readonly string[] {
  const profiles = resolveProfiles({ [CATALOG_PROVIDER]: {} })
  const models = profiles.get(CATALOG_PROVIDER)?.piProvider?.getModels()
  if (models === undefined || models.length < 4) throw new Error('Expected at least four installed subscription models')
  return cheapestFirst(models.map(model => ({ id: model.id, input: model.cost.input })))
}

const noDiscovery = { supported: [], unsupported: [], skipped: [], stoppedAtLimit: false }

async function* chunks(...items: readonly StreamChunk[]): AsyncGenerator<StreamChunk> {
  yield* items
}

it.each([
  undefined,
  session({ signedOut: true }),
  { ...session(), status: async () => { throw new Error('Unavailable account status') } },
])('does not probe a provider without a verified account identity', async (stored) => {
  const ctx = await harness(stored)
  const stream = vi.spyOn(ctx.llm, 'stream')
  await expect(ctx.llmOpenaiAccount.discoverModels()).resolves.toEqual(noDiscovery)
  expect(stream).not.toHaveBeenCalled()
})

it('handles a subscription route whose provider catalog is not installed', async () => {
  vi.spyOn(piAi, 'resolveProfiles').mockReturnValueOnce(new Map())
  const ctx = await harness(session())
  const stream = vi.spyOn(ctx.llm, 'stream')
  await expect(ctx.llmOpenaiAccount.discoverModels()).resolves.toEqual(noDiscovery)
  expect(stream).not.toHaveBeenCalled()
})

it('probes models from cheapest to most expensive and records only conclusive outcomes', async () => {
  const ctx = await harness(session())
  const order = discoveryOrder()
  const stream = vi.spyOn(ctx.llm, 'stream')
    .mockImplementationOnce(() => chunks({ type: 'finish', reason: { kind: 'max-tokens' } }))
    .mockImplementationOnce(() => chunks({ type: 'finish', reason: {
      kind: 'error', failure: { code: 'UNSUPPORTED_MODEL', message: 'This model is not available' },
    } }))
    .mockImplementationOnce(async function* () { throw new Error('not supported when using Codex with a ChatGPT account') })
    .mockImplementationOnce(() => chunks(
      { type: 'text-delta', index: 0, text: 'Partial' },
      { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'Canceled' } } },
    ))
    .mockImplementation(() => chunks({ type: 'finish', reason: { kind: 'stop' } }))
  await expect(ctx.llmOpenaiAccount.discoverModels()).resolves.toEqual({
    supported: [...order.slice(0, 1), ...order.slice(4)], unsupported: order.slice(1, 3), stoppedAtLimit: false, skipped: [],
  })
  expect(stream.mock.calls.map(([request]) => request.model)).toEqual(order)
  for (const [request] of stream.mock.calls) {
    expect(request).toMatchObject({ provider: 'openai-account', maxTokens: 1, messages: [{ role: 'user', content: [{ type: 'text', text: 'ok' }] }] })
  }
})

it.each([
  { code: 'ACCOUNT_QUOTA', message: 'No account credits' },
  { code: 'QUOTA', message: 'Plan exhausted' },
  { code: 'RATE_LIMIT', message: 'workspace_owner_usage_limit_reached' },
])('stops probing when a model reveals %o', async (failure) => {
  const ctx = await harness(session())
  const order = discoveryOrder()
  const stream = vi.spyOn(ctx.llm, 'stream').mockImplementation(() => chunks({ type: 'finish', reason: { kind: 'error', failure } }))
  await expect(ctx.llmOpenaiAccount.discoverModels()).resolves.toEqual({
    ...noDiscovery, skipped: order, stoppedAtLimit: true,
  })
  expect(stream).toHaveBeenCalledOnce()
})

it.each([
  'Disconnected',
  null,
  { code: 'TRANSPORT' },
  { message: 'Unexpected transport result' },
])('allows an inconclusive failure to leave the catalog unchanged', async (error) => {
  const ctx = await harness(session())
  const order = discoveryOrder()
  const stream = vi.spyOn(ctx.llm, 'stream').mockImplementationOnce(async function* () { throw error })
    .mockImplementation(() => chunks({ type: 'finish', reason: { kind: 'stop' } }))
  await expect(ctx.llmOpenaiAccount.discoverModels()).resolves.toEqual({ ...noDiscovery, supported: order.slice(1) })
  expect(stream).toHaveBeenCalledTimes(order.length)
})

it('does not let an old discovery clear a newer account’s in-flight probe', async () => {
  let owner = 'account-a'
  const ctx = await harness({ ...session(), status: async () => ({ signedIn: true, accountId: owner, planType: 'plus' }) })
  const order = discoveryOrder()
  const first = Promise.withResolvers<undefined>()
  const second = Promise.withResolvers<undefined>()
  const success: StreamChunk = { type: 'finish', reason: { kind: 'stop' } }
  const stream = vi.spyOn(ctx.llm, 'stream')
    .mockImplementationOnce(async function* () { await first.promise; yield success })
    .mockImplementationOnce(async function* () { await second.promise; yield success })
    .mockImplementation(() => chunks(success))
  const older = ctx.llmOpenaiAccount.discoverModels()
  await vi.waitFor(() => { expect(stream).toHaveBeenCalledTimes(1) })
  owner = 'account-b'
  const current = ctx.llmOpenaiAccount.discoverModels()
  await vi.waitFor(() => { expect(stream).toHaveBeenCalledTimes(2) })
  first.resolve(undefined)
  await expect(older).resolves.toEqual({ ...noDiscovery, skipped: order })
  const join = ctx.llmOpenaiAccount.discoverModels()
  second.resolve(undefined)
  await expect(current).resolves.toEqual({ ...noDiscovery, supported: order })
  await expect(join).resolves.toEqual({ ...noDiscovery, supported: order })
  expect(stream).toHaveBeenCalledTimes(1 + order.length)
})

it('registers the openai-account route under a ChatGPT product name', async () => {
  const profiles = resolveProfiles({ [CATALOG_PROVIDER]: { displayName: 'ChatGPT' } })
  const adapter = new OpenAiAccountAdapter({ profiles: () => profiles, accessToken: async () => undefined })
  expect(adapter.providerInfo('openai-account')).toEqual({ id: 'openai-account', name: 'ChatGPT' })
  const ctx = await harness(session())
  expect(ctx.get('llmOpenaiAccount')).toBeDefined()
})

it('offers no model while no session is stored', async () => {
  const ctx = await harness(undefined)
  expect(await ctx.llm.listModels('openai-account')).toEqual([])
})

it('offers no model while the stored session reports no token', async () => {
  const ctx = await harness(session({ signedOut: true }))
  expect(await ctx.llm.listModels('openai-account')).toEqual([])
})

it('offers no model while the stored session cannot produce a token', async () => {
  const ctx = await harness(session({ throws: true }))
  expect(await ctx.llm.listModels('openai-account')).toEqual([])
})

it('offers the installed GPT models under this route while a session is stored', async () => {
  const ctx = await harness(session())
  const models = await ctx.llm.listModels('openai-account')
  expect(models.length).toBeGreaterThan(0)
  expect(models.map(model => model.provider)).toEqual(models.map(() => 'openai-account'))
  expect(models.map(model => model.id)).toContain('gpt-5.5')
})

it('fails a request with a typed sign-in error when no token is available', async () => {
  const ctx = await harness(session({ signedOut: true }))
  await expect(finishOf(ctx)).resolves.toMatchObject({
    kind: 'error',
    failure: { code: 'ACCOUNT_SIGN_IN_REQUIRED' },
  })
})

it('authenticates the request with the account token and account id', async () => {
  const requests = backend(429, { error: { message: 'rate limit reached, please retry' } })
  const ctx = await harness(session({ accountId: 'acct-7' }))
  await finishOf(ctx)
  expect(requests[0]?.url).toBe('https://chatgpt.com/backend-api/codex/responses')
  expect(requests[0]?.headers.get('authorization')).toBe(`Bearer ${accessTokenFor('acct-7')}`)
  expect(requests[0]?.headers.get('chatgpt-account-id')).toBe('acct-7')
})

it('reports a workspace usage limit as a non-retryable QUOTA failure', async () => {
  // The Codex transport renders every 429 as its own sentence and keeps the
  // reset hint the backend supplied, which is what identifies a spent window.
  backend(429, {
    error: { code: 'usage_limit_reached', message: 'limit reached', plan_type: 'plus', resets_at: Math.floor(Date.now() / 1000) + 600 },
  })
  const ctx = await harness(session())
  const finish = await finishOf(ctx)
  expect(finish).toMatchObject({ kind: 'error', failure: { code: 'QUOTA' } })
  expect(finish.kind === 'error' ? finish.failure.message : '').not.toContain('super-secret')
})

it('reports depleted credits as ACCOUNT_QUOTA', async () => {
  backend(402, { error: { code: 'insufficient_quota', message: 'Your credits are depleted.' } })
  const ctx = await harness(session())
  await expect(finishOf(ctx)).resolves.toMatchObject({ kind: 'error', failure: { code: 'ACCOUNT_QUOTA' } })
})

it('keeps a transient 429 retryable as RATE_LIMIT', async () => {
  backend(429, { error: { message: 'rate limit reached, please retry' } })
  const ctx = await harness(session())
  await expect(finishOf(ctx)).resolves.toMatchObject({ kind: 'error', failure: { code: 'RATE_LIMIT' } })
})

it('removes an account-refused model from the catalog after translating its failure', async () => {
  const ctx = await harness(session({ accountId: 'fixture-account' }))
  const model = 'gpt-5.5'
  expect((await ctx.llm.listModels('openai-account')).map(entry => entry.id)).toContain(model)
  const item = { type: 'message', id: 'fixture-message', role: 'assistant',
    content: [{ type: 'output_text', text: 'Fixture response', annotations: [] }] }
  const events = [
    { type: 'response.created', response: { id: 'fixture-response' } },
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: {
      id: 'fixture-response', status: 'completed', output: [item],
      usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 },
    } },
  ]
  backend(200, events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { 'content-type': 'text/event-stream' })
  await expect(finishOf(ctx, { model })).resolves.toEqual({ kind: 'stop' })
  backend(429, { error: { message: 'rate limit reached, retry later' } })
  await expect(finishOf(ctx, { model })).resolves.toMatchObject({ kind: 'error', failure: { code: 'RATE_LIMIT' } })
  expect((await ctx.llm.listModels('openai-account')).map(entry => entry.id)).toContain(model)
  backend(400, { error: { message: 'The model is not supported when using Codex with a ChatGPT account.' } })
  await expect(finishOf(ctx, { model })).resolves.toMatchObject({ kind: 'error', failure: { code: 'UNSUPPORTED_MODEL' } })
  expect((await ctx.llm.listModels('openai-account')).map(entry => entry.id)).not.toContain(model)
})

it('reads usage through the Remote method', async () => {
  backend(200, {
    plan_type: 'plus',
    rate_limit: { used_percent: 12, limit_window_seconds: 18_000, reset_after_seconds: 600 },
  }, { 'x-codex-credits-unlimited': 'true' })
  const ctx = await harness(session())
  await expect(readingOf(ctx)).resolves.toMatchObject({
    usedPercent: 12,
    windowSeconds: 18_000,
    resetAfterSeconds: 600,
    unlimited: true,
    planType: 'plus',
  })
})

it('reports no usage reading when no session is stored', async () => {
  const ctx = await harness(undefined)
  await expect(readingOf(ctx)).resolves.toBeUndefined()
})

it('reports no usage reading when the read fails, never zero', async () => {
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'))
  const ctx = await harness(session())
  await expect(readingOf(ctx)).resolves.toBeUndefined()
})

it('reports no usage reading when the body carries no window', async () => {
  backend(200, { plan_type: 'plus' })
  const ctx = await harness(session())
  await expect(readingOf(ctx)).resolves.toBeUndefined()
})

it('keeps the token out of a failure message', async () => {
  backend(500, { error: { message: 'boom' } })
  const ctx = await harness(session())
  const finish = await finishOf(ctx)
  expect(JSON.stringify(finish)).not.toContain(accessTokenFor('acct-1'))
})

it('withdraws the route when the plugin disposes', async () => {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  ctx.provide('openaiAccount', session())
  const route = ctx.plugin(OpenAiAccountRoute)
  await route
  await route.dispose()
  expect(ctx.get('llmOpenaiAccount')).toBeUndefined()
  await expect(ctx.llm.listModels('openai-account')).rejects.toMatchObject({ code: 'NO_ADAPTER' })
})

it('refuses an image request when no attachment service is mounted', async () => {
  const ref = { attachmentId: `sha256:${'a'.repeat(64)}`, mediaType: 'image/png', bytes: 1, width: 1, height: 1 }
  const ctx = await harness(session())
  await expect(finishOf(ctx, {
    messages: [{ role: 'user', content: [{ type: 'image', attachment: ref }], source: { kind: 'test' } } as never],
  })).resolves.toMatchObject({ kind: 'error', failure: { code: 'UNSUPPORTED_CONTENT' } })
})

it('reports no usage reading when the session is signed out', async () => {
  const ctx = await harness(session({ signedOut: true }))
  await expect(readingOf(ctx)).resolves.toBeUndefined()
})

it('reports no usage reading when the session read fails', async () => {
  const ctx = await harness(session({ throws: true }))
  await expect(readingOf(ctx)).resolves.toBeUndefined()
})

it('reads usage without an account identifier when the session reports none', async () => {
  const requests: Array<Headers> = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    requests.push(new Headers(init?.headers))
    return new Response(JSON.stringify({ used_percent: 3 }), { status: 200 })
  })
  const stored: OpenAiAccountService = {
    accessToken: async () => {
      const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
      return `${encode({})}.${encode({ 'https://api.openai.com/auth': { chatgpt_account_id: 'acct-token' } })}.sig`
    },
    status: async () => ({ signedIn: true }),
  }
  const ctx = await harness(stored)
  await expect(readingOf(ctx)).resolves.toMatchObject({ usedPercent: 3 })
  expect(requests[0]?.get('chatgpt-account-id')).toBe('acct-token')
})
