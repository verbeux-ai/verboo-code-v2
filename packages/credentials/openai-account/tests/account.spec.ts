/**
 * The account service: what a login reports, how a token is renewed, and the
 * guarantees that keep a token out of every observable surface.
 */
import { createHash } from 'node:crypto'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import * as AccountProduct from '../src/index.ts'
import { OpenAiAccount, claimsOf, pkcePair } from '../src/account.ts'
import { AccountRequestError } from '../src/http.ts'
import { GrantVault, type SecretKeyStore } from '../src/vault.ts'

vi.mock('node:fs/promises', { spy: true })

/** Build one unsigned JWT whose payload carries the given claims. */
function jwt(payload: unknown): string {
  const encode = (value: unknown): string => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
  return `${encode({ alg: 'none' })}.${encode(payload)}.signature`
}

/** The plan block the [OI] ID token nests its facts under. */
const AUTH_CLAIMS = 'https://api.openai.com/auth'

/** A token response naming a team plan that runs for a year. */
function tokenResponse(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const exp = Math.floor(Date.now() / 1000) + 3600
  return {
    access_token: 'access-token-value',
    refresh_token: 'refresh-token-value',
    expires_in: 3600,
    id_token: jwt({
      exp,
      [AUTH_CLAIMS]: {
        chatgpt_account_id: 'account-1',
        chatgpt_plan_type: 'team',
        chatgpt_subscription_active_until: '2027-03-12T00:00:00+00:00',
      },
    }),
    ...overrides,
  }
}

/** An in-memory credential store so the vault never touches the OS keyring. */
function memoryStore(): { getSecret(): Promise<number[] | null>; setSecret(secret: Uint8Array): Promise<void> } {
  let value: number[] | null = null
  return {
    getSecret: async () => value,
    setSecret: async (secret) => { value = [...secret] },
  }
}

/** One isolated application home per fixture. */
const contexts: Context[] = []
const homes: string[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true })
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** Mount the account service with a stubbed transport and an in-memory vault. */
async function harness(
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
  options: { home?: string; keyStore?: SecretKeyStore } = {},
): Promise<OpenAiAccount> {
  const ctx = new Context()
  const home = options.home ?? await mkdtemp(join(tmpdir(), 'openai-account-test-'))
  if (options.home === undefined) homes.push(home)
  ctx.provide('launchEnvironment', createLaunchEnvironmentSnapshot([{ source: 'process', values: { DSH_HOME: home } }]))
  contexts.push(ctx)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(input instanceof URL ? input.href : input instanceof Request ? input.url : input, init ?? {})))
  // Not prepared here: the service must create the key on its first write, as a
  // fresh installation does.
  const vault = new GrantVault('https://auth.openai.com/oauth/token', home, options.keyStore ?? memoryStore())
  const service = new OpenAiAccount(ctx, {}, vault)
  await ctx.plugin({ apply: () => undefined })
  return service
}

/** Use the shipped Remote plugin and its loopback route without opening a browser. */
async function loginHarness() {
  const home = await mkdtemp(join(tmpdir(), 'openai-account-remote-'))
  homes.push(home)
  const ctx = new Context()
  contexts.push(ctx)
  ctx.provide('launchEnvironment', createLaunchEnvironmentSnapshot([{ source: 'process', values: { DSH_HOME: home } }]))
  await ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yml'), watch: false })
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await ctx.plugin(AccountProduct)

  const login: unknown = ctx.get('openaiAccountLogin')
  if (!(login instanceof AccountProduct.OpenAiAccountLogin)) throw new Error('OpenAI login surface is not mounted')
  const callback = new URL(`http://127.0.0.1:${ctx.webServer.port}/auth/callback`)
  return { ctx, login, callback, account: ctx.get('openaiAccount')! }
}

describe('ID token claims', () => {
  it('reads the plan facts the login already carries, without a second request', () => {
    const claims = claimsOf(jwt({
      exp: 1_800_000_000,
      [AUTH_CLAIMS]: {
        chatgpt_account_id: 'account-1',
        chatgpt_plan_type: 'team',
        chatgpt_subscription_active_until: '2027-03-12T00:00:00+00:00',
      },
    }))
    expect(claims).toEqual({
      accountId: 'account-1',
      planType: 'team',
      activeUntil: '2027-03-12T00:00:00+00:00',
      expiresAt: 1_800_000_000_000,
    })
  })

  it('reports no facts for a token this build cannot decode, instead of failing the login', () => {
    expect(claimsOf('not-a-jwt')).toEqual({})
    expect(claimsOf('a.%%%.c')).toEqual({})
    expect(claimsOf(jwt(null))).toEqual({})
    expect(claimsOf(jwt({}))).toEqual({})
    expect(claimsOf(jwt({ exp: 1 }))).toEqual({ expiresAt: 1000 })
  })
})

describe('PKCE', () => {
  it('derives the S256 challenge from the verifier it keeps', () => {
    const pair = pkcePair()
    expect(createHash('sha256').update(pair.verifier).digest('base64url')).toBe(pair.challenge)
  })

  it('issues a distinct verifier per login', () => {
    expect(pkcePair().verifier).not.toBe(pkcePair().verifier)
  })
})

describe('login', () => {
  it('serves the shipped callback and keeps provider error text out of its response', async () => {
    const { login, callback } = await loginHarness()
    const signal = new AbortController().signal
    const request = login.beginLogin(callback.href, signal)
    const state = new URL(request.url).searchParams.get('state')!
    const stopped = expect(login.awaitLogin(request.handle, signal)).rejects.toThrow('ended before authorization')
    callback.search = new URLSearchParams({ error_description: 'Unmatched provider detail' }).toString()
    const unmatched = await fetch(callback)
    expect(unmatched.status).toBe(400)
    expect(await unmatched.text()).not.toContain('Unmatched provider detail')
    callback.search = new URLSearchParams({ state, error: 'access_denied', error_description: '<em>Provider detail</em>' }).toString()
    const rejected = await fetch(callback)
    expect(rejected.status).toBe(400)
    expect(rejected.headers.get('cache-control')).toBe('no-store')
    const failure = await rejected.text()
    expect(failure).toContain('The authorization provider declined the sign-in.')
    expect(failure).not.toContain('Provider detail')
    await stopped

    callback.search = new URLSearchParams({ state, code: 'fixture-code' }).toString()
    const inactive = await fetch(callback)
    expect(inactive.status).toBe(400)
    expect(await inactive.text()).toContain('did not belong to a sign-in this app started')
    callback.search = ''
    const next = login.beginLogin(callback.href, signal)
    callback.search = new URLSearchParams({ state: new URL(next.url).searchParams.get('state')!, code: 'fixture-code' }).toString()
    const accepted = await fetch(callback)
    expect(accepted.status).toBe(200)
    expect(await accepted.text()).toContain('Signed in')
  })

  it('redeems an accepted callback once across concurrent waits', async () => {
    const { login, callback, account } = await loginHarness()
    const signal = new AbortController().signal
    const complete = vi.spyOn(account, 'complete').mockResolvedValue({ signedIn: true, planType: 'team' })
    const started = login.beginLogin(callback.href, signal)
    const state = new URL(started.url).searchParams.get('state')!
    const first = login.awaitLogin(started.handle, signal)
    const second = login.awaitLogin(started.handle, signal)
    const results = Promise.allSettled([first, second])
    expect(login.acceptCallback(state, 'fixture-code')).toBe(true)
    expect(login.acceptCallback(state, 'repeated-code')).toBe(false)
    const [accepted, rejected] = await results
    expect(accepted).toEqual({ status: 'fulfilled', value: { signedIn: true, planType: 'team' } })
    expect(rejected.status).toBe('rejected')
    if (rejected.status === 'rejected') {
      expect(String(rejected.reason)).toContain('unknown or expired sign-in')
    }
    expect(complete).toHaveBeenCalledExactlyOnceWith('fixture-code', expect.any(String), callback.href, signal)
    await expect(login.completeLogin(started.handle, 'fixture-code', signal)).rejects.toThrow('unknown or expired sign-in')
  })

  it('cancels a disconnected wait and accepts the callback from a subsequent wait on that attempt', async () => {
    const { login, callback, account } = await loginHarness()
    const disconnected = new AbortController()
    const complete = vi.spyOn(account, 'complete').mockResolvedValue({ signedIn: true })
    const started = login.beginLogin(callback.href, disconnected.signal)
    const pending = expect(login.awaitLogin(started.handle, disconnected.signal)).rejects.toMatchObject({ name: 'AbortError' })
    disconnected.abort()
    await pending
    expect(complete).not.toHaveBeenCalled()
    await expect(login.completeLogin(started.handle, 'fixture-code', disconnected.signal)).rejects.toMatchObject({ name: 'AbortError' })
    const state = new URL(started.url).searchParams.get('state')!
    expect(login.acceptCallback(state, 'fixture-code')).toBe(true)
    const signal = new AbortController().signal
    await expect(login.awaitLogin(started.handle, signal)).resolves.toEqual({ signedIn: true })
    expect(complete).toHaveBeenCalledOnce()
  })

  it('settles waiting clients at the deadline and prunes abandoned attempts', async () => {
    const { login, callback, account } = await loginHarness()
    const signal = new AbortController().signal
    const startedAt = Date.now()
    const now = vi.spyOn(Date, 'now').mockReturnValue(startedAt)
    const complete = vi.spyOn(account, 'complete')
    const waiting = login.beginLogin(callback.href, signal)
    const abandoned = login.beginLogin(callback.href, signal)
    now.mockReturnValue(startedAt + 299_995)
    await expect(login.awaitLogin(waiting.handle, signal)).rejects.toThrow('ended before authorization')
    now.mockReturnValue(startedAt + 300_001)
    await expect(login.awaitLogin(abandoned.handle, signal)).rejects.toThrow('unknown or expired sign-in')
    expect(login.acceptCallback(new URL(abandoned.url).searchParams.get('state')!, 'late-code')).toBe(false)
    login.beginLogin(callback.href, signal)
    expect(complete).not.toHaveBeenCalled()
  })

  it('stops a pending wait on plugin disposal and relays account status and sign-out', async () => {
    const { ctx, login, callback, account } = await loginHarness()
    const signOut = vi.spyOn(account, 'signOut').mockResolvedValue(undefined)
    const signal = new AbortController().signal
    await expect(login.status()).resolves.toEqual({ signedIn: false })
    await login.signOut()
    expect(signOut).toHaveBeenCalledOnce()
    const started = login.beginLogin(callback.href, signal)
    const expecting = expect(login.awaitLogin(started.handle, signal)).rejects.toThrow('ended before authorization')
    await ctx.fiber.dispose()
    await expecting
    await expect(login.status()).rejects.toThrow('the account service is not mounted')
  })

  it('addresses the authorization endpoint with the Codex-compatible parameters', async () => {
    const service = await harness(() => new Response('{}'))
    const { url } = service.begin('http://127.0.0.1:1234/callback', new AbortController().signal)
    const parsed = new URL(url)
    expect(parsed.origin + parsed.pathname).toBe('https://auth.openai.com/oauth/authorize')
    expect(parsed.searchParams.get('response_type')).toBe('code')
    expect(parsed.searchParams.get('code_challenge_method')).toBe('S256')
    expect(parsed.searchParams.get('scope')).toContain('offline_access')
    expect(parsed.searchParams.get('originator')).toBe('codex_cli_rs')
  })

  it('persists the grant and reports the plan the token names', async () => {
    const service = await harness(() => new Response(JSON.stringify(tokenResponse()), { status: 200 }))
    const status = await service.complete('code', 'verifier', 'http://127.0.0.1:1234/callback', new AbortController().signal)
    expect(status).toEqual({
      signedIn: true,
      planType: 'team',
      accountId: 'account-1',
      activeUntil: '2027-03-12T00:00:00+00:00',
    })
  })

  it('reports signed out before any login', async () => {
    const service = await harness(() => new Response('{}'))
    await expect(service.status()).resolves.toEqual({ signedIn: false })
    await expect(service.accessToken(new AbortController().signal)).resolves.toBeUndefined()
  })

  it('reports signed out when this Host has no usable OS keyring', async () => {
    vi.stubEnv('DSH_DISABLE_OS_KEYRING', '1')
    const { account } = await loginHarness()
    await expect(account.status()).resolves.toEqual({ signedIn: false })
    await expect(account.accessToken(new AbortController().signal)).resolves.toBeUndefined()
  })

  it('reports saved sessions without plan details when the provider omits those claims', async () => {
    const service = await harness(() => Response.json(tokenResponse({ id_token: jwt({}) })))
    const signal = new AbortController().signal
    await expect(service.complete('code', 'verifier', 'http://127.0.0.1/cb', signal))
      .resolves.toEqual({ signedIn: true })
    await expect(service.accessToken(signal)).resolves.toBe('access-token-value')
  })

  it.each([[200, null], [503, { error: 'unavailable' }]] as const)('refuses invalid token replies with HTTP %s', async (status, body) => {
    const service = await harness(() => Response.json(body, { status }))
    await expect(service.complete('code', 'verifier', 'http://127.0.0.1/cb', new AbortController().signal))
      .rejects.toMatchObject({ code: 'invalid_response' })
    await expect(service.status()).resolves.toEqual({ signedIn: false })
  })

  it('refuses a token response without the fields the route needs', async () => {
    const service = await harness(() => new Response(JSON.stringify({ access_token: 'only' }), { status: 200 }))
    await expect(service.complete('code', 'verifier', 'http://127.0.0.1/cb', new AbortController().signal))
      .rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('classifies a rejected exchange without echoing the provider text', async () => {
    const service = await harness(() => new Response('{"error":"invalid_grant"}', { status: 400 }))
    const failure = await service.complete('code', 'verifier', 'http://127.0.0.1/cb', new AbortController().signal)
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(AccountRequestError)
    expect((failure as AccountRequestError).code).toBe('session_expired')
    expect(String(failure)).not.toContain('access-token-value')
    expect(String(failure)).not.toContain('invalid_grant')
  })
})

describe('token renewal', () => {
  it('returns the stored token while it is still fresh', async () => {
    const calls: string[] = []
    const service = await harness((url, init) => {
      calls.push(`${init.method ?? 'GET'} ${new URL(url).pathname}`)
      return new Response(JSON.stringify(tokenResponse()), { status: 200 })
    })
    await service.complete('code', 'verifier', 'http://127.0.0.1/cb', new AbortController().signal)
    const before = calls.length
    await expect(service.accessToken(new AbortController().signal)).resolves.toBe('access-token-value')
    expect(calls.length).toBe(before)
  })

  it('honors cancellation before and during a stored token read', async () => {
    const service = await harness(() => Response.json(tokenResponse()))
    await service.complete('code', 'verifier', 'http://127.0.0.1/cb', new AbortController().signal)
    await expect(service.accessToken(AbortSignal.abort())).rejects.toMatchObject({ code: 'request_cancelled' })

    const cancellation = new AbortController()
    const access = service.accessToken(cancellation.signal)
    cancellation.abort()
    await expect(access).rejects.toMatchObject({ code: 'request_cancelled' })
    await expect(service.accessToken()).resolves.toBe('access-token-value')
    expect(fetch).toHaveBeenCalledOnce()
  })

  it.each([
    { kind: 'JWT with its own expiry', token: jwt({ exp: 1_800_000_090 }), advance: 120_000 },
    { kind: 'opaque token with the fallback lifetime', token: 'opaque-access', advance: 3_660_000 },
  ])('refreshes a $kind when the response omits expires_in', async ({ token, advance }) => {
    const start = 1_800_000_000_000
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
    const handler = vi.fn()
      .mockImplementationOnce(() => Response.json(tokenResponse({ access_token: token, expires_in: undefined })))
      .mockImplementationOnce(() => Response.json(tokenResponse({ access_token: 'renewed' })))
    const service = await harness(handler)
    await service.complete('code', 'verifier', 'http://127.0.0.1/cb', new AbortController().signal)
    await expect(service.accessToken()).resolves.toBe(token)
    expect(handler).toHaveBeenCalledOnce()

    clock.mockReturnValue(start + advance)
    await expect(service.accessToken()).resolves.toBe('renewed')
    expect(handler).toHaveBeenCalledTimes(2)
  })

  it('keeps the bearer token usable after the ID token expires', async () => {
    const service = await harness(() => Response.json(tokenResponse({ id_token: jwt({ exp: 1 }) })))
    await service.complete('code', 'verifier', 'http://127.0.0.1/cb', new AbortController().signal)

    await expect(service.accessToken()).resolves.toBe('access-token-value')
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('renews an expired token without a caller signal and presents the rotated grant next time', async () => {
    let exchange = 0
    const bodies: string[] = []
    // Every issued token is already expired, so each read must renew and each
    // renewal proves which refresh token the service presents.
    const expired = (access: string, refresh: string): Record<string, unknown> => tokenResponse({
      access_token: access,
      refresh_token: refresh,
      expires_in: 0,
    })
    const service = await harness((_url, init) => {
      exchange += 1
      bodies.push(init.body instanceof URLSearchParams ? init.body.toString() : typeof init.body === 'string' ? init.body : '')
      return new Response(JSON.stringify(expired(`access-${exchange}`, `refresh-${exchange}`)), { status: 200 })
    })
    await service.complete('code', 'verifier', 'http://127.0.0.1/cb', new AbortController().signal)
    await expect(service.accessToken()).resolves.toBe('access-2')
    expect(bodies[1]).toContain('grant_type=refresh_token')
    expect(bodies[1]).toContain('refresh_token=refresh-1')
    // Rotation: the exchange spent `refresh-1`, so the next renewal presents
    // the replacement the provider issued, never the spent one.
    await expect(service.accessToken()).resolves.toBe('access-3')
    expect(bodies.at(-1)).toContain('refresh_token=refresh-2')
  })

  it('shares a rotation across readers of the same account home', async () => {
    const home = await mkdtemp(join(tmpdir(), 'openai-account-shared-'))
    homes.push(home)
    const keyStore = memoryStore()
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const handler = vi.fn(async (_url: string, init: RequestInit) => {
      if (!(init.body instanceof URLSearchParams)) throw new Error('missing token form')
      if (init.body.get('grant_type') === 'authorization_code') return Response.json(tokenResponse({ expires_in: 0 }))
      entered.resolve(undefined)
      await release.promise
      return Response.json({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 })
    })
    const first = await harness(handler, { home, keyStore })
    const second = await harness(handler, { home, keyStore })
    await first.complete('code', 'verifier', 'http://127.0.0.1/cb', new AbortController().signal)
    await expect(second.status()).resolves.toMatchObject({ signedIn: true, planType: 'team' })

    const requests = [first.accessToken(), first.accessToken(), second.accessToken()]
    await entered.promise
    release.resolve(undefined)
    await expect(Promise.all(requests)).resolves.toEqual(['new-access', 'new-access', 'new-access'])
    expect(handler).toHaveBeenCalledTimes(2)

    const reopened = await harness(handler, { home, keyStore })
    await expect(reopened.accessToken()).resolves.toBe('new-access')
    await expect(reopened.status()).resolves.toMatchObject({ signedIn: true, planType: 'team' })
    expect(handler).toHaveBeenCalledTimes(2)
  })

  it.each([
    { error: 'invalid_grant' },
    { error: { code: 'refresh_token_expired' } },
    { error: { code: 'refresh_token_reused' } },
    { error: { code: 'refresh_token_invalidated' } },
  ])('clears the session when the provider rejects the refresh grant with %j', async (body) => {
    let exchange = 0
    const service = await harness(() => {
      exchange += 1
      return exchange === 1 ? Response.json(tokenResponse({ expires_in: 0 })) : Response.json(body, { status: 401 })
    })
    await service.complete('code', 'verifier', 'http://127.0.0.1/cb', new AbortController().signal)
    await expect(service.accessToken(new AbortController().signal)).resolves.toBeUndefined()
    await expect(service.status()).resolves.toEqual({ signedIn: false })
  })

  it('keeps the session when renewal fails for a transient reason', async () => {
    let exchange = 0
    const service = await harness(() => {
      exchange += 1
      if (exchange === 1) return Response.json(tokenResponse({ expires_in: 0 }))
      throw new TypeError('fetch failed')
    })
    await service.complete('code', 'verifier', 'http://127.0.0.1/cb', new AbortController().signal)
    await expect(service.accessToken(new AbortController().signal)).resolves.toBeUndefined()
    // A network failure is not a rejection of the grant, so the plan still reads.
    await expect(service.status()).resolves.toMatchObject({ signedIn: true, planType: 'team' })
  })

  it('commits a renewal when its consumer cancels', async () => {
    const controller = new AbortController()
    let exchange = 0
    const service = await harness((_url, init) => {
      exchange += 1
      if (exchange === 1) return Response.json(tokenResponse({ expires_in: 0 }))
      controller.abort()
      expect(init.signal?.aborted).toBe(false)
      return Response.json({ access_token: 'new-access', expires_in: 3600 })
    })
    const signal = new AbortController().signal
    await service.complete('code', 'verifier', 'http://127.0.0.1/cb', signal)
    await expect(service.accessToken(controller.signal)).rejects.toMatchObject({ code: 'request_cancelled' })
    await expect(service.accessToken(signal)).resolves.toBe('new-access')
    expect(exchange).toBe(2)
  })

  it.each([
    [400, { error: 'temporarily_unavailable' }],
    [200, { refresh_token: 'partial' }],
  ] as const)('keeps the session after an inconclusive HTTP %s response', async (status, body) => {
    let exchange = 0
    const service = await harness(() => {
      exchange += 1
      return exchange === 1 ? Response.json(tokenResponse({ expires_in: 0 })) : Response.json(body, { status })
    })
    await service.complete('code', 'verifier', 'http://127.0.0.1/cb', new AbortController().signal)
    await expect(service.accessToken()).resolves.toBeUndefined()
    await expect(service.status()).resolves.toMatchObject({ signedIn: true, planType: 'team' })
    expect(exchange).toBe(2)
  })
})

describe('sign out', () => {
  it('drops the session and reports signed out', async () => {
    const service = await harness(() => new Response(JSON.stringify(tokenResponse()), { status: 200 }))
    await service.complete('code', 'verifier', 'http://127.0.0.1/cb', new AbortController().signal)
    await service.signOut()
    await expect(service.status()).resolves.toEqual({ signedIn: false })
    await expect(service.accessToken(new AbortController().signal)).resolves.toBeUndefined()
  })
})

describe('first sign-in on a fresh installation', () => {
  it('creates the vault key instead of failing the login', async () => {
    // A vault the service has never written to holds no key, and sealing reads
    // one; the first login must create it rather than report an unusable store.
    const service = await harness(() => new Response(JSON.stringify(tokenResponse()), { status: 200 }))
    await expect(service.complete('code', 'verifier', 'http://127.0.0.1/cb', new AbortController().signal))
      .resolves.toMatchObject({ signedIn: true, planType: 'team' })
  })
})

describe('the callback the browser returns to', () => {
  it('accepts a code only when the state belongs to this attempt', () => {
    // The provider echoes the state it was given; any other value did not come
    // from this attempt, which is what stops a page handing over a foreign code.
    expect(OpenAiAccount.stateMatches('abc', 'abc')).toBe(true)
    expect(OpenAiAccount.stateMatches('abc', 'abd')).toBe(false)
    expect(OpenAiAccount.stateMatches('abc', 'ab')).toBe(false)
    expect(OpenAiAccount.stateMatches('abc', null)).toBe(false)
    expect(OpenAiAccount.stateMatches('abc', '')).toBe(false)
  })

  it('carries the state in the authorization request', () => {
    const service = new OpenAiAccount(new Context(), {})
    const started = service.begin('http://127.0.0.1:1/cb', new AbortController().signal)
    // The same value the callback must echo is the one the request carried.
    expect(new URL(started.url).searchParams.get('state')).toBe(started.state)
    expect(started.state.length).toBeGreaterThan(10)
  })

  it('issues a distinct state per attempt', () => {
    const service = new OpenAiAccount(new Context(), {})
    const first = service.begin('http://127.0.0.1:1/cb', new AbortController().signal)
    const second = service.begin('http://127.0.0.1:1/cb', new AbortController().signal)
    expect(first.state).not.toBe(second.state)
  })
})

describe('where the grant lives', () => {
  it('loads a verified session after restart and leaves an unreadable record intact', async () => {
    const home = await mkdtemp(join(tmpdir(), 'openai-vault-restart-'))
    homes.push(home)
    const keyStore = memoryStore()
    const service = await harness(() => Response.json(tokenResponse()), { home, keyStore })
    await service.complete('code', 'verifier', 'http://127.0.0.1/cb', new AbortController().signal)
    const path = join(home, 'openai-account.grant.json')
    const sealed = await readFile(path)

    const unavailable = await harness(() => Response.json({}), { home, keyStore: memoryStore() })
    await expect(unavailable.status()).resolves.toEqual({ signedIn: false })
    expect(await readFile(path)).toEqual(sealed)
    const restarted = await harness(() => Response.json({}), { home, keyStore })
    await expect(restarted.status()).resolves.toMatchObject({ signedIn: true, planType: 'team' })
  })

  it('classifies a credential-store failure with no apparent signed-in session', async () => {
    const keyStore = {
      getSecret: async () => { throw new Error('fixture keyring unavailable') },
      setSecret: vi.fn<(key: Uint8Array) => Promise<void>>(),
    }
    const service = await harness(() => Response.json(tokenResponse()), { keyStore })
    await expect(service.complete('code', 'verifier', 'http://127.0.0.1/cb', new AbortController().signal))
      .rejects.toMatchObject({ code: 'credential_store_unavailable' })
    await expect(service.status()).resolves.toEqual({ signedIn: false })
    expect(keyStore.setSecret).not.toHaveBeenCalled()
  })

  it('never resolves the home from the working directory', async () => {
    // A packaged application starts in a directory the reader never chose, so a
    // grant stored there would not survive a restart on any platform.
    const { readFile } = await import('node:fs/promises')
    const source = await readFile(new URL('../src/account.ts', import.meta.url), 'utf8')
    expect(source).not.toContain('process.cwd()')
    expect(source).toContain('homedir()')
  })
})

describe('an access lent to another machine of the user', () => {
  const NOW = 1_800_000_000
  const DAY = 86_400
  /** An access token of ten days that was issued some days ago. */
  const issued = (daysAgo: number, name = 'first') => jwt({ name, iat: NOW - daysAgo * DAY, exp: NOW + (10 - daysAgo) * DAY })
  const answer = (token: string, overrides: Record<string, unknown> = {}) =>
    Response.json(tokenResponse({ access_token: token, expires_in: undefined, ...overrides }))

  async function signedIn(...answers: (() => Response | Promise<Response>)[]) {
    vi.spyOn(Date, 'now').mockReturnValue(NOW * 1000)
    const requests: string[] = []
    const service = await harness(async (_url, init) => {
      requests.push(String(new URLSearchParams(init.body as URLSearchParams).get('grant_type')))
      return answers.shift()!()
    })
    const stored = vi.fn()
    contexts.at(-1)!.on('openai-account/stored', stored)
    await service.complete('code', 'verifier', 'http://127.0.0.1/callback', new AbortController().signal)
    return { service, requests, stored }
  }

  it('carries the account and its end, and nothing that renews it', async () => {
    const { service, requests, stored } = await signedIn(() => answer(issued(1)))
    expect(await service.lend()).toEqual({
      accessToken: issued(1), accountId: 'account-1', planType: 'team', expiresAt: (NOW + 9 * DAY) * 1000,
    })
    expect(requests).toEqual(['authorization_code'])
    expect(stored).toHaveBeenCalledOnce()
  })

  it('is renewed early only once more than half of its life is over, which ordinary requests do not wait for', async () => {
    const { service, requests, stored } = await signedIn(() => answer(issued(6)), () => answer(issued(0, 'second')))
    expect([await service.accessToken(), (await service.lend())?.accessToken]).toEqual([issued(6), issued(6)])
    await Promise.all([service.renewEarly(), service.renewEarly()])
    await service.renewEarly()
    expect((await service.lend())?.accessToken).toBe(issued(0, 'second'))
    expect(requests).toEqual(['authorization_code', 'refresh_token'])
    expect(stored).toHaveBeenCalledTimes(2)
  })

  it('stays the previous one when it cannot be renewed ahead of time', async () => {
    const { service } = await signedIn(() => answer(issued(6)), () => { throw new Error('offline') })
    await service.renewEarly()
    expect(await service.lend()).toMatchObject({ accessToken: issued(6) })
  })

  it('is null only when nobody is signed in', async () => {
    const none = await harness(() => { throw new Error('no request expected') })
    expect(await none.lend()).toBeNull()
    await none.renewEarly()
    const { service: ended } = await signedIn(() => answer(issued(6)), () => Response.json({ error: 'invalid_grant' }, { status: 400 }))
    await ended.renewEarly()
    expect(await ended.lend()).toBeNull()
  })

  it('is undefined while that cannot be told, or while there is nothing worth giving', async () => {
    const { service: unknown } = await signedIn(() => answer(issued(1), { id_token: jwt({}) }))
    expect(await unknown.lend()).toBeUndefined()
    const { service: late } = await signedIn(() => answer(issued(10)))
    expect(await late.lend()).toBeUndefined()
    const { service: opaque } = await signedIn(() => answer('opaque', {
      expires_in: 3600, id_token: jwt({ [AUTH_CLAIMS]: { chatgpt_account_id: 'account-2' } }),
    }))
    await opaque.renewEarly()
    expect(await opaque.lend()).toEqual({ accessToken: 'opaque', accountId: 'account-2', expiresAt: (NOW + 3600) * 1000 })
    const home = homes.at(-1) as string
    // Another installation wrote it, or the folder cannot be read.
    expect(await (await harness(() => new Response(), { home })).lend()).toBeUndefined()
    await rm(home, { recursive: true })
    vi.mocked(access).mockRejectedValueOnce(Object.assign(new Error('Fixture refusal'), { code: 'EACCES' }))
    expect(await (await harness(() => new Response(), { home })).lend()).toBeUndefined()
  })

  it('is absent without the credential store of the system', async () => {
    vi.stubEnv('DSH_DISABLE_OS_KEYRING', '1')
    const ctx = new Context()
    contexts.push(ctx)
    const service = new OpenAiAccount(ctx)
    await service.renewEarly()
    expect(await service.lend()).toBeUndefined()
  })
})
