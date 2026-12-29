/** Real Loader composition of Verboo login, encrypted credentials and the shared model transport. */
import { createHash, randomUUID } from 'node:crypto'
import { createServer, IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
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
import type { AccountBonusOrderId, AccountUserId, AccountView, SignInAttemptId } from '@deepseek-ai/dsh-deepseek-account'
import LlmRuntime, { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { VerbooAccount } from '../src/account.ts'
import * as AccountProduct from '../src/index.ts'
import { GrantVault } from '../src/vault.ts'
import { Config, deploymentOf } from '../src/config.ts'
import * as Models from '../src/models.ts'

const metadata = { version: 'fixture', locale: 'pt', timezoneOffsetSeconds: 0 }
const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  while (cleanups.length) await cleanups.pop()!()
})

it('mounts the account and the compatible inference provider from the shipped entry', async () => {
  const home = await mkdtemp(join(tmpdir(), 'verboo-account-entry-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yml'), watch: false })
  await ctx.plugin(Authorization)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(AccountProduct, {
    apiOrigin: 'http://127.0.0.1:1', routerBaseURL: 'http://127.0.0.1:1/router/v1', allowLoopbackHttp: true,
  })
  expect(ctx.deepseekAccount).toBeInstanceOf(VerbooAccount)
  expect(ctx.llm.listConfigurableProviders()).toContainEqual(expect.objectContaining({
    provider: 'deepseek-account', displayName: 'Verboo Code',
  }))
  await ctx.deepseekAccount.startSignIn(metadata, 'http://127.0.0.1:1234', 'desktop')
  await until(async () => (await ctx.deepseekAccount.getState()).attempt?.phase === 'failed')
  expect((await ctx.deepseekAccount.getState()).attempt).toMatchObject({ errorCode: 'protocol' })
})

async function until(check: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await check()) return
    await delay(10)
  }
  throw new Error('Fixture state did not settle')
}

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input
  return input instanceof URL ? input.href : input.url
}

async function fixture(
  options: {
    expiresIn?: number
    attemptTimeoutMs?: number
    requestTimeoutMs?: number
    refreshDelayMs?: number
    catalogMaxAgeMs?: number
    trialAccountingRetryMs?: number
    trialAccountingResumeWindowMs?: number
    trialConflictGuidance?: boolean
    hideTrialForSubscribers?: boolean
    outputRecovery?: boolean
    routerBaseURL?: string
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
    dispatchedInferences: 0,
    inferenceMalformed: false,
    inferenceIncompleteTool: false,
    disconnects: [] as ('before headers' | 'partial stream')[],
    inferenceContextOverflow: false,
    inferenceStatus: 200,
    inferenceStatuses: [] as number[],
    inferenceRetryVeto: false,
    inferenceRetryAfter: undefined as string | undefined,
    inferenceTrialCode: undefined as string | undefined,
    inferencePlainError: false,
    profileStatus: 200,
    profileAvatar: undefined as string | undefined,
    profileGate: null as Promise<void> | null,
    tokenGate: null as Promise<undefined> | null,
    tokenResponse: undefined as object | undefined,
    revokeStatus: 200,
    rejectRefresh: false,
    refreshUnavailable: false,
    collectionDown: false,
    catalogFailures: 0,
    catalogStatuses: [] as number[],
    catalogGate: null as Promise<void> | null,
    catalogEmpty: false,
    catalogRoute: 'max/qwen3.6-27b',
    catalogAlternatives: [] as {
      id: string
      included_access?: boolean
      trial_only?: boolean
      vision?: boolean
      trial_image_max_count?: number
      trial_image_max_side?: number
    }[],
    catalogHasPlan: false,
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
      if (!refresh && state.tokenGate !== null) await state.tokenGate
      if (refresh && options.refreshDelayMs !== undefined)
        await delay(options.refreshDelayMs)
      if (refresh && state.rejectRefresh) {
        res.writeHead(400).end('{"error":"invalid_grant"}')
        return
      }
      if (refresh && state.refreshUnavailable) {
        res.writeHead(503).end('{}')
        return
      }
      res.end(
        JSON.stringify(state.tokenResponse ?? {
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
            avatarUrl: state.profileAvatar,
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
          ...(state.catalogHasPlan ? { capabilities: { included_access: true } } : {}),
          data: state.catalogEmpty ? [] : [
            {
              id: state.catalogRoute,
              display_name: state.catalogName,
              context_length: 65536,
              max_output_tokens: 4096,
            },
            ...state.catalogAlternatives,
          ],
        }),
      )
    } else if (req.url === '/router/v1/chat/completions') {
      state.inferences++
      const disconnect = state.disconnects.shift()
      if (disconnect === 'before headers') {
        res.destroy()
        return
      }
      const status = state.inferenceStatuses.shift() ?? state.inferenceStatus
      if (status !== 200) {
        if (state.inferenceRetryAfter !== undefined)
          res.setHeader('Retry-After', state.inferenceRetryAfter)
        if (state.inferenceRetryVeto)
          res.setHeader('x-should-retry', 'false')
        const error = {
          ...(state.inferenceTrialCode === undefined ? {} : { code: state.inferenceTrialCode }),
          message: status === 503 && state.inferenceRetryVeto ? 'fixture billing rejection' : 'fixture rejection',
        }
        res
          .writeHead(status)
          .end(JSON.stringify({ error: state.inferencePlainError ? error.message : error }))
        return
      }
      state.dispatchedInferences++
      res.setHeader('content-type', 'text/event-stream')
      if (disconnect === 'partial stream') {
        res.end('data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"Partial"},"finish_reason":null}]}\n\n')
        return
      }
      if (state.inferenceIncompleteTool) {
        const delta = { role: 'assistant', tool_calls: [{
          index: 0, id: 'partial', type: 'function', function: { name: 'count', arguments: '{"incomplete":' },
        }] }
        res.end(`data: ${JSON.stringify({
          id: 'fixture-completion', object: 'chat.completion.chunk', created: 1, model: state.catalogRoute,
          choices: [{ index: 0, delta, finish_reason: null }],
        })}\n\n`)
        return
      }
      const overflowChunks = [{
        choices: [{ index: 0, delta: {}, finish_reason: 'length' }],
        usage: { prompt_tokens: 70_000, completion_tokens: 0, total_tokens: 70_000 },
      }]
      const responseChunks = state.inferenceContextOverflow ? overflowChunks : state.inferenceMalformed ? [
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
      ]
      for (const chunk of responseChunks)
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
    } else if (req.url === '/oauth/revoke') res.writeHead(state.revokeStatus).end()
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
  const routerBaseURL = options.routerBaseURL ?? `${origin}/router/v1`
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
      `    routerBaseURL: ${routerBaseURL}`,
      '    allowLoopbackHttp: true',
      `    attemptTimeoutMs: ${options.attemptTimeoutMs ?? 5000}`,
      `    requestTimeoutMs: ${options.requestTimeoutMs ?? 1000}`,
      '- name: cordis:models',
      '  config:',
      `    apiOrigin: ${origin}`,
      `    routerBaseURL: ${routerBaseURL}`,
      '    allowLoopbackHttp: true',
      `    requestTimeoutMs: ${options.requestTimeoutMs ?? 1000}`,
      ...(options.catalogMaxAgeMs === undefined ? [] : [`    catalogMaxAgeMs: ${options.catalogMaxAgeMs}`]),
      ...(options.trialAccountingRetryMs === undefined ? [] : [
        `    trialAccountingFirstRetryMs: ${options.trialAccountingRetryMs}`,
        `    trialAccountingFinalRetryMs: ${options.trialAccountingRetryMs}`,
      ]),
      ...(options.trialAccountingResumeWindowMs === undefined ? [] : [
        `    trialAccountingResumeWindowMs: ${options.trialAccountingResumeWindowMs}`,
      ]),
      ...(options.trialConflictGuidance === undefined ? [] : [
        `    trialConflictGuidance: ${String(options.trialConflictGuidance)}`,
      ]),
      ...(options.hideTrialForSubscribers ? ['    hideTrialForSubscribers: true'] : []),
      ...(options.outputRecovery ? ['    outputRecovery: true'] : []),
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
  async function begin(client = metadata) {
    await ctx.deepseekAccount.startSignIn(client, callbackOrigin, 'desktop')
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
  async function login(client = metadata) {
    const attempt = await begin(client)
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

it('finishes the same Desktop step after a socket reset and a truncated HTTP stream', async () => {
  const app = await fixture({ outputRecovery: true })
  const { ctx, state } = app
  const model = 'verboo/muse-ember-1.1'
  state.catalogAlternatives.push({ id: model, included_access: true })
  state.disconnects.push('before headers', 'partial stream')
  await app.login()
  const { default: Sessions, SessionId } = await import('@deepseek-ai/dsh-session')
  await ctx.plugin(Sessions)
  await ctx.plugin((await import('@deepseek-ai/dsh-session-projection')).default)
  await ctx.plugin((await import('@deepseek-ai/dsh-system-prompt')).default, { personaPrefix: '' })
  await ctx.plugin((await import('@deepseek-ai/dsh-tools')).default)
  await ctx.plugin(await import('@deepseek-ai/dsh-tool-executor-native'))
  await ctx.plugin((await import('@deepseek-ai/dsh-agent')).default)
  await ctx.plugin((await import('@deepseek-ai/dsh-agent-loop')).default, { agents: [] })
  const agent = await ctx.agentLoop.create(SessionId('desktop-socket-reset'), { provider: 'deepseek-account', model })
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Olá' }] }))
  await agent.whenIdle()
  const events = agent.session.snapshotEvents()
  expect(events.filter(event => event.type === 'turn/end').map(event => event.data.reason)).toEqual([{ kind: 'completed' }])
  const requests = app.requests.filter(req => req.path === '/router/v1/chat/completions')
  expect(requests).toHaveLength(3)
  expect(new Set(requests.map(req => req.requestId)).size).toBe(3)
  for (const request of requests) expect(JSON.parse(request.body)).toMatchObject({ model })
  expect(events.filter(event => event.type === 'user/message' && event.data.source.kind === 'user')).toHaveLength(1)
  expect(events.filter(event => event.type === 'assistant/attempt')).toHaveLength(2)
  expect(events.filter(event => event.type === 'assistant/message').map(event => event.data.message.content))
    .toEqual([[{ type: 'text', text: 'Olá Verboo' }]])
}, 15_000)

it('fails a stream that closes during incomplete tool arguments without dispatching the tool', async () => {
  const app = await fixture()
  await app.login()
  app.state.inferenceIncompleteTool = true
  const chunks: StreamChunk[] = []
  for await (const chunk of app.ctx.llm.stream({
    provider: 'deepseek-account', model: 'max/qwen3.6-27b', messages: [],
    tools: [{ name: 'count', description: 'Fixture tool', parameters: { type: 'object' } }],
  })) chunks.push(chunk)
  expect(chunks.at(-1)).toMatchObject({
    type: 'finish', reason: {
      kind: 'error', failure: { code: 'TRANSPORT', message: 'Stream ended without finish_reason' },
    },
  })
  expect(chunks.some(chunk => chunk.type === 'block-end' && chunk.block.type === 'tool-call')).toBe(false)
  expect(app.state.dispatchedInferences).toBe(1)
})

it('reports installation and profile identities without exposing bonus or wallet state', async () => {
  const app = await fixture()
  const account = app.ctx.deepseekAccount
  const signedOut = await account.getDeviceIdentity()
  expect(Object.keys(signedOut)).toEqual(['osVersion'])
  expect(signedOut.osVersion).toBeTruthy()
  expect(await account.getProfile(metadata)).toBeNull()
  expect(await account.getUnnotifiedBonuses(metadata)).toBeNull()
  expect(await account.ackBonusNotified('fixture-user' as AccountUserId, 'fixture-order' as AccountBonusOrderId, metadata))
    .toBe(false)
  await app.login({ ...metadata, locale: 'en' })
  app.state.profileAvatar = 'https://images.example.invalid/avatar'
  expect(await account.getProfile(metadata)).toMatchObject({ status: 'ready', value: { avatarUrl: app.state.profileAvatar } })
  const signedIn = await account.getDeviceIdentity()
  expect(signedIn.deviceId).toMatch(/^[0-9a-f-]{36}$/u)
  expect(signedIn.userId).toBe('9cc3776a-84bf-4ea8-ac35-0916d7ed57f1')
  expect(signedIn.osVersion).toBe(signedOut.osVersion)
})

it('watches account transitions and delivers profile-only changes only to subscribers that ask for them', async () => {
  const app = await fixture()
  await app.login()
  const account = app.ctx.deepseekAccount
  const ordinary = new AbortController()
  const identity = new AbortController()
  const snapshots = account.watch(ordinary.signal)[Symbol.asyncIterator]()
  const identities = account.watch(identity.signal, true)[Symbol.asyncIterator]()
  try {
    expect(await snapshots.next()).toMatchObject({ value: { status: 'credential-stored' } })
    expect(await identities.next()).toMatchObject({ value: { status: 'credential-stored' } })
    let normalNotified = false
    const normalUpdate = snapshots.next().then((result) => { normalNotified = true; return result })
    const identityUpdate = identities.next()
    expect(await account.getProfile(metadata)).toMatchObject({ status: 'ready' })
    expect(await identityUpdate).toMatchObject({ value: { status: 'credential-stored' } })
    expect(normalNotified).toBe(false)
    const nextIdentity = identities.next()
    await account.signOut(metadata)
    expect(await normalUpdate).toMatchObject({ value: { status: 'signed-out' } })
    expect(await nextIdentity).toMatchObject({ value: { status: 'signed-out' } })
    const waiting = snapshots.next()
    ordinary.abort()
    expect(await waiting).toMatchObject({ done: true })
    const closing = identities.next()
    await app.ctx.fiber.dispose()
    expect(await closing).toMatchObject({ done: true })
  } finally {
    ordinary.abort()
    identity.abort()
    await Promise.all([snapshots.return?.(), identities.return?.()])
  }
})

it('does not publish a watch snapshot whose read finishes after cancellation', async () => {
  const app = await fixture()
  const account = app.ctx.deepseekAccount
  const controller = new AbortController()
  const snapshot = await account.getState()
  const blocked = Promise.withResolvers<AccountView>()
  const reading = Promise.withResolvers<undefined>()
  vi.spyOn(account, 'getState').mockImplementationOnce(async () => {
    reading.resolve(undefined)
    return blocked.promise
  })
  const result = account.watch(controller.signal)[Symbol.asyncIterator]().next()
  await reading.promise
  controller.abort()
  blocked.resolve(snapshot)
  expect(await result).toMatchObject({ done: true })
})

it('coalesces retries after a completed sign-in and keeps the callback owned by the new attempt', async () => {
  const app = await fixture()
  await app.login()
  const account = app.ctx.deepseekAccount
  const previous = await account.getState()
  const observed: string[] = []
  app.ctx.on('verboo-account/login-started', (id) => { observed.push(id) })
  const [first, second] = await Promise.all([
    account.startSignIn(metadata, app.callbackOrigin, 'desktop'),
    account.startSignIn(metadata, app.callbackOrigin, 'desktop'),
  ])
  expect(first.attempt?.id).toBeDefined()
  expect(first.attempt?.id).not.toBe(previous.attempt?.id)
  expect(second.attempt?.id).toBe(first.attempt?.id)
  expect(observed).toEqual([first.attempt?.id])
  const current = await account.startSignIn(metadata, app.callbackOrigin, 'desktop')
  expect(current.attempt?.id).toBe(first.attempt?.id)
  const unrelated = await account.cancelSignIn(randomUUID() as SignInAttemptId)
  expect(unrelated.attempt?.id).toBe(first.attempt?.id)
  await app.ctx.fiber.dispose()
  await expect(account.startSignIn(metadata, app.callbackOrigin, 'desktop')).rejects.toMatchObject({ code: 'request_cancelled' })
})

it('waits for a sign-out already in progress before starting new authorization', async () => {
  const app = await fixture()
  await app.login()
  const account = app.ctx.deepseekAccount
  const signingOut = account.signOut(metadata)
  const signingIn = account.startSignIn(metadata, app.callbackOrigin, 'desktop')
  expect((await signingOut).status).toBe('signed-out')
  expect((await signingIn).attempt?.id).toBeDefined()
})

it('returns the sign-out result when sign-out starts while the previous attempt is being released', async () => {
  const app = await fixture()
  await app.login()
  const account = app.ctx.deepseekAccount
  const retry = account.startSignIn(metadata, app.callbackOrigin, 'desktop')
  const signingOut = account.signOut(metadata)
  expect(await retry).toMatchObject({ status: 'signed-out', attempt: null })
  expect(await signingOut).toMatchObject({ status: 'signed-out' })
})

it('does not allocate a fresh OAuth callback after the Host starts disposing', async () => {
  const app = await fixture()
  await app.login()
  const account = app.ctx.deepseekAccount
  const pending = expect(account.startSignIn(metadata, app.callbackOrigin, 'desktop'))
    .rejects.toMatchObject({ code: 'request_cancelled' })
  await Promise.all([pending, app.ctx.fiber.dispose()])
})

it('allows the accepted OAuth grant to finish committing even if the dialog closes', async () => {
  const app = await fixture()
  const { authorize, view } = await app.begin()
  const account = app.ctx.deepseekAccount
  const attemptId = view.attempt?.id
  if (attemptId === undefined) throw new Error('Expected an active OAuth attempt')
  const committed = Promise.withResolvers<undefined>()
  const writing = Promise.withResolvers<undefined>()
  const credentials = app.ctx.credentials
  const write = credentials.modifyRecord.bind(credentials)
  vi.spyOn(credentials, 'modifyRecord').mockImplementation(async (key, update) => {
    if (key === credentialKey('verboo-account', 'default')) {
      writing.resolve(undefined)
      await committed.promise
    }
    return write(key, update)
  })
  const callback = new URL('/callback', app.callbackOrigin)
  callback.searchParams.set('state', authorize.searchParams.get('state') ?? '')
  callback.searchParams.set('code', 'fixture-code')
  const response = fetch(callback)
  try {
    await writing.promise
    expect((await account.getState()).attempt?.phase).toBe('committing')
    const cancelled = account.cancelSignIn(attemptId)
    committed.resolve(undefined)
    expect(await cancelled).toMatchObject({ status: 'credential-stored', attempt: { phase: 'succeeded' } })
    expect((await response).status).toBe(200)
  } finally {
    committed.resolve(undefined)
  }
})

it('answers a callback without request metadata without exchanging a grant', async () => {
  const app = await fixture()
  const registration = vi.spyOn(app.ctx.webServer, 'register')
  await app.begin()
  const route = registration.mock.calls.find(([options]) => options.path === '/callback')?.[0]
  if (route === undefined || !('handler' in route)) throw new Error('Expected a registered local callback')
  const socket = new Socket()
  try {
    const request = new IncomingMessage(socket)
    request.method = 'GET'
    delete request.url
    const response = new ServerResponse(request)
    await route.handler(request, response)
    expect(response.statusCode).toBe(400)
    expect(app.state.exchanges).toBe(0)
  } finally {
    socket.destroy()
  }
})

it('treats a repeated submission during token exchange as the same browser attempt', async () => {
  const app = await fixture()
  const account = app.ctx.deepseekAccount
  const { authorize } = await app.begin()
  const callback = new URL('/callback', app.callbackOrigin)
  callback.searchParams.set('state', authorize.searchParams.get('state') ?? '')
  callback.searchParams.set('code', 'fixture-code')
  const exchange = Promise.withResolvers<undefined>()
  app.state.tokenGate = exchange.promise
  const result = fetch(callback)
  try {
    await until(async () => (await account.getState()).attempt?.phase === 'exchanging')
    const duplicate = await fetch(callback)
    expect(duplicate.status).toBe(410)
  } finally {
    exchange.resolve(undefined)
  }
  expect((await result).status).toBe(200)
  expect(app.state.exchanges).toBe(1)
})

it('renders a localized browser failure for a provider that could not authorize the login', async () => {
  const app = await fixture()
  const account = app.ctx.deepseekAccount
  await account.startSignIn({ ...metadata, locale: 'en' }, app.callbackOrigin, 'desktop')
  const { authorize } = await app.begin()
  const callback = new URL('/callback', app.callbackOrigin)
  callback.searchParams.set('state', authorize.searchParams.get('state') ?? '')
  callback.searchParams.set('error', 'temporarily_unavailable')
  const response = await fetch(callback)
  expect(response.status).toBe(400)
  expect(await response.text()).toContain('Sign-in could not finish.')
  expect((await account.getState()).attempt).toMatchObject({ phase: 'failed', errorCode: 'protocol' })
  expect(app.state.exchanges).toBe(0)
})

it.each(['invalid-response', 'network'] as const)('retains a typed login failure for %s', async (outcome) => {
  const app = await fixture()
  const { authorize } = await app.begin()
  const callback = new URL('/callback', app.callbackOrigin)
  callback.searchParams.set('state', authorize.searchParams.get('state') ?? '')
  callback.searchParams.set('code', 'fixture-code')
  if (outcome === 'invalid-response') app.state.tokenResponse = {}
  else {
    const original = globalThis.fetch
    vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      if (requestUrl(url).endsWith('/oauth/token')) return Promise.reject(new Error('Fixture network failure'))
      return original(url, init)
    })
  }
  const response = await fetch(callback)
  expect(response.status).toBe(400)
  expect((await app.ctx.deepseekAccount.getState()).attempt).toMatchObject({
    phase: 'failed', errorCode: outcome === 'network' ? 'network' : 'protocol',
  })
})

it('rejects a redirect configuration that would not point at the local app', async () => {
  const app = await fixture()
  await expect(app.ctx.deepseekAccount.startSignIn(metadata, 'https://sign-in.example.invalid', 'desktop'))
    .rejects.toMatchObject({ code: 'contract_error' })
  expect((await app.ctx.deepseekAccount.getState()).attempt).toBeNull()
})

it('does not open an interactive credential prompt from the PKCE service', async () => {
  const app = await fixture()
  vi.spyOn(app.ctx.authorization, 'begin').mockImplementationOnce(async ({ interaction }) => {
    interaction.notify({ message: 'Fixture notice' })
    await expect(interaction.prompt({ kind: 'text', message: 'Fixture prompt' })).rejects.toMatchObject({ code: 'contract_error' })
    throw new Error('Fixture interaction unavailable')
  })
  await app.ctx.deepseekAccount.startSignIn(metadata, app.callbackOrigin, 'desktop')
  await until(async () => (await app.ctx.deepseekAccount.getState()).attempt?.phase === 'failed')
  expect((await app.ctx.deepseekAccount.getState()).attempt).toMatchObject({ errorCode: 'protocol' })
})

it('requires a current login attempt before the shared credential flow can start', async () => {
  const app = await fixture()
  await expect(app.ctx.authorization.begin({
    key: credentialKey('verboo-account', 'default'),
    interaction: {
      notify() {},
      prompt: async () => { throw new Error('Unexpected test prompt') },
    },
  })).rejects.toMatchObject({ code: 'contract_error' })
  expect(app.state.exchanges).toBe(0)
})

it.each(['account', 'installation'] as const)('rejects an inconsistent %s credential record', async (record) => {
  const app = await fixture()
  const key = credentialKey('verboo-account', record === 'account' ? 'default' : 'installation')
  await app.ctx.credentials.modifyRecord(key, async () => ({ kind: 'api-key' }))
  const account = app.ctx.deepseekAccount
  if (record === 'account') await expect(account.getState()).rejects.toMatchObject({ code: 'contract_error' })
  else {
    await account.startSignIn(metadata, app.callbackOrigin, 'desktop')
    await until(async () => (await account.getState()).attempt?.phase === 'failed')
    expect((await account.getState()).attempt).toMatchObject({ errorCode: 'protocol' })
  }
})

it('does not begin OAuth when the installation credential cannot be persisted', async () => {
  const app = await fixture()
  const original = app.ctx.credentials.modifyRecord.bind(app.ctx.credentials)
  vi.spyOn(app.ctx.credentials, 'modifyRecord').mockImplementation(async (key, mutate) =>
    key === credentialKey('verboo-account', 'installation') ? undefined : original(key, mutate))
  await app.ctx.deepseekAccount.startSignIn(metadata, app.callbackOrigin, 'desktop')
  await until(async () => (await app.ctx.deepseekAccount.getState()).attempt?.phase === 'failed')
  expect(app.state.exchanges).toBe(0)
})

it('does not fetch or write credentials for an absent or unrelated refresh', async () => {
  const app = await fixture()
  const account = app.ctx.deepseekAccount
  const key = credentialKey('verboo-account', 'default')
  await expect(account.refreshRejectedToken('https://models.example.invalid/v1', 'fixture-missing')).resolves.toBeUndefined()
  await expect(account.refreshRejectedToken(app.origin + '/router/v1', 'fixture-missing')).resolves.toBeUndefined()
  await account.rejectToken('fixture-missing')
  expect(await app.ctx.credentials.readRecord(key)).toBeUndefined()
  expect(app.state.refreshes).toBe(0)
})

it.each([401, 403])('maps profile HTTP %s without leaking backend details', async (status) => {
  const app = await fixture()
  await app.login()
  app.state.profileStatus = status
  const account = app.ctx.deepseekAccount
  const session = await account.getPlatformSession()
  if (status === 401) {
    expect(await account.getProfile(metadata)).toBeNull()
    expect(await account.getState()).toMatchObject({ status: 'signed-out' })
  } else {
    expect(await account.getProfile(metadata)).toEqual({ status: 'failed' })
    expect(await account.getPlatformSession()).toEqual(session)
  }
})

it('keeps local sign-out committed when the provider cannot confirm revocation', async () => {
  const app = await fixture()
  expect(await app.ctx.deepseekAccount.signOut(metadata)).toMatchObject({ status: 'signed-out' })
  expect(app.requests.some(req => req.path === '/oauth/revoke')).toBe(false)
  await app.login()
  app.state.revokeStatus = 503
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  expect(await app.ctx.deepseekAccount.signOut(metadata)).toMatchObject({ status: 'signed-out' })
  await until(async () => log.mock.calls.some(args => args[0] === '[verboo-account] revocation_unconfirmed'))
  expect(app.requests.filter(req => req.path === '/oauth/revoke')).toHaveLength(1)
})

it('preserves a different login committed while an earlier sign-out was queued', async () => {
  const app = await fixture()
  await app.login()
  const credentials = app.ctx.credentials
  const write = credentials.modifyRecord.bind(credentials)
  const sessionId = randomUUID()
  const replacement = await app.vault.seal({
    accessToken: 'fixture-replacement', refreshToken: 'fixture-renewal', expiresAt: Date.now() + 120_000,
    installationId: randomUUID(), sessionId,
  })
  vi.spyOn(credentials, 'modifyRecord').mockImplementationOnce(async (key, update) => {
    await write(key, async () => ({ kind: 'grant', payload: replacement }))
    return write(key, update)
  })
  expect((await app.ctx.deepseekAccount.signOut(metadata)).status).toBe('credential-stored')
  expect(await app.ctx.deepseekAccount.getPlatformSession()).toMatchObject({ sessionId })
  expect(app.requests.some(req => req.path === '/oauth/revoke')).toBe(false)
})

it('does not send a profile request when credential resolution crosses a login transition', async () => {
  const app = await fixture()
  await app.login()
  const account = app.ctx.deepseekAccount
  vi.spyOn(account, 'resolveToken').mockResolvedValueOnce('fixture-old')
  expect(await account.getProfile(metadata)).toBeNull()
  expect(app.requests.some(req => req.path === '/api/me')).toBe(false)
})

it('drops a successful profile reply received after the credential record changed', async () => {
  const app = await fixture()
  await app.login()
  const request = globalThis.fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (!requestUrl(input).endsWith('/api/me')) return request(input, init)
    app.ctx.emit('credentials/record-updated', credentialKey('verboo-account', 'default'))
    return Response.json({ data: { id: randomUUID(), name: 'Late profile', email: 'late@example.invalid' } })
  })
  expect(await app.ctx.deepseekAccount.getProfile(metadata)).toBeNull()
  expect((await app.ctx.deepseekAccount.getPlatformSession())?.userId).toBeNull()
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
  const attemptTimeoutMs = 300
  const app = await fixture({ attemptTimeoutMs })
  const realTimeout = AbortSignal.timeout.bind(AbortSignal)
  const deadlines: AbortController[] = []
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds) => {
    if (milliseconds !== attemptTimeoutMs) return realTimeout(milliseconds)
    const deadline = new AbortController()
    deadlines.push(deadline)
    return deadline.signal
  })
  const { authorize } = await app.begin()
  await fetch(
    `${app.callbackOrigin}/callback?error=access_denied&state=${authorize.searchParams.get('state')}`,
  )
  expect((await app.ctx.deepseekAccount.getState()).attempt?.phase).toBe(
    'cancelled',
  )
  await app.begin()
  expect(deadlines).toHaveLength(2)
  deadlines[1]!.abort(new DOMException('Fixture authorization deadline', 'TimeoutError'))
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

it('asks for sign-in without replaying inference when the refresh grant is rejected', async () => {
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
    reason: { kind: 'error', failure: { code: 'ACCOUNT_SIGN_IN_REQUIRED' } },
  })
  expect((await app.ctx.deepseekAccount.getState()).status).toBe('signed-out')
  expect(await app.ctx.deepseekAccount.getPlatformSession()).toBeNull()
  expect(app.state.inferences).toBe(1)
  expect(app.state.refreshes).toBe(1)
})

it('keeps the login when renewal fails before preparing inference and lets the user try again', async () => {
  const app = await fixture({ expiresIn: 30 })
  await app.login()
  const before = await app.ctx.deepseekAccount.getPlatformSession()
  const request = { provider: 'deepseek-account', model: 'max/qwen3.6-27b', messages: [] }
  app.state.refreshUnavailable = true

  await expect(app.ctx.llm.prepareCall(request)).rejects.toMatchObject({
    code: 'ACCOUNT_REFRESH_FAILED',
    retainUnsentInput: true,
  })
  expect(await app.ctx.deepseekAccount.getPlatformSession()).toEqual(before)
  expect((await app.ctx.deepseekAccount.getState()).status).toBe('credential-stored')
  expect(app.state.inferences).toBe(0)

  app.state.refreshUnavailable = false
  const prepared = await app.ctx.llm.prepareCall(request)
  const chunks: StreamChunk[] = []
  for await (const chunk of prepared.stream({ ...prepared.config, messages: [] })) chunks.push(chunk)
  expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  expect(app.state.inferences).toBe(1)
  expect((await app.ctx.deepseekAccount.getPlatformSession())?.sessionId).toBe(before?.sessionId)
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

it('blocks subsequent free trial inference after HTTP 402 until paid access is confirmed', async () => {
  const app = await fixture()
  await app.login()
  app.state.inferenceTrialCode = 'free_tokens_exhausted'
  app.state.inferenceStatuses.push(402)
  const request = { provider: 'deepseek-account', model: 'max/qwen3.6-27b', messages: [] }
  const collect = async () => {
    const chunks: StreamChunk[] = []
    for await (const chunk of app.ctx.llm.stream(request)) chunks.push(chunk)
    return chunks.at(-1)
  }
  expect(await collect()).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'VERBOO_TRIAL_EXHAUSTED', status: 402 } } })
  expect(await collect()).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'VERBOO_TRIAL_EXHAUSTED' } } })
  expect(app.state.inferences).toBe(1)
  const login = (await app.ctx.deepseekAccount.getPlatformSession())!.sessionId!
  expect(app.ctx.bail('verboo-account/trial-blocks', login, ['other-plan'])).toEqual([{ slug: 'max', reason: 'exhausted' }])
  expect(app.ctx.bail('verboo-account/trial-blocks', login, ['max'])).toEqual([])
  expect(await collect()).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  expect(app.state.inferences).toBe(2)
})

it.each([
  { scenario: 'an ordinary refusal', code: 'PI_AI_ERROR', wireCode: undefined },
  { scenario: 'the trial image limit', code: 'VERBOO_TRIAL_IMAGE_LIMITS_EXCEEDED', wireCode: 'free_tokens_trial_image_limits_exceeded' },
])('allows a corrected request after HTTP 422 for $scenario', async ({ code, wireCode }) => {
  const app = await fixture()
  await app.login()
  app.state.inferenceStatuses.push(422)
  app.state.inferenceTrialCode = wireCode
  const send = async () => {
    const prepared = await app.ctx.llm.prepareCall({ provider: 'deepseek-account', model: 'max/qwen3.6-27b' })
    const chunks: StreamChunk[] = []
    for await (const chunk of prepared.stream({ ...prepared.config, messages: [] })) chunks.push(chunk)
    return chunks.at(-1)
  }
  expect(await send()).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code } } })
  const login = (await app.ctx.deepseekAccount.getPlatformSession())!.sessionId!
  expect(app.ctx.bail('verboo-account/trial-blocks', login)).toEqual([])
  expect(app.state.inferences).toBe(1)
  expect(app.state.dispatchedInferences).toBe(0)
  expect(await send()).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  expect(app.state.inferences).toBe(2)
  expect(app.state.dispatchedInferences).toBe(1)
})

it('allows a shorter request after the Router refuses an oversized trial request', async () => {
  const app = await fixture()
  await app.login()
  app.state.inferenceTrialCode = 'free_tokens_request_too_large'
  app.state.inferenceStatuses.push(422)
  const send = async (value: string) => {
    const chunks: StreamChunk[] = []
    for await (const chunk of app.ctx.llm.stream({
      provider: 'deepseek-account', model: 'max/qwen3.6-27b',
      messages: [{ role: 'user', content: [{ type: 'text', text: value }] }],
    })) chunks.push(chunk)
    return chunks.at(-1)
  }
  expect(await send('long'.repeat(20_000))).toMatchObject({
    type: 'finish', reason: { kind: 'error', failure: { code: 'VERBOO_TRIAL_BALANCE', status: 422, contextReduction: true } },
  })
  expect(app.state.inferences).toBe(1)
  expect(app.state.dispatchedInferences).toBe(0)
  expect(await send('Short corrected task')).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  expect(app.state.inferences).toBe(2)
  expect(app.state.dispatchedInferences).toBe(1)
})

it.each([
  { scenario: 'trial image restriction', status: 409, wireCode: 'free_tokens_trial_image_not_available', code: 'VERBOO_TRIAL_IMAGE_NOT_AVAILABLE', refresh: true },
  { scenario: 'trial model or content restriction', status: 409, wireCode: 'free_tokens_plan_unavailable', code: 'VERBOO_TRIAL_PLAN_UNAVAILABLE', refresh: true },
  { scenario: 'trial authorization conflict', status: 409, wireCode: 'free_tokens_conflict', code: 'VERBOO_TRIAL_AUTHORIZATION_CONFLICT', refresh: true },
  { scenario: 'ordinary conflict', status: 409, wireCode: 'unrelated_conflict', code: 'PI_AI_ERROR' },
  { scenario: 'plain conflict body', status: 409, code: 'PI_AI_ERROR', plain: true },
  { scenario: 'trial code under a different status', status: 422, wireCode: 'free_tokens_plan_unavailable', code: 'PI_AI_ERROR' },
  { scenario: 'trial image limit code under HTTP 409', status: 409, wireCode: 'free_tokens_trial_image_limits_exceeded', code: 'PI_AI_ERROR' },
  { scenario: 'accounting code under HTTP 409', status: 409, wireCode: 'free_tokens_accounting_pending', code: 'PI_AI_ERROR' },
  { scenario: 'legacy client without guidance', status: 409, wireCode: 'free_tokens_conflict', code: 'PI_AI_ERROR', legacy: true },
])('handles $scenario without resending inference', async ({ status, wireCode, code, refresh, plain, legacy }) => {
  const app = await fixture({ catalogMaxAgeMs: 120_000, ...(legacy ? {} : { trialConflictGuidance: true }) })
  await app.login()
  app.state.inferenceStatuses.push(status)
  app.state.inferenceTrialCode = wireCode
  app.state.inferencePlainError = plain ?? false
  const provider = 'deepseek-account'
  const model = app.state.catalogRoute
  const currentName = app.state.catalogName
  const prepared = await app.ctx.llm.prepareCall({ provider, model })
  const catalogReads = () => app.requests.filter(request => request.path === '/router/v1/models').length
  expect(catalogReads()).toBe(1)
  app.state.catalogName = 'Updated model from gateway'
  const observeRetry = vi.fn()
  const observeCatalog = vi.fn()
  app.ctx.on('verboo-account/trial-retry-started', observeRetry)
  app.ctx.on('llm/models-updated', observeCatalog)
  const sessionId = 'trial-conflict-chat' as NonNullable<Parameters<typeof app.ctx.llm.stream>[0]['sessionId']>
  const chunks: StreamChunk[] = []
  for await (const chunk of prepared.stream({ ...prepared.config, messages: [], sessionId })) chunks.push(chunk)

  expect(chunks.filter(chunk => chunk.type === 'finish')).toMatchObject([
    { type: 'finish', reason: { kind: 'error', failure: { code, status } } },
  ])
  const policy = prepared.retryPolicy
  if (policy.mode !== 'normal') throw new Error('Expected the account route to use bounded retries')
  expect(policy.retryableCodes).not.toContain(code)
  expect(observeRetry).not.toHaveBeenCalled()
  if (refresh) expect(observeCatalog).toHaveBeenCalledExactlyOnceWith(provider)
  else expect(observeCatalog).not.toHaveBeenCalled()
  expect(catalogReads()).toBe(1)
  const login = (await app.ctx.deepseekAccount.getPlatformSession())!.sessionId!
  expect(app.ctx.bail('verboo-account/trial-blocks', login)).toEqual([])
  expect(await app.ctx.llm.listModels(provider)).toMatchObject([
    { id: model, name: refresh ? app.state.catalogName : currentName },
  ])
  expect(catalogReads()).toBe(refresh ? 2 : 1)
  expect(app.state.inferences).toBe(1)
  expect(app.state.dispatchedInferences).toBe(0)
  expect(app.state.refreshes).toBe(0)
})

it('retains the last catalog when a trial conflict is followed by a transient catalog outage', async () => {
  const app = await fixture({ catalogMaxAgeMs: 120_000, trialConflictGuidance: true })
  await app.login()
  const provider = 'deepseek-account'
  const previous = await app.ctx.llm.listModels(provider)
  app.state.inferenceStatuses.push(409)
  app.state.inferenceTrialCode = 'free_tokens_conflict'
  const prepared = await app.ctx.llm.prepareCall({ provider, model: app.state.catalogRoute })
  const chunks: StreamChunk[] = []
  for await (const chunk of prepared.stream({ ...prepared.config, messages: [] })) chunks.push(chunk)
  expect(chunks.at(-1)).toMatchObject({
    type: 'finish', reason: { kind: 'error', failure: { code: 'VERBOO_TRIAL_AUTHORIZATION_CONFLICT' } },
  })
  app.state.catalogFailures = 3

  expect(await app.ctx.llm.listModels(provider)).toEqual(previous)
  expect(app.requests.filter(request => request.path === '/router/v1/models')).toHaveLength(4)
  expect(app.state.inferences).toBe(1)
  expect(app.state.refreshes).toBe(0)
})

it('waits and retries a confirmed pending-usage refusal in the same stream', async () => {
  const app = await fixture()
  await app.login()
  app.state.inferenceStatuses.push(503)
  app.state.inferenceRetryVeto = true
  app.state.inferenceTrialCode = 'free_tokens_accounting_pending'
  const start = performance.now()
  const observeRetry = vi.fn()
  app.ctx.on('verboo-account/trial-retry-started', observeRetry)
  const sessionId = 'test-session' as NonNullable<Parameters<typeof app.ctx.llm.stream>[0]['sessionId']>
  const prepared = await app.ctx.llm.prepareCall({ provider: 'deepseek-account', model: 'max/qwen3.6-27b' })
  const chunks: StreamChunk[] = []
  for await (const chunk of prepared.stream({ ...prepared.config, messages: [], sessionId })) chunks.push(chunk)
  expect(observeRetry).toHaveBeenCalledExactlyOnceWith(sessionId)
  expect(performance.now() - start).toBeGreaterThanOrEqual(1950)
  expect(app.state.inferences).toBe(2)
  expect(chunks.filter(chunk => chunk.type === 'finish')).toMatchObject([{ type: 'finish', reason: { kind: 'stop' } }])
})

it.each([
  { alternative: 'max/qwen3.6-27b', included: true, offersPlan: true },
  { alternative: 'max/qwen3.6-27b', included: false, offersPlan: false },
  { alternative: 'max/other-model', included: true, offersPlan: false },
])('handles a blocked Pro route with an alternative $alternative (included=$included)', async ({ alternative, included, offersPlan }) => {
  const app = await fixture({ trialConflictGuidance: true, trialAccountingRetryMs: 10 })
  await app.login()
  const provider = 'deepseek-account'
  app.state.catalogRoute = 'pro/qwen3.6-27b'
  app.state.catalogAlternatives.push({ id: alternative, included_access: included })
  app.state.inferenceTrialCode = 'free_tokens_accounting_pending'
  app.state.inferenceStatuses.push(503)
  const observeCatalog = vi.fn()
  app.ctx.on('llm/models-updated', observeCatalog)
  const sessionId = 'mixed-plan-chat' as NonNullable<Parameters<typeof app.ctx.llm.stream>[0]['sessionId']>
  const collect = async (model: string) => {
    const chunks: StreamChunk[] = []
    for await (const chunk of app.ctx.llm.stream({
      provider, model, sessionId,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Keep this message' }] }],
    })) chunks.push(chunk)
    return chunks.at(-1)
  }

  const end = await collect(app.state.catalogRoute)
  expect(observeCatalog).toHaveBeenCalledExactlyOnceWith(provider)
  if (offersPlan) {
    expect(end).toMatchObject({ type: 'finish', reason: {
      kind: 'error', failure: { code: 'VERBOO_TRIAL_PLAN_ALTERNATIVE', status: 503 },
    } })
    expect(app.state.inferences).toBe(1)
    expect(app.state.dispatchedInferences).toBe(0)
    expect(await collect(alternative)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  } else {
    expect(end).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  }
  const sent = app.requests.filter(request => request.path === '/router/v1/chat/completions')
  const bodies = sent.map((request): unknown => JSON.parse(request.body))
  expect(bodies).toMatchObject([
    { model: app.state.catalogRoute, messages: [{ role: 'user', content: 'Keep this message' }] },
    { model: offersPlan ? alternative : app.state.catalogRoute, messages: [{ role: 'user', content: 'Keep this message' }] },
  ])
  expect(app.state.dispatchedInferences).toBe(1)
})

it('recovers the Desktop trial after six refusals without switching to an available paid route', async () => {
  const app = await fixture({
    trialConflictGuidance: true, trialAccountingRetryMs: 10, trialAccountingResumeWindowMs: 2_500,
  })
  await app.login()
  app.state.catalogRoute = 'pro/qwen3.6-27b'
  app.state.catalogAlternatives.push({ id: 'max/qwen3.6-27b', included_access: true })
  app.state.inferenceTrialCode = 'free_tokens_accounting_pending'
  app.state.inferenceStatuses.push(503, 503, 503, 503, 503, 503)
  app.state.inferenceRetryVeto = true
  const accountRetryStarted = vi.fn()
  app.ctx.on('verboo-account/trial-retry-started', accountRetryStarted)
  const sessionId = 'silent-desktop-trial' as NonNullable<Parameters<typeof app.ctx.llm.stream>[0]['sessionId']>
  const chunks: StreamChunk[] = []
  for await (const chunk of app.ctx.llm.stream({
    provider: 'deepseek-account', model: app.state.catalogRoute, sessionId,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Keep this message' }] }],
  })) chunks.push(chunk)

  expect(chunks.filter(chunk => chunk.type === 'finish')).toMatchObject([{ type: 'finish', reason: { kind: 'stop' } }])
  expect(accountRetryStarted).toHaveBeenCalledExactlyOnceWith(sessionId)
  expect(app.state.inferences).toBe(7)
  expect(app.state.dispatchedInferences).toBe(1)
  const attempts = app.requests.filter(request => request.path === '/router/v1/chat/completions')
  expect(attempts).toHaveLength(7)
  for (const attempt of attempts) {
    const body: unknown = JSON.parse(attempt.body)
    expect(body).toMatchObject({ model: app.state.catalogRoute })
  }
})

it('uses complete image limits only for the advertised trial route', async () => {
  const app = await fixture()
  await app.login()
  const provider = 'deepseek-account'
  const trial = 'pro/trial-vision'
  const incomplete = 'pro/partial-vision'
  const included = 'pro/included-vision'
  const limits = { vision: true, trial_image_max_count: 2, trial_image_max_side: 1024 }
  app.state.catalogAlternatives.push(
    { id: trial, trial_only: true, ...limits },
    { id: incomplete, trial_only: true, vision: true, trial_image_max_side: 1024 },
    { id: included, included_access: true, ...limits },
  )
  await app.ctx.llm.listModels(provider)
  type Image = Parameters<typeof app.ctx.llm.imageRequestTarget>[2]
  const image: Image = {
    attachmentId: `sha256:${'a'.repeat(64)}` as Image['attachmentId'],
    mediaType: 'image/png', bytes: 1, width: 2048, height: 128,
  }
  expect(app.ctx.llm.imageRequestTarget(provider, trial, image)).toMatchObject({ width: 1024, height: 64 })
  for (const model of [incomplete, included]) {
    expect(app.ctx.llm.imageRequestTarget(provider, model, image)).toMatchObject({ width: 2048, height: 128 })
  }
  expect(app.state.inferences).toBe(0)
})

it('removes a trial route after an active plan is confirmed and keeps already prepared turns from sending', async () => {
  const app = await fixture({ hideTrialForSubscribers: true })
  await app.login()
  const provider = 'deepseek-account'
  const trial = 'pro/qwen3.6-27b'
  app.state.catalogAlternatives.push({ id: trial, trial_only: true })

  expect(await app.ctx.llm.listModels(provider)).toMatchObject([
    { id: app.state.catalogRoute }, { id: trial },
  ])
  const old = await app.ctx.llm.prepareCall({ provider, model: trial })
  app.state.catalogHasPlan = true
  const sessionId = (await app.ctx.deepseekAccount.getPlatformSession())?.sessionId
  if (sessionId === undefined) throw new Error('Expected a Verboo session')
  const updated = vi.fn()
  app.ctx.on('llm/models-updated', updated)
  app.ctx.emit('verboo-account/trial-plan-status', sessionId, true)
  expect(updated).toHaveBeenCalledExactlyOnceWith(provider)
  expect(await app.ctx.llm.listModels(provider)).toMatchObject([{ id: app.state.catalogRoute }])
  await expect(app.ctx.llm.prepareCall({ provider, model: trial })).rejects.toMatchObject({
    code: 'UNKNOWN_MODEL', retainUnsentInput: true,
  })

  const chunks: StreamChunk[] = []
  for await (const chunk of old.stream({ ...old.config, messages: [] })) chunks.push(chunk)
  expect(chunks.at(-1)).toMatchObject({
    type: 'finish', reason: { kind: 'error', failure: { code: 'UNKNOWN_MODEL' } },
  })
  expect(app.state.inferences).toBe(0)

  const paid = await app.ctx.llm.prepareCall({ provider, model: app.state.catalogRoute })
  const paidChunks: StreamChunk[] = []
  for await (const chunk of paid.stream({ ...paid.config, messages: [] })) paidChunks.push(chunk)
  expect(paidChunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  expect(app.state.dispatchedInferences).toBe(1)
})

const accountingFixtureURL = process.env.VERBOO_DESKTOP_TRIAL_TEST_URL
it.skipIf(!accountingFixtureURL)('resumes through the PostgreSQL trial accounting fixture', async () => {
  if (!accountingFixtureURL) throw new Error('Missing loopback accounting fixture')
  const url = new URL(accountingFixtureURL)
  expect(url.protocol).toBe('http:')
  expect(url.hostname).toBe('127.0.0.1')
  const app = await fixture({
    routerBaseURL: accountingFixtureURL, trialAccountingRetryMs: 10, trialAccountingResumeWindowMs: 1000,
  })
  await app.login()
  const sessionId = 'resume-accounting-chat' as NonNullable<Parameters<typeof app.ctx.llm.stream>[0]['sessionId']>
  const prepared = await app.ctx.llm.prepareCall({ provider: 'deepseek-account', model: 'max/qwen3.6-27b' })
  const chunks: StreamChunk[] = []
  for await (const chunk of prepared.stream({
    ...prepared.config, sessionId, messages: [{ role: 'user', content: [{ type: 'text', text: 'Resume this message' }] }],
  })) chunks.push(chunk)
  if (process.env.VERBOO_DESKTOP_TRIAL_TEST_INTERRUPTED === '1') {
    const code = 'VERBOO_TRIAL_RESUME_UNCONFIRMED'
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code } } })
    const policy = prepared.retryPolicy
    if (policy.mode !== 'normal') throw new Error('Expected the account route to use bounded retries')
    expect(policy.retryableCodes).not.toContain(code)
  } else {
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'Resposta local' }))
    expect(chunks.find(chunk => chunk.type === 'usage')).toMatchObject({ usage: { inputTokens: 4, outputTokens: 3 } })
  }
})

it('stops after two retries when trial usage is still pending', async () => {
  const app = await fixture({ trialAccountingRetryMs: 10 })
  await app.login()
  app.state.inferenceStatus = 503
  app.state.inferenceRetryVeto = true
  app.state.inferenceTrialCode = 'free_tokens_accounting_pending'
  const prepared = await app.ctx.llm.prepareCall({ provider: 'deepseek-account', model: 'max/qwen3.6-27b' })
  const chunks: StreamChunk[] = []
  for await (const chunk of prepared.stream({ ...prepared.config, messages: [] })) chunks.push(chunk)
  expect(app.state.inferences).toBe(3)
  expect(chunks.filter(chunk => chunk.type === 'finish')).toMatchObject([{
    type: 'finish', reason: { kind: 'error', failure: { code: 'VERBOO_TRIAL_ACCOUNTING_PENDING', status: 503 } },
  }])
})

it('does not burst background retries when the trial accounting cooldown exceeds its wait', async () => {
  const app = await fixture({ trialAccountingRetryMs: 10 })
  await app.login()
  app.state.inferenceStatus = 503
  app.state.inferenceRetryVeto = true
  app.state.inferenceTrialCode = 'free_tokens_accounting_pending'
  app.state.inferenceRetryAfter = '60'
  const prepared = await app.ctx.llm.prepareCall({ provider: 'deepseek-account', model: 'max/qwen3.6-27b' })
  const chunks: StreamChunk[] = []
  for await (const chunk of prepared.stream({ ...prepared.config, messages: [] })) chunks.push(chunk)
  expect(app.state.inferences).toBe(1)
  expect(chunks.filter(chunk => chunk.type === 'finish')).toMatchObject([{
    type: 'finish', reason: { kind: 'error', failure: { code: 'VERBOO_TRIAL_ACCOUNTING_PENDING', status: 503 } },
  }])
})

it('resumes the same chat payload after the two standard trial retries with one provider dispatch', async () => {
  const app = await fixture({ trialAccountingRetryMs: 10, trialAccountingResumeWindowMs: 1_000 })
  await app.login()
  app.state.inferenceStatuses.push(503, 503, 503)
  app.state.inferenceTrialCode = 'free_tokens_accounting_pending'
  app.state.inferenceRetryVeto = true
  const observeRetry = vi.fn()
  app.ctx.on('verboo-account/trial-retry-started', observeRetry)
  const sessionId = 'resume-chat' as NonNullable<Parameters<typeof app.ctx.llm.stream>[0]['sessionId']>
  const prepared = await app.ctx.llm.prepareCall({ provider: 'deepseek-account', model: 'max/qwen3.6-27b' })
  const chunks: StreamChunk[] = []
  for await (const chunk of prepared.stream({
    ...prepared.config,
    sessionId,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Resume this message' }] }],
  })) chunks.push(chunk)

  const sent = app.requests.filter(request => request.path === '/router/v1/chat/completions')
  expect(sent).toHaveLength(4)
  expect(new Set(sent.map(request => request.body)).size).toBe(1)
  expect(sent[0]?.body).toContain('Resume this message')
  expect(app.state.dispatchedInferences).toBe(1)
  expect(observeRetry).toHaveBeenCalledExactlyOnceWith(sessionId)
  expect(chunks).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'Olá Verboo' }))
  expect(chunks.filter(chunk => chunk.type === 'finish')).toMatchObject([{ type: 'finish', reason: { kind: 'stop' } }])
})

it.each([
  { scenario: 'a malformed admitted stream', status: 200, mode: 'malformed', dispatched: 1 },
  { scenario: 'an ambiguous gateway failure', status: 502, mode: 'gateway', dispatched: 0 },
  { scenario: 'a context overflow in the admitted stream', status: 200, mode: 'context-overflow', dispatched: 1 },
])('keeps $scenario after trial resume terminal without offering an agent retry', async ({ status, mode, dispatched }) => {
  const app = await fixture({ trialAccountingRetryMs: 10, trialAccountingResumeWindowMs: 1_000 })
  await app.login()
  app.state.inferenceTrialCode = 'free_tokens_accounting_pending'
  app.state.inferenceMalformed = mode === 'malformed'
  app.state.inferenceContextOverflow = mode === 'context-overflow'
  const sessionId = 'resume-malformed-chat' as NonNullable<Parameters<typeof app.ctx.llm.stream>[0]['sessionId']>
  const collect = async () => {
    const prepared = await app.ctx.llm.prepareCall({ provider: 'deepseek-account', model: 'max/qwen3.6-27b' })
    const chunks: StreamChunk[] = []
    for await (const chunk of prepared.stream({ ...prepared.config, messages: [], sessionId })) chunks.push(chunk)
    return { terminal: chunks.at(-1), policy: prepared.retryPolicy }
  }

  if (mode === 'context-overflow') {
    expect((await collect()).terminal).toMatchObject({
      type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED' } },
    })
  }
  const before = { requests: app.state.inferences, dispatched: app.state.dispatchedInferences }
  app.state.inferenceStatuses.push(503, status)
  const { terminal, policy } = await collect()
  if (terminal?.type !== 'finish' || terminal.reason.kind !== 'error')
    throw new Error('Expected a terminal error after the resumed request')
  if (policy.mode !== 'normal') throw new Error('Expected the account route to use bounded retries')
  expect(terminal.reason.failure.code).toBe('VERBOO_TRIAL_RESUME_UNCONFIRMED')
  expect(policy.retryableCodes).not.toContain(terminal.reason.failure.code)
  expect(app.state.inferences - before.requests).toBe(2)
  expect(app.state.dispatchedInferences - before.dispatched).toBe(dispatched)
})

it('honors the Router retry delay without exceeding the chat wait window', async () => {
  const app = await fixture({ trialAccountingRetryMs: 10, trialAccountingResumeWindowMs: 2_000 })
  await app.login()
  app.state.inferenceStatuses.push(503)
  app.state.inferenceTrialCode = 'free_tokens_accounting_pending'
  app.state.inferenceRetryVeto = true
  app.state.inferenceRetryAfter = '1'
  const sessionId = 'trial-retry-after' as NonNullable<Parameters<typeof app.ctx.llm.stream>[0]['sessionId']>
  const collect = async () => {
    const chunks: StreamChunk[] = []
    for await (const chunk of app.ctx.llm.stream({
      provider: 'deepseek-account', model: 'max/qwen3.6-27b', messages: [], sessionId,
    })) chunks.push(chunk)
    return chunks.at(-1)
  }

  const start = performance.now()
  expect(await collect()).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  expect(performance.now() - start).toBeGreaterThanOrEqual(950)
  expect(app.state.inferences).toBe(2)

  app.state.inferenceStatus = 503
  app.state.inferenceRetryAfter = '60'
  expect(await collect()).toMatchObject({
    type: 'finish', reason: { kind: 'error', failure: { code: 'VERBOO_TRIAL_ACCOUNTING_PENDING', status: 503 } },
  })
  expect(app.state.inferences).toBe(3)
  expect(app.state.dispatchedInferences).toBe(1)
})

it.each([
  { interactive: true, attempts: 8 },
  { interactive: false, attempts: 3 },
])('bounds persistent accounting refusals to $attempts requests for interactive=$interactive', async ({ interactive, attempts }) => {
  const app = await fixture({ trialAccountingRetryMs: 10, trialAccountingResumeWindowMs: 1_000 })
  await app.login()
  app.state.inferenceStatus = 503
  app.state.inferenceTrialCode = 'free_tokens_accounting_pending'
  app.state.inferenceRetryVeto = true
  const sessionId = 'bounded-resume-chat' as NonNullable<Parameters<typeof app.ctx.llm.stream>[0]['sessionId']>
  const prepared = await app.ctx.llm.prepareCall({ provider: 'deepseek-account', model: 'max/qwen3.6-27b' })
  const chunks: StreamChunk[] = []
  for await (const chunk of prepared.stream({
    ...prepared.config, messages: [], ...(interactive ? { sessionId } : {}),
  })) chunks.push(chunk)

  expect(app.state.inferences).toBe(attempts)
  expect(app.state.dispatchedInferences).toBe(0)
  expect(chunks.filter(chunk => chunk.type === 'finish')).toMatchObject([{
    type: 'finish', reason: { kind: 'error', failure: { code: 'VERBOO_TRIAL_ACCOUNTING_PENDING', status: 503 } },
  }])
})

it('does not spend another auxiliary request while the Router has paused accounting', async () => {
  const app = await fixture({ trialAccountingRetryMs: 10 })
  await app.login()
  app.state.inferenceStatus = 503
  app.state.inferenceTrialCode = 'free_tokens_accounting_pending'
  app.state.inferenceRetryVeto = true
  app.state.inferenceRetryAfter = '10'
  const chunks: StreamChunk[] = []
  for await (const chunk of app.ctx.llm.stream({
    provider: 'deepseek-account', model: 'max/qwen3.6-27b', messages: [],
  })) chunks.push(chunk)
  expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: {
    code: 'VERBOO_TRIAL_ACCOUNTING_PENDING', status: 503, providerRetryAfterMs: 10_000,
  } } })
  expect(chunks.every(chunk => chunk.type === 'finish' || chunk.type === 'usage')).toBe(true)
  expect(app.state.inferences).toBe(1)
  expect(app.state.dispatchedInferences).toBe(0)
})

it('cancels the wait after an accounting refusal without a second inference', async () => {
  const app = await fixture()
  await app.login()
  app.state.inferenceStatuses.push(503)
  app.state.inferenceTrialCode = 'free_tokens_accounting_pending'
  const cancellation = new AbortController()
  const work = async () => {
    const chunks: StreamChunk[] = []
    for await (const chunk of app.ctx.llm.stream({
      provider: 'deepseek-account', model: 'max/qwen3.6-27b', messages: [], signal: cancellation.signal,
    })) chunks.push(chunk)
    return chunks.at(-1)
  }
  const outcome = work()
  await until(async () => app.state.inferences === 1)
  await delay(150)
  cancellation.abort()
  expect(await outcome).toMatchObject({ type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED' } } })
  expect(app.state.inferences).toBe(1)
})

it('cancels the extended trial wait before dispatching the queued retry', async () => {
  const app = await fixture({ trialAccountingRetryMs: 100, trialAccountingResumeWindowMs: 2_000 })
  await app.login()
  app.state.inferenceStatus = 503
  app.state.inferenceTrialCode = 'free_tokens_accounting_pending'
  app.state.inferenceRetryVeto = true
  const sessionId = 'cancel-resume-chat' as NonNullable<Parameters<typeof app.ctx.llm.stream>[0]['sessionId']>
  const cancellation = new AbortController()
  const work = async () => {
    const chunks: StreamChunk[] = []
    for await (const chunk of app.ctx.llm.stream({
      provider: 'deepseek-account', model: 'max/qwen3.6-27b', messages: [], sessionId, signal: cancellation.signal,
    })) chunks.push(chunk)
    return chunks.at(-1)
  }
  const outcome = work()
  await until(async () => app.state.inferences >= 3)
  cancellation.abort()
  expect(await outcome).toMatchObject({ type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED' } } })
  expect(app.state.inferences).toBe(3)
  expect(app.state.dispatchedInferences).toBe(0)
})

it('stops a queued trial retry when the initiating login ends', async () => {
  const app = await fixture({ trialAccountingRetryMs: 10, trialAccountingResumeWindowMs: 2_000 })
  await app.login()
  app.state.inferenceStatuses.push(503)
  app.state.inferenceTrialCode = 'free_tokens_accounting_pending'
  app.state.inferenceRetryVeto = true
  const account = app.ctx.deepseekAccount
  const getPlatformSession = account.getPlatformSession.bind(account)
  let loginEnded = false
  vi.spyOn(account, 'getPlatformSession').mockImplementation(() => loginEnded ? Promise.resolve(null) : getPlatformSession())
  app.ctx.on('verboo-account/trial-retry-started', () => { loginEnded = true })
  const sessionId = 'sign-out-resume-chat' as NonNullable<Parameters<typeof app.ctx.llm.stream>[0]['sessionId']>
  let terminal: StreamChunk | undefined
  for await (const chunk of app.ctx.llm.stream({
    provider: 'deepseek-account', model: 'max/qwen3.6-27b', messages: [], sessionId,
  })) terminal = chunk
  expect(terminal).toMatchObject({
    type: 'finish', reason: { kind: 'error', failure: { code: 'ACCOUNT_SIGN_IN_REQUIRED' } },
  })
  expect(app.state.inferences).toBe(1)
  expect(app.state.dispatchedInferences).toBe(0)
})

it('rechecks the trial login after authenticating a queued retry and before its HTTP request', async () => {
  const app = await fixture({ trialAccountingRetryMs: 10, trialAccountingResumeWindowMs: 2_000 })
  await app.login()
  app.state.inferenceStatuses.push(503)
  app.state.inferenceTrialCode = 'free_tokens_accounting_pending'
  app.state.inferenceRetryVeto = true
  const sessionId = 'dispatch-guard-resume-chat' as NonNullable<Parameters<typeof app.ctx.llm.stream>[0]['sessionId']>
  const prepared = await app.ctx.llm.prepareCall({ provider: 'deepseek-account', model: 'max/qwen3.6-27b' })
  const account = app.ctx.deepseekAccount
  const resolveToken = account.resolveToken.bind(account)
  const getPlatformSession = account.getPlatformSession.bind(account)
  let retryStarted = false
  let retryTokenRead = false
  let sessionReadsAfterToken = 0
  app.ctx.on('verboo-account/trial-retry-started', () => { retryStarted = true })
  vi.spyOn(account, 'resolveToken').mockImplementation(async (url) => {
    const token = await resolveToken(url)
    if (retryStarted) retryTokenRead = true
    return token
  })
  vi.spyOn(account, 'getPlatformSession').mockImplementation(async () => {
    // The first session read after resolving the token validates it. Sign out
    // during the next read so only the final dispatch check can stop this POST.
    if (retryTokenRead && ++sessionReadsAfterToken === 2) await account.signOut(metadata)
    return getPlatformSession()
  })

  const chunks: StreamChunk[] = []
  for await (const chunk of prepared.stream({ ...prepared.config, messages: [], sessionId })) chunks.push(chunk)
  expect(sessionReadsAfterToken).toBe(2)
  expect(chunks.at(-1)).toMatchObject({
    type: 'finish', reason: { kind: 'error', failure: { code: 'ACCOUNT_SIGN_IN_REQUIRED' } },
  })
  expect(app.state.inferences).toBe(1)
  expect(app.state.dispatchedInferences).toBe(0)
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
