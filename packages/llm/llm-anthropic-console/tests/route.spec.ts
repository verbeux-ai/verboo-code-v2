/**
 * The Claude route uses the user's Claude Console sign-in only: `ant` keeps it,
 * the route sends its token as a bearer token, and offers no model without it.
 */
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { AttachmentId, ImageVariantId } from '@deepseek-ai/dsh-attachment'
import type { AttachmentStore, RequestImageAttachment } from '@deepseek-ai/dsh-attachment'
import type { FileSystem } from '@deepseek-ai/dsh-fs'
import { createLaunchEnvironmentSnapshot, DSH_LAUNCH_ENVIRONMENT_KEY } from '@deepseek-ai/dsh-launch-environment'
import { BlockAssembler, createAssistantMessage, createUserMessage, LlmRuntime } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, Message, UserMessage } from '@deepseek-ai/dsh-llm'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AnthropicConsoleRoute, { Config, CONNECT_MESSAGE, EXPIRED_MESSAGE } from '../src/index.ts'
import { resolveConfig } from '../src/config.ts'
import type { ClaudeSignInStep } from '../src/types.ts'
import { APPROVAL_URL, FakeAnt } from './fake-ant.ts'

/** A Console token has the prefix that pi-ai takes for a Claude plan token. */
const TOKEN = 'sk-ant-oat01-fixture'

/** Models the fixture workspace lists, newest first. */
const LISTED = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-opus-5-5']

const never = new AbortController().signal
const contexts: Context[] = []
beforeEach(() => {
  vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-api03-ambient')
  vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'sk-ant-oat01-ambient')
  vi.stubEnv('ANTHROPIC_OAUTH_TOKEN', 'sk-ant-oat01-ambient')
})
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

/** Mount the runtime and the route over one fixture computer. */
async function harness(ant: FakeAnt, config: Config = {}, home?: string) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  ctx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, createLaunchEnvironmentSnapshot([{ source: 'process', values: home === undefined ? {} : { DSH_HOME: home } }]))
  ctx.provide('subprocess', ant as Pick<SubprocessRuntime, 'resolveExecutable' | 'spawn'> as SubprocessRuntime)
  const fiber = await ctx.plugin(AnthropicConsoleRoute, config)
  const route = ctx.get('llmAnthropicConsole')
  if (route === undefined) throw new Error('the route did not register its service')
  return { ctx, fiber, route, warn: vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {}) }
}

/** Follow one sign-in to its end, answering its approval page with the given token. */
async function signIn(route: AnthropicConsoleRoute, ant: FakeAnt, token?: string, signal = never): Promise<ClaudeSignInStep[]> {
  const steps: ClaudeSignInStep[] = []
  for await (const step of route.signIn(signal)) {
    steps.push(step)
    if (step.phase === 'approve') ant.answer(token)
  }
  return steps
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

describe('signing in', () => {
  it('offers the page to approve, then the models of the workspace', async () => {
    const ant = new FakeAnt()
    const { ctx, route } = await harness(ant, {}, '/fixture/home')
    const requests = anthropic(listing(...LISTED))
    await expect(route.status()).resolves.toEqual({ connected: false, installed: true })
    await expect(ctx.llm.listModels('anthropic')).resolves.toEqual([])

    await expect(signIn(route, ant, TOKEN)).resolves.toEqual([{ phase: 'approve', url: APPROVAL_URL }, { phase: 'connected' }])

    expect(requests.map(request => request.url)).toEqual(['https://api.anthropic.com/v1/models?limit=1000'])
    expect(requests[0]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`)
    expect(requests[0]?.headers.get('x-api-key')).toBeNull()
    expect(requests[0]?.headers.get('anthropic-version')).toBe('2026-10-21')
    await expect(route.status()).resolves.toEqual({ connected: true, installed: true })
    expect(ant.spawned.at(-1)?.env?.ANTHROPIC_CONFIG_DIR).toBe(join('/fixture/home', 'anthropic-console'))
    await expect(offered(ctx)).resolves.toEqual(LISTED)
    expect(requests).toHaveLength(1)
    expect(ctx.llm.listProviders()).toContainEqual({ id: 'anthropic', name: 'Claude' })
  })

  it.each([
    ['rejected', refusal(401)],
    ['rejected', refusal(403)],
    ['no-models', listing()],
    ['no-models', () => Response.json({ data: [model('claude-opus-4-5-20251101', { lifecycle: 'deprecated' })] })],
  ])('reports %s and removes the sign-in again', async (reason, reply) => {
    const ant = new FakeAnt()
    const { route } = await harness(ant)
    anthropic(reply)
    expect((await signIn(route, ant, TOKEN)).at(-1)).toEqual({ phase: 'failed', reason })
    await expect(route.status()).resolves.toEqual({ connected: false, installed: true })
  })

  it.each([
    ['is overloaded', refusal(529)],
    ['cannot be reached', () => { throw new TypeError('fetch failed') }],
  ])('keeps the sign-in when Anthropic %s', async (_name, reply) => {
    const ant = new FakeAnt()
    const { ctx, route } = await harness(ant)
    anthropic(reply)
    expect((await signIn(route, ant, TOKEN)).at(-1)).toEqual({ phase: 'connected' })
    anthropic(listing('claude-opus-9', 'claude-opus-5-5'))
    await expect(offered(ctx)).resolves.toEqual(['claude-opus-9', 'claude-opus-5-5'])
  })

  it('reports a sign-in the user refused', async () => {
    const ant = new FakeAnt()
    const { route } = await harness(ant)
    const requests = anthropic()
    await expect(signIn(route, ant)).resolves.toEqual([{ phase: 'approve', url: APPROVAL_URL }, { phase: 'failed', reason: 'not-completed' }])
    expect(requests).toEqual([])
  })

  it('reports a program that ends without a page', async () => {
    const ant = new FakeAnt()
    ant.replies.set('auth login', async () => ({ code: 1 }))
    const { route } = await harness(ant)
    await expect(signIn(route, ant)).resolves.toEqual([{ phase: 'failed', reason: 'not-completed' }])
  })

  it('stops a program that waits without giving a page', async () => {
    const ant = new FakeAnt()
    ant.loginOutput = ['Something else to read\n']
    const { route } = await harness(ant, { commandTimeoutMs: 20 })
    await expect(signIn(route, ant)).resolves.toEqual([{ phase: 'failed', reason: 'not-completed' }])
    expect(ant.spawned.at(-1)?.signal?.aborted).toBe(true)
  })

  it('stops the program when the caller leaves at the approval page', async () => {
    const ant = new FakeAnt()
    const { route } = await harness(ant)
    for await (const step of route.signIn(never)) {
      expect(step.phase).toBe('approve')
      break
    }
    expect(ant.spawned.at(-1)?.signal?.aborted).toBe(true)
  })

  it('stops the program with the plugin', async () => {
    const ant = new FakeAnt()
    const { fiber, route } = await harness(ant)
    const steps = route.signIn(never)[Symbol.asyncIterator]()
    await steps.next()
    const outcome = steps.next()
    await fiber.dispose()
    await expect(outcome).resolves.toEqual({ done: false, value: { phase: 'failed', reason: 'not-completed' } })
  })

  it('serves another organization its own models', async () => {
    const ant = new FakeAnt()
    const { ctx, route } = await harness(ant)
    anthropic(listing('claude-opus-9', 'claude-opus-5-5'))
    await signIn(route, ant, TOKEN)
    await expect(offered(ctx)).resolves.toContain('claude-opus-9')
    await route.signOut()
    anthropic(refusal(529))
    await signIn(route, ant, 'sk-ant-oat01-other')
    await expect(offered(ctx)).resolves.not.toContain('claude-opus-9')
  })
})

describe('without the ant program', () => {
  it.each([
    ['darwin', { connected: false, installed: false, installCommand: 'curl -fsSL https://platform.claude.com/install/ant.sh | sh' }],
    ['win32', { connected: false, installed: false }],
  ] as const)('says how to install it on %s', async (platform, status) => {
    const ant = new FakeAnt()
    ant.onPath = undefined
    const { route } = await harness(ant)
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
    await expect(route.status()).resolves.toEqual(status)
    await expect(signIn(route, ant)).resolves.toEqual([{ phase: 'failed', reason: 'not-installed' }])
  })

  it.each([[new Error('not executable'), 'not executable'], ['refused', 'unknown failure']])('stays disconnected and says why %s stopped it', async (thrown, reason) => {
    const ant = new FakeAnt(TOKEN)
    ant.replies.set('auth print-credentials', () => { throw thrown })
    const { ctx, route, warn } = await harness(ant)
    await expect(route.status()).resolves.toEqual({ connected: false, installed: true })
    await expect(ctx.llm.listModels('anthropic')).resolves.toEqual([])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(reason))
  })
})

describe('offering models', () => {
  it('reads the list of a stored sign-in after a restart and announces it', async () => {
    const { ctx } = await harness(new FakeAnt(TOKEN))
    const updated = vi.fn()
    ctx.on('llm/adapters-updated', updated)
    const requests = anthropic(listing('claude-opus-9', 'claude-sonnet-5-5'))
    await expect(offered(ctx)).resolves.toEqual(['claude-opus-9', 'claude-sonnet-5-5'])
    expect(requests).toHaveLength(1)
    expect(updated).toHaveBeenCalledOnce()
  })

  it.each([[1, ['claude-opus-9', 'claude-haiku-5-5']], [2, ['claude-opus-9', 'claude-haiku-5-5', 'claude-opus-5-6']]])(
    'offers the newest %i of each model line', async (generationsPerLine, expected) => {
      const { ctx } = await harness(new FakeAnt(TOKEN), { generationsPerLine })
      anthropic(listing('claude-opus-9', 'claude-haiku-5-5', 'claude-opus-5-6', 'claude-opus-5-5'))
      await expect(offered(ctx)).resolves.toEqual(expected)
    })

  it('offers the installed models while Anthropic cannot be reached', async () => {
    const { ctx, warn } = await harness(new FakeAnt(TOKEN))
    anthropic(() => { throw 'offline' })
    await expect(offered(ctx)).resolves.toContain('claude-haiku-5-5')
    anthropic(refusal(529))
    await expect(offered(ctx)).resolves.toContain('claude-haiku-5-5')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('the Claude model list could not be read'))
    expect(JSON.stringify(warn.mock.calls)).not.toContain(TOKEN)
  })
})

describe('using the connection', () => {
  it('ignores credentials from the environment', async () => {
    const { ctx, route } = await harness(new FakeAnt())
    const requests = anthropic()
    await expect(route.status()).resolves.toEqual({ connected: false, installed: true })
    await expect(ctx.llm.listModels('anthropic')).resolves.toEqual([])
    expect((await generate(ctx)).finish).toEqual({ kind: 'error', failure: { code: 'MISSING_CREDENTIAL', message: CONNECT_MESSAGE } })
    expect(requests).toEqual([])
  })

  it.each(['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-fable-5-2'])('asks %s to drop thinking whose history changed', async (id) => {
    const { ctx } = await harness(new FakeAnt(TOKEN))
    anthropic(listing(...LISTED))
    await offered(ctx)
    const requests = anthropic(streamed)
    const reply = await generate(ctx, { model: id })
    expect(reply.finish).toMatchObject({ kind: 'stop' })
    expect(requests[0]?.url).toContain('https://api.anthropic.com/v1/messages')
    expect(requests[0]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`)
    expect(requests[0]?.headers.get('x-api-key')).toBeNull()
    expect(JSON.parse(requests[0]?.body ?? '')).toMatchObject({
      model: id, thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
    })
  })

  it.each([...LISTED, 'claude-opus-9', 'claude-verse-1'])('sends %s only fields it accepts, at every effort it offers', async (id) => {
    const { ctx } = await harness(new FakeAnt(TOKEN))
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
    const { ctx } = await harness(new FakeAnt(TOKEN))
    anthropic(listing(...LISTED))
    await expect(ctx.llm.resolveModelInfo('anthropic', 'claude-opus-5-6')).resolves.toMatchObject({
      name: 'Listed claude-opus-5-6', context: { contextWindow: 1_000_000 }, inputModalities: ['text', 'image'],
      reasoning: { defaultEffort: 'medium', efforts: ['low', 'medium', 'high', 'xhigh', 'max'].map(id => ({ id })) },
    })
  })

  it('identifies itself as this application, not as Claude Code', async () => {
    const { ctx } = await harness(new FakeAnt(TOKEN))
    const requests = anthropic(streamed)
    const tool = { name: 'read', description: 'Read a file', parameters: { type: 'object', properties: {} } }
    await generate(ctx, { tools: [tool] })
    const [request] = requests
    expect(request?.headers.get('anthropic-beta') ?? '').not.toMatch(/claude-code|oauth/)
    expect(request?.headers.get('user-agent') ?? '').not.toContain('claude-cli')
    expect(request?.headers.get('x-app')).toBeNull()
    expect((JSON.parse(request?.body ?? '') as { tools: { name: string }[] }).tools.map(entry => entry.name)).toContain('read')
    expect(request?.body).not.toContain('Claude Code')
  })

  it('names where to sign in again when Anthropic refuses the token', async () => {
    const { ctx } = await harness(new FakeAnt(TOKEN))
    anthropic(refusal(401))
    expect((await generate(ctx)).finish).toEqual({ kind: 'error', failure: { code: 'MISSING_CREDENTIAL', message: EXPIRED_MESSAGE } })
    anthropic(refusal(529))
    expect((await generate(ctx)).finish).toMatchObject({ kind: 'error', failure: { code: 'SERVER' } })
  })

  it('warns when a stored reply cannot be replayed natively', async () => {
    const { ctx, warn } = await harness(new FakeAnt(TOKEN))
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
    const { ctx } = await harness(new FakeAnt(TOKEN))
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

  it('signs out by removing the sign-in', async () => {
    const ant = new FakeAnt(TOKEN)
    const { ctx, route } = await harness(ant)
    await route.signOut()
    expect(ant.token).toBeUndefined()
    await expect(ctx.llm.listModels('anthropic')).resolves.toEqual([])
  })

  it('withdraws the route with its plugin', async () => {
    const { ctx, fiber } = await harness(new FakeAnt(TOKEN))
    await fiber.dispose()
    expect(ctx.llm.listProviders()).toEqual([])
  })
})

describe('configuration', () => {
  it.each([
    'not a url', 'http://api.anthropic.com', 'http://127.0.0.1:1', 'https://user@api.anthropic.com', 'https://:p@api.anthropic.com',
    'https://api.anthropic.com/?a=1', 'https://api.anthropic.com/#a',
  ])('refuses %s, which could expose the token', (baseURL) => {
    expect(() => resolveConfig({ baseURL })).toThrow('baseURL must be an HTTPS URL')
  })

  it('accepts a loopback fixture only when allowed', () => {
    expect(resolveConfig({ baseURL: 'http://127.0.0.1:1/', allowLoopbackHttp: true }).baseURL).toBe('http://127.0.0.1:1')
    expect(() => resolveConfig({ baseURL: 'http://example.com', allowLoopbackHttp: true })).toThrow('baseURL')
    expect(resolveConfig()).toEqual({
      baseURL: 'https://api.anthropic.com', executable: 'ant', commandTimeoutMs: 30_000, signInTimeoutMs: 300_000,
      modelListTimeoutMs: 10_000, modelListRefreshIntervalMs: 3_600_000, generationsPerLine: 2,
    })
  })
})

it('serves the endpoints the Client addresses', async () => {
  const { route } = await harness(new FakeAnt())
  expect(remoteMethods(route).map(marker => marker.exportName ?? marker.method).toSorted()).toEqual(['signIn', 'signOut', 'status'])
})
