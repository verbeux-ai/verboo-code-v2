/**
 * The Claude route takes the user's own API key only: it verifies the key with
 * a free read, keeps it in the credential store, and offers no model without it.
 */
import { Context } from '@deepseek-ai/cordis'
import { AttachmentId, ImageVariantId } from '@deepseek-ai/dsh-attachment'
import type { AttachmentStore, RequestImageAttachment } from '@deepseek-ai/dsh-attachment'
import type { FileSystem } from '@deepseek-ai/dsh-fs'
import { BlockAssembler, createAssistantMessage, createUserMessage, LlmRuntime } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, Message, UserMessage } from '@deepseek-ai/dsh-llm'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AnthropicApiKeyRoute, { ApiKeyStore, Config, CONNECT_MESSAGE } from '../src/index.ts'
import type { SecretEntry } from '../src/index.ts'
import { resolveConfig } from '../src/config.ts'

const KEY = 'sk-ant-api03-fixture'

/** Models the fixture workspace lists, newest first. */
const LISTED = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-opus-5-5']

const contexts: Context[] = []
beforeEach(() => {
  // The repository's test setup disables the system keyring; fixtures supply their own entry.
  vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-api03-ambient')
})
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

/** An in-memory credential-store entry whose operations a test can make fail. */
function entry(initial: string | null = null): SecretEntry & { value: string | null } {
  return {
    value: initial,
    async getPassword() { return this.value },
    async setPassword(value) { this.value = value },
    async deletePassword() {
      const had = this.value !== null
      this.value = null
      return had
    },
  }
}

/** The stored form of one connected key. */
const stored = (apiKey: string): string => JSON.stringify({ version: 1, apiKey })

/** Mount the runtime and the route over one credential-store entry. */
async function harness(secret: SecretEntry, config: Config = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  const fiber = await ctx.plugin({
    inject: ['llm'],
    apply: (child: Context) => { new AnthropicApiKeyRoute(child, config, new ApiKeyStore('/home/fixture', secret)) },
  })
  const route = ctx.get('llmAnthropicApiKey')
  if (route === undefined) throw new Error('the route did not register its service')
  return { ctx, fiber, route, warn: vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {}) }
}

interface SentRequest { url: string; headers: Headers; body: string }

/** Answer every request with one reply and record what was sent. */
function anthropic(reply?: () => Response | Promise<Response>): SentRequest[] {
  const requests: SentRequest[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    requests.push({ url: input instanceof Request ? input.url : input.toString(), headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? init.body : '' })
    if (reply === undefined) throw new Error('Unexpected request')
    return reply()
  })
  return requests
}

const no = { supported: false }
const yes = { supported: true }
/** One listed model with the request surface of the current Claude generation. */
const model = (id: string, fields: Record<string, unknown> = {}) => ({
  type: 'model', id, display_name: `Listed ${id}`, lifecycle: 'active', line: id.split('-')[1], max_input_tokens: 1_000_000, max_tokens: 128_000,
  capabilities: {
    image_input: yes,
    effort: { ...yes, low: yes, medium: yes, high: yes, xhigh: yes, max: yes },
    thinking: { ...yes, types: { adaptive: yes, disabled: id.includes('haiku') ? yes : no } },
  }, ...fields,
})
const listing = (...ids: string[]) => () => Response.json({ data: ids.map(id => model(id)), has_more: false })
/** Models the route offers now. */
const offered = async (ctx: Context) => (await ctx.llm.listModels('anthropic')).map(entry => entry.id)
const refusal = (status: number) => () => Response.json({ type: 'error', error: { type: 'fixture', message: 'refused' } }, { status })

/** One assistant reply with signed thinking and text, as the Messages API streams it. */
function streamed(): Response {
  const events = [
    { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [],
      stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'signed' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hello' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 4 } },
    { type: 'message_stop' },
  ]
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
    { headers: { 'content-type': 'text/event-stream' } })
}

/** One message the user typed. */
function typed(content: UserMessage['content']): UserMessage {
  return createUserMessage({ content, source: { kind: 'user' } })
}

/** Drive one streamed request through the runtime. */
async function generate(ctx: Context, options: Partial<GenerateOptions> = {}): Promise<BlockAssembler> {
  const assembler = new BlockAssembler()
  const messages: Message[] = [typed([{ type: 'text', text: 'Hi' }])]
  for await (const chunk of ctx.llm.stream({ provider: 'anthropic', model: 'claude-opus-5-5', messages, ...options })) assembler.push(chunk)
  return assembler
}

const never = new AbortController().signal

describe('connecting', () => {
  it('verifies the key with a free model listing and stores it', async () => {
    const secret = entry()
    const { ctx, route } = await harness(secret)
    const requests = anthropic(listing(...LISTED))
    await expect(route.status()).resolves.toEqual({ connected: false })
    await expect(ctx.llm.listModels('anthropic')).resolves.toEqual([])

    await expect(route.connect(`  ${KEY}\n`, never)).resolves.toEqual({ connected: true })

    expect(requests.map(request => request.url)).toEqual(['https://api.anthropic.com/v1/models?limit=1000'])
    expect(requests[0]?.headers.get('x-api-key')).toBe(KEY)
    expect(requests[0]?.headers.get('anthropic-version')).toBe('2026-10-21')
    expect(secret.value).toBe(stored(KEY))
    await expect(route.status()).resolves.toEqual({ connected: true })
    await expect(offered(ctx)).resolves.toEqual(LISTED)
    expect(requests).toHaveLength(1)
    expect(ctx.llm.listProviders()).toContainEqual({ id: 'anthropic', name: 'Claude' })
  })

  it.each([
    ['', 'malformed'],
    ['sk-ant-api03-\u2026', 'malformed'],
    ['sk-ant-oat01-fixture', 'subscription-token'],
  ])('refuses %j as %s without contacting Anthropic', async (key, reason) => {
    const secret = entry(stored(KEY))
    const { route } = await harness(secret)
    const requests = anthropic()
    await expect(route.connect(key, never)).resolves.toEqual({ connected: false, reason })
    expect(requests).toEqual([])
    expect(secret.value).toBe(stored(KEY))
  })

  it.each([
    ['rejected', refusal(401)],
    ['rejected', refusal(403)],
    ['unverified', refusal(529)],
    ['unverified', () => { throw new TypeError('fetch failed') }],
    ['unverified', () => new Response('<html>')],
    ['unverified', () => new Response(new ReadableStream({ start: (body) => { body.error(new TypeError('terminated')) } }))],
    ['no-models', listing()],
    ['no-models', () => Response.json({ data: [model('claude-opus-4-5-20251101', { lifecycle: 'deprecated' })] })],
  ])('reports %s and keeps the previous key', async (reason, reply) => {
    const secret = entry(stored(KEY))
    const { route } = await harness(secret)
    anthropic(reply)
    await expect(route.connect('sk-ant-api03-other', never)).resolves.toEqual({ connected: false, reason })
    expect(secret.value).toBe(stored(KEY))
  })

  it('gives up when Anthropic does not answer within the deadline', async () => {
    const { route } = await harness(entry(), { modelListTimeoutMs: 5 })
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => { reject(init.signal!.reason as Error) })
    }))
    await expect(route.connect(KEY, never)).resolves.toEqual({ connected: false, reason: 'unverified' })
  })

  it('stores nothing when the attempt is cancelled', async () => {
    const secret = entry()
    const { route } = await harness(secret)
    const cancelled = new AbortController()
    anthropic(() => { cancelled.abort(new Error('closed')); return refusal(500)() })
    await expect(route.connect(KEY, cancelled.signal)).rejects.toThrow('closed')
    expect(secret.value).toBeNull()
  })

  it('reports a credential store that cannot keep the key', async () => {
    const { route } = await harness({ ...entry(), setPassword: async () => { throw new Error('locked') } })
    anthropic(listing(...LISTED))
    await expect(route.connect(KEY, never)).resolves.toEqual({ connected: false, reason: 'store-unavailable' })
  })

  it('needs a credential store', async () => {
    vi.stubEnv('DSH_DISABLE_OS_KEYRING', '1')
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(AnthropicApiKeyRoute)
    const route = ctx.get('llmAnthropicApiKey')
    const requests = anthropic()
    await expect(route?.connect(KEY, never)).resolves.toEqual({ connected: false, reason: 'store-unavailable' })
    await expect(route?.status()).resolves.toEqual({ connected: false })
    await expect(route?.disconnect()).resolves.toBeUndefined()
    expect(requests).toEqual([])
  })
})

describe('offering models', () => {
  it('reads the list of a stored key after a restart and announces it', async () => {
    const { ctx } = await harness(entry(stored(KEY)))
    const updated = vi.fn()
    ctx.on('llm/adapters-updated', updated)
    const requests = anthropic(listing('claude-opus-9', 'claude-sonnet-5-5'))
    await expect(offered(ctx)).resolves.toEqual(['claude-opus-9', 'claude-sonnet-5-5'])
    expect(requests).toHaveLength(1)
    expect(updated).toHaveBeenCalledOnce()
  })

  it.each([[1, ['claude-opus-9', 'claude-haiku-5-5']], [2, ['claude-opus-9', 'claude-haiku-5-5', 'claude-opus-5-6']]])(
    'offers the newest %i of each model line', async (generationsPerLine, expected) => {
      const { ctx } = await harness(entry(stored(KEY)), { generationsPerLine })
      anthropic(listing('claude-opus-9', 'claude-haiku-5-5', 'claude-opus-5-6', 'claude-opus-5-5'))
      await expect(offered(ctx)).resolves.toEqual(expected)
    })

  it('offers the installed models while Anthropic cannot be reached', async () => {
    const { ctx, warn } = await harness(entry(stored(KEY)))
    anthropic(() => { throw 'offline' })
    await expect(offered(ctx)).resolves.toContain('claude-haiku-5-5')
    anthropic(refusal(529))
    await expect(offered(ctx)).resolves.toContain('claude-haiku-5-5')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('the Claude model list could not be read'))
    expect(JSON.stringify(warn.mock.calls)).not.toContain(KEY)
  })
})

describe('using the connection', () => {
  it('ignores an API key from the environment', async () => {
    const { ctx, route } = await harness(entry())
    const requests = anthropic()
    await expect(route.status()).resolves.toEqual({ connected: false })
    await expect(ctx.llm.listModels('anthropic')).resolves.toEqual([])
    expect((await generate(ctx)).finish).toEqual({ kind: 'error', failure: { code: 'MISSING_CREDENTIAL', message: CONNECT_MESSAGE } })
    expect(requests).toEqual([])
  })

  it('never sends a stored subscription token', async () => {
    const { ctx, route } = await harness(entry(stored('sk-ant-oat01-fixture')))
    const requests = anthropic()
    await expect(route.status()).resolves.toEqual({ connected: false })
    expect((await generate(ctx)).finish).toMatchObject({ failure: { code: 'MISSING_CREDENTIAL' } })
    expect(requests).toEqual([])
  })

  it.each(['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-fable-5-2'])('asks %s to drop thinking whose history changed', async (id) => {
    const { ctx } = await harness(entry(stored(KEY)))
    anthropic(listing(...LISTED))
    await offered(ctx)
    const requests = anthropic(streamed)
    const reply = await generate(ctx, { model: id })
    expect(reply.finish).toMatchObject({ kind: 'stop' })
    expect(requests[0]?.url).toContain('https://api.anthropic.com/v1/messages')
    expect(requests[0]?.headers.get('x-api-key')).toBe(KEY)
    expect(requests[0]?.headers.get('authorization')).toBeNull()
    expect(requests[0]?.headers.get('anthropic-beta')).not.toContain('claude-code')
    expect(JSON.parse(requests[0]?.body ?? '')).toMatchObject({
      model: id, thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
    })
  })

  it.each([...LISTED, 'claude-opus-9', 'claude-verse-1'])('sends %s only fields it accepts, at every effort it offers', async (id) => {
    const { ctx } = await harness(entry(stored(KEY)))
    anthropic(listing(id, ...LISTED))
    await offered(ctx)
    const requests = anthropic(streamed)
    const efforts = (await ctx.llm.resolveModelInfo('anthropic', id)).reasoning?.efforts.map(effort => effort.id) ?? []
    await generate(ctx, { model: id })
    for (const reasoningEffort of efforts) await generate(ctx, { model: id, reasoningEffort })
    const sent = requests.map((request) => {
      const { thinking, output_config: ceiling, messages, ...fields } = JSON.parse(request.body) as {
        thinking: { type: string }
        output_config?: unknown
        messages: { output_config?: { effort: string } }[]
      }
      for (const refused of ['temperature', 'top_p', 'top_k', 'tool_choice']) expect(fields).not.toHaveProperty(refused)
      expect(thinking).not.toHaveProperty('budget_tokens')
      return { thinking: thinking.type, fixed: ceiling, effort: messages.at(-1)?.output_config?.effort }
    })
    // The chosen effort travels in the history, so changing it keeps the cached prefix; the top-level value never moves.
    expect(sent).toEqual(['medium', ...efforts].map(effort => effort === 'off'
      ? { thinking: 'disabled', fixed: undefined, effort: undefined }
      : { thinking: 'adaptive', fixed: { effort: 'high' }, effort: effort === 'minimal' ? 'low' : effort }))
    // Haiku is the only listed model that accepts a request without thinking.
    expect(efforts.map(String).includes('off')).toBe(id === 'claude-haiku-5-5')
  })

  it('starts from medium effort and offers no way to disable required thinking', async () => {
    const { ctx } = await harness(entry(stored(KEY)))
    anthropic(listing(...LISTED))
    await expect(ctx.llm.resolveModelInfo('anthropic', 'claude-opus-5-6')).resolves.toMatchObject({
      name: 'Listed claude-opus-5-6', context: { contextWindow: 1_000_000 }, inputModalities: ['text', 'image'],
      reasoning: { defaultEffort: 'medium', efforts: ['low', 'medium', 'high', 'xhigh', 'max'].map(id => ({ id })) },
    })
  })

  it('reports a key Anthropic no longer accepts', async () => {
    const { ctx } = await harness(entry(stored(KEY)))
    anthropic(refusal(401))
    expect((await generate(ctx)).finish).toMatchObject({ kind: 'error', failure: { code: 'AUTH' } })
  })

  it('warns when a stored reply cannot be replayed natively', async () => {
    const { ctx, warn } = await harness(entry(stored(KEY)))
    anthropic(streamed)
    await generate(ctx, { messages: [
      typed([{ type: 'text', text: 'Hi' }]),
      createAssistantMessage({ content: [{ type: 'text', text: 'Hello' }], source: {
        provider: 'anthropic', model: 'claude-opus-5-5', replayState: { response: { kind: 'other' }, blocks: [] },
      } }),
      typed([{ type: 'text', text: 'Again' }]),
    ] })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('sending a stored "claude-opus-5-5" message as provider-neutral content'))
  })

  it('tells the model where an attached image can be read', async () => {
    const { ctx } = await harness(entry(stored(KEY)))
    const image = { attachmentId: AttachmentId('a'.repeat(64)), mediaType: 'image/png', width: 1, height: 1, bytes: 3 } as const
    ctx.provide('attachments', {
      imageHostPath: () => '/host/image.png',
      readImageRequest: async (): Promise<RequestImageAttachment> => ({
        variantId: ImageVariantId('b'.repeat(64)), attachment: image, data: new Uint8Array([1, 2, 3]),
        mediaType: 'image/png', bytes: 3, width: 1, height: 1, depth: 'uchar', space: 'srgb', hasAlpha: false,
      }),
    } as Partial<AttachmentStore> as AttachmentStore)
    const requests = anthropic(streamed)
    const messages = [typed([{ type: 'image', attachment: image }])]
    await generate(ctx, { messages })
    ctx.provide('fs', { processPathFromHostPath: path => `/world${path}` } as Partial<FileSystem> as FileSystem)
    await generate(ctx, { messages })
    expect(requests[0]?.body).toContain('"media_type":"image/png"')
    expect(requests[0]?.body).not.toContain('image.png')
    expect(requests[1]?.body).toContain('/world/host/image.png')
  })

  it('stays disconnected while the credential store cannot be read', async () => {
    const { ctx, route, warn } = await harness({ ...entry(), getPassword: async () => { throw new Error('entry secret-name') } })
    await expect(route.status()).resolves.toEqual({ connected: false })
    await expect(ctx.llm.listModels('anthropic')).resolves.toEqual([])
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-name')
  })

  it.each(['not json', '{"version":2}'])('treats the unusable entry %j as no key', async (value) => {
    const { route } = await harness(entry(value))
    await expect(route.status()).resolves.toEqual({ connected: false })
  })

  it('disconnects by removing the key', async () => {
    const secret = entry(stored(KEY))
    const { ctx, route } = await harness(secret)
    await route.disconnect()
    expect(secret.value).toBeNull()
    await expect(ctx.llm.listModels('anthropic')).resolves.toEqual([])
  })

  it('withdraws the route with its plugin', async () => {
    const { ctx, fiber } = await harness(entry(stored(KEY)))
    await fiber.dispose()
    expect(ctx.llm.listProviders()).toEqual([])
  })
})

describe('configuration', () => {
  it.each([
    'not a url', 'http://api.anthropic.com', 'http://127.0.0.1:1', 'https://user@api.anthropic.com', 'https://:p@api.anthropic.com',
    'https://api.anthropic.com/?a=1', 'https://api.anthropic.com/#a',
  ])('refuses %s, which could expose the key', (baseURL) => {
    expect(() => resolveConfig({ baseURL })).toThrow('baseURL must be an HTTPS URL')
  })

  it('accepts a loopback fixture only when allowed', () => {
    expect(resolveConfig({ baseURL: 'http://127.0.0.1:1/', allowLoopbackHttp: true }).baseURL).toBe('http://127.0.0.1:1')
    expect(() => resolveConfig({ baseURL: 'http://example.com', allowLoopbackHttp: true })).toThrow('baseURL')
    expect(resolveConfig()).toEqual({
      baseURL: 'https://api.anthropic.com', modelListTimeoutMs: 10_000, modelListRefreshIntervalMs: 3_600_000, generationsPerLine: 2,
    })
  })
})

it('serves the endpoints the Client addresses', async () => {
  const { route } = await harness(entry())
  expect(remoteMethods(route).map(marker => marker.exportName ?? marker.method).toSorted()).toEqual(['connect', 'disconnect', 'status'])
})
