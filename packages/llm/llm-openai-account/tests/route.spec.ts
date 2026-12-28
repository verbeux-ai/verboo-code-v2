/**
 * The route offers the GPT models the ChatGPT backend lists for the signed-in
 * account, classifies a subscription refusal into the harness quota codes, and
 * reads usage without ever throwing.
 */
import { zstdDecompressSync } from 'node:zlib'
import { Context } from '@deepseek-ai/cordis'
import { BlockAssembler, LlmRuntime, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import OpenAiAccountRoute from '../src/index.ts'
import type { Config } from '../src/index.ts'
import { CODEX_RELEASE_URL } from '../src/models.ts'
import type { OpenAiAccountService } from '../src/types.ts'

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
async function harness(stored: OpenAiAccountService | undefined, config: Config = {}): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  if (stored !== undefined) ctx.provide('openaiAccount', stored)
  await ctx.plugin(OpenAiAccountRoute, config)
  return ctx
}

/** Drive one streamed request through the runtime and return its terminal reason. */
async function finishOf(ctx: Context, options: Partial<GenerateOptions> = {}) {
  const assembler = new BlockAssembler()
  const request = { provider: 'openai-account', model: 'gpt-6-sol', messages: [], ...options }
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

/** One entry of the backend's model list. */
const listed = (slug: string, fields: Record<string, unknown> = {}) => ({
  slug, display_name: `Listed ${slug}`, visibility: 'list', priority: 1, context_window: 300_000,
  supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }, { effort: 'ultra' }], ...fields,
})

/** Serve one Codex release and one model list, recording the list requests. */
function listing(models: () => unknown, release: () => Response = () => Response.json({ version: '0.181.2' })) {
  const requests: Array<{ url: string; headers: Headers }> = []
  const registry: Headers[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    const headers = new Headers(init?.headers)
    if (url === CODEX_RELEASE_URL) { registry.push(headers); return release() }
    requests.push({ url, headers })
    const body = models()
    return body instanceof Response ? body : Response.json({ models: body })
  })
  return { requests, registry }
}

const offered = async (ctx: Context) => (await ctx.llm.listModels('openai-account')).map(model => model.id)

it('offers the models the backend lists for the account, including ones this build never heard of', async () => {
  const { requests } = listing(() => [
    listed('gpt-6-sol', { priority: 2 }), listed('gpt-9-nova', { priority: 1 }), listed('internal-review', { visibility: 'hide' }),
  ])
  const ctx = await harness(session({ accountId: 'acct-7' }))
  const updated = vi.fn()
  ctx.on('llm/adapters-updated', updated)
  await expect(ctx.llm.listModels('openai-account')).resolves.toEqual([
    { provider: 'openai-account', id: 'gpt-9-nova', name: 'Listed gpt-9-nova', inputModalities: ['text', 'image'] },
    { provider: 'openai-account', id: 'gpt-6-sol', name: 'Listed gpt-6-sol', inputModalities: ['text', 'image'] },
  ])
  expect(updated).toHaveBeenCalledOnce()
  expect(requests.map(request => request.url)).toEqual(['https://chatgpt.com/backend-api/codex/models?client_version=0.181.2'])
  expect(requests[0]?.headers.get('authorization')).toBe(`Bearer ${accessTokenFor('acct-7')}`)
  expect(requests[0]?.headers.get('chatgpt-account-id')).toBe('acct-7')
  await expect(ctx.llm.resolveModelInfo('openai-account', 'gpt-9-nova')).resolves.toMatchObject({
    context: { contextWindow: 300_000 }, reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] },
  })
})

it('sends a request for a model only the backend describes', async () => {
  listing(() => [listed('gpt-9-nova')])
  const ctx = await harness(session())
  await ctx.llm.resolveModelInfo('openai-account', 'gpt-9-nova')
  const bodies: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    bodies.push(zstdDecompressSync(init?.body as Uint8Array).toString('utf8'))
    return Response.json({ error: { message: 'boom' } }, { status: 500 })
  })
  await finishOf(ctx, { model: 'gpt-9-nova', reasoningEffort: ReasoningEffortId('high') })
  expect(JSON.parse(bodies[0] ?? '')).toMatchObject({ model: 'gpt-9-nova', reasoning: { effort: 'high' } })
  expect(bodies[0]).not.toContain('max_output_tokens')
})

it('tells the npm registry nothing about the account', async () => {
  const { registry } = listing(() => [listed('gpt-9-nova')])
  await offered(await harness(session()))
  expect(registry.map(headers => [...headers.keys()])).toEqual([['accept']])
})

it.each([
  ['cannot be reached', () => { throw new TypeError('fetch failed') }],
  ['answers something else', () => Response.json({ version: 'next' })],
  ['is behind the configured release', () => Response.json({ version: '0.99.0' })],
])('requests the configured Codex release when the registry %s', async (_name, release) => {
  const { requests } = listing(() => [listed('gpt-9-nova')], release)
  const ctx = await harness(session(), { minimumCodexRelease: '0.200.0' })
  await expect(offered(ctx)).resolves.toEqual(['gpt-9-nova'])
  expect(requests[0]?.url).toContain('client_version=0.200.0')
})

it('reads the list again after a sign-in without running inference', async () => {
  let models = [listed('gpt-9-nova')]
  const { requests } = listing(() => models)
  const ctx = await harness(session())
  await expect(ctx.llmOpenaiAccount.discoverModels()).resolves.toBe(true)
  models = [listed('gpt-10-nova')]
  await expect(ctx.llmOpenaiAccount.discoverModels()).resolves.toBe(true)
  await expect(offered(ctx)).resolves.toEqual(['gpt-10-nova'])
  expect(requests.every(request => request.url.includes('/codex/models?'))).toBe(true)
})

it.each([
  ['a refusal', () => Response.json({}, { status: 401 })],
  ['another document', () => Response.json({ data: [] })],
  ['no model to show', () => [listed('internal-review', { visibility: 'hide' })]],
  ['no answer', () => { throw 'offline' }],
])('keeps offering the installed models after %s', async (_name, models) => {
  listing(models)
  const ctx = await harness(session())
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  await expect(ctx.llmOpenaiAccount.discoverModels()).resolves.toBe(false)
  await expect(offered(ctx)).resolves.toContain('gpt-6-sol')
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('the ChatGPT model list could not be read'))
  expect(JSON.stringify(warn.mock.calls)).not.toContain(accessTokenFor('acct-1'))
})

it('reads no list for a session that yields no token', async () => {
  const { requests } = listing(() => [listed('gpt-9-nova')])
  const ctx = await harness({ ...session(), accessToken: async () => undefined })
  vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  await expect(ctx.llmOpenaiAccount.discoverModels()).resolves.toBe(false)
  expect(requests).toEqual([])
})

it.each([
  undefined,
  session({ signedOut: true }),
  { ...session(), status: async () => { throw new Error('Unavailable account status') } },
])('contacts no provider without a verified account identity', async (stored) => {
  const { requests, registry } = listing(() => [listed('gpt-9-nova')])
  const ctx = await harness(stored)
  await expect(ctx.llmOpenaiAccount.discoverModels()).resolves.toBe(false)
  expect([...requests, ...registry]).toEqual([])
})

it('registers the openai-account route under a ChatGPT product name', async () => {
  const ctx = await harness(session())
  expect(ctx.llm.listProviders()).toContainEqual({ id: 'openai-account', name: 'ChatGPT' })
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

it('keeps a failing backend or proxy retryable, although its answer does not name the status', async () => {
  backend(502, { error: 'chatgpt_unavailable' })
  const ctx = await harness(session())
  await expect(finishOf(ctx)).resolves.toMatchObject({ kind: 'error', failure: { code: 'SERVER', status: 502 } })
})

it('removes an account-refused model from the catalog after translating its failure', async () => {
  listing(() => [listed('gpt-6-sol'), listed('gpt-6-astra')])
  const ctx = await harness(session({ accountId: 'fixture-account' }))
  const model = 'gpt-6-sol'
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

it('sends every request to the proxy that signs them, for listed and installed models alike', async () => {
  const requests: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url === CODEX_RELEASE_URL) return Response.json({ version: '0.181.2' })
    requests.push(url)
    return url.includes('/codex/models') ? Response.json({ models: [listed('gpt-9-nova')] }) : new Response('{}', { status: 400 })
  })
  const ctx = await harness(session(), { machineBackendUrl: 'http://127.0.0.1:8077/chatgpt/', allowLoopbackHttp: true })
  await expect(offered(ctx)).resolves.toEqual(['gpt-9-nova'])
  for (const model of ['gpt-9-nova', 'gpt-6-sol']) await expect(finishOf(ctx, { model })).resolves.toMatchObject({ kind: 'error' })
  await readingOf(ctx)
  expect(requests).toEqual([
    'http://127.0.0.1:8077/chatgpt/codex/models?client_version=0.181.2',
    'http://127.0.0.1:8077/chatgpt/codex/responses', 'http://127.0.0.1:8077/chatgpt/codex/responses',
    'http://127.0.0.1:8077/chatgpt/codex/usage',
  ])
})
