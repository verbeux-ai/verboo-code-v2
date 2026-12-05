/** Real Loader composition of Verboo login, encrypted credentials and the shared model transport. */
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import Authorization from '@deepseek-ai/dsh-authorization'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { VerbooAccount } from '../src/account.ts'
import type {} from '../src/index.ts'
import { GrantVault } from '../src/vault.ts'
import { Config, deploymentOf } from '../src/config.ts'
import * as Models from '../src/models.ts'

const metadata = { version: 'fixture', locale: 'pt', timezoneOffsetSeconds: 0 }
const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  while (cleanups.length) await cleanups.pop()!()
})

async function until(check: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await check()) return
    await delay(10)
  }
  throw new Error('Fixture state did not settle')
}

async function fixture(
  options: {
    expiresIn?: number
    attemptTimeoutMs?: number
    requestTimeoutMs?: number
    refreshDelayMs?: number
    catalogMaxAgeMs?: number
  } = {},
) {
  const home = await mkdtemp(join(tmpdir(), 'verboo-account-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  const requests: Array<{
    path: string
    authorization?: string | undefined
    body: string
    journey?: string
    operation?: string
    requestId?: string
  }> = []
  const state = {
    exchanges: 0,
    refreshes: 0,
    inferences: 0,
    inferenceMalformed: false,
    inferenceStatus: 200,
    inferenceStatuses: [] as number[],
    inferenceRetryVeto: false,
    profileStatus: 200,
    profileGate: null as Promise<void> | null,
    rejectRefresh: false,
    collectionDown: false,
    catalogFailures: 0,
    catalogStatuses: [] as number[],
    catalogGate: null as Promise<void> | null,
    catalogEmpty: false,
    catalogRoute: 'max/qwen3.6-27b',
    catalogName: 'Qwen fixture',
  }
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    let body = ''
    for await (const part of req) body += String(part)
    requests.push({
      path: req.url ?? '/',
      authorization: req.headers.authorization,
      body,
      journey: String(req.headers['x-verboo-journey-id'] ?? ''),
      operation: String(req.headers['x-verboo-operation-id'] ?? ''),
      requestId: String(req.headers['x-request-id'] ?? ''),
    })
    res.setHeader('content-type', 'application/json')
    if (req.url === '/oauth/token') {
      const form = new URLSearchParams(body)
      const refresh = form.get('grant_type') === 'refresh_token'
      if (refresh) state.refreshes++
      else state.exchanges++
      if (refresh && options.refreshDelayMs !== undefined)
        await delay(options.refreshDelayMs)
      if (refresh && state.rejectRefresh) {
        res.writeHead(400).end('{"error":"invalid_grant"}')
        return
      }
      res.end(
        JSON.stringify({
          access_token: `fixture-access-${state.exchanges}-${state.refreshes}`,
          refresh_token: `fixture-refresh-${state.exchanges}-${state.refreshes}`,
          token_type: 'Bearer',
          expires_in: refresh ? 3600 : (options.expiresIn ?? 3600),
        }),
      )
    } else if (req.url === '/api/me') {
      if (state.profileGate !== null) await state.profileGate
      if (state.profileStatus !== 200) {
        res.writeHead(state.profileStatus).end('{}')
        return
      }
      res.end(
        JSON.stringify({
          data: {
            id: '9cc3776a-84bf-4ea8-ac35-0916d7ed57f1',
            name: 'Fixture account',
            email: 'fixture@example.invalid',
          },
        }),
      )
    } else if (req.url === '/api/me/token-wallet') {
      res.end(
        JSON.stringify({ data: { currency: 'usd', balanceUsd: '12.340000' } }),
      )
    } else if (req.url === '/router/v1/models') {
      if (state.catalogGate !== null) await state.catalogGate
      const status = state.catalogStatuses.shift() ?? (state.catalogFailures-- > 0 ? 503 : 200)
      if (status !== 200) {
        res.writeHead(status).end('{}')
        return
      }
      res.end(
        JSON.stringify({
          data: state.catalogEmpty ? [] : [
            {
              id: state.catalogRoute,
              display_name: state.catalogName,
              context_length: 65536,
              max_output_tokens: 4096,
            },
          ],
        }),
      )
    } else if (req.url === '/router/v1/chat/completions') {
      state.inferences++
      const status = state.inferenceStatuses.shift() ?? state.inferenceStatus
      if (status !== 200) {
        if (state.inferenceRetryVeto)
          res.setHeader('x-should-retry', 'false')
        const error = status === 503 && state.inferenceRetryVeto
          ? { code: 'free_tokens_accounting_pending', message: 'fixture billing rejection' }
          : { message: 'fixture rejection' }
        res
          .writeHead(status)
          .end(JSON.stringify({ error }))
        return
      }
      res.setHeader('content-type', 'text/event-stream')
      for (const chunk of state.inferenceMalformed ? [
        { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [
          { index: 0, id: 'duplicate', type: 'function', function: { name: 'count', arguments: '{}' } },
          { index: 1, id: 'duplicate', type: 'function', function: { name: 'count', arguments: '{}' } },
        ] }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 } },
      ] : [
        {
          choices: [
            {
              index: 0,
              delta: { role: 'assistant', content: 'Olá Verboo' },
              finish_reason: null,
            },
          ],
        },
        {
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 },
        },
      ])
        res.write(
          `data: ${JSON.stringify({ id: 'fixture-completion', object: 'chat.completion.chunk', created: 1, model: 'max/qwen3.6-27b', ...chunk })}\n\n`,
        )
      res.end('data: [DONE]\n\n')
    } else if (req.url === '/api/journey/events') {
      if (state.collectionDown) {
        res.writeHead(503).end('{}')
        return
      }
      const data = JSON.parse(body) as {
        schemaVersion: number
        events: Array<{ eventId: string; journeyId: string }>
      }
      res.writeHead(202).end(
        JSON.stringify({
          data: {
            receipts: data.events.map(event => ({
              eventId: event.eventId,
              journeyId: event.journeyId,
              clientApp: '',
              payloadSha256: createHash('sha256')
                .update(`${data.schemaVersion}:${JSON.stringify(event)}`)
                .digest('hex'),
            })),
          },
        }),
      )
    } else if (req.url === '/oauth/revoke') res.writeHead(200).end()
    else res.writeHead(404).end('{}')
  }
  const server = createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => { res.destroy(error instanceof Error ? error : new Error('fixture request failed')) })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() =>{  resolve() }))
  })
  const address = server.address()
  if (address === null || typeof address === 'string')
    throw new Error('Fixture listener unavailable')
  const origin = `http://127.0.0.1:${address.port}`
  let secret: number[] | null = null
  const vault = new GrantVault(origin, home, {
    async getSecret() {
      return secret
    },
    async setSecret(value) {
      secret = [...value]
    },
  })
  class FixtureAccount extends VerbooAccount {
    constructor(ctx: Context, config: Config) {
      super(ctx, config, vault)
    }
  }
  const credentialsPath = join(home, 'credentials.yaml')
  const configPath = join(home, 'cordis.yml')
  await writeFile(
    configPath,
    [
      '- name: cordis:credentials',
      '  config:',
      `    path: ${JSON.stringify(credentialsPath)}`,
      '    watch: false',
      '- name: cordis:authorization',
      '- name: cordis:llm',
      '- name: cordis:web',
      '  config:',
      '    host: 127.0.0.1',
      '    port: 0',
      '- name: cordis:account',
      '  config:',
      `    apiOrigin: ${origin}`,
      `    routerBaseURL: ${origin}/router/v1`,
      '    allowLoopbackHttp: true',
      `    attemptTimeoutMs: ${options.attemptTimeoutMs ?? 5000}`,
      `    requestTimeoutMs: ${options.requestTimeoutMs ?? 1000}`,
      '- name: cordis:models',
      '  config:',
      `    apiOrigin: ${origin}`,
      `    routerBaseURL: ${origin}/router/v1`,
      '    allowLoopbackHttp: true',
      `    requestTimeoutMs: ${options.requestTimeoutMs ?? 1000}`,
      ...(options.catalogMaxAgeMs === undefined ? [] : [`    catalogMaxAgeMs: ${options.catalogMaxAgeMs}`]),
      '',
    ].join('\n'),
  )
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  ctx.baseUrl = pathToFileURL(configPath).href
  await ctx.plugin(Loader)
  Object.assign(ctx.loader.builtins, {
    include: Include,
    credentials: LocalCredentialProvider,
    authorization: Authorization,
    llm: LlmRuntime,
    web: WebServer,
    account: FixtureAccount,
    models: Models,
  })
  await ctx.loader.create({
    name: 'cordis:include',
    config: { path: pathToFileURL(configPath).href },
  })
  await ctx.loader.await()
  const callbackOrigin = `http://127.0.0.1:${ctx.webServer.port}`
  async function begin() {
    await ctx.deepseekAccount.startSignIn(metadata, callbackOrigin, 'desktop')
    await until(
      async () =>
        (await ctx.deepseekAccount.getState()).attempt?.phase ===
        'waiting-browser',
    )
    const view = await ctx.deepseekAccount.getState()
    if (!view.attempt?.authorizeUrl)
      throw new Error('Fixture authorization URL missing')
    return { view, authorize: new URL(view.attempt.authorizeUrl) }
  }
  async function login() {
    const attempt = await begin()
    const callback = new URL('/callback', callbackOrigin)
    callback.searchParams.set(
      'state',
      attempt.authorize.searchParams.get('state') ?? '',
    )
    callback.searchParams.set('code', 'fixture-code')
    const response = await fetch(callback)
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('Verboo Code')
    await until(
      async () =>
        (await ctx.deepseekAccount.getState()).attempt?.phase === 'succeeded',
    )
    return attempt
  }
  return {
    ctx,
    home,
    origin,
    requests,
    state,
    vault,
    credentialsPath,
    callbackOrigin,
    begin,
    login,
  }
}

it('reports an unavailable credential store before the browser handoff', async () => {
  const app = await fixture()
  vi.spyOn(app.vault, 'prepare').mockRejectedValue(
    new Error('Verboo Code: secure credential store unavailable'),
  )
  await app.ctx.deepseekAccount.startSignIn(metadata, app.callbackOrigin, 'desktop')
  await until(
    async () =>
      (await app.ctx.deepseekAccount.getState()).attempt?.phase === 'failed',
  )
  const view = await app.ctx.deepseekAccount.getState()
  expect(view.attempt?.errorCode).toBe('storage')
  expect(view.attempt?.authorizeUrl).toBeUndefined()
})

it('composes PKCE login, encrypted storage, exact account models and streaming through cordis.yml', async () => {
  const app = await fixture()
  const starts: string[] = []
  const loginEvents: Array<{ sessionId: string; attemptId: string; startedAt: number; completedAt: number }> = []
  app.ctx.on('verboo-account/login-started', (attemptId) => { starts.push(attemptId) })
  app.ctx.on('verboo-account/login-completed', (sessionId, attemptId, startedAt, completedAt) => {
    loginEvents.push({ sessionId, attemptId, startedAt, completedAt })
  })
  const startedAt = Date.now()
  const { authorize } = await app.login()
  const platformSession = await app.ctx.deepseekAccount.getPlatformSession()
  expect(loginEvents).toHaveLength(1)
  expect(starts).toEqual([loginEvents[0]?.attemptId])
  expect(loginEvents[0]?.sessionId).toBe(platformSession?.sessionId)
  expect(loginEvents[0]?.startedAt).toBeGreaterThanOrEqual(startedAt)
  expect(loginEvents[0]?.completedAt).toBeGreaterThanOrEqual(loginEvents[0]?.startedAt ?? Infinity)
  expect(authorize.origin).toBe(app.origin)
  expect(authorize.pathname).toBe('/oauth/authorize')
  expect(authorize.searchParams.get('client_id')).toBe('verboo-code-cli')
  expect(authorize.searchParams.get('scope')).toBe(
    'user:profile user:inference',
  )
  const exchange = new URLSearchParams(
    app.requests.find(value => value.path === '/oauth/token')?.body,
  )
  expect(
    createHash('sha256')
      .update(exchange.get('code_verifier') ?? '')
      .digest('base64url'),
  ).toBe(authorize.searchParams.get('code_challenge'))
  expect(exchange.get('redirect_uri')).toBe(`${app.callbackOrigin}/callback`)
  const publicView = JSON.stringify(await app.ctx.deepseekAccount.getState())
  expect(publicView).not.toContain('fixture-access')
  expect(publicView).not.toContain('fixture-refresh')
  expect(publicView).not.toContain(exchange.get('code_verifier'))
  const file = await readFile(app.credentialsPath, 'utf8')
  expect(file).not.toContain('fixture-access')
  expect(file).not.toContain('fixture-refresh')
  expect(file).toContain('ciphertext')
  expect(await app.ctx.deepseekAccount.getProfile(metadata)).toMatchObject({
    status: 'ready',
    value: { name: 'Fixture account' },
  })
  expect(await app.ctx.deepseekAccount.getBalance(metadata)).toBeNull()
  expect(
    app.requests.some(request => request.path === '/api/me/token-wallet'),
  ).toBe(false)
  const models = await app.ctx.llm.listModels('deepseek-account')
  expect(models.map(model => model.id)).toEqual(['max/qwen3.6-27b'])
  expect(app.ctx.llm.providerRetryPolicy('deepseek-account')).toMatchObject({
    mode: 'normal', maxRetries: 5, maxRetriesByCode: { MALFORMED_RESPONSE: 1 },
  })
  const chunks: StreamChunk[] = []
  for await (const chunk of app.ctx.llm.stream({
    provider: 'deepseek-account',
    model: models[0]!.id,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Olá' }] }],
  }))
    chunks.push(chunk)
  const text = chunks
    .flatMap(chunk => (chunk.type === 'text-delta' ? [chunk.text] : []))
    .join('')
  expect(text).toBe('Olá Verboo')
  expect(app.state.inferences).toBe(1)
  const inference = app.requests.find(
    value => value.path === '/router/v1/chat/completions',
  )
  expect(inference?.authorization).toBe('Bearer fixture-access-1-0')
  expect(inference?.requestId).toMatch(/^[0-9a-f-]{36}$/)
  expect(JSON.parse(inference?.body ?? '{}')).toMatchObject({ model:'max/qwen3.6-27b' })
  expect({
    phase: (await app.ctx.deepseekAccount.getState()).attempt?.phase,
    provider: app.ctx.llm
      .listProviders()
      .find(provider => provider.id === 'deepseek-account')?.name,
    models: models.map(model => model.id),
    text,
  }).toMatchInlineSnapshot(`
    {
      "models": [
        "max/qwen3.6-27b",
      ],
      "phase": "succeeded",
      "provider": "Verboo Code",
      "text": "Olá Verboo",
    }
  `)
}, 15_000)

it('reports a malformed account response without exposing tool arguments', async () => {
  const app = await fixture()
  await app.login()
  await app.ctx.llm.listModels('deepseek-account')
  app.state.inferenceMalformed = true
  const chunks: StreamChunk[] = []
  for await (const chunk of app.ctx.llm.stream({ provider: 'deepseek-account', model: 'max/qwen3.6-27b', messages: [] })) chunks.push(chunk)
  expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: {
    code: 'MALFORMED_RESPONSE', message: 'O modelo retornou uma chamada de ferramenta inválida. Tente novamente.',
    requestId: 'fixture-completion',
  } } })
  expect(chunks.some(chunk => chunk.type === 'block-end' && chunk.block.type === 'tool-call')).toBe(false)
  expect(app.state.inferences).toBe(1)
})

it('rejects forged callbacks and removes only the cancelled attempt route', async () => {
  const app = await fixture()
  const { view } = await app.begin()
  const invalid = await fetch(
    `${app.callbackOrigin}/callback?code=fixture-code&state=forged`,
  )
  expect(invalid.status).toBe(400)
  expect(app.state.exchanges).toBe(0)
  await app.ctx.deepseekAccount.cancelSignIn(view.attempt!.id)
  expect((await app.ctx.deepseekAccount.getState()).attempt?.phase).toBe(
    'cancelled',
  )
  expect(
    (
      await fetch(
        `${app.callbackOrigin}/callback?code=fixture-code&state=forged`,
      )
    ).status,
  ).toBe(404)
  expect((await app.ctx.deepseekAccount.getState()).status).toBe('signed-out')
})

it('distinguishes explicit denial from a technical authorization expiry', async () => {
  const app = await fixture({ attemptTimeoutMs: 300 })
  const { authorize } = await app.begin()
  await fetch(
    `${app.callbackOrigin}/callback?error=access_denied&state=${authorize.searchParams.get('state')}`,
  )
  expect((await app.ctx.deepseekAccount.getState()).attempt?.phase).toBe(
    'cancelled',
  )
  await app.begin()
  await until(
    async () =>
      (await app.ctx.deepseekAccount.getState()).attempt?.phase === 'expired',
  )
  expect(app.state.exchanges).toBe(0)
})

it('serializes refresh rotation and refuses credentials outside the configured gateway', async () => {
  const app = await fixture({ expiresIn: 30 })
  await app.login()
  const tokens = await Promise.all(
    [1, 2, 3].map(() =>
      app.ctx.deepseekAccount.resolveToken(
        `${app.origin}/router/v1/chat/completions`,
      ),
    ),
  )
  expect(new Set(tokens)).toEqual(new Set(['fixture-access-1-1']))
  expect(app.state.refreshes).toBe(1)
  expect(
    await app.ctx.deepseekAccount.resolveToken(
      'https://api.deepseek.com/anthropic',
    ),
  ).toBeUndefined()
  expect(
    await app.ctx.deepseekAccount.resolveToken(`${app.origin}/unrelated`),
  ).toBeUndefined()
})

it('keeps the client account revision stable while rotating tokens for the same login', async () => {
  const app = await fixture()
  await app.login()
  const before = await app.ctx.deepseekAccount.getState()
  const stored = await app.ctx.credentials.readRecord(credentialKey('verboo-account', 'default'))
  const session = await app.ctx.deepseekAccount.getPlatformSession()
  if (session === null) throw new Error('Fixture login missing')
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000)

  const token = await app.ctx.deepseekAccount.resolveToken(`${app.origin}/router/v1`)
  const after = await app.ctx.deepseekAccount.getState()

  expect(app.state.refreshes).toBe(1)
  expect(token).not.toBe(session.token)
  expect(await app.ctx.credentials.readRecord(credentialKey('verboo-account', 'default'))).not.toEqual(stored)
  expect(before.credentialRevision).toBeDefined()
  expect(after.credentialRevision).toBe(before.credentialRevision)
  expect(after.status).toBe('credential-stored')
  expect(JSON.stringify(after)).not.toContain('fixture-access')
  expect(JSON.stringify(after)).not.toContain(session.sessionId)
})

it('retains verified identity through refresh and isolates a new login and sign-out', async () => {
  const app = await fixture()
  await app.login()
  expect((await app.ctx.deepseekAccount.getProfile(metadata))?.status).toBe('ready')
  const before = await app.ctx.deepseekAccount.getPlatformSession()
  const revision = (await app.ctx.deepseekAccount.getState()).credentialRevision
  expect(before?.userId).toBe('9cc3776a-84bf-4ea8-ac35-0916d7ed57f1')
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000)

  await app.ctx.deepseekAccount.resolveToken(`${app.origin}/router/v1`)
  expect(await app.ctx.deepseekAccount.getPlatformSession()).toMatchObject({
    sessionId: before?.sessionId,
    userId: before?.userId,
  })
  expect((await app.ctx.deepseekAccount.getDeviceIdentity()).userId).toBe(before?.userId)

  vi.restoreAllMocks()
  await app.login()
  expect((await app.ctx.deepseekAccount.getState()).credentialRevision).not.toBe(revision)
  expect((await app.ctx.deepseekAccount.getPlatformSession())?.userId).toBeNull()
  expect((await app.ctx.deepseekAccount.getDeviceIdentity()).userId).toBeUndefined()
  expect((await app.ctx.deepseekAccount.getProfile(metadata))?.status).toBe('ready')
  await app.ctx.deepseekAccount.signOut(metadata)
  expect(await app.ctx.deepseekAccount.getPlatformSession()).toBeNull()
  expect((await app.ctx.deepseekAccount.getDeviceIdentity()).userId).toBeUndefined()
})

it('never associates an old profile response with a replacement login', async () => {
  const app = await fixture()
  await app.login()
  const gate = Promise.withResolvers<undefined>()
  cleanups.push(async () => { gate.resolve(undefined) })
  app.state.profileGate = gate.promise
  const profile = app.ctx.deepseekAccount.getProfile(metadata)
  await until(async () => app.requests.some(request => request.path === '/api/me'))
  await app.login()
  app.state.profileGate = null
  gate.resolve(undefined)

  expect(await profile).toBeNull()
  expect((await app.ctx.deepseekAccount.getPlatformSession())?.userId).toBeNull()
  expect((await app.ctx.deepseekAccount.getDeviceIdentity()).userId).toBeUndefined()
})

it('removes verified identity when the server rejects the refresh grant', async () => {
  const app = await fixture()
  await app.login()
  expect((await app.ctx.deepseekAccount.getProfile(metadata))?.status).toBe('ready')
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000)
  app.state.rejectRefresh = true

  expect(await app.ctx.deepseekAccount.resolveToken(`${app.origin}/router/v1`)).toBeUndefined()
  expect(await app.ctx.deepseekAccount.getState()).toMatchObject({ status: 'signed-out' })
  expect((await app.ctx.deepseekAccount.getState()).credentialRevision).toBeUndefined()
  expect(await app.ctx.deepseekAccount.getPlatformSession()).toBeNull()
  expect((await app.ctx.deepseekAccount.getDeviceIdentity()).userId).toBeUndefined()
})

it('expires an invalid refresh grant without deleting a later login', async () => {
  const app = await fixture({ expiresIn: 30 })
  await app.login()
  app.state.rejectRefresh = true
  expect(
    await app.ctx.deepseekAccount.resolveToken(`${app.origin}/router/v1`),
  ).toBeUndefined()
  expect((await app.ctx.deepseekAccount.getState()).status).toBe('signed-out')
  app.state.rejectRefresh = false
  await app.login()
  await app.ctx.deepseekAccount.rejectToken('fixture-access-1-0')
  expect((await app.ctx.deepseekAccount.getState()).status).toBe(
    'credential-stored',
  )
})

it('does not send a previously prepared prompt using a different login', async () => {
  const app = await fixture()
  await app.login()
  const prepared = await app.ctx.llm.prepareCall({
    provider: 'deepseek-account',
    model: 'max/qwen3.6-27b',
  })
  await app.login()
  const stream = async () => {
    for await (const _chunk of prepared.stream({
      provider: 'deepseek-account',
      model: 'max/qwen3.6-27b',
      messages: [],
    })) {
      /* Drain until identity admission fails. */
    }
  }
  await expect(stream()).rejects.toMatchObject({
    code: 'INVALID_PREPARED_CALL',
  })
  expect(app.state.inferences).toBe(0)
})

it('keeps immutable anonymous observations during collector failure and confirms their exact replay', async () => {
  const app = await fixture()
  app.state.collectionDown = true
  await app.login()
  const key = credentialKey('verboo-account', 'observations')
  await until(
    async () =>
      app.requests.filter(value => value.path === '/api/journey/events')
        .length >= 3,
  )
  await until(async () =>
    JSON.stringify(await app.ctx.credentials.readRecord(key)).includes(
      'succeeded',
    ),
  )
  const before = await app.ctx.credentials.readRecord(key)
  expect(before?.kind).toBe('grant')
  expect(JSON.stringify(before)).toContain('succeeded')
  expect(JSON.stringify(before)).not.toContain('fixture-access')
  const original =
    before?.kind === 'grant' ? JSON.stringify(before.payload) : ''
  expect(
    app.requests
      .filter(value => value.path === '/api/journey/events')
      .every(value => value.authorization === undefined),
  ).toBe(true)
  app.state.collectionDown = false
  await app.login()
  await until(async () => {
    const current = await app.ctx.credentials.readRecord(key)
    return (
      current?.kind === 'grant' &&
      JSON.stringify(current.payload).includes('"pending":[]')
    )
  })
  expect(original).toContain('schemaVersion')
})

it('retains operation identity across safe catalog retries and never retries code exchange', async () => {
  const app = await fixture()
  await app.login()
  app.state.catalogFailures = 2
  expect(await app.ctx.llm.listModels('deepseek-account')).toHaveLength(1)
  const catalog = app.requests.filter(
    value => value.path === '/router/v1/models',
  )
  expect(catalog).toHaveLength(3)
  expect(new Set(catalog.map(value => value.journey)).size).toBe(1)
  expect(new Set(catalog.map(value => value.operation)).size).toBe(1)
  expect(app.state.exchanges).toBe(1)
})

it('caches public model labels for ten minutes without changing route IDs', async () => {
  const app = await fixture()
  await app.login()
  const provider = 'deepseek-account'
  app.state.catalogRoute = 'junior/glm-5.3-flash-cheap'
  app.state.catalogName = 'Junior (glm-5.3-flash-cheap)'
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)

  expect(await app.ctx.llm.listModels(provider)).toMatchObject([
    { id: app.state.catalogRoute, name: 'GLM-5.3-Flash' },
  ])
  app.state.catalogName = 'GLM-5.3-Flash'
  clock.mockReturnValue(now + 599_999)
  expect(await app.ctx.llm.listModels(provider)).toHaveLength(1)
  expect(app.requests.filter(req => req.path === '/router/v1/models')).toHaveLength(1)

  clock.mockReturnValue(now + 600_000)
  expect(await app.ctx.llm.listModels(provider)).toMatchObject([
    { id: app.state.catalogRoute, name: 'GLM-5.3-Flash' },
  ])
  expect(app.requests.filter(req => req.path === '/router/v1/models')).toHaveLength(2)
})

it('keeps a brief last-known catalog for chat after a gateway outage and then adopts an empty listing', async () => {
  const app = await fixture({ catalogMaxAgeMs: 20_000 })
  await app.login()
  const provider = 'deepseek-account'
  const model = 'max/qwen3.6-27b'
  expect(await app.ctx.llm.listModels(provider)).toHaveLength(1)
  const realNow = Date.now
  let elapsed = 20_001
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + elapsed)
  app.state.catalogFailures = 3

  const prepared = await app.ctx.llm.prepareCall({ provider, model })
  const chunks: StreamChunk[] = []
  for await (const chunk of prepared.stream({ ...prepared.config, messages: [] })) chunks.push(chunk)
  const reply = chunks.flatMap(chunk => chunk.type === 'text-delta' ? [chunk.text] : []).join('')
  expect(reply).toBe('Olá Verboo')
  expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  expect(await app.ctx.llm.listModels(provider)).toHaveLength(1)
  expect(app.requests.filter(req => req.path === '/router/v1/models')).toHaveLength(4)

  elapsed += 10_001
  app.state.catalogEmpty = true
  expect(await app.ctx.llm.listModels(provider)).toEqual([])
  expect(app.requests.filter(req => req.path === '/router/v1/models')).toHaveLength(5)
})

it.each([403, 503])('surfaces catalog failure %s without using expired or denied access', async (status) => {
  const app = await fixture({ catalogMaxAgeMs: 10_000 })
  await app.login()
  const provider = 'deepseek-account'
  expect(await app.ctx.llm.listModels(provider)).toHaveLength(1)
  const realNow = Date.now
  const elapsed = status === 403 ? 10_001 : 20_001
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + elapsed)
  app.state.catalogStatuses.push(status, status, status)

  await expect(app.ctx.llm.listModels(provider)).rejects.toMatchObject({ code: 'MODEL_LISTING_FAILED' })
  expect((await app.ctx.deepseekAccount.getState()).status).toBe('credential-stored')
})

it('shares discovery with the picker when the initiating turn is cancelled', async () => {
  const app = await fixture()
  await app.login()
  const catalog = Promise.withResolvers<undefined>()
  app.state.catalogGate = catalog.promise
  const controller = new AbortController()
  const pending = app.ctx.llm.prepareCall(
    { provider: 'deepseek-account', model: 'max/qwen3.6-27b' }, controller.signal,
  )
  const cancelled = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  try {
    await until(async () => app.requests.some(req => req.path === '/router/v1/models'))
    const picker = app.ctx.llm.listModels('deepseek-account')
    controller.abort()
    await cancelled
    catalog.resolve(undefined)
    expect(await picker).toHaveLength(1)
    expect(app.requests.filter(req => req.path === '/router/v1/models')).toHaveLength(1)
  } finally {
    catalog.resolve(undefined)
  }
})

it('discards a late catalog response when the account signs out', async () => {
  const app = await fixture()
  await app.login()
  const catalog = Promise.withResolvers<undefined>()
  app.state.catalogGate = catalog.promise
  const pending = app.ctx.llm.listModels('deepseek-account')
  const cancelled = expect(pending).rejects.toMatchObject({ code: 'ABORTED' })
  try {
    await until(async () => app.requests.some(req => req.path === '/router/v1/models'))
    await app.ctx.deepseekAccount.signOut(metadata)
    catalog.resolve(undefined)
    await cancelled
    expect(await app.ctx.llm.listModels('deepseek-account')).toEqual([])
  } finally {
    catalog.resolve(undefined)
  }
})

it.each([200, 401])('refreshes a rejected catalog credential once and handles a replay returning %s', async (status) => {
  const app = await fixture()
  await app.login()
  const before = await app.ctx.deepseekAccount.getPlatformSession()
  app.state.catalogStatuses.push(401, status)
  const catalog = app.ctx.llm.listModels('deepseek-account')

  if (status === 200) expect(await catalog).toHaveLength(1)
  else await expect(catalog).rejects.toMatchObject({ code: 'MODEL_LISTING_FAILED' })
  expect(app.requests.filter(req => req.path === '/router/v1/models').map(req => req.authorization)).toEqual([
    'Bearer fixture-access-1-0',
    'Bearer fixture-access-1-1',
  ])
  expect(app.state.refreshes).toBe(1)
  expect(await app.ctx.deepseekAccount.getPlatformSession()).toMatchObject({ sessionId: before?.sessionId })
  expect((await app.ctx.deepseekAccount.getState()).status).toBe('credential-stored')
})

it('ends the account session when the rejected catalog credential cannot be renewed', async () => {
  const app = await fixture()
  await app.login()
  app.state.catalogStatuses.push(401)
  app.state.rejectRefresh = true

  expect(await app.ctx.llm.listModels('deepseek-account')).toEqual([])
  expect(app.state.refreshes).toBe(1)
  expect((await app.ctx.deepseekAccount.getState()).status).toBe('signed-out')
})

it('signs out locally and revokes the refresh grant with an empty success response', async () => {
  const app = await fixture()
  await app.login()
  expect((await app.ctx.deepseekAccount.signOut(metadata)).status).toBe(
    'signed-out',
  )
  await until(async () =>
    app.requests.some(value => value.path === '/oauth/revoke'),
  )
  expect(
    await app.ctx.deepseekAccount.resolveToken(`${app.origin}/router/v1`),
  ).toBeUndefined()
})

it('expires an inference credential only after the refresh grant is rejected', async () => {
  const app = await fixture()
  await app.login()
  app.state.inferenceStatuses.push(401)
  app.state.rejectRefresh = true
  const chunks: StreamChunk[] = []
  for await (const chunk of app.ctx.llm.stream({
    provider: 'deepseek-account',
    model: 'max/qwen3.6-27b',
    messages: [],
  }))
    chunks.push(chunk)
  expect(chunks.at(-1)).toMatchObject({
    type: 'finish',
    reason: { kind: 'error' },
  })
  expect((await app.ctx.deepseekAccount.getState()).status).toBe('signed-out')
  expect(app.state.inferences).toBe(1)
})

it('refreshes a rejected inference token and replays the request once', async () => {
  const app = await fixture()
  await app.login()
  const before = await app.ctx.deepseekAccount.getPlatformSession()
  app.state.inferenceStatuses.push(401)

  const chunks: StreamChunk[] = []
  for await (const chunk of app.ctx.llm.stream({
    provider: 'deepseek-account',
    model: 'max/qwen3.6-27b',
    messages: [],
  })) chunks.push(chunk)

  const inferences = app.requests.filter(value => value.path === '/router/v1/chat/completions')
  const after = await app.ctx.deepseekAccount.getPlatformSession()
  expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  expect(app.state.inferences).toBe(2)
  expect(app.state.refreshes).toBe(1)
  expect(inferences.map(value => value.authorization)).toEqual([
    'Bearer fixture-access-1-0',
    'Bearer fixture-access-1-1',
  ])
  expect(after).toMatchObject({ sessionId: before?.sessionId })
  expect(after?.token).not.toBe(before?.token)
  expect((await app.ctx.deepseekAccount.getState()).status).toBe('credential-stored')
})

it('does not refresh or replay more than once after a repeated inference 401', async () => {
  const app = await fixture()
  await app.login()
  app.state.inferenceStatuses.push(401, 401)

  const chunks: StreamChunk[] = []
  for await (const chunk of app.ctx.llm.stream({
    provider: 'deepseek-account',
    model: 'max/qwen3.6-27b',
    messages: [],
  })) chunks.push(chunk)

  expect(chunks.at(-1)).toMatchObject({
    type: 'finish',
    reason: { kind: 'error', failure: { code: 'AUTH' } },
  })
  expect(app.state.inferences).toBe(2)
  expect(app.state.refreshes).toBe(1)
  expect((await app.ctx.deepseekAccount.getState()).status).toBe('credential-stored')
})

it('preserves the account and makes no extra inference request when token refresh times out', async () => {
  const app = await fixture({ requestTimeoutMs: 250, refreshDelayMs: 500 })
  await app.login()
  const before = await app.ctx.deepseekAccount.getPlatformSession()
  app.state.inferenceStatuses.push(401)

  const chunks: StreamChunk[] = []
  for await (const chunk of app.ctx.llm.stream({
    provider: 'deepseek-account',
    model: 'max/qwen3.6-27b',
    messages: [],
  })) chunks.push(chunk)

  expect(chunks.at(-1)).toMatchObject({
    type: 'finish',
    reason: { kind: 'error', failure: { code: 'ACCOUNT_REFRESH_FAILED' } },
  })
  expect(app.state.inferences).toBe(1)
  expect(app.state.refreshes).toBe(1)
  expect((await app.ctx.deepseekAccount.getPlatformSession())?.token).toBe(before?.token)
  expect((await app.ctx.deepseekAccount.getState()).status).toBe('credential-stored')
})

it('preserves a valid account when the gateway rejects an entitlement', async () => {
  const app = await fixture()
  await app.login()
  app.state.inferenceStatus = 403
  const chunks: StreamChunk[] = []
  for await (const chunk of app.ctx.llm.stream({
    provider: 'deepseek-account',
    model: 'max/qwen3.6-27b',
    messages: [],
  })) chunks.push(chunk)
  expect(chunks.at(-1)).toMatchObject({
    type: 'finish',
    reason: { kind: 'error', failure: { code: 'AUTH_FORBIDDEN' } },
  })
  expect(app.state.refreshes).toBe(0)
  expect((await app.ctx.deepseekAccount.getState()).status).toBe(
    'credential-stored',
  )
})

it.each([
  [503, true, 'ACCOUNT_REQUEST_RETRY_STOPPED', false],
  [503, false, 'SERVER', true],
  [429, true, 'ACCOUNT_REQUEST_RETRY_STOPPED', false],
  [429, false, 'RATE_LIMIT', true],
  [403, true, 'AUTH_FORBIDDEN', false],
] as const)('keeps the application retry decision for HTTP %s with retry veto %s', async (status, veto, code, retryable) => {
  const app = await fixture()
  await app.login()
  app.state.inferenceStatuses.push(status)
  app.state.inferenceRetryVeto = veto
  const provider = 'deepseek-account'
  const model = 'max/qwen3.6-27b'
  const prepared = await app.ctx.llm.prepareCall({ provider, model })
  const chunks: StreamChunk[] = []
  for await (const chunk of prepared.stream({ ...prepared.config, messages: [] }))
    chunks.push(chunk)

  const terminal = chunks.at(-1)
  if (terminal?.type !== 'finish' || terminal.reason.kind !== 'error')
    throw new Error('Expected a terminal inference error')
  const failure = terminal.reason.failure
  expect(failure.code).toBe(code)
  if (code === 'ACCOUNT_REQUEST_RETRY_STOPPED')
    expect(failure.status).toBe(status)
  expect(failure.message).toContain(status === 503 && veto ? 'fixture billing rejection' : 'fixture rejection')
  const policy = prepared.retryPolicy
  if (policy.mode !== 'normal') throw new Error('Expected the account route to use bounded retries')
  expect(policy.retryableCodes.includes(code)).toBe(retryable)
  expect(app.state.inferences).toBe(1)
  expect(app.state.refreshes).toBe(0)
})

it('authenticates ciphertext and keeps issuer or installation keys separate', async () => {
  const app = await fixture()
  await app.vault.prepare()
  const sealed = await app.vault.seal({ fixture: 'private grant' })
  expect(await app.vault.open(sealed)).toEqual({ fixture: 'private grant' })
  await expect(
    app.vault.open({
      ...sealed,
      ciphertext: Buffer.from('changed').toString('base64'),
    }),
  ).rejects.toThrow()
  const other = new GrantVault(
    'https://other.example.invalid',
    join(app.home, randomUUID()),
    { getSecret: async () => null, setSecret: async () => undefined },
  )
  await expect(other.open(sealed)).rejects.toThrow()
  expect(() =>
    deploymentOf({ apiOrigin: 'http://remote.example.invalid' }),
  ).toThrow()
})
