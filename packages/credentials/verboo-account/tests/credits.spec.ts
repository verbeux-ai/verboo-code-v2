/** Loader composition of the shipped account entry against an account server that charges credits. */
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Authorization from '@deepseek-ai/dsh-authorization'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import type { AccountSessionId } from '@deepseek-ai/dsh-deepseek-account/types'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import LlmRuntime, { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, ImageBlock, StreamChunk } from '@deepseek-ai/dsh-llm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as AccountProduct from '../src/index.ts'
import { AccountRequestError } from '../src/http.ts'
import { inferenceConnection } from '../src/inference-connection.ts'
import { GrantVault } from '../src/vault.ts'

const keyring = vi.hoisted(() => new Map<string, number[]>())
vi.mock('@napi-rs/keyring', () => ({
  AsyncEntry: class {
    constructor(_service: string, private readonly account: string) {}
    async getSecret(): Promise<number[] | null> { return keyring.get(this.account) ?? null }
    async setSecret(key: Uint8Array): Promise<void> { keyring.set(this.account, [...key]) }
  },
}))

vi.mock(import('../src/inference-connection.ts'), async (original) => {
  const actual = await original()
  return { ...actual, inferenceConnection: vi.fn(actual.inferenceConnection) }
})

const provider = AccountProduct.CREDITS_PROVIDER
const model = 'fixture-flash'
const ACCOUNT = credentialKey('verboo-account', 'default')
const CREDITS = credentialKey('verboo-account', 'credits')
const metadata = { version: 'fixture', locale: 'pt', timezoneOffsetSeconds: 0 }
const listed = {
  id: model, name: 'Fixture Flash', contextWindow: 65_536,
  inputUsdPerMillion: '0.14', cachedInputUsdPerMillion: '0.0028', outputUsdPerMillion: '0.28',
}
const reply = [
  { choices: [{ index: 0, delta: { role: 'assistant', content: 'paid reply' }, finish_reason: null }] },
  { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 } },
]
const call = { type: 'function', id: 'duplicate', function: { name: 'count', arguments: '{}' } }
const malformedReply = [
  { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, ...call }, { index: 1, ...call }] }, finish_reason: null }] },
  { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 } },
]

const cleanups: (() => Promise<unknown>)[] = []
beforeEach(() => { keyring.clear() })
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  while (cleanups.length > 0) await cleanups.pop()!()
})

interface ServerState {
  balance: string
  walletStatus: number
  models: object[]
  modelsStatus: number
  /** Account token the server accepts. */
  token: string
  createStatus: number
  createBody: object | undefined
  deleteStatus: number
  createGate: Promise<void> | undefined
  walletGate: Promise<void> | undefined
  refreshStatus: number
  /** Answer the next message with two calls that share one identity. */
  malformed: boolean
  /** Keys the gateway accepts, by server identity. */
  keys: Map<string, string>
  /** Forced gateway statuses, consumed before the key is checked. */
  chat: { status: number; veto?: boolean }[]
}

async function fixture(options: { catalogMaxAgeMs?: number; compressRequests?: boolean } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'verboo-credits-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  const state: ServerState = {
    balance: '12.500000000', walletStatus: 200, models: [listed], modelsStatus: 200, token: 'account-token-1',
    createStatus: 201, createBody: undefined, deleteStatus: 204, createGate: undefined, walletGate: undefined,
    refreshStatus: 200, malformed: false, keys: new Map(), chat: [],
  }
  const requests: { method: string; path: string; bearer: string; body: string; encoding: string | undefined }[] = []
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array))
    const path = req.url!
    const bearer = (req.headers.authorization ?? '').replace('Bearer ', '')
    const body = Buffer.concat(chunks).toString('utf8')
    if (path !== '/api/journey/events') requests.push({ method: req.method!, path, bearer, body, encoding: req.headers['content-encoding'] })
    const json = (status: number, value: object) => { res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value)) }
    if (path === '/oauth/revoke') { res.writeHead(200).end(); return }
    if (path === '/oauth/token') {
      if (state.refreshStatus !== 200) { json(state.refreshStatus, { error: 'invalid_grant' }); return }
      state.token = 'account-token-2'
      json(200, { access_token: state.token, refresh_token: 'refresh-2', token_type: 'Bearer', expires_in: 3600 })
      return
    }
    if (path === '/router/v1/chat/completions') {
      const forced = state.chat.shift()
      const status = forced?.status ?? ([...state.keys.values()].includes(bearer) ? 200 : 401)
      if (status !== 200) {
        if (forced?.veto) res.setHeader('x-should-retry', 'false')
        json(status, { error: { message: 'fixture refusal' } })
        return
      }
      res.setHeader('content-type', 'text/event-stream')
      for (const chunk of state.malformed ? malformedReply : reply)
        res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model, ...chunk })}\n\n`)
      res.end('data: [DONE]\n\n')
      return
    }
    if (path === '/router/v1/models') { json(200, { data: [] }); return }
    if (bearer !== state.token) { json(401, { error: 'expired' }); return }
    if (path === '/api/me/token-wallet') { await state.walletGate; json(state.walletStatus, { data: { balanceUsd: state.balance } }); return }
    if (path === '/api/me/token-wallet/token-models') { json(state.modelsStatus, { data: state.models }); return }
    if (path === '/api/me/api-keys') {
      await state.createGate
      if (state.createStatus !== 201) { json(state.createStatus, { error: 'refused' }); return }
      const id = randomUUID()
      const key = `vbk_payg_${id}`
      state.keys.set(id, key)
      json(201, state.createBody ?? { data: { id, key } })
      return
    }
    if (path.startsWith('/api/me/api-keys/')) {
      if (state.deleteStatus === 0) { res.destroy(); return }
      if (state.deleteStatus === 204) state.keys.delete(path.split('/').at(-1)!)
      res.writeHead(state.deleteStatus).end()
      return
    }
    json(404, {})
  }
  const server = createServer((req, res) => { void handle(req, res).catch((error: unknown) => { res.destroy(error as Error) }) })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  cleanups.push(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Fixture listener unavailable')
  const origin = `http://127.0.0.1:${address.port}`
  const credentialsPath = join(home, 'credentials.yaml')
  const configPath = join(home, 'cordis.yml')
  await writeFile(configPath, [
    '- name: cordis:credentials', '  config:', `    path: ${JSON.stringify(credentialsPath)}`, '    watch: false',
    '- name: cordis:authorization', '- name: cordis:llm',
    '- name: cordis:web', '  config:', '    host: 127.0.0.1', '    port: 0',
    '- name: cordis:account', '  config:', `    apiOrigin: ${origin}`, `    routerBaseURL: ${origin}/router/v1`,
    '    allowLoopbackHttp: true', '    requestTimeoutMs: 1000', `    catalogMaxAgeMs: ${options.catalogMaxAgeMs ?? 60_000}`,
    ...options.compressRequests === undefined ? [] : [`    compressRequests: ${String(options.compressRequests)}`], '',
  ].join('\n'))
  const registrations = vi.spyOn(LlmRuntime.prototype, 'registerAdapter')
  const boot = async () => {
    const ctx = new Context()
    ctx.effect(() => { vi.stubEnv('DSH_HOME', home); return () => { vi.unstubAllEnvs() } }, 'fixture home')
    ctx.baseUrl = pathToFileURL(configPath).href
    await ctx.plugin(Loader)
    Object.assign(ctx.loader.builtins, {
      include: Include, credentials: LocalCredentialProvider, authorization: Authorization, llm: LlmRuntime,
      web: WebServer, account: AccountProduct,
    })
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await ctx.loader.await()
    return ctx
  }
  const ctx = await boot()
  cleanups.push(() => ctx.fiber.dispose())
  const vault = new GrantVault(origin, home)
  await vault.prepare()
  /** Store an account login the way a finished sign-in does. */
  const signIn = async (accessToken = state.token) => {
    const sessionId = randomUUID()
    await ctx.credentials.modifyRecord(ACCOUNT, async () => ({ kind: 'grant', payload: await vault.seal({
      accessToken, refreshToken: 'refresh-1', expiresAt: Date.now() + 3_600_000, installationId: randomUUID(), sessionId,
    }) }))
    return sessionId as AccountSessionId
  }
  const ask = async (signal?: AbortSignal, messages: GenerateOptions['messages'] = []) => {
    const chunks: StreamChunk[] = []
    for await (const chunk of ctx.llm.stream({ provider, model, messages, ...(signal && { signal }) })) chunks.push(chunk)
    return chunks
  }
  const storedKey = async () => {
    const record = await ctx.credentials.readRecord(CREDITS)
    return record?.kind === 'grant' ? await vault.open(record.payload) as { id: string; key?: string; expiresAt: number } : undefined
  }
  const registered = () => registrations.mock.calls.find(([routes]) => routes.includes(provider))![1]
  const calls = (path: string, method?: string) =>
    requests.filter(request => request.path.startsWith(path) && (method === undefined || request.method === method))
  return { ctx, state, requests, calls, signIn, ask, registered, storedKey, credentialsPath }
}

const replied = expect.arrayContaining([expect.objectContaining({ type: 'text-delta', text: 'paid reply' })]) as StreamChunk[]
const failure = (chunks: StreamChunk[]) => {
  const last = chunks.at(-1)
  return last?.type === 'finish' && last.reason.kind === 'error' ? last.reason.failure : undefined
}

it('lists the paid models with their prices and creates the key only for the first message', async () => {
  const app = await fixture()
  await app.signIn()
  expect(await app.ctx.llm.listModels(provider)).toEqual([{
    provider, id: model, name: 'Fixture Flash', inputModalities: ['text'],
    badge: { tone: 'neutral', text: expect.objectContaining({ en: 'Credits', pt: 'Créditos' }) as object },
    tokenPrices: { inputUsdPerMillion: '0.14', cachedInputUsdPerMillion: '0.0028', outputUsdPerMillion: '0.28' },
  }])
  expect(app.calls('/api/me/api-keys')).toEqual([])

  expect(await app.ask()).toEqual(replied)
  expect(await app.ask()).toEqual(replied)
  const [created, ...others] = app.calls('/api/me/api-keys', 'POST')
  expect(others).toEqual([])
  const { expiresAt, ...request } = JSON.parse(created!.body) as { expiresAt: string }
  expect(request).toEqual({ name: 'Verboo Code app', access: 'prepaid' })
  expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(29 * 24 * 3_600_000)
  const [key] = app.state.keys.values()
  expect(app.calls('/router/v1/chat/completions').map(call => call.bearer)).toEqual([key, key])
  // The secret is only readable through the OS credential store.
  expect(await readFile(app.credentialsPath, 'utf8')).not.toContain('vbk_payg_')
})

it('sends paid messages over connections of its own and closes them with the plugin', async () => {
  vi.mocked(inferenceConnection).mockClear()
  const shared = vi.spyOn(globalThis, 'fetch')
  const app = await fixture()
  await app.signIn()
  expect(await app.ask()).toEqual(replied)
  expect(app.calls('/router/v1/chat/completions')).toHaveLength(1)
  expect(shared.mock.calls.filter(([url]) => typeof url === 'string' && url.endsWith('/chat/completions'))).toEqual([])
  // The plan's route and the credits route each own one.
  const closes = vi.mocked(inferenceConnection).mock.results.map(({ value }) => vi.spyOn(value as ReturnType<typeof inferenceConnection>, 'close'))
  expect(closes).toHaveLength(2)
  await app.ctx.fiber.dispose()
  for (const close of closes) expect(close).toHaveBeenCalledOnce()
})

it.each([
  ['by default', undefined, [undefined, undefined]],
  ['once the deployment enables it, until the gateway refuses it', true, ['zstd', undefined, undefined]],
])('compresses long paid messages only %s', async (_case, compressRequests, encodings) => {
  const app = await fixture(compressRequests === undefined ? {} : { compressRequests })
  await app.signIn()
  if (compressRequests) app.state.chat.push({ status: 415 })
  const long = [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'mensagem longa '.repeat(4_000) }] })]
  expect(await app.ask(undefined, long)).toEqual(replied)
  expect(await app.ask(undefined, long)).toEqual(replied)
  expect(app.calls('/router/v1/chat/completions').map(request => request.encoding)).toEqual(encodings)
})

it('leaves out the oldest half of the screenshots before the request exceeds the limit of the router', async () => {
  const app = await fixture()
  app.state.models = [{ ...listed, vision: true }]
  await app.signIn()
  const bytes = 150_000
  app.ctx.provide('attachments', {
    readImageRequest: async (attachment: ImageBlock['attachment']) => ({ attachment, data: new Uint8Array(bytes), mediaType: 'image/png', bytes }),
    imageHostPath: () => undefined,
  } as never)
  const attachment: ImageBlock['attachment'] = {
    attachmentId: `sha256:${'a'.repeat(64)}` as ImageBlock['attachment']['attachmentId'], mediaType: 'image/png', bytes, width: 1280, height: 800,
  }
  const screenshots = (count: number, offloaded = 0): GenerateOptions['messages'] => Array.from({ length: count }, (_, index) => createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'image', attachment, ...index < offloaded && { offloaded: true } }],
  }))

  expect(failure(await app.ask(undefined, screenshots(27)))).toMatchObject({ code: 'IMAGE_OFFLOAD_REQUIRED', offloadImages: 14 })
  expect(app.calls('/router/v1/chat/completions')).toEqual([])
  expect(await app.ask(undefined, screenshots(27, 14))).toEqual(replied)
  const [request] = app.calls('/router/v1/chat/completions')
  expect(request!.body.match(/"image_url":\{/g)).toHaveLength(13)
})

it('reads optional capabilities and leaves out models without an active endpoint', async () => {
  const app = await fixture()
  app.state.models = [
    { ...listed, vision: true, maxOutputTokens: 32_768, reasoning: { effortLevels: ['none', 'high'] } },
    { ...listed, id: 'not-served', contextWindow: 0 },
    { ...listed, id: 'plain', name: undefined, reasoning: null },
  ]
  await app.signIn()
  const models = await app.ctx.llm.listModels(provider)
  expect(models.map(row => [row.id, row.inputModalities])).toEqual([[model, ['text', 'image']], ['plain', ['text']]])
  const info = await app.ctx.llm.resolveModelInfo(provider, model)
  expect(info.context).toMatchObject({ contextWindow: 65_536 })
  expect(info.reasoning?.efforts.map(effort => effort.id)).toEqual(['off', 'high'])
  expect((await app.ctx.llm.prepareCall({ provider, model })).config).toMatchObject({ provider, model })
})

it.each([
  ['a zero balance', { balance: '0.000000000' }], ['a server without wallets', { walletStatus: 404 }],
])('offers nothing for %s and does not ask for the paid models', async (_case, change) => {
  const app = await fixture()
  Object.assign(app.state, change)
  await app.signIn()
  expect(await app.ctx.llm.listModels(provider)).toEqual([])
  expect(app.calls('/api/me/token-wallet/token-models')).toEqual([])
})

it('keeps the models of a negative balance and explains the refusal', async () => {
  const app = await fixture()
  app.state.balance = '-0.010000000'
  app.state.createStatus = 402
  await app.signIn()
  expect(await app.ctx.llm.listModels(provider)).toHaveLength(1)
  expect(failure(await app.ask())).toMatchObject({ code: 'VERBOO_CREDITS_BALANCE' })
})

it('offers nothing while signed out and requires sign-in for a request', async () => {
  const app = await fixture()
  expect(await app.ctx.llm.listModels(provider)).toEqual([])
  await expect(app.ctx.llm.resolveModelInfo(provider, model)).rejects.toMatchObject({ code: 'ACCOUNT_SIGN_IN_REQUIRED' })
  await expect(app.ctx.llm.prepareCall({ provider, model })).rejects.toMatchObject({ code: 'ACCOUNT_SIGN_IN_REQUIRED' })
})

it.each([
  [{ walletStatus: 503 }, 503], [{ modelsStatus: 500 }, 500], [{ balance: 'not-a-number' }, undefined],
  [{ models: [listed, listed] }, undefined],
])('reports an unreadable listing as a failure: %j', async (change, status) => {
  const app = await fixture()
  Object.assign(app.state, change)
  await app.signIn()
  const error = await app.ctx.llm.listModels(provider).then(() => undefined, (reason: unknown) => reason)
  expect(error).toMatchObject({ code: 'MODEL_LISTING_FAILED' })
  expect((error as { failure?: { status?: number } }).failure?.status).toBe(status)
})

it('reloads the models when the balance starts or stops being available', async () => {
  const app = await fixture()
  app.state.balance = '0'
  const session = await app.signIn()
  const updated = vi.fn()
  app.ctx.on('llm/models-updated', updated)
  expect(await app.ctx.llm.listModels(provider)).toEqual([])
  app.ctx.emit('verboo-account/credits-availability', session, false)
  app.ctx.emit('verboo-account/credits-availability', randomUUID() as AccountSessionId, true)
  expect(updated).not.toHaveBeenCalled()
  app.state.balance = '10'
  app.ctx.emit('verboo-account/credits-availability', session, true)
  expect(updated).toHaveBeenCalledExactlyOnceWith(provider)
  expect(await app.ctx.llm.listModels(provider)).toHaveLength(1)
})

it.each([
  [402, 'VERBOO_CREDITS_BALANCE'], [409, 'VERBOO_CREDITS_KEY_LIMIT'], [428, 'VERBOO_CREDITS_TERMS'], [500, 'VERBOO_CREDITS_UNAVAILABLE'],
])('keeps the message and names the reason when the server answers %i to a new key', async (status, code) => {
  const app = await fixture()
  app.state.createStatus = status
  await app.signIn()
  expect(failure(await app.ask())).toMatchObject({ code })
  expect(app.calls('/router/v1/chat/completions')).toEqual([])
  expect(app.calls('/api/me/api-keys', 'POST')).toHaveLength(1)
})

it('rejects a key response that is not a prepaid key', async () => {
  const app = await fixture()
  app.state.createBody = { data: { id: randomUUID(), key: 'vbk_other' } }
  await app.signIn()
  expect(failure(await app.ask())).toMatchObject({ code: 'VERBOO_CREDITS_UNAVAILABLE' })
  expect(await app.storedKey()).toBeUndefined()
})

it.each([
  [{ status: 402 }, 'VERBOO_CREDITS_BALANCE'], [{ status: 404 }, 'UNKNOWN_MODEL'],
  [{ status: 503, veto: true }, 'ACCOUNT_REQUEST_RETRY_STOPPED'], [{ status: 400 }, 'INVALID_REQUEST'],
])('names the gateway refusal %j', async (refusal, code) => {
  const app = await fixture()
  app.state.chat.push(refusal)
  await app.signIn()
  expect(failure(await app.ask())).toMatchObject({ code })
})

it('replaces a key the gateway refuses once, removing the old one', async () => {
  const app = await fixture()
  await app.signIn()
  await app.ask()
  const [first] = app.state.keys.keys()
  app.state.keys.set(first!, 'revoked-elsewhere')
  expect(await app.ask()).toEqual(replied)
  expect(app.calls(`/api/me/api-keys/${first}`, 'DELETE')).toHaveLength(1)
  expect(app.calls('/api/me/api-keys', 'POST')).toHaveLength(2)

  app.state.chat.push({ status: 401 }, { status: 401 })
  expect(failure(await app.ask())).toMatchObject({ code: 'VERBOO_CREDITS_KEY_REJECTED' })
  expect(app.calls('/router/v1/chat/completions')).toHaveLength(5)
})

it('renews a key near its expiry and one created by another login', async () => {
  const app = await fixture()
  await app.signIn()
  await app.ask()
  const first = await app.storedKey()
  vi.useFakeTimers({ toFake: ['Date'], now: first!.expiresAt - 2 * 24 * 3_600_000 })
  expect(await app.ask()).toEqual(replied)
  const second = await app.storedKey()
  expect(second!.id).not.toBe(first!.id)
  expect(app.state.keys.has(first!.id)).toBe(false)
  await app.signIn()
  // A key that cannot be removed stays on the server until it expires.
  app.state.deleteStatus = 500
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await app.ask()).toEqual(replied)
  expect(logged).toHaveBeenCalledWith('[verboo-account] credits_key_revocation_unconfirmed')
  expect((await app.storedKey())!.id).not.toBe(second!.id)
})

it.each([
  ['already removed', 404, false], ['whose removal gets no answer', 0, true],
])('replaces a key %s', async (_case, status, unconfirmed) => {
  const app = await fixture()
  await app.signIn()
  await app.ask()
  await app.signIn()
  app.state.deleteStatus = status
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await app.ask()).toEqual(replied)
  expect(app.calls('/api/me/api-keys', 'POST')).toHaveLength(2)
  expect(logged.mock.calls.flat().includes('[verboo-account] credits_key_revocation_unconfirmed')).toBe(unconfirmed)
})

it('refreshes an expired account token before giving up on the key', async () => {
  const app = await fixture()
  await app.signIn()
  await app.ctx.llm.listModels(provider)
  app.state.token = 'account-token-2'
  expect(await app.ask()).toEqual(replied)
  expect(app.calls('/api/me/api-keys', 'POST').map(call => call.bearer)).toEqual(['account-token-1', 'account-token-2'])
})

it('asks for sign-in when the account token can no longer be renewed', async () => {
  const app = await fixture()
  await app.signIn()
  await app.ctx.llm.listModels(provider)
  app.state.token = 'account-token-2'
  app.state.refreshStatus = 401
  expect(failure(await app.ask())).toMatchObject({ code: 'ACCOUNT_SIGN_IN_REQUIRED' })
})

it.each([
  ['a renewal outage', { refreshStatus: 503 }], ['an unreadable token', undefined],
])('reports %s without spending credits', async (_case, change) => {
  const app = await fixture()
  await app.signIn()
  await app.ctx.llm.listModels(provider)
  if (change === undefined) vi.spyOn(app.ctx.deepseekAccount, 'resolveToken').mockRejectedValue(new AccountRequestError('network_error'))
  else Object.assign(app.state, change, { token: 'account-token-2' })
  await expect(app.ask().then((chunks) => { throw Object.assign(new Error('refused'), failure(chunks)) }))
    .rejects.toMatchObject({ code: 'ACCOUNT_REFRESH_FAILED' })
  expect(app.calls('/router/v1/chat/completions')).toEqual([])
})

it('creates one key for simultaneous messages and keeps it when one is cancelled', async () => {
  const app = await fixture()
  await app.signIn()
  await app.ctx.llm.listModels(provider)
  let open = () => {}
  app.state.createGate = new Promise((resolve) => { open = resolve })
  const cancel = new AbortController()
  const cancelled = app.ask(cancel.signal)
  const other = app.ask()
  await vi.waitFor(() => { expect(app.calls('/api/me/api-keys', 'POST')).toHaveLength(1) })
  cancel.abort()
  expect((await cancelled).at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'aborted' } })
  open()
  expect(await other).toEqual(replied)
  expect(app.state.keys.size).toBe(1)
  expect((await app.storedKey())!.key).toBe([...app.state.keys.values()][0])
})

it('does not create a key for a login that ended while the message waited', async () => {
  const app = await fixture()
  await app.signIn()
  await app.ctx.llm.listModels(provider)
  let open = () => {}
  app.state.createGate = new Promise((resolve) => { open = resolve })
  const writes = vi.spyOn(app.ctx.credentials, 'modifyRecord')
  const first = app.ask()
  await vi.waitFor(() => { expect(app.calls('/api/me/api-keys', 'POST')).toHaveLength(1) })
  const next = app.signIn()
  const waiting = app.ask()
  await vi.waitFor(() => { expect(writes).toHaveBeenCalledTimes(3) })
  open()
  await next
  // The first message already belongs to the login that created the key; only the waiting one must stop.
  await first
  expect((await waiting).at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'aborted' } })
  expect(app.calls('/api/me/api-keys', 'POST')).toHaveLength(1)
})

it('shares one listing and discards it when the login changes meanwhile', async () => {
  const app = await fixture()
  await app.signIn()
  let open = () => {}
  app.state.walletGate = new Promise((resolve) => { open = resolve })
  const outcome = async (listing: Promise<{ id: string }[]>) => {
    try {
      return (await listing).map(row => row.id)
    } catch (error) { return (error as { code: string }).code }
  }
  const first = outcome(app.ctx.llm.listModels(provider))
  const joined = outcome(app.ctx.llm.listModels(provider))
  await vi.waitFor(() => { expect(app.calls('/api/me/token-wallet')).toHaveLength(1) })
  await app.signIn()
  const current = outcome(app.ctx.llm.listModels(provider))
  await vi.waitFor(() => { expect(app.calls('/api/me/token-wallet')).toHaveLength(2) })
  open()
  expect(await Promise.all([first, joined, current])).toEqual(['ABORTED', 'ABORTED', [model]])
})

it('reports a malformed response by category only', async () => {
  const app = await fixture()
  app.state.malformed = true
  const warned = vi.spyOn(app.ctx.logger, 'warn').mockImplementation(() => {})
  await app.signIn()
  expect(failure(await app.ask())).toMatchObject({ code: 'MALFORMED_RESPONSE' })
  expect(warned.mock.calls.flat()).not.toContainEqual(expect.stringContaining('duplicate'))
})

it('serves the adapter route directly and reads images through the attachment service', async () => {
  const app = await fixture()
  app.state.models = [{ ...listed, vision: true }]
  await app.signIn()
  const adapter = app.registered()
  const chunks: StreamChunk[] = []
  for await (const chunk of adapter.stream({ provider, model, messages: [] })) chunks.push(chunk)
  expect(chunks).toEqual(replied)
  const read = vi.fn().mockRejectedValue(new Error('fixture image is missing'))
  app.ctx.provide('attachments', { readImageRequest: read } as never)
  const image: ImageBlock = { type: 'image', attachment: {
    attachmentId: 'fixture-image' as ImageBlock['attachment']['attachmentId'], mediaType: 'image/png', bytes: 1, width: 1, height: 1,
  } }
  expect(failure(await app.ask(undefined, [createUserMessage({ content: [image], source: { kind: 'user' } })])))
    .toMatchObject({ message: expect.stringContaining('fixture image is missing') as string })
  expect(read).toHaveBeenCalled()
})

it('does not pay for a message with another login', async () => {
  const app = await fixture()
  await app.signIn()
  const call = await app.ctx.llm.prepareCall({ provider, model })
  await app.signIn()
  const chunks: StreamChunk[] = []
  for await (const chunk of call.stream({ ...call.config, messages: [] })) chunks.push(chunk)
  expect(failure(chunks)).toMatchObject({ code: 'ACCOUNT_SIGN_IN_REQUIRED' })
  expect(app.calls('/api/me/api-keys')).toEqual([])
})

it('removes the key before ending the login on sign-out', async () => {
  const app = await fixture()
  await app.signIn()
  await app.ask()
  const { id } = (await app.storedKey())!
  await app.ctx.deepseekAccount.signOut(metadata)
  await vi.waitFor(() => { expect(app.calls('/oauth/revoke')).toHaveLength(1) })
  const paths = app.requests.map(request => request.path)
  expect(paths.indexOf(`/api/me/api-keys/${id}`)).toBeGreaterThan(-1)
  expect(paths.indexOf(`/api/me/api-keys/${id}`)).toBeLessThan(paths.indexOf('/oauth/revoke'))
  expect(await app.storedKey()).toBeUndefined()
  expect(await app.ctx.llm.listModels(provider)).toEqual([])
})

it('discards the secret when the removal fails and lets the next login remove the key', async () => {
  const app = await fixture()
  await app.signIn()
  await app.ask()
  const { id } = (await app.storedKey())!
  vi.spyOn(console, 'error').mockImplementation(() => {})
  app.state.deleteStatus = 500
  await app.ctx.deepseekAccount.signOut(metadata)
  await vi.waitFor(() => { expect(app.calls('/oauth/revoke')).toHaveLength(1) })
  expect(await app.storedKey()).toMatchObject({ id })
  expect((await app.storedKey())!.key).toBeUndefined()
  app.state.deleteStatus = 204
  await app.signIn()
  expect(await app.ask()).toEqual(replied)
  expect(app.state.keys.has(id)).toBe(false)
})

it('still ends the login when its key cleanup fails', async () => {
  const app = await fixture()
  await app.signIn()
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  app.ctx.on('verboo-account/session-revoking', () => Promise.reject(new Error('fixture cleanup')))
  await app.ctx.deepseekAccount.signOut(metadata)
  await vi.waitFor(() => { expect(app.calls('/oauth/revoke')).toHaveLength(1) })
  expect(logged).toHaveBeenCalledWith('[verboo-account] session_cleanup_unconfirmed')
})

it('discards the secret when the server ends the login', async () => {
  const app = await fixture()
  await app.signIn()
  await app.ask()
  await app.ctx.deepseekAccount.rejectToken(app.state.token)
  await vi.waitFor(async () => { expect((await app.storedKey())!.key).toBeUndefined() })
  expect(await app.ctx.llm.listModels(provider)).toEqual([])
  const discarded = await app.storedKey()
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const writes = vi.spyOn(app.ctx.credentials, 'modifyRecord')
  app.ctx.emit('deepseek-account/session-expired')
  await expect(writes.mock.results[0]!.value).resolves.toBeDefined()
  expect(await app.storedKey()).toEqual(discarded)
  writes.mockRejectedValueOnce(new Error('fixture store offline'))
  app.ctx.emit('deepseek-account/session-expired')
  await vi.waitFor(() => { expect(logged).toHaveBeenCalledWith('[verboo-account] credits_key_discard_failed') })
})

it('has nothing to discard when a login without a key ends', async () => {
  const app = await fixture()
  await app.signIn()
  await app.ctx.deepseekAccount.rejectToken(app.state.token)
  expect(await app.storedKey()).toBeUndefined()
})
