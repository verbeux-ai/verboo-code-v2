import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { DeepSeekAccount } from '@deepseek-ai/dsh-deepseek-account'
import type { PlatformSession } from '@deepseek-ai/dsh-deepseek-account'
import type { AccountSessionId, AccountUserId, AccountView } from '@deepseek-ai/dsh-deepseek-account/types'
import type { BillingQuoteId, BillingSubscriptionId, ConnectionId, PlanChangeId, PlanId, PurchaseAttemptId, TrialAttemptId, TrialId } from '../src/types.ts'
import { VerbooProduct } from '../src/index.ts'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import SkillRegistry from '@deepseek-ai/dsh-skill'

vi.mock('ws', () => ({ default: function mockSocket(url: string, options: unknown) {
  return Reflect.construct(globalThis.WebSocket, [url, options]) as object
} }))

class FixtureAccount extends DeepSeekAccount {
  getState = vi.fn<DeepSeekAccount['getState']>()
  getProfile = vi.fn<DeepSeekAccount['getProfile']>()
  getBalance = vi.fn<DeepSeekAccount['getBalance']>()
  getUnnotifiedBonuses = vi.fn<DeepSeekAccount['getUnnotifiedBonuses']>()
  ackBonusNotified = vi.fn<DeepSeekAccount['ackBonusNotified']>()
  startSignIn = vi.fn<DeepSeekAccount['startSignIn']>()
  cancelSignIn = vi.fn<DeepSeekAccount['cancelSignIn']>()
  signOut = vi.fn<DeepSeekAccount['signOut']>()
  watch = vi.fn<DeepSeekAccount['watch']>()
  resolveToken = vi.fn<DeepSeekAccount['resolveToken']>()
  rejectToken = vi.fn<DeepSeekAccount['rejectToken']>()
  getPlatformSession = vi.fn<DeepSeekAccount['getPlatformSession']>()
  getDeviceIdentity = vi.fn<DeepSeekAccount['getDeviceIdentity']>()
}

const session = (id: string): PlatformSession => ({
  origin: 'https://code.verboo.ai', token: 'fixture-token', userId: null,
  sessionId: id as AccountSessionId,
})

const contexts: Context[] = []
const roots: string[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  while (contexts.length) await contexts.pop()!.fiber.dispose()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

/**
 * Serve a scripted sequence of responses to the product service.
 * @param responses - one entry per request, in call order.
 * @returns the service, the recorded fetch, and a request signal.
 */
function fixture(...responses: Response[]) {
  return configured({}, ...responses)
}

/**
 * Serve a scripted sequence under an explicit deployment configuration.
 * @param config - product configuration, including request ceilings.
 * @param responses - one entry per request, in call order.
 * @returns the service, the recorded fetch, and a request signal.
 */
function configured(config: Record<string, unknown>, ...responses: Response[]) {
  const ctx = new Context()
  contexts.push(ctx)
  const account = new FixtureAccount(ctx)
  account.getPlatformSession.mockResolvedValue(session('account-a'))
  account.resolveToken.mockResolvedValue('fixture-token')
  const queue = [...responses]
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    const next = queue.shift()
    if (next === undefined) throw new Error('unexpected request')
    return next
  })
  vi.stubGlobal('fetch', fetch)
  const product = new VerbooProduct(ctx, config)
  return { ctx, product, fetch, account, signal: new AbortController().signal }
}

it('requests only a signed support identity using the authenticated first-party session', async () => {
  const f = fixture(Response.json({ ssoToken: 'fixture-signed-token', extra: 'discarded' }))
  await expect(f.product.getSupportIdentity(f.signal)).resolves.toEqual({
    ok: true, data: { ssoToken: 'fixture-signed-token' },
  })
  const [url, init] = f.fetch.mock.calls[0]!
  expect(url).toBe('https://code.verboo.ai/api/quackback/identity')
  expect(init?.method).toBe('POST')
  const headers = new Headers(init?.headers)
  expect(headers.get('origin')).toBe('https://code.verboo.ai')
  expect(headers.get('authorization')).toBe('Bearer fixture-token')
  expect(init?.body).toBeUndefined()
})

it('rejects malformed support identities and requests without an authenticated account', async () => {
  const malformed = fixture(Response.json({ ssoToken: '' }))
  await expect(malformed.product.getSupportIdentity(malformed.signal)).resolves.toEqual({
    ok: false, code: 'contract_error',
  })
  const signedOut = fixture()
  signedOut.account.getPlatformSession.mockResolvedValue(null)
  await expect(signedOut.product.getSupportIdentity(signedOut.signal)).resolves.toEqual({
    ok: false, code: 'signed_out',
  })
  expect(signedOut.fetch).not.toHaveBeenCalled()
})

it('requests the authenticated dashboard welcome and returns the exact conversation', async () => {
  const conversationId = 'conversation_01h455vb4pex5vsknk084sn02q'
  const f = fixture(Response.json({ data: { conversationId } }),
    Response.json({ data: { pending: true } }, { status: 202 }), new Response(null, { status: 204 }))
  await expect(f.product.requestSupportWelcome(f.signal)).resolves.toEqual({ ok: true, data: { conversationId } })
  await expect(f.product.requestSupportWelcome(f.signal)).resolves.toEqual({ ok: true, data: { pending: true } })
  await expect(f.product.requestSupportWelcome(f.signal)).resolves.toEqual({ ok: true, data: null })
  const [url, init] = f.fetch.mock.calls[0]!
  expect(url).toBe('https://code.verboo.ai/api/me/support/welcome')
  expect(init?.method).toBe('POST')
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-token')
})

async function mountBillingStorage(ctx: Context) {
  const root = await mkdtemp(join(tmpdir(), 'verboo-agent-billing-test-'))
  roots.push(root)
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  expect(ctx.get('storageDomain')).toBeDefined()
}

/** Answer one request only after a delay, honoring the caller's cancellation. */
const delayed = (delayMs: number, body: Response): typeof globalThis.fetch =>
  async (_input: RequestInfo | URL, init?: RequestInit) => {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, delayMs)
      init?.signal?.addEventListener('abort', () => {
        clearTimeout(timer)
        reject(new Error('aborted'))
      }, { once: true })
    })
    return body
  }

/** Send headers now and finish the JSON body later, as a slow catalog may do. */
const delayedBody = (delayMs: number, body: unknown): typeof globalThis.fetch =>
  async (_input: RequestInfo | URL, init?: RequestInit) => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const timer = setTimeout(() => {
          init?.signal?.removeEventListener('abort', abort)
          controller.enqueue(new TextEncoder().encode(JSON.stringify(body)))
          controller.close()
        }, delayMs)
        const abort = () => {
          clearTimeout(timer)
          controller.error(new Error('aborted'))
        }
        init?.signal?.addEventListener('abort', abort, { once: true })
      },
    })
    return new Response(stream, { headers: { 'content-type': 'application/json' } })
  }

const link = (url: string, id: string | null = null): Response => Response.json({
  data: { url, expiresAt: '2026-11-05T12:00:00Z', id },
})

const plan = {
  id: '00000000-0000-4000-8000-000000000001', name: 'Pro', description: 'Pro',
  priceCents: 1000, currency: 'BRL', billingInterval: 'month',
}

describe('account settings', () => {
  const user = { id: 'user-a', name: 'Ana', email: 'ana@example.test', hasPassword: true, publicProfile: false }
  it('reads the profile projection through the authenticated route', async () => {
    const f = fixture(Response.json({ data: { ...user, otherInternalField: 'fixture-data' } }))
    expect(await f.product.getProfileSettings()).toEqual({ ok: true, data: user })
    expect(f.fetch.mock.lastCall?.[0]).toBe('https://code.verboo.ai/api/me')
  })
  it('keeps profile mutations and plan reads unavailable until an account is present', async () => {
    const f = fixture()
    f.account.getPlatformSession.mockResolvedValue(null)
    await expect(f.product.updateProfileSettings({ owner: user.id, publicProfile: true })).resolves.toEqual({ ok: false, code: 'signed_out' })
    await expect(f.product.updateAccountPassword({ owner: user.id, newPassword: 'fixture-password' })).resolves.toEqual({ ok: false, code: 'failed' })
    await expect(f.product.signOutAll(user.id)).resolves.toEqual({ ok: false, code: 'signed_out' })
    await expect(f.product.getPlans()).resolves.toEqual({ ok: false, code: 'signed_out' })
    expect(f.fetch).not.toHaveBeenCalled()
  })
  it('checks the account before updating the profile', async () => {
    const f = fixture(Response.json({ data: user }), Response.json({ data: { ...user, name: 'Ana Maria' } }))
    expect(await f.product.updateProfileSettings({ owner: user.id, name: 'Ana Maria' })).toMatchObject({ ok: true, data: { name: 'Ana Maria' } })
    expect(f.fetch.mock.calls[1]?.[1]?.method).toBe('PATCH')
  })
  it('refuses to write when another account is active', async () => {
    const f = fixture(Response.json({ data: user }))
    expect(await f.product.updateProfileSettings({ owner: 'other-user', publicProfile: true })).toEqual({ ok: false, code: 'account_changed' })
    expect(f.fetch).toHaveBeenCalledTimes(1)
  })
  it('does not reject a valid session when the current password is incorrect', async () => {
    const f = fixture(Response.json({ data: user }), new Response('', { status: 401 }))
    expect(await f.product.updateAccountPassword({ owner: user.id, currentPassword: 'wrong', newPassword: 'new-password' }))
      .toEqual({ ok: false, code: 'incorrect_password' })
    expect(f.account.rejectToken).not.toHaveBeenCalled()
  })
  it('sets an initial password for an account without one', async () => {
    const f = fixture(Response.json({ data: { ...user, hasPassword: false } }), Response.json({ data: null }))
    expect(await f.product.updateAccountPassword({ owner: user.id, newPassword: 'new-password' })).toEqual({ ok: true })
    expect(f.fetch.mock.calls[1]?.[0]).toBe('https://code.verboo.ai/api/me/set-password')
  })
  it('does not submit a password after the active account changes', async () => {
    const f = fixture(Response.json({ data: user }))
    expect(await f.product.updateAccountPassword({ owner: 'other-user', currentPassword: 'wrong', newPassword: 'new-password' }))
      .toEqual({ ok: false, code: 'failed' })
    expect(f.fetch).toHaveBeenCalledTimes(1)
  })
  it('stops a profile write if the session changes during the ownership check', async () => {
    const f = fixture()
    f.fetch.mockImplementationOnce(async () => {
      f.account.getPlatformSession.mockResolvedValue(session('account-b'))
      return Response.json({ data: user })
    })
    expect(await f.product.updateProfileSettings({ owner: user.id, name: 'Another name' }))
      .toEqual({ ok: false, code: 'account_changed' })
    expect(f.fetch).toHaveBeenCalledTimes(1)
  })
  it('revokes sessions only after checking the account owner', async () => {
    const f = fixture(Response.json({ data: user }), Response.json({ data: null }))
    expect(await f.product.signOutAll(user.id)).toEqual({ ok: true, data: null })
    expect(f.fetch.mock.calls[1]?.[0]).toBe('https://code.verboo.ai/api/me/logout-all')
    const other = fixture(Response.json({ data: user }))
    expect(await other.product.signOutAll('other-user')).toEqual({ ok: false, code: 'account_changed' })
    expect(other.fetch).toHaveBeenCalledTimes(1)
  })
})

it('exposes plugin operations only while the Host owns the installation resources', async () => {
  const f = fixture()
  const path = await mkdtemp(join(tmpdir(), 'verboo-product-plugin-'))
  roots.push(path)
  const source = { kind: 'folder', path: join(path, 'source') } as const
  const skill = join(source.path, 'skills', 'sample')
  await mkdir(skill, { recursive: true })
  await writeFile(join(skill, 'SKILL.md'), '---\nname: sample\ndescription: Example skill\n---\nFixture content\n')
  const unavailable = { ok: false, code: 'storage-error' }
  const resources = { kind: 'profile' } as const
  expect(f.product.pluginCatalog().length).toBeGreaterThan(0)
  expect(f.product.pluginCatalog()).not.toBe(f.product.pluginCatalog())
  await expect(f.product.listPlugins()).resolves.toEqual(unavailable)
  await expect(f.product.inspectPlugin(source, f.signal)).resolves.toEqual(unavailable)
  await expect(f.product.installPlugin('unreviewed', resources)).resolves.toEqual(unavailable)
  await expect(f.product.removePlugin('unavailable')).resolves.toEqual(unavailable)
  f.ctx.provide('profileContext', { dir: join(path, 'profile') })
  f.ctx.provide('workspaceRegistry', { get: () => undefined })
  const registry = f.ctx.plugin(SkillRegistry)
  await registry
  await expect(f.product.listPlugins()).resolves.toEqual({ ok: true, value: [] })
  const inspected = await f.product.inspectPlugin(source, f.signal)
  if (!inspected.ok) throw new Error(inspected.code)
  expect(inspected.value.skills).toMatchObject([{ name: 'sample' }])
  const installed = await f.product.installPlugin(inspected.value.token, resources)
  if (!installed.ok) throw new Error(installed.code)
  await expect(f.product.listPlugins()).resolves.toMatchObject({ ok: true, value: [{ id: installed.value.id, scope: resources }] })
  await expect(f.product.removePlugin(installed.value.id)).resolves.toEqual({ ok: true, value: true })
  await registry.dispose()
  await expect(f.product.listPlugins()).resolves.toEqual(unavailable)
  expect(f.fetch).not.toHaveBeenCalled()
})

describe('live account generation speed', () => {
  it('never opens a speed socket for an absent, cancelled or replaced ticket owner', async () => {
    const f = fixture(Response.json({ data: { ticket: 'fixture-ticket' } }))
    const socket = vi.fn()
    vi.stubGlobal('WebSocket', socket)
    f.account.getPlatformSession.mockResolvedValue(null)
    await expect(f.product.watchUsageSpeed(f.signal)[Symbol.asyncIterator]().next()).resolves.toMatchObject({ done: true })
    f.account.getPlatformSession.mockResolvedValue(session('replacement'))
    await expect(f.product.watchUsageSpeed(AbortSignal.abort())[Symbol.asyncIterator]().next()).resolves.toMatchObject({ done: true })
    for (let remaining = 4; remaining > 0; remaining--) f.account.getPlatformSession.mockResolvedValueOnce(session('original'))
    await expect(f.product.watchUsageSpeed(f.signal)[Symbol.asyncIterator]().next()).resolves.toMatchObject({ done: true })
    expect(f.fetch).toHaveBeenCalledTimes(1)
    expect(socket).not.toHaveBeenCalled()
  })

  it('drops oversized, stale and late frames from a locally configured speed stream', async () => {
    let socket: FakeSocket | undefined
    const register = (opened: FakeSocket) => { socket = opened }
    class FakeSocket extends EventTarget {
      sends: string[] = []
      constructor(readonly url: string) { super(); register(this) }
      send(value: string) { this.sends.push(value) }
      close() { this.dispatchEvent(new Event('close')) }
    }
    vi.stubGlobal('WebSocket', FakeSocket)
    const origin = 'http://127.0.0.1:14131'
    const f = configured({ apiOrigin: origin, routerBaseURL: origin + '/router/v1', allowLoopbackHttp: true },
      Response.json({ data: { ticket: 'fixture-ticket' } }))
    const iterator = f.product.watchUsageSpeed(f.signal)[Symbol.asyncIterator]()
    const pending = iterator.next()
    await vi.waitFor(() => { expect(socket?.url).toBe('ws://127.0.0.1:14131/ws/me/usage') })
    const send = (data: string | Uint8Array) => socket?.dispatchEvent(new MessageEvent('message', { data }))
    socket?.dispatchEvent(new Event('open'))
    send(new Uint8Array(1))
    send('x'.repeat(262_145))
    send('{}')
    const packet = { type: 'snapshot', generatedAt: '2026-11-26T12:00:00Z', points: [], generationTokensPerSecond: 92,
      generationRateQuality: 'measured' }
    send(JSON.stringify(packet))
    await expect(pending).resolves.toMatchObject({ done: false, value: { measurement: { value: 92 } } })
    const next = iterator.next()
    send(JSON.stringify({ ...packet, generationTokensPerSecond: 8 }))
    send(JSON.stringify({ ...packet, generatedAt: '2026-11-26T12:00:01Z', generationTokensPerSecond: 99 }))
    await expect(next).resolves.toMatchObject({ done: false, value: { measurement: { value: 99 } } })
    const disconnected = iterator.next()
    socket?.dispatchEvent(new Event('close'))
    socket?.dispatchEvent(new Event('open'))
    send(JSON.stringify({ ...packet, generatedAt: '2026-11-26T12:00:02Z' }))
    await expect(disconnected).resolves.toMatchObject({ done: true })
    expect(socket?.sends).toHaveLength(1)
  })

  it('subscribes with a private ticket and streams safe measurements', async () => {
    let socket: FakeSocket | undefined
    const register = (value: FakeSocket) => { socket = value }
    class FakeSocket extends EventTarget {
      sent: string[] = []
      closed = false
      constructor(readonly url: string, readonly options: { origin: string }) { super(); register(this) }
      send(value: string) { this.sent.push(value) }
      close() { this.closed = true; this.dispatchEvent(new Event('close')) }
    }
    vi.stubGlobal('WebSocket', FakeSocket)
    const f = fixture(Response.json({ data: { ticket: 'private-ticket', expiresAt: '2026-11-26T12:01:00Z' } }))
    const abort = new AbortController()
    const iterator = f.product.watchUsageSpeed(abort.signal)[Symbol.asyncIterator]()
    const next = iterator.next()
    await vi.waitFor(() => { expect(socket).toBeDefined() })
    expect(socket!.url).toBe('wss://code.verboo.ai/ws/me/usage')
    expect(socket!.options.origin).toBe('https://code.verboo.ai')
    socket!.dispatchEvent(new Event('open'))
    expect(JSON.parse(socket!.sent[0]!)).toEqual({ type: 'subscribe', ticket: 'private-ticket', billingMode: 'subscription' })
    socket!.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'snapshot', generatedAt: '2026-11-26T12:00:00Z', points: [], generationRateContract: 2, generationTokensPerSecond: 90, generationRateQuality: 'measured', concurrent: 3 }) }))
    expect((await next).value).toEqual({ at: '2026-11-26T12:00:00Z', stale: false, requests: 3, measurement: { value: 90, quality: 'measured', partial: false, at: '2026-11-26T12:00:00Z', previous: false } })
    abort.abort()
    await iterator.return?.()
    expect(socket!.closed).toBe(true)
  })
  it('never publishes a frame after switching accounts', async () => {
    let socket: FakeSocket | undefined
    const register = (value: FakeSocket) => { socket = value }
    class FakeSocket extends EventTarget {
      constructor(_url: string) { super(); register(this) }
      send(_value: string) {}
      close() { this.dispatchEvent(new Event('close')) }
    }
    vi.stubGlobal('WebSocket', FakeSocket)
    const f = fixture(Response.json({ data: { ticket: 'private-ticket' } }))
    const iterator = f.product.watchUsageSpeed(new AbortController().signal)[Symbol.asyncIterator]()
    const next = iterator.next()
    await vi.waitFor(() => { expect(socket).toBeDefined() })
    socket!.dispatchEvent(new Event('open'))
    f.account.getPlatformSession.mockResolvedValue(session('account-b'))
    socket!.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'snapshot', generatedAt: '2026-11-26T12:00:00Z', points: [], generationTokensPerSecond: 90, generationRateQuality: 'measured' }) }))
    expect((await next).done).toBe(true)
  })
})

describe('connection authorization handoff', () => {
  it('returns a trusted Composio link and names the created account', async () => {
    const f = fixture(link('https://connect.composio.dev/session/abc', 'ca_new'))
    expect(await f.product.connect('googledrive', 'Work')).toEqual({
      ok: true,
      data: {
        url: 'https://connect.composio.dev/session/abc',
        expiresAt: '2026-11-05T12:00:00Z',
        id: 'ca_new' as ConnectionId,
      },
    })
    const [url, request] = f.fetch.mock.calls[0]!
    expect(url).toBe('https://code.verboo.ai/api/me/connections/link')
    expect(request!.method).toBe('POST')
    expect(JSON.parse(request!.body as string)).toEqual({ toolkit: 'googledrive', label: 'Work' })
  })

  it.each([
    ['a non-Composio host', 'https://evil.example.com/session/abc'],
    ['plain http', 'http://connect.composio.dev/session/abc'],
    ['embedded credentials', 'https://user:pass@connect.composio.dev/abc'],
  ])('refuses %s instead of handing the browser elsewhere', async (_label, url) => {
    const f = fixture(link(url))
    expect(await f.product.connect('googledrive', 'Work')).toEqual({ ok: false, code: 'request_failed' })
  })

  it.each([
    ['an unsupported toolkit', 'Google Drive', 'Work'],
    ['a blank label', 'googledrive', '   '],
  ])('rejects %s before any request', async (_label, toolkit, name) => {
    const f = fixture()
    expect(await f.product.connect(toolkit, name)).toEqual({ ok: false, code: 'contract_error' })
    expect(f.fetch).not.toHaveBeenCalled()
  })

  it('disconnects only the encoded account identity', async () => {
    const f = fixture(Response.json({ data: null }))
    expect(await f.product.disconnect('ca_work' as ConnectionId)).toEqual({ ok: true, data: null })
    const [url, request] = f.fetch.mock.calls[0]!
    expect(url).toBe('https://code.verboo.ai/api/me/connections/ca_work')
    expect(request!.method).toBe('DELETE')
  })

  it('rejects an account identity that is not an opaque token', async () => {
    const f = fixture()
    expect(await f.product.disconnect('../../etc/passwd' as ConnectionId)).toEqual({ ok: false, code: 'contract_error' })
    expect(f.fetch).not.toHaveBeenCalled()
  })
})

describe('checkout handoff', () => {
  it('opens the plan list without a plan', async () => {
    const f = fixture()
    expect(await f.product.billingURL(null, false)).toEqual({
      ok: true,
      data: 'https://code.verboo.ai/pt/plans',
    })
    expect(f.fetch).not.toHaveBeenCalled()
  })

  it('subscribes to a catalog plan', async () => {
    const f = fixture(
      Response.json({ data: [] }),
      Response.json({ data: [plan] }),
    )
    expect(await f.product.billingURL(plan.id as PlanId, true)).toEqual({
      ok: true,
      data: `https://code.verboo.ai/pt/plans?plan=${plan.id}&action=subscribe`,
    })
  })

  it('renews an owned subscription', async () => {
    const owned = {
      id: '00000000-0000-4000-8000-000000000002', groupId: plan.id, group: null,
      status: 'active', currentPeriodEnd: null, cancelAtPeriodEnd: false,
      management: { changePlan: true }, billing: null,
    }
    const f = fixture(
      Response.json({ data: [owned] }),
      Response.json({ data: [] }),
    )
    expect(await f.product.billingURL(plan.id as PlanId, false)).toEqual({
      ok: true,
      data: `https://code.verboo.ai/pt/plans?plan=${plan.id}`,
    })
  })

  it('refuses a plan the account can neither buy nor renew', async () => {
    const f = fixture(
      Response.json({ data: [] }),
      Response.json({ data: [] }),
    )
    expect(await f.product.billingURL(plan.id as PlanId, true)).toEqual({ ok: false, code: 'request_failed' })
  })

  it('stops when the plan read itself failed', async () => {
    const f = fixture(
      Response.json({ error: 'unavailable' }, { status: 503 }),
    )
    expect(await f.product.billingURL(plan.id as PlanId, false)).toEqual({ ok: false, code: 'request_failed' })
  })
})

describe('agent tool discovery and execution', () => {
  const tool = {
    slug: 'GDRIVE_LIST', name: 'List files', description: 'Lists files',
    version: '20251105_01', parameters: { type: 'object' },
  }

  it('returns the discovered tools as JSON text', async () => {
    const f = fixture(Response.json({ data: [tool] }))
    expect(JSON.parse(await f.product.searchAgentConnections('ca_work', 'list files', f.signal))).toEqual([tool])
    expect(JSON.parse(f.fetch.mock.calls[0]![1]!.body as string)).toEqual({
      connectionId: 'ca_work', query: 'list files',
    })
  })

  it('allows the full backend semantic search and cleanup budget by default', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    try {
      const f = fixture(Response.json({ data: [tool] }))
      await f.product.searchAgentConnections('ca_work', 'list files', f.signal)
      expect(timeout).toHaveBeenCalledWith(120_000)
    } finally {
      timeout.mockRestore()
    }
  })

  it('waits past the general per-attempt ceiling for a slow provider search', async () => {
    // Semantic search over a toolkit catalog answers far slower than the
    // account client's default 10-second attempt ceiling, and a search that
    // spent its budget cannot be retried by its caller.
    const f = configured(
      { requestTimeoutMs: 40, connectionSearchTimeoutMs: 2000 },
      Response.json({ data: [tool] }),
    )
    vi.stubGlobal('fetch', delayed(120, Response.json({ data: [tool] })))
    expect(JSON.parse(await f.product.searchAgentConnections('ca_work', 'list files', f.signal)))
      .toEqual([tool])
  })

  it('waits beyond the general ceiling for both connection catalog consumers', async () => {
    const f = configured({ requestTimeoutMs: 40, connectionListTimeoutMs: 2000 })
    const listing = { data: { available: true, toolkits: [], accounts: [] } }
    vi.stubGlobal('fetch', delayedBody(120, listing))
    expect(JSON.parse(await f.product.listAgentConnections(f.signal))).toEqual({
      available: true, accounts: [], publicServices: [],
    })
    expect(await f.product.getConnections()).toEqual({ ok: true, data: listing.data })
  })

  it('classifies an interrupted catalog body as a timeout rather than malformed JSON', async () => {
    const f = configured({ connectionListTimeoutMs: 40 })
    vi.stubGlobal('fetch', delayedBody(120, { data: { available: true, toolkits: [], accounts: [] } }))
    await expect(f.product.listAgentConnections(f.signal)).rejects.toMatchObject({ code: 'request_timeout' })
  })

  it('still stops an unrelated request at the general per-attempt ceiling', async () => {
    const f = configured({ requestTimeoutMs: 40, connectionSearchTimeoutMs: 2000 })
    vi.stubGlobal('fetch', delayed(120, Response.json({ data: [] })))
    expect(await f.product.getPlans()).toEqual({ ok: false, code: 'request_failed' })
  })

  it.each([
    ['an empty query', 'ca_work', ''],
    ['an oversized query', 'ca_work', 'a'.repeat(201)],
    ['an invalid account', '../../x', 'list files'],
  ])('rejects %s without a request', async (_label, id, query) => {
    const f = fixture()
    await expect(f.product.searchAgentConnections(id, query, f.signal)).rejects.toThrow()
    expect(f.fetch).not.toHaveBeenCalled()
  })

  it('returns the provider result text unchanged, keeping wide integers', async () => {
    const text = '{"total":9007199254740993}'
    const f = fixture(Response.json({ data: { successful: true, result: text } }))
    expect(await f.product.executeAgentConnection({
      connectionId: 'ca_work', slug: 'GDRIVE_LIST', version: '20251105_01', arguments: {},
    }, f.signal)).toBe(text)
  })

  it('allows a slow execution to exceed the general request ceiling without retrying it', async () => {
    const f = configured({ requestTimeoutMs: 40, connectionExecutionTimeoutMs: 2000 })
    const fetch = vi.fn(delayed(120, Response.json({ data: { successful: true, result: '{"sent":true}' } })))
    vi.stubGlobal('fetch', fetch)
    expect(await f.product.executeAgentConnection({
      connectionId: 'ca_work', slug: 'GMAIL_SEND_EMAIL', version: '20251105_01', arguments: {},
    }, f.signal)).toBe('{"sent":true}')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('reports an execution timeout as unconfirmed and does not retry', async () => {
    const f = configured({ connectionExecutionTimeoutMs: 40 })
    const fetch = vi.fn(delayed(120, Response.json({ data: { successful: true, result: '{}' } })))
    vi.stubGlobal('fetch', fetch)
    await expect(f.product.executeAgentConnection({
      connectionId: 'ca_work', slug: 'GMAIL_SEND_EMAIL', version: '20251105_01', arguments: {},
    }, f.signal)).rejects.toMatchObject({ code: 'execution_unconfirmed' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('reports a provider refusal as a failed action', async () => {
    const f = fixture(Response.json({ data: { successful: false, result: 'denied' } }))
    await expect(f.product.executeAgentConnection({
      connectionId: 'ca_work', slug: 'GDRIVE_LIST', version: '20251105_01', arguments: {},
    }, f.signal)).rejects.toMatchObject({ code: 'action_failed' })
  })

  it.each([
    ['connection_action_permission_denied', 'action_permission_denied'],
    ['connection_action_not_found', 'action_not_found'],
    ['connection_action_invalid_arguments', 'action_invalid_arguments'],
    ['connection_action_rate_limited', 'action_rate_limited'],
  ])('reports the bounded provider category %s without exposing its body', async (providerCode, expectedCode) => {
    const f = fixture(Response.json({ data: { successful: false, result: JSON.stringify({ code: providerCode, detail: 'provider secret' }) } }))
    const request = f.product.executeAgentConnection({
      connectionId: 'ca_work', slug: 'GDRIVE_LIST', version: '20251105_01', arguments: {},
    }, f.signal)
    await expect(request).rejects.toMatchObject({ code: expectedCode })
    await expect(request).rejects.not.toThrow('provider secret')
  })

  it('does not expose or accept an unknown provider error category', async () => {
    const f = fixture(Response.json({ data: { successful: false, result: JSON.stringify({ code: 'private-provider-secret' }) } }))
    const request = f.product.executeAgentConnection({
      connectionId: 'ca_work', slug: 'GDRIVE_LIST', version: '20251105_01', arguments: {},
    }, f.signal)
    await expect(request).rejects.toMatchObject({ code: 'action_failed' })
    await expect(request).rejects.not.toThrow('private-provider-secret')
  })

  it.each([400, 401, 403, 404, 422])('reports HTTP %s as a refused action', async (status) => {
    const f = fixture(Response.json({ error: 'refused' }, { status }))
    await expect(f.product.executeAgentConnection({
      connectionId: 'ca_work', slug: 'GDRIVE_LIST', version: '20251105_01', arguments: {},
    }, f.signal)).rejects.toMatchObject({ code: 'action_refused' })
  })

  it.each([500, 503])('reports HTTP %s as an unconfirmed execution', async (status) => {
    const f = fixture(Response.json({ error: 'unavailable' }, { status }))
    await expect(f.product.executeAgentConnection({
      connectionId: 'ca_work', slug: 'GDRIVE_LIST', version: '20251105_01', arguments: {},
    }, f.signal)).rejects.toMatchObject({ code: 'execution_unconfirmed' })
  })

  it('reports a malformed provider response as an unconfirmed execution', async () => {
    const f = fixture(Response.json({ data: { successful: 'yes' } }))
    await expect(f.product.executeAgentConnection({
      connectionId: 'ca_work', slug: 'GDRIVE_LIST', version: '20251105_01', arguments: {},
    }, f.signal)).rejects.toMatchObject({ code: 'execution_unconfirmed' })
  })
})

describe('authentication failure reporting', () => {
  it('reports an unresolvable token as signed out', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const account = new FixtureAccount(ctx)
    account.getPlatformSession.mockResolvedValue(session('account-a'))
    account.resolveToken.mockResolvedValue(undefined)
    const fetch = vi.fn<typeof globalThis.fetch>()
    vi.stubGlobal('fetch', fetch)
    const product = new VerbooProduct(ctx, {})
    expect(await product.getPlans()).toEqual({ ok: false, code: 'signed_out' })
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('failure classification', () => {
  it.each([
    [404, 'not_found'],
    [503, 'unavailable'],
  ])('maps an HTTP %s read to %s', async (status, code) => {
    const ctx = new Context()
    contexts.push(ctx)
    const account = new FixtureAccount(ctx)
    account.getPlatformSession.mockResolvedValue(session('account-a'))
    account.resolveToken.mockResolvedValue('fixture-token')
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(
      async () => Response.json({ error: 'failed' }, { status }),
    ))
    const product = new VerbooProduct(ctx, {})
    expect(await product.getPlans()).toEqual({ ok: false, code })
  })

  it('reports a transport error that is not an account failure as a contract error', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const account = new FixtureAccount(ctx)
    account.getPlatformSession.mockResolvedValue(session('account-a'))
    account.resolveToken.mockResolvedValue('fixture-token')
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async () => { throw new Error('socket closed') }))
    const product = new VerbooProduct(ctx, {})
    expect(await product.getPlans()).toEqual({ ok: false, code: 'request_failed' })
  })

  it('treats a provider call with no HTTP status as possibly committed', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const account = new FixtureAccount(ctx)
    account.getPlatformSession.mockResolvedValue(session('account-a'))
    account.resolveToken.mockResolvedValue('fixture-token')
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async () => { throw new Error('socket closed') }))
    const product = new VerbooProduct(ctx, {})
    await expect(product.executeAgentConnection({
      connectionId: 'ca_work', slug: 'GDRIVE_LIST', version: '20251105_01', arguments: {},
    }, new AbortController().signal)).rejects.toMatchObject({ code: 'execution_unconfirmed' })
  })

  it('retains explicitly granted billing actions when invoice permission is omitted', async () => {
    const f = fixture(Response.json({ data: [{
      id: '00000000-0000-4000-8000-000000000003', groupId: plan.id, status: 'active',
      cancelAtPeriodEnd: false, management: { changePlan: false, cancelSubscription: true },
    }] }), Response.json({ data: [plan] }))

    expect(await f.product.getPlans()).toMatchObject({ ok: true, data: { subscriptions: [{
      canUpgrade: false, permissions: { cancel: true, reactivate: false, invoices: false, paymentMethod: false },
    }] } })
  })

  it('publishes first-cycle campaign prices only for eligible acquisitions, keeping ordinary recurring prices', async () => {
    const month = { initialAmountMinor: 2900, renewalAmountMinor: 4900 }
    const quarter = { initialAmountMinor: 11100, renewalAmountMinor: 14700 }
    const campaign = { id: 'holiday-2026', currency: 'usd', month, quarter }
    const offer = { currency: 'usd', priceCents: 4900, billingInterval: 'month', paymentMethods: ['stripe'] }
    const group = { ...plan, campaign, currency: 'usd', paymentProvider: 'stripe',
      offers: [offer, { ...offer, priceCents: 49000, billingInterval: 'year' }] }
    const owned = { id: plan.id, groupId: plan.id, status: 'active', cancelAtPeriodEnd: false, management: { changePlan: false } }
    const read = async (fields: Record<string, unknown>, subscriptions: object[] = []) => {
      const f = fixture(Response.json({ data: subscriptions }), Response.json({ data: [{ ...group, ...fields }] }))
      const result = await f.product.getPlans()
      if (!result.ok) throw new Error(result.code)
      return result.data.catalog
    }

    for (const subscriptions of [[], [{ ...owned, source: 'free_tokens' }], [{ ...owned, status: 'canceled' }]]) {
      const catalog = await read({}, subscriptions)
      expect(catalog).toMatchObject([
        { interval: 'month', priceCents: 4900, campaign: { id: campaign.id, ...month } },
        { interval: 'quarter', priceCents: 14700, campaign: { id: campaign.id, ...quarter } },
        { interval: 'year', priceCents: 49000 },
      ])
      expect(catalog[2]?.campaign).toBeUndefined()
    }
    const ordinary = await read({ campaign: null })
    expect(ordinary.map(p => p.interval)).toEqual(['month', 'year'])
    expect(await read({}, [owned])).toEqual(ordinary)
    for (const fields of [
      { campaign: { ...campaign, id: 'unknown' } }, { campaign: { ...campaign, currency: 'brl' } },
      { campaign: { ...campaign, month: { ...month, initialAmountMinor: 5000 } } },
      { campaign: { ...campaign, quarter: { ...quarter, renewalAmountMinor: 15000 } } },
      { paymentProvider: 'woovi' }, { waitlistEnabled: true }, { waitlistSubscribersOnly: true },
    ]) expect(await read(fields)).toEqual(ordinary)
    for (const mismatch of [{ priceCents: 5900 }, { paymentMethods: ['pix'] }, { currency: 'brl' }]) {
      const result = await read({ offers: [{ ...offer, ...mismatch }] })
      expect(result).toHaveLength(1)
      expect(result[0]?.campaign).toBeUndefined()
    }
  })

  it.each([
    ['pro', 2900, 4900],
    ['max', 8900, 11900],
    ['ultra', 14900, 19900],
  ] as const)('keeps the monthly campaign for %s when the server omits the quarterly offer', async (slug, initialAmountMinor, renewalAmountMinor) => {
    const month = { initialAmountMinor, renewalAmountMinor }
    const monthly = { billingInterval: 'month', currency: 'usd', priceCents: renewalAmountMinor, paymentMethods: ['stripe'] }
    const annual = { ...monthly, billingInterval: 'year', priceCents: renewalAmountMinor * 10 }
    const group = {
      ...plan,
      slug,
      currency: 'usd',
      paymentProvider: 'stripe',
      offers: [monthly, annual],
      campaign: { id: 'holiday-2026', currency: 'usd', month },
    }
    const f = fixture(Response.json({ data: [] }), Response.json({ data: [group] }))
    const result = await f.product.getPlans()
    if (!result.ok) throw new Error(result.code)
    expect(result.data.catalog).toMatchObject([
      { interval: 'month', priceCents: renewalAmountMinor, campaign: { id: 'holiday-2026', ...month } },
      { interval: 'year', priceCents: annual.priceCents },
    ])
    expect(result.data.catalog[1]?.campaign).toBeUndefined()
  })

  it.each([true, false])('applies the granted change permission (%s) after a Stripe trial converts to paid', async (changePlan) => {
    const paid = {
      id: plan.id, groupId: plan.id, status: 'active', source: 'stripe_trial', primary: true, cancelAtPeriodEnd: false,
      management: { changePlan },
      billing: { amountMinor: 4900, currency: 'USD', billingInterval: 'month' },
    }
    const monthly = { currency: 'usd', priceCents: 4900, billingInterval: 'month', paymentMethods: ['stripe'] }
    const group = { ...plan, currency: 'usd', paymentProvider: 'stripe', offers: [monthly], campaign: {
      id: 'holiday-2026', currency: 'usd', month: { initialAmountMinor: 2900, renewalAmountMinor: 4900 },
      quarter: { initialAmountMinor: 11100, renewalAmountMinor: 14700 },
    }, planChangeOffers: [monthly, { ...monthly, priceCents: 14700, billingInterval: 'quarter' }] }
    const f = fixture(Response.json({ data: [paid] }), Response.json({ data: [group] }))
    const result = await f.product.getPlans()
    if (!result.ok) throw new Error(result.code)
    expect(result.data.subscriptions[0]).toMatchObject({ status: 'active', canUpgrade: changePlan })
    expect(result.data.subscriptions[0]?.freeTokenTrial).toBeUndefined()
    expect(result.data.catalog[0]?.campaign).toBeUndefined()
    expect(result.data.changeCatalog?.[1]).toMatchObject({ id: plan.id, interval: 'quarter', priceCents: 14700 })
  })

  it('separates recurring plan changes from acquisition, including groups closed to new purchases', async () => {
    const recurring = (billingInterval: string, priceCents: number) => ({
      billingInterval, priceCents, currency: 'USD', paymentMethods: ['stripe'],
    })
    const monthly = recurring('month', 4900)
    const quarterly = recurring('quarter', 14700)
    const annual = recurring('year', 49000)
    const f = fixture(Response.json({ data: [] }), Response.json({ data: [
      { ...plan, offers: [monthly, annual], planChangeOffers: [monthly, quarterly, annual, { ...quarterly, priceCents: -1 }] },
      { ...plan, id: '00000000-0000-4000-8000-000000000023', name: 'Max', newAcquisitionEnabled: false,
        planChangeOffers: [recurring('quarter', 35700)] },
      { ...plan, id: '00000000-0000-4000-8000-000000000024', name: 'Legacy', newAcquisitionEnabled: false },
    ] }))
    expect(await f.product.getPlans()).toMatchObject({ ok: true, data: {
      catalog: [{ interval: 'month' }, { interval: 'year' }],
      changeCatalog: [
        { name: 'Pro', interval: 'month', priceCents: 4900 },
        { name: 'Pro', interval: 'quarter', priceCents: 14700 },
        { name: 'Pro', interval: 'year', priceCents: 49000 },
        { name: 'Max', interval: 'quarter', priceCents: 35700 },
      ],
    } })
  })

  it('reads quarterly renewals across plans and usage without offering quarterly purchases', async () => {
    const billed = {
      id: '00000000-0000-4000-8000-000000000003', groupId: plan.id, group: { name: 'Max' },
      status: 'active', currentPeriodEnd: '2027-03-23T12:00:00Z', cancelAtPeriodEnd: false,
      management: { changePlan: false, cancelSubscription: true, viewInvoices: true },
      billing: { amountMinor: 35700, currency: 'USD', billingInterval: 'quarter' },
    }
    const monthly = { priceCents: 11900, currency: 'USD', billingInterval: 'month' }
    const quarterly = { priceCents: 35700, currency: 'USD', billingInterval: 'quarter' }
    const f = fixture(
      Response.json({ data: [billed] }),
      Response.json({ data: [{ ...plan, name: 'Max', offers: [monthly, quarterly] }] }),
      Response.json({ data: [billed] }),
    )
    const record = {
      name: 'Max', canUpgrade: false, renewsAt: billed.currentPeriodEnd,
      billing: { amountMinor: 35700, currency: 'USD', interval: 'quarter' },
      permissions: { cancel: true, invoices: true },
    }
    expect(await f.product.getPlans()).toMatchObject({ ok: true, data: {
      subscriptions: [record], catalog: [{ name: 'Max', priceCents: 11900, interval: 'month' }],
    } })
    expect(await f.product.getUsageSubscriptions(f.signal)).toMatchObject({ ok: true, data: [record] })
  })

  it('projects a priced subscription and an unpriced one', async () => {
    const billed = {
      id: '00000000-0000-4000-8000-000000000003', groupId: plan.id, group: { name: 'Pro' },
      status: 'active', currentPeriodEnd: '2026-12-05T12:00:00Z', cancelAtPeriodEnd: false,
      management: { changePlan: true },
      billing: { amountMinor: 1000, currency: 'BRL', billingInterval: 'month' as const },
    }
    const unpublished = {
      ...billed, id: '00000000-0000-4000-8000-000000000004', group: null, billing: null,
    }
    const f = fixture(
      Response.json({ data: [billed, unpublished] }),
      Response.json({ data: [plan] }),
    )
    const result = await f.product.getPlans()
    expect(result.ok && result.data.subscriptions).toEqual([
      {
        id: '00000000-0000-4000-8000-000000000003', planId: plan.id, name: 'Pro',
        status: 'active', renewsAt: '2026-12-05T12:00:00Z', cancelAtEnd: false,
        canUpgrade: true, billing: { amountMinor: 1000, currency: 'BRL', interval: 'month' },
      },
      {
        // Without a group name the plan id names the subscription, and an
        // unpublished price leaves no billing projection.
        id: '00000000-0000-4000-8000-000000000004', planId: plan.id, name: plan.id,
        status: 'active', renewsAt: '2026-12-05T12:00:00Z', cancelAtEnd: false,
        canUpgrade: true, billing: null,
      },
    ])
  })
})

it('distinguishes an active free-token trial from a manual plan in the subscription list', async () => {
  const row = { id: plan.id, groupId: plan.id, status: 'active', cancelAtPeriodEnd: false,
    management: { changePlan: false } }
  const f = fixture(Response.json({ data: [{ ...row, source: 'free_tokens' }, { ...row, source: 'manual' }] }))
  const result = await f.product.getUsageSubscriptions(f.signal)
  expect(result.ok && result.data.map(subscription => subscription.freeTokenTrial)).toEqual([true, undefined])
})

it('shows a trial as exhausted only on the subscription route that was refused', async () => {
  const pro = '00000000-0000-4000-8000-000000000020'
  const team = '00000000-0000-4000-8000-000000000021'
  const trial = (groupId: string) => ({ id: `tokens:${groupId}`, source: 'free_tokens', state: 'ending', groupId, tokensRemaining: 100, tokenLimit: 1_000 })
  const subscription = (groupId: string, slug: string) => ({ id: groupId, groupId, group: { name: slug, slug }, status: 'trialing', cancelAtPeriodEnd: false, management: { changePlan: false }, billing: null })
  const f = fixture(
    Response.json({ data: { asOf: new Date().toISOString(), trials: [trial(pro), trial(team)], paidGroupIds: [] } }),
    Response.json({ data: [subscription(pro, 'pro'), subscription(team, 'team')] }),
  )
  f.ctx.on('verboo-account/trial-blocks', () => [{ slug: 'pro', reason: 'exhausted' }])
  await expect(f.product.getTrialStatus(f.signal)).resolves.toMatchObject({ ok: true, data: {
    trials: [{ groupId: pro, state: 'ended', tokensRemaining: 0 }, { groupId: team, state: 'ending', tokensRemaining: 100 }],
  } })
})

it('retains the confirmed trial balance before any attention notice', async () => {
  const balance = {
    groupId: '00000000-0000-4000-8000-000000000020',
    subscriptionId: '00000000-0000-4000-8000-000000000021',
    tokenLimit: 10_000_000, tokensRemaining: 497_784, exhausted: false, accountingBlocked: true,
  }
  const f = fixture(Response.json({
    data: { asOf: new Date().toISOString(), trials: [], freeTokenBalance: balance },
  }))
  await expect(f.product.getTrialStatus(f.signal)).resolves.toMatchObject({
    ok: true, data: { trials: [], freeTokenBalance: balance },
  })
})

it('leaves trial holds private when the account is signed out', async () => {
  const f = fixture()
  f.account.getPlatformSession.mockResolvedValue(null)
  await expect(f.product.getTrialStatus(f.signal)).resolves.toMatchObject({ ok: false, code: 'signed_out' })
  expect(f.fetch).not.toHaveBeenCalled()
})

it.each(['paid', 'unavailable', 'account changed'] as const)('handles a held trial route when subscriptions are %s', async (result) => {
  const pro = '00000000-0000-4000-8000-000000000020'
  const block = { slug: 'pro', reason: 'balance' } as const
  const subscription = { id: pro, groupId: pro, group: { name: 'Pro', slug: 'pro' }, status: 'active', cancelAtPeriodEnd: false, management: { changePlan: false }, billing: null }
  const f = fixture()
  f.ctx.on('verboo-account/trial-blocks', (_login, paidSlugs) => paidSlugs?.includes('pro') ? undefined : [block])
  f.fetch.mockResolvedValueOnce(Response.json({ data: { asOf: new Date().toISOString(), trials: [], paidGroupIds: [pro] } }))
  if (result === 'paid') {
    f.fetch.mockResolvedValueOnce(Response.json({ data: [subscription] }))
  } else {
    f.fetch.mockImplementationOnce(async () => {
      if (result === 'account changed') f.account.getPlatformSession.mockResolvedValue(session('account-b'))
      return new Response(null, { status: 500 })
    })
  }
  const outcome = await f.product.getTrialStatus(f.signal)
  if (result === 'account changed') expect(outcome).toMatchObject({ ok: false })
  else expect(outcome).toMatchObject({ ok: true, data: { inferenceBlocks: result === 'paid' ? [] : [block] } })
})

it('keeps commercial reads available when the operational fallback logger fails', async () => {
  const f = fixture(Response.json({ data: { asOf: new Date().toISOString(), trials: [], paidGroupIds: [] } }))
  const logger = vi.spyOn(console, 'error').mockImplementation(() => { throw new Error('fixture collector unavailable') })
  try { expect(await f.product.getTrialStatus(f.signal)).toMatchObject({ ok: true, data: { trials: [] } }) }
  finally { logger.mockRestore() }
})

describe('usage analytics', () => {
  it('combines the explicit concurrency limit with only the applicable subscription tier', async () => {
    const row = { id: '00000000-0000-4000-8000-000000000005', groupId: plan.id, status: 'active', cancelAtPeriodEnd: false,
      group: { name: 'Named plan', usageLimitsEnabled: true, concurrentRequests: 3, apiRateLimitRpm: 25 },
      concurrencyTier: { concurrentRequests: 2 }, management: { changePlan: true, updateCard: true, removeConcurrencyTier: true },
      activePlanChangeId: '00000000-0000-4000-8000-000000000004',
      cancellation: { collectionStatus: 'stopped', localStatus: 'complete', accessUntil: null },
    }
    const f = fixture(Response.json({ data: [row, { ...row, concurrencyRequestsOverride: 8 }, { ...row, concurrencyTier: null },
      { ...row, group: { name: 'Unlimited', usageLimitsEnabled: true } },
      { ...row, group: { name: 'Zero explicit', usageLimitsEnabled: true, concurrentRequests: 0 } },
    ] }), Response.json({ data: [{ ...plan, apiAccessEnabled: false, structuredOutputEnabled: true, enableRanking: false,
      seatPurchasesEnabled: true }, { ...plan, priceCents: null, currency: null }, { ...plan, offers: [null] }] }))
    const result = await f.product.getPlans()
    if (!result.ok) throw new Error(result.code)
    expect(result.data.subscriptions.map(item => item.limitedUsage)).toEqual([
      { concurrentRequests: 5, apiRateLimitRpm: 25 }, { concurrentRequests: 8, apiRateLimitRpm: 25 },
      { concurrentRequests: 3, apiRateLimitRpm: 25 }, {}, { concurrentRequests: 0 },
    ])
    expect(result.data.subscriptions[0]).toMatchObject({ canRemoveTier: true, activeChangeId: row.activePlanChangeId,
      permissions: { cardUpdate: true }, cancellation: row.cancellation })
    expect(result.data.catalog).toMatchObject([
      { apiAccessEnabled: false, structuredOutputEnabled: true, enableRanking: false, seatPurchasesEnabled: true },
      { unavailable: true, priceCents: null, currency: null }, { unavailable: true, priceCents: null, currency: null },
    ])
  })
  it('keeps prepaid API models out of the subscription catalog', async () => {
    const prepaid = { ...plan, id: '00000000-0000-4000-8000-000000000002', name: 'API model', priceCents: 0, billingMode: 'prepaid_tokens' }
    const unpriced = { ...plan, id: '00000000-0000-4000-8000-000000000003', name: 'Custom plan', priceCents: 0, billingMode: 'subscription' }
    const f = fixture(Response.json({ data: [] }), Response.json({ data: [plan, prepaid, unpriced] }))
    const result = await f.product.getPlans()
    expect(result.ok && result.data.catalog.map(row => row.name)).toEqual(['Pro', 'Custom plan'])
  })
  it('projects plan features from the authoritative catalog without inventing missing values', async () => {
    const featured = { ...plan, usageLimitsEnabled: true, concurrentRequests: 2, apiRateLimitRpm: 100,
      catalogModels: [{ modelName: 'model-a', displayName: 'Model A', temporary: true }, { modelName: 'model-b', displayName: null }] }
    const f = fixture(Response.json({ data: [] }), Response.json({ data: [featured] }))
    const result = await f.product.getPlans()
    expect(result.ok && result.data.catalog[0]).toMatchObject({ usageLimitsEnabled: true, concurrentRequests: 2, apiRateLimitRpm: 100,
      models: [{ name: 'Model A', temporary: true }, { name: 'model-b', temporary: false }] })
  })
  it('does not block plan purchases when optional presentation metadata is malformed', async () => {
    const f = fixture(Response.json({ data: [] }), Response.json({ data: [{ ...plan, usageLimitsEnabled: null, catalogModels: [{ displayName: 'Unknown' }] }] }))
    const result = await f.product.getPlans()
    expect(result.ok && result.data.catalog).toHaveLength(1)
    if (result.ok) {
      expect(result.data.catalog[0]).not.toHaveProperty('usageLimitsEnabled')
      expect(result.data.catalog[0]).not.toHaveProperty('models')
    }
  })
  it('uses regional offers including annual totals and does not sell a legacy price when the server lists no offers', async () => {
    const unlisted = { ...plan, id: '00000000-0000-4000-8000-000000000007', name: 'Unavailable', offers: [] }
    const offers = [
      { priceCents: 24900, currency: 'brl', billingInterval: 'month', paymentMethods: ['stripe'] },
      { priceCents: 249000, currency: 'brl', billingInterval: 'year', paymentMethods: ['stripe'] },
    ]
    const f = fixture(Response.json({ data: [] }), Response.json({ data: [{ ...plan, offers }, unlisted] }))
    const result = await f.product.getPlans()
    expect(result.ok && result.data.catalog).toMatchObject([
      { id: plan.id, priceCents: 24900, currency: 'brl', interval: 'month' },
      { id: plan.id, priceCents: 249000, currency: 'brl', interval: 'year' },
      { id: unlisted.id, priceCents: null, currency: null, unavailable: true },
    ])
  })
  it('reads allowance windows and strips backend budgets from the client projection', async () => {
    const window = { id: '00000000-0000-4000-8000-000000000007', durationSeconds: 604800,
      usedPercent: 23.5, resetsAt: '2026-12-04T10:00:00Z' }
    const group = { groupId: plan.id, groupName: 'Lite', limited: true, blocked: false,
      accountingPending: false, availableAt: null }
    const f = fixture(Response.json({ data: [{ ...group, windows: [{ ...window, limitUsd: '5.00' }] }] }))
    expect(await f.product.getUsageWindows(f.signal)).toEqual({ ok: true, data: [{ ...group, windows: [window] }] })
    expect(f.fetch.mock.calls[0]?.[0]).toContain('/api/me/usage-windows')
  })
  it('loads subscriptions without requesting the marketplace catalog', async () => {
    const f = fixture(Response.json({ data: [] }))
    expect(await f.product.getUsageSubscriptions(f.signal)).toEqual({ ok: true, data: [] })
    expect(f.fetch).toHaveBeenCalledTimes(1)
    expect(f.fetch.mock.calls[0]?.[0]).toContain('/api/me/subscriptions')
  })
  const summary = { timezone: 'America/Sao_Paulo', bucket: 'day', reqTotal: 4, tokensInTotal: 1000, tokensOutTotal: 300, cachedTokens: 250, buckets: [{ bucket: '2026-11-25T00:00:00-03:00', reqCount: 4, tokensIn: 1000, tokensOut: 300, cachedTokens: 250 }] }
  it('reads scoped subscription totals and activity through the authenticated API', async () => {
    const f = fixture(Response.json({ data: summary }), Response.json({ data: summary }), Response.json({ data: [{ date: '2026-11-25', count: 4 }] }))
    const group = '00000000-0000-4000-8000-000000000001' as PlanId
    expect(await f.product.getUsageSummary('30d', null, f.signal)).toEqual({ ok: true, data: summary })
    expect(await f.product.getUsageSummary('7d', group, f.signal)).toEqual({ ok: true, data: summary })
    expect(await f.product.getUsageActivity(f.signal)).toEqual({ ok: true, data: [{ date: '2026-11-25', count: 4 }] })
    expect(f.fetch.mock.calls[0]?.[0]).toContain('/api/me/usage/summary?period=30d&billingMode=subscription')
    expect(f.fetch.mock.calls[1]?.[0]).toContain(`/api/me/groups/${group}/usage/summary?period=7d`)
    expect(f.fetch.mock.calls[2]?.[0]).toContain('/api/me/usage/activity?days=365&billingMode=subscription')
  })
  it('rejects malformed metrics and invalid period or group without fabricating values', async () => {
    const f = fixture(Response.json({ data: { ...summary, reqTotal: -1 } }))
    expect((await f.product.getUsageSummary('30d', null, f.signal)).ok).toBe(false)
    expect((await f.product.getUsageSummary('bad' as '30d', null, f.signal)).ok).toBe(false)
    expect((await f.product.getUsageSummary('30d', 'bad' as PlanId, f.signal)).ok).toBe(false)
    expect(f.fetch).toHaveBeenCalledTimes(1)
  })
})

describe('subscription billing', () => {
  const subscription = '00000000-0000-4000-8000-000000000030' as BillingSubscriptionId
  const change = '00000000-0000-4000-8000-000000000031' as PlanChangeId
  const ownerSession = { ...session('account-a'), userId: 'billing-owner' as AccountUserId }
  const accessEnd = '2026-12-24T12:00:00Z'
  const ownedSubscription = {
    id: subscription, groupId: plan.id, group: { name: 'Pro' }, status: 'active',
    currentPeriodEnd: accessEnd, cancelAtPeriodEnd: false,
    management: { changePlan: true, cancelSubscription: true },
  }
  const quoteResponse = (fields: Record<string, unknown> = {}) => Response.json({ data: {
    policyVersion: 2, operationId: change, previewToken: 'signed-private-agent-preview', billingInterval: 'month',
    currency: 'USD', amountDueNowCents: 1200, creditNowCents: 0, nextRenewalAmountCents: 6900,
    nextRenewalAt: accessEnd, effectiveAt: accessEnd,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    undoesCancellation: false, removesConcurrencyTier: false, pixAuthorizationRequired: false, ...fields,
  } })
  const purchase = '00000000-0000-4000-8000-000000000036' as PurchaseAttemptId
  const paymentPage = 'https://checkout.stripe.com/fixture'
  const target = plan.id as PlanId
  const cardQuote = (fields: Record<string, unknown> = {}) => Response.json({ data: {
    available: true, groupId: plan.id, billingInterval: 'month', purchaseType: 'individual', offer: 'subscription',
    quantity: 1, quoteId: 'fixture-private-authorization', initialAmountMinor: 1000, renewalAmountMinor: 1200,
    currency: 'USD', expiresAt: new Date(Date.now() + 30_000).toISOString(), paymentMethods: ['card'], ...fields,
  } })
  const step = (data: Record<string, unknown> = {}) => Response.json({ data: { mode: 'stripe', attemptId: purchase, url: paymentPage, ...data } })
  const attempt = (fields: Record<string, unknown> = {}) => Response.json({ data: { id: purchase, groupId: plan.id, billingInterval: 'month',
    kind: 'subscription', status: 'requires_action', provider: 'stripe', ...fields } })

  async function setup(...responses: Response[]) {
    const f = fixture(...responses)
    f.account.getPlatformSession.mockResolvedValue(ownerSession)
    await mountBillingStorage(f.ctx)
    const reviewed = async () => {
      const result = await f.product.quotePurchase(target, 'month')
      if (!result.ok) throw new Error(result.code)
      return result.data.id
    }
    return { ...f, reviewed }
  }

  it('projects only matching purchase options and the official terms URL', async () => {
    const attemptId = '00000000-0000-4000-8000-000000000037'
    const options = { version: 1, groupId: plan.id, billingInterval: 'month', additionalAllowed: false,
      recommendation: 'checkout', subscriptions: [{ subscriptionId: subscription, action: 'resume', attemptId },
        { subscriptionId: subscription, action: 'manage' }] }
    const f = fixture(Response.json({ data: options }),
      Response.json({ data: { ...options, additionalAllowed: true } }),
      Response.json({ data: { ...options, recommendation: 'manage' } }),
      Response.json({ data: { ...options, groupId: subscription } }),
      Response.json({ data: { ...options, billingInterval: 'year' } }), new Response('{}', { status: 428 }))
    const planId = plan.id as PlanId
    const open = () => f.product.billingOptions(planId, 'month')
    await expect(open()).resolves.toEqual({ ok: true, data: { action: 'support', subscriptions: options.subscriptions } })
    await expect(open()).resolves.toMatchObject({ ok: true, data: { action: 'checkout' } })
    await expect(open()).resolves.toMatchObject({ ok: true, data: { action: 'manage' } })
    await expect(open()).resolves.toEqual({ ok: false, code: 'request_failed' })
    await expect(open()).resolves.toEqual({ ok: false, code: 'request_failed' })
    await expect(open()).resolves.toEqual({ ok: false, code: 'terms_required' })
    await expect(f.product.billingTermsURL()).resolves.toEqual({ ok: false, code: 'signed_out' })
    f.account.getPlatformSession.mockResolvedValue(ownerSession)
    await expect(f.product.billingTermsURL()).resolves.toEqual({ ok: true, data: 'https://code.verboo.ai/pt/terms/accept' })
    expect(f.fetch).toHaveBeenCalledTimes(6)
  })

  it.each(['exhausted', 'aborted', 'replaced', 'unavailable'] as const)('resolves the billing owner watch when %s', async (mode) => {
    const f = fixture()
    const controller = new AbortController()
    f.account.getPlatformSession.mockResolvedValue(ownerSession)
    const bound = await f.product.agentBilling()
    if (!bound.ok) throw new Error(bound.code)
    const view: AccountView = { status: 'credential-stored', attempt: null, links: { usageUrl: '/usage', topUpUrl: '/top-up' } }
    f.account.watch.mockImplementation(async function* () {
      yield view
      if (mode === 'aborted') controller.abort()
      if (mode === 'replaced') f.account.getPlatformSession.mockResolvedValue({ ...ownerSession, sessionId: 'replacement' as AccountSessionId })
      if (mode === 'unavailable') f.account.getPlatformSession.mockRejectedValue(new Error('Account provider unavailable'))
      if (mode !== 'exhausted') yield view
    })
    expect(await bound.data.watchOwner(controller.signal)).toBe(mode === 'replaced' || mode === 'unavailable')
    expect(f.account.watch).toHaveBeenCalledExactlyOnceWith(controller.signal, true)
    expect(f.fetch).not.toHaveBeenCalled()
  })

  it.each([['month', 2900, 4900], ['quarter', 11100, 14700]] as const)(
    'binds the %s acquisition campaign to the reviewed quote and the original confirmation',
    async (interval, initialAmountMinor, renewalAmountMinor) => {
      const campaign = { id: 'holiday-2026' as const, initialAmountMinor, renewalAmountMinor }
      const f = await setup(cardQuote({ campaign: campaign.id, billingInterval: interval, currency: 'usd',
        initialAmountMinor, renewalAmountMinor }), step(), attempt({ billingInterval: interval, status: 'succeeded' }))
      const result = await f.product.quoteCampaignPurchase(target, interval, campaign)
      if (!result.ok) throw new Error(result.code)
      expect(result.data).toMatchObject({ initialAmountMinor, renewalAmountMinor, interval })
      expect(await f.product.confirmPurchase(result.data.id)).toMatchObject({ ok: true, data: { interval, status: 'requires_action' } })
      expect(await f.product.currentPurchase(f.signal)).toMatchObject({ ok: true, data: { interval, status: 'succeeded' } })
      for (const [, init] of f.fetch.mock.calls.slice(0, 2)) {
        if (typeof init?.body !== 'string') throw new Error('Expected a JSON request body')
        expect(JSON.parse(init.body)).toMatchObject({ billingInterval: interval, campaign: campaign.id })
        expect(init?.body).not.toContain('initialAmountMinor')
      }
    },
  )

  it('reuses the reviewed quarterly campaign when the first checkout response is lost', async () => {
    const campaign = { id: 'holiday-2026' as const, initialAmountMinor: 11100, renewalAmountMinor: 14700 }
    const f = await setup(cardQuote({ ...campaign, campaign: campaign.id, billingInterval: 'quarter', currency: 'usd' }),
      new Response('{}', { status: 503 }))
    const result = await f.product.quoteCampaignPurchase(target, 'quarter', campaign)
    if (!result.ok) throw new Error(result.code)
    const issued = await f.product.confirmPurchase(result.data.id)
    if (!issued.ok) throw new Error(issued.code)
    const id = issued.data.id
    f.fetch.mockResolvedValueOnce(attempt({ id, billingInterval: 'quarter', status: 'pending', checkoutReferenceKnown: false }))
      .mockResolvedValueOnce(step())
    expect(await f.product.retryPurchase(id)).toMatchObject({ ok: true, data: { status: 'requires_action', interval: 'quarter' } })
    const original = f.fetch.mock.calls[1]?.[1]?.body
    if (typeof original !== 'string') throw new Error('Expected a JSON request body')
    expect(JSON.parse(original)).toMatchObject({ requestId: id, billingInterval: 'quarter', campaign: campaign.id })
    expect(f.fetch.mock.lastCall?.[1]?.body).toBe(original)
  })

  it('refuses missing, expired and inconsistent campaign quotes without a full-price fallback', async () => {
    const campaign = { id: 'holiday-2026' as const, initialAmountMinor: 2900, renewalAmountMinor: 4900 }
    const bad = [{ campaign: undefined }, { initialAmountMinor: 4900 }, { renewalAmountMinor: 5900 }, { currency: 'brl' },
      { paymentMethods: ['card', 'pix'] }, { expiresAt: '2000-01-01T00:00:00Z' }]
    const f = await setup(...bad.map(fields => cardQuote({ ...campaign, campaign: campaign.id, currency: 'usd', ...fields })))
    expect((await f.product.quotePurchase(target, 'quarter')).ok).toBe(false)
    expect((await f.product.quoteCampaignPurchase(target, 'year', campaign)).ok).toBe(false)
    expect(f.fetch).not.toHaveBeenCalled()
    for (const _fields of bad) {
      expect(await f.product.quoteCampaignPurchase(target, 'month', campaign)).toEqual({ ok: false, code: 'quote_changed' })
    }
    expect(f.fetch).toHaveBeenCalledTimes(bad.length)
    for (const [url] of f.fetch.mock.calls) expect(url).toContain('/checkout/quotes')
  })

  it('rejects stale, foreign or non-card authorizations before the checkout write', async () => {
    const f = await setup(cardQuote({ available: false }), cardQuote({ paymentMethods: ['pix'] }), cardQuote({ groupId: subscription }),
      cardQuote({ billingInterval: 'year' }), cardQuote({ expiresAt: '2000-01-01T00:00:00Z' }), cardQuote())
    const unreviewed = subscription as string as BillingQuoteId
    await expect(f.product.confirmPurchase(unreviewed)).resolves.toEqual({ ok: false, code: 'quote_changed' })
    const quote = () => f.product.quotePurchase(target, 'month')
    await expect(quote()).resolves.toEqual({ ok: false, code: 'quote_changed' })
    await expect(quote()).resolves.toEqual({ ok: false, code: 'quote_changed' })
    await expect(quote()).resolves.toEqual({ ok: false, code: 'request_failed' })
    await expect(quote()).resolves.toEqual({ ok: false, code: 'request_failed' })
    await expect(f.product.confirmPurchase(await f.reviewed())).resolves.toEqual({ ok: false, code: 'quote_changed' })
    const correct = await f.reviewed()
    await expect(f.product.confirmPurchase(unreviewed)).resolves.toEqual({ ok: false, code: 'quote_changed' })
    f.account.getPlatformSession.mockResolvedValue({ ...ownerSession, sessionId: 'renewed-session' as AccountSessionId })
    await expect(f.product.confirmPurchase(correct)).resolves.toEqual({ ok: false, code: 'quote_changed' })
    expect(f.fetch).toHaveBeenCalledTimes(6)
    expect(f.fetch.mock.calls.every(([url]) => url === 'https://code.verboo.ai/api/me/checkout/quotes')).toBe(true)
  })

  it('fences duplicate confirmations and removes the durable operation only after verified reactivation', async () => {
    const f = await setup(cardQuote(), Response.json({ data: { mode: 'reactivated' } }))
    const quote = await f.reviewed()
    const [first, duplicate, current, dismissed] = await Promise.all([
      f.product.confirmPurchase(quote), f.product.confirmPurchase(quote),
      f.product.currentPurchase(f.signal), f.product.dismissPurchase(purchase),
    ])
    expect(first).toMatchObject({ ok: true, data: { status: 'reactivated', url: null } })
    expect(duplicate).toMatchObject({ ok: false })
    expect(current).toEqual({ ok: true, data: null })
    expect(dismissed).toEqual({ ok: true, data: false })
    expect(await f.product.currentPurchase(f.signal)).toEqual({ ok: true, data: null })
    expect(f.fetch).toHaveBeenCalledTimes(2)
  })

  it('waits for persisted payment after a provider returns directly to the product', async () => {
    const f = await setup(cardQuote(), step({ url: 'https://code.verboo.ai/checkout/return?attempt=' + purchase }),
      cardQuote(), attempt({ status: 'pending' }), attempt({ status: 'succeeded' }), attempt({ status: 'succeeded' }))
    await expect(f.product.confirmPurchase(await f.reviewed())).resolves.toMatchObject({ ok: true, data: { id: purchase, status: 'pending', url: null } })
    await expect(f.product.confirmPurchase(await f.reviewed())).resolves.toEqual({ ok: false, code: 'request_failed' })
    await expect(f.product.dismissPurchase('00000000-0000-4000-8000-000000000042' as PurchaseAttemptId)).resolves.toEqual({ ok: true, data: false })
    await expect(f.product.dismissPurchase(purchase)).resolves.toEqual({ ok: true, data: false })
    await expect(f.product.currentPurchase(f.signal)).resolves.toMatchObject({ ok: true, data: { id: purchase, status: 'succeeded' } })
    await expect(f.product.dismissPurchase(purchase)).resolves.toEqual({ ok: true, data: true })
    await expect(f.product.currentPurchase(f.signal)).resolves.toEqual({ ok: true, data: null })
    expect(f.fetch.mock.calls.filter(([url]) => url === 'https://code.verboo.ai/api/me/groups/' + plan.id + '/checkout')).toHaveLength(1)
  })

  it('recovers a hosted checkout from its confirmed server identity and rejects unrelated replies', async () => {
    const other = '00000000-0000-4000-8000-000000000042' as PurchaseAttemptId
    const f = await setup(Response.json({ data: { mode: 'reactivated' } }), step({ attemptId: other }), step(), attempt({ id: other }),
      step(), attempt(), step(), new Response('{}', { status: 404 }), new Response('{}', { status: 404 }), attempt({ id: other }), attempt(),
      attempt({ status: 'failed', errorCode: 'checkout_abandoned' }), attempt({ status: 'failed', errorCode: 'checkout_abandoned' }))
    for (let index = 0; index < 3; index++) {
      await expect(f.product.resumePurchase(purchase)).resolves.toEqual({ ok: false, code: 'request_failed' })
    }
    await expect(f.product.resumePurchase(purchase)).resolves.toEqual({ ok: true, data: paymentPage })
    await expect(f.product.resumePurchase(purchase)).resolves.toEqual({ ok: true, data: paymentPage })
    await expect(f.product.currentPurchase(f.signal)).resolves.toMatchObject({ ok: true, data: { id: purchase, status: 'unconfirmed' } })
    await expect(f.product.currentPurchase(f.signal)).resolves.toEqual({ ok: false, code: 'request_failed' })
    await expect(f.product.abandonPurchase(purchase)).resolves.toMatchObject({ ok: true, data: { id: purchase, status: 'abandoned' } })
    await expect(f.product.dismissPurchase(purchase)).resolves.toEqual({ ok: true, data: true })
    const resume = f.fetch.mock.calls.filter(([url]) => typeof url === 'string' && url.endsWith('/resume'))
    expect(resume).toHaveLength(5)
    expect(resume.every(([, init]) => new Headers(init?.headers).get('x-request-id') === purchase)).toBe(true)
  })

  it('never abandons or retries an unrelated purchase and validates its abandonment receipt', async () => {
    const other = '00000000-0000-4000-8000-000000000042' as PurchaseAttemptId
    const f = await setup(cardQuote(), step(), attempt({ status: 'pending' }), attempt({ status: 'pending' }),
      attempt(), attempt({ groupId: subscription }), attempt(), attempt({ id: other }), attempt(), attempt({ billingInterval: 'year' }),
      attempt({ status: 'succeeded' }))
    await expect(f.product.confirmPurchase(await f.reviewed())).resolves.toMatchObject({ ok: true, data: { status: 'requires_action', id: purchase } })
    await expect(f.product.retryPurchase(other)).resolves.toEqual({ ok: false, code: 'request_failed' })
    await expect(f.product.retryPurchase(purchase)).resolves.toMatchObject({ ok: true, data: { id: purchase, status: 'pending' } })
    for (let index = 0; index < 4; index++) {
      await expect(f.product.abandonPurchase(purchase)).resolves.toEqual({ ok: false, code: 'request_failed' })
    }
    const requests = f.fetch.mock.calls.filter(([url]) => typeof url === 'string' && url.endsWith('/abandon'))
    expect(requests).toHaveLength(3)
    const initial = new Headers(f.fetch.mock.calls[1]?.[1]?.headers)
    expect(requests.every(([, init]) => new Headers(init?.headers).get('x-verboo-operation-id') === initial.get('x-verboo-operation-id'))).toBe(true)
  })

  it('resumes the exact trial payment through its legacy invoice or a validated provider URL', async () => {
    const id = purchase as string as TrialAttemptId
    const trial = subscription as string as TrialId
    const pending = () => Response.json({ data: { status: 'pending' } })
    const conflict = () => new Response('{}', { status: 409 })
    const invoice = 'https://invoice.stripe.com/fixture'
    const f = fixture(pending(), Response.json({ data: { status: 'succeeded' } }), pending(), step(), pending(), step({ attemptId: subscription }),
      pending(), Response.json({ data: { mode: 'other' } }), pending(), conflict(), pending(), conflict(),
      pending(), conflict(), Response.json({ data: { state: 'requires_action', attemptId: subscription } }),
      pending(), conflict(), Response.json({ data: { state: 'completed', attemptId: purchase } }),
      pending(), conflict(), Response.json({ data: { state: 'requires_action', attemptId: purchase, hostedInvoiceUrl: invoice } }),
      pending(), conflict(), Response.json({ data: { state: 'pix_pending', attemptId: purchase } }))
    await expect(f.product.trialPaymentStatus(id)).resolves.toEqual({ ok: true, data: { status: 'pending' } })
    await expect(f.product.resumeTrialPayment(id)).resolves.toEqual({ ok: true, data: { status: 'completed', attemptId: id, url: null } })
    await expect(f.product.resumeTrialPayment(id)).resolves.toEqual({ ok: true, data: { status: 'requires_action', attemptId: id, url: paymentPage } })
    await expect(f.product.resumeTrialPayment(id)).resolves.toEqual({ ok: false, code: 'request_failed' })
    await expect(f.product.resumeTrialPayment(id, trial)).resolves.toEqual({ ok: false, code: 'contract_error' })
    await expect(f.product.resumeTrialPayment(id)).resolves.toEqual({ ok: false, code: 'request_failed' })
    await expect(f.product.resumeTrialPayment(id, 'tokens:retired' as TrialId)).resolves.toEqual({ ok: false, code: 'request_failed' })
    await expect(f.product.resumeTrialPayment(id, trial)).resolves.toEqual({ ok: false, code: 'request_failed' })
    await expect(f.product.resumeTrialPayment(id, trial)).resolves.toEqual({ ok: false, code: 'request_failed' })
    await expect(f.product.resumeTrialPayment(id, trial)).resolves.toMatchObject({ ok: true, data: { attemptId: id, url: invoice } })
    await expect(f.product.resumeTrialPayment(id, trial)).resolves.toMatchObject({ ok: true, data: { attemptId: id,
      url: 'https://code.verboo.ai/pt/settings/billing?subscription=' + subscription + '&action=convert' } })
    expect(f.fetch.mock.calls.every(([, options]) => options?.method === 'GET')).toBe(true)
  })

  it('keeps the token activation tied to the reviewed USD offer and original request identity', async () => {
    const id = purchase as string as TrialAttemptId
    const trial = ('tokens:' + plan.id) as TrialId
    const usd = { ...plan, currency: 'USD' }
    const productPlans = [Response.json({ data: [] }), Response.json({ data: [usd] })]
    const expiresAt = new Date(Date.now() + 30_000).toISOString()
    const offered = () => [Response.json({ data: { asOf: new Date().toISOString(), paidGroupIds: [], trials: [{ id: trial,
      groupId: target, source: 'free_tokens', state: 'ended', tokensRemaining: 0, hasSavedCard: true,
    }] } }), Response.json({ data: { token: 'fixture-token-activation', attemptId: id, groupId: target, amountCents: 1000,
      renewalAmountCents: 1200, currency: 'usd', billingInterval: 'month', expiresAt, card: { brand: 'visa', last4: '4242' },
    } }), Response.json({ data: { available: false, currency: 'USD', initialAmountMinor: 0, renewalAmountMinor: 0,
      paymentMethods: [], billingInterval: 'month',
    } })]
    const invalid = fixture(Response.json({ data: [] }), Response.json({ data: [plan] }),
      Response.json({ data: [] }), Response.json({ data: {} }))
    await expect(invalid.product.trialOffer(trial, target, 'pix')).resolves.toEqual({ ok: false, code: 'request_failed' })
    await expect(invalid.product.trialOffer(trial, target)).resolves.toEqual({ ok: false, code: 'request_failed' })
    const f = fixture(...productPlans, ...offered(), Response.json({ data: { state: 'converted', attemptId: id } }))
    const review = await f.product.trialOffer(trial, target)
    if (!review.ok) throw new Error(review.code)
    expect(review.data).toMatchObject({ attemptId: id, paymentMethod: 'card', currency: 'USD' })
    expect(JSON.stringify(review.data)).not.toContain('fixture-token-activation')
    f.account.getPlatformSession.mockResolvedValue(null)
    await expect(f.product.confirmTrialOffer(review.data.id, 'card', id)).resolves.toEqual({ ok: false, code: 'signed_out' })
    f.account.getPlatformSession.mockResolvedValue(session('account-a'))
    await expect(f.product.confirmTrialOffer(review.data.id, 'card', id))
      .resolves.toEqual({ ok: true, data: { attemptId: id, status: 'completed', url: null } })
    const [path, init] = f.fetch.mock.lastCall ?? []
    expect(path).toBe('https://code.verboo.ai/api/me/free-tokens/activate')
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).get('x-request-id')).toBe(id)
  })

  it.each(['month', 'quarter', 'year'] as const)('binds both change requests to the selected %s cycle', async (interval) => {
    const f = await setup(quoteResponse({ billingInterval: interval, amountDueNowCents: 0, nextRenewalAmountCents: 35700 }),
      Response.json({ data: { operationId: change, status: 'scheduled', effectiveAt: accessEnd } }))
    const preview = await f.product.quotePlanChange(subscription, target, interval, false)
    if (!preview.ok) throw new Error(preview.code)
    expect(preview.data).toMatchObject({ interval, amountDueNowCents: 0, nextRenewalAmountCents: 35700 })
    expect(await f.product.confirmPlanChange(preview.data.id)).toMatchObject({ ok: true, data: { status: 'scheduled' } })
    expect(f.fetch).toHaveBeenCalledTimes(2)
    for (const [, init] of f.fetch.mock.calls) {
      expect(init?.body).toContain(`"targetBillingInterval":"${interval}"`)
      expect(init?.body).not.toContain('campaign')
    }
  })

  it('uses only a reviewed plan change and forwards the original journey into recovery', async () => {
    const tier = '00000000-0000-4000-8000-000000000038'
    const progress = (status: string) => Response.json({ data: { operationId: change, status, effectiveAt: accessEnd } })
    const f = await setup(quoteResponse({ billingInterval: 'year' }), quoteResponse({ pixAuthorizationRequired: true }),
      quoteResponse({ expiresAt: '2000-01-01T00:00:00Z' }), quoteResponse({ pixAuthorizationRequired: true, pixMandateAmountCents: 350,
        concurrencyTierId: tier }), progress('scheduled'), new Response('{}', { status: 404 }), progress('scheduled'), progress('scheduled'),
      quoteResponse(), progress('scheduled'))
    const preview = () => f.product.quotePlanChange(subscription, target, 'month', false)
    const wrong = '00000000-0000-4000-8000-000000000039' as BillingQuoteId
    await expect(f.product.confirmPlanChange(wrong)).resolves.toEqual({ ok: false, code: 'quote_changed' })
    await expect(preview()).resolves.toEqual({ ok: false, code: 'quote_changed' })
    await expect(preview()).resolves.toEqual({ ok: false, code: 'quote_changed' })
    const expired = await preview()
    if (!expired.ok) throw new Error(expired.code)
    await expect(f.product.confirmPlanChange(expired.data.id)).resolves.toEqual({ ok: false, code: 'quote_changed' })
    const current = await preview()
    if (!current.ok) throw new Error(current.code)
    expect(current.data).toMatchObject({ pixMandateAmountCents: 350 })
    expect(JSON.stringify(current.data)).not.toContain('signed-private-agent-preview')
    await expect(f.product.confirmPlanChange(wrong)).resolves.toEqual({ ok: false, code: 'quote_changed' })
    await expect(f.product.confirmPlanChange(current.data.id)).resolves.toMatchObject({ ok: true, data: { id: change, status: 'scheduled' } })
    await expect(f.product.currentBillingChange(subscription, f.signal))
      .resolves.toMatchObject({ ok: true, data: { id: change, status: 'unconfirmed' } })
    await expect(f.product.currentBillingChange(subscription, f.signal))
      .resolves.toMatchObject({ ok: true, data: { id: change, status: 'scheduled' } })
    await expect(f.product.billingChangeStatus(change, f.signal)).resolves.toMatchObject({ ok: true, data: { id: change, status: 'scheduled' } })
    const later = await preview()
    if (!later.ok) throw new Error(later.code)
    await expect(f.product.confirmPlanChange(later.data.id)).resolves.toMatchObject({ ok: true, data: { id: change, status: 'scheduled' } })
    const writes = f.fetch.mock.calls.filter(([url]) => typeof url === 'string' && url.endsWith('/change-plan'))
    expect(writes).toHaveLength(1)
    expect(writes[0]?.[1]?.body).toBe(JSON.stringify({ targetGroupId: target, targetBillingInterval: 'month',
      previewToken: 'signed-private-agent-preview', removeConcurrencyTier: false, targetConcurrencyTierId: tier }))
    const checks = f.fetch.mock.calls.filter(([url]) => typeof url === 'string' && url.endsWith('/plan-changes/' + change))
    for (const [, init] of checks) {
      const expected = new Headers(writes[0]?.[1]?.headers)
      const actual = new Headers(init?.headers)
      for (const header of ['x-verboo-journey-id', 'x-verboo-operation-id', 'x-request-id']) expect(actual.get(header)).toBe(expected.get(header))
    }
  })

  it('releases a rejected plan change only after explicit no-write evidence', async () => {
    const tier = '00000000-0000-4000-8000-000000000038'
    const f = await setup(quoteResponse({ concurrencyTierId: tier, removesConcurrencyTier: true }),
      new Response('{}', { status: 428 }), quoteResponse(),
      new Response('{}', { status: 409, headers: { 'x-verboo-quote-rejected': 'true' } }),
      quoteResponse(), Response.json({ data: { operationId: change, status: 'completed' } }),
      new Response('{}', { status: 403 }))
    const preview = async (remove = false) => {
      const result = await f.product.quotePlanChange(subscription, target, 'month', remove)
      if (!result.ok) throw new Error(result.code)
      return result.data.id
    }
    await expect(f.product.confirmPlanChange(await preview(true))).resolves.toEqual({ ok: false, code: 'terms_required' })
    expect(f.fetch.mock.calls[1]?.[1]?.body).toBe(JSON.stringify({ targetGroupId: target, targetBillingInterval: 'month',
      previewToken: 'signed-private-agent-preview', removeConcurrencyTier: true }))
    await expect(f.product.currentBillingChange(subscription, f.signal)).resolves.toEqual({ ok: true, data: null })
    await expect(f.product.confirmPlanChange(await preview())).resolves.toEqual({ ok: false, code: 'quote_changed' })
    await expect(f.product.currentBillingChange(subscription, f.signal)).resolves.toEqual({ ok: true, data: null })
    await expect(f.product.confirmPlanChange(await preview())).resolves.toMatchObject({ ok: true, data: { status: 'completed' } })
    await expect(f.product.currentBillingChange(subscription, f.signal)).resolves.toEqual({ ok: false, code: 'request_failed' })
  })

  it('allows an agent to read only the selected or persisted subscription operation', async () => {
    const other = '00000000-0000-4000-8000-000000000039' as PlanChangeId
    const f = await setup(Response.json({ data: { operationId: change, status: 'scheduled' } }), new Response('{}', { status: 404 }))
    const bound = await f.product.agentBilling()
    if (!bound.ok) throw new Error(bound.code)
    const selected = { id: subscription, planId: target, name: 'Pro', status: 'active', renewsAt: accessEnd, cancelAtEnd: false,
      canUpgrade: true, billing: null }
    await expect(bound.data.changeStatus(selected, undefined, f.signal)).resolves.toEqual({ ok: true, data: null })
    await expect(bound.data.changeStatus({ ...selected, activeChangeId: change }, other, f.signal)).resolves.toEqual({ ok: false, code: 'not_found' })
    await expect(bound.data.changeStatus({ ...selected, activeChangeId: change }, undefined, f.signal))
      .resolves.toMatchObject({ ok: true, data: { id: change, status: 'scheduled' } })
    await expect(bound.data.cancellationStatus(subscription, f.signal)).resolves.toEqual({ ok: true, data: null })
    expect(f.fetch).toHaveBeenCalledTimes(2)
  })

  const lifecycleId = '00000000-0000-4000-8000-000000000041'
  const cancellationReceipt = (fields: Record<string, unknown> = {}) => ({
    collectionStatus: 'stopping', localStatus: 'pending', accessUntil: accessEnd, operationId: lifecycleId, ...fields,
  })
  const lifecycleRow = (fields: Record<string, unknown> = {}) => Response.json({ data: [{ ...ownedSubscription, ...fields }] })

  it('retains unconfirmed cancellation state until the same persisted operation is complete', async () => {
    const done = cancellationReceipt({ collectionStatus: 'stopped', localStatus: 'complete' })
    const f = await setup(lifecycleRow(), new Response(null, { status: 204 }), new Response('{}', { status: 404 }),
      Response.json({ data: cancellationReceipt() }), new Response('{}', { status: 404 }),
      Response.json({ data: cancellationReceipt() }), Response.json({ data: done }), new Response('{}', { status: 403 }),
      Response.json({ data: cancellationReceipt({ collectionStatus: 'reconciliation_required' }) }))
    await expect(f.product.currentSubscriptionLifecycle(subscription, false, f.signal)).resolves.toEqual({ ok: true, data: null })
    await expect(f.product.updateSubscription(subscription, 'cancel', 'en-US'))
      .resolves.toEqual({ ok: true, data: { action: 'cancel', status: 'unconfirmed', cancellation: null } })
    await expect(f.product.updateSubscription(subscription, 'cancel', 'en-US'))
      .resolves.toEqual({ ok: true, data: { action: 'cancel', status: 'unconfirmed', cancellation: null } })
    const read = (check = false) => f.product.currentSubscriptionLifecycle(subscription, check, f.signal)
    await expect(read()).resolves.toMatchObject({ ok: true, data: { status: 'unconfirmed' } })
    for (let index = 0; index < 3; index++) {
      await expect(read()).resolves.toMatchObject({ ok: true, data: { status: 'pending', cancellation: { operationId: lifecycleId } } })
    }
    await expect(read()).resolves.toEqual({ ok: true, data: { action: 'cancel', status: 'confirmed', cancellation: done } })
    await expect(read()).resolves.toEqual({ ok: true, data: null })
    await expect(read(true)).resolves.toEqual({ ok: false, code: 'request_failed' })
    await expect(read(true)).resolves.toMatchObject({ ok: true, data: { status: 'reconciliation_required' } })
    expect(f.fetch.mock.calls[1]?.[1]?.body).toBe('{"locale":"en"}')
    expect(f.fetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1)
  })

  it('checks lifecycle permission and clears the durable write on a verified success or rejection', async () => {
    const kept = { cancelAtPeriodEnd: true, management: { changePlan: true, reactivateSubscription: true } }
    const done = cancellationReceipt({ collectionStatus: 'stopped', localStatus: 'complete' })
    const f = await setup(Response.json({ data: [] }), lifecycleRow(),
      lifecycleRow({ ...kept, cancelAtPeriodEnd: false }), lifecycleRow(), new Response('{}', { status: 428 }),
      lifecycleRow(), Response.json({ data: done }), lifecycleRow(kept), new Response(null, { status: 204 }))
    await expect(f.product.updateSubscription(subscription, 'cancel')).resolves.toEqual({ ok: false, code: 'not_found' })
    await expect(f.product.updateSubscription(subscription, 'reactivate')).resolves.toEqual({ ok: false, code: 'request_failed' })
    await expect(f.product.updateSubscription(subscription, 'reactivate')).resolves.toEqual({ ok: false, code: 'request_failed' })
    await expect(f.product.updateSubscription(subscription, 'cancel', 'zh-CN')).resolves.toEqual({ ok: false, code: 'terms_required' })
    await expect(f.product.updateSubscription(subscription, 'cancel', 'zh-CN'))
      .resolves.toEqual({ ok: true, data: { action: 'cancel', status: 'confirmed', cancellation: done } })
    await expect(f.product.updateSubscription(subscription, 'reactivate'))
      .resolves.toEqual({ ok: true, data: { action: 'reactivate', status: 'confirmed', cancellation: null } })
    await expect(f.product.currentSubscriptionLifecycle(subscription, false, f.signal)).resolves.toEqual({ ok: true, data: null })
    const writes = f.fetch.mock.calls.filter(([, options]) => options?.method === 'POST')
    expect(writes.map(([, options]) => options?.body)).toEqual(['{"locale":"zh"}', '{"locale":"zh"}', undefined])
  })

  it('keeps invoice and card reads safe when the server has no displayed provider URL', async () => {
    const empty = { id: 'invoice', number: '001', created: accessEnd, amountDue: 1000, amountPaid: 0, currency: 'USD', status: 'open' }
    const f = fixture(Response.json({ data: [empty] }), Response.json({ data: null }),
      Response.json({ data: { id: lifecycleId, status: 'confirmed', url: paymentPage } }),
      Response.json({ data: { id: lifecycleId, status: 'pending', url: 'https://invoice.stripe.com/fixture' } }),
      Response.json({ data: { id: lifecycleId, status: 'pending', url: 'https://invalid.example.invalid' } }),
      Response.json({ data: { status: 'pending' } }))
    await expect(f.product.billingInvoices(subscription)).resolves.toEqual({ ok: true, data: [{ ...empty, url: null }] })
    await expect(f.product.currentBillingCardUpdate(subscription, f.signal)).resolves.toEqual({ ok: true, data: null })
    for (let index = 0; index < 4; index++) {
      await expect(f.product.startBillingCardUpdate(subscription, lifecycleId)).resolves.toEqual({ ok: false, code: 'request_failed' })
    }
  })

  it('rejects a stale agent response after the verified account changes during its read', async () => {
    const f = fixture()
    f.account.getPlatformSession.mockResolvedValue(ownerSession)
    const bound = await f.product.agentBilling()
    if (!bound.ok) throw new Error(bound.code)
    await expect(f.product.currentPurchase(f.signal)).resolves.toEqual({ ok: false, code: 'request_failed' })
    f.fetch.mockImplementationOnce(async () => {
      f.account.getPlatformSession.mockResolvedValue({ ...ownerSession, userId: 'another-billing-account' as AccountUserId })
      return Response.json({ data: [] })
    }).mockResolvedValueOnce(Response.json({ data: [plan] }))
    await expect(bound.data.plans(f.signal)).resolves.toEqual({ ok: false, code: 'account_changed' })
  })

  it('keeps the original purchase when a canonical provider attempt is temporarily missing', async () => {
    const f = await setup(cardQuote(), step(), new Response('{}', { status: 404 }),
      attempt({ groupId: subscription }), attempt({ billingInterval: 'year' }))
    await f.product.confirmPurchase(await f.reviewed())
    await expect(f.product.currentPurchase(f.signal)).resolves.toMatchObject({ ok: true, data: { id: purchase, status: 'unconfirmed' } })
    await expect(f.product.currentPurchase(f.signal)).resolves.toEqual({ ok: false, code: 'request_failed' })
    await expect(f.product.currentPurchase(f.signal)).resolves.toEqual({ ok: false, code: 'request_failed' })
    expect(f.fetch.mock.calls.slice(2).map(([address]) => address)).toEqual(Array.from({ length: 3 },
      () => 'https://code.verboo.ai/api/me/purchase-attempts/' + purchase))
  })

  it('retries only one exact checkout while the original request is in flight', async () => {
    const f = await setup(cardQuote(), new Response('{}', { status: 503 }))
    const issued = await f.product.confirmPurchase(await f.reviewed())
    if (!issued.ok) throw new Error(issued.code)
    const attemptId = issued.data.id
    const unresolved = () => attempt({ id: attemptId, status: 'pending', checkoutReferenceKnown: false })
    f.fetch.mockResolvedValueOnce(new Response('{}', { status: 404 })).mockResolvedValueOnce(new Response('{}', { status: 403 }))
    await expect(f.product.currentPurchase(f.signal)).resolves.toEqual({ ok: false, code: 'request_failed' })
    const sending = Promise.withResolvers<Response>()
    f.fetch.mockResolvedValueOnce(unresolved()).mockResolvedValueOnce(unresolved()).mockReturnValueOnce(sending.promise)
    const first = f.product.retryPurchase(attemptId)
    const second = f.product.retryPurchase(attemptId)
    await vi.waitFor(() => { expect(f.fetch).toHaveBeenCalledTimes(7) })
    await expect(second).resolves.toEqual({ ok: false, code: 'request_failed' })
    sending.resolve(step())
    await expect(first).resolves.toMatchObject({ ok: true, data: { id: purchase, status: 'requires_action' } })
    expect(f.fetch.mock.lastCall?.[1]?.body).toBe(f.fetch.mock.calls[1]?.[1]?.body)
    expect(new Headers(f.fetch.mock.lastCall?.[1]?.headers).get('x-request-id')).toBe(attemptId)
  })

  it('refuses expired or mismatched close receipts after a purchase is unconfirmed', async () => {
    const now = Date.now()
    const time = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const f = await setup(cardQuote({ expiresAt: new Date(now + 1_000).toISOString() }), new Response('{}', { status: 503 }))
      const issued = await f.product.confirmPurchase(await f.reviewed())
      if (!issued.ok) throw new Error(issued.code)
      const attemptId = issued.data.id
      const pending = () => attempt({ id: attemptId, status: 'pending', checkoutReferenceKnown: false })
      f.fetch.mockResolvedValueOnce(pending()).mockResolvedValueOnce(pending())
      await expect(f.product.currentPurchase(f.signal)).resolves.toMatchObject({ ok: true, data: { canRetry: true } })
      const currentPurchase = f.product.currentPurchase.bind(f.product)
      const current = vi.spyOn(f.product, 'currentPurchase').mockImplementationOnce(async (signal) => {
        const result = await currentPurchase(signal)
        time.mockReturnValue(now + 2_000)
        return result
      })
      await expect(f.product.retryPurchase(attemptId)).resolves.toEqual({ ok: false, code: 'request_failed' })
      current.mockRestore()
      f.fetch.mockResolvedValueOnce(pending())
      const polled = await f.product.currentPurchase(f.signal)
      expect(polled).toMatchObject({ ok: true, data: { status: 'pending' } })
      if (polled.ok && polled.data !== null) expect(polled.data).not.toHaveProperty('canRetry')
      f.fetch.mockResolvedValueOnce(new Response('{}', { status: 404 })).mockResolvedValueOnce(new Response('{}', { status: 404 }))
        .mockResolvedValueOnce(Response.json({ data: { requestId: purchase, closed: true } }))
      await expect(f.product.abandonPurchase(attemptId)).resolves.toEqual({ ok: false, code: 'request_failed' })
      expect(new Headers(f.fetch.mock.lastCall?.[1]?.headers).get('x-request-id')).toBe(attemptId)
      expect(f.fetch.mock.lastCall?.[0]).toContain('/by-request/' + attemptId + '/close-unstarted')
    } finally { time.mockRestore() }
  })

  it('drops an in-flight purchase read after the verified purchase has been dismissed', async () => {
    const f = await setup(cardQuote(), step())
    await f.product.confirmPurchase(await f.reviewed())
    const delayed = Promise.withResolvers<Response>()
    f.fetch.mockReturnValueOnce(delayed.promise).mockResolvedValueOnce(attempt({ status: 'succeeded' }))
    const reading = f.product.currentPurchase(f.signal)
    await vi.waitFor(() => { expect(f.fetch).toHaveBeenCalledTimes(3) })
    await expect(f.product.dismissPurchase(purchase)).resolves.toEqual({ ok: true, data: true })
    delayed.resolve(attempt({ status: 'succeeded' }))
    await expect(reading).resolves.toEqual({ ok: false, code: 'request_failed' })
  })

  it('preserves the first persisted identity when two callers resume the same attempt concurrently', async () => {
    const f = await setup()
    const firstRead = Promise.withResolvers<Response>()
    const secondRead = Promise.withResolvers<Response>()
    const lookup = 'https://code.verboo.ai/api/me/purchase-attempts/' + purchase
    f.fetch.mockImplementation(async (url) => {
      if (url === lookup + '/resume') return step()
      if (url === lookup) {
        const lookups = f.fetch.mock.calls.filter(([request]) => request === lookup)
        return lookups.length === 1 ? firstRead.promise : secondRead.promise
      }
      throw new Error('Fixture checkout received an unexpected request')
    })
    const first = f.product.resumePurchase(purchase)
    await vi.waitFor(() => { expect(f.fetch).toHaveBeenCalledTimes(2) })
    const second = f.product.resumePurchase(purchase)
    await vi.waitFor(() => { expect(f.fetch).toHaveBeenCalledTimes(4) })
    firstRead.resolve(attempt())
    await expect(first).resolves.toEqual({ ok: true, data: paymentPage })
    secondRead.resolve(attempt())
    await expect(second).resolves.toEqual({ ok: true, data: paymentPage })
    const [firstLink] = f.fetch.mock.calls
    f.fetch.mockResolvedValueOnce(attempt({ id: purchase, status: 'pending', checkoutReferenceKnown: false }))
    const polled = await f.product.currentPurchase(f.signal)
    expect(polled).toMatchObject({ ok: true, data: { id: purchase, status: 'pending' } })
    expect(new Headers(f.fetch.mock.lastCall?.[1]?.headers).get('x-verboo-operation-id'))
      .toBe(new Headers(firstLink?.[1]?.headers).get('x-verboo-operation-id'))
  })

  it('keeps a resolved purchase if the login changes after reading the terminal result', async () => {
    const f = await setup(cardQuote(), step(), attempt({ status: 'succeeded' }), attempt({ status: 'succeeded' }))
    await f.product.confirmPurchase(await f.reviewed())
    const currentPurchase = f.product.currentPurchase.bind(f.product)
    vi.spyOn(f.product, 'currentPurchase').mockImplementationOnce(async (signal) => {
      const result = await currentPurchase(signal)
      f.account.getPlatformSession.mockResolvedValue({ ...ownerSession, sessionId: 'new-login' as AccountSessionId })
      return result
    })
    await expect(f.product.dismissPurchase(purchase)).resolves.toEqual({ ok: true, data: false })
    await expect(f.product.currentPurchase(f.signal)).resolves.toMatchObject({ ok: true, data: { id: purchase, status: 'succeeded' } })
  })

  it('serializes plan changes and lifecycle writes for the same subscription', async () => {
    const f = await setup(quoteResponse())
    const pending = Promise.withResolvers<Response>()
    const preview = () => f.product.quotePlanChange(subscription, target, 'month', false)
    const firstQuote = await preview()
    if (!firstQuote.ok) throw new Error(firstQuote.code)
    f.fetch.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(quoteResponse())
    const writing = f.product.confirmPlanChange(firstQuote.data.id)
    await vi.waitFor(() => { expect(f.fetch).toHaveBeenCalledTimes(2) })
    await expect(f.product.currentSubscriptionLifecycle(subscription, true, f.signal)).resolves.toEqual({ ok: true, data: null })
    await expect(f.product.updateSubscription(subscription, 'cancel')).resolves.toEqual({ ok: false, code: 'request_failed' })
    const secondQuote = await preview()
    if (!secondQuote.ok) throw new Error(secondQuote.code)
    await expect(f.product.confirmPlanChange(secondQuote.data.id)).resolves.toEqual({ ok: false, code: 'request_failed' })
    pending.resolve(Response.json({ data: { operationId: change, status: 'completed' } }))
    await expect(writing).resolves.toMatchObject({ ok: true, data: { status: 'completed', id: change } })
    expect(f.fetch.mock.calls.filter(([url]) => typeof url === 'string' && url.endsWith('/change-plan'))).toHaveLength(1)
  })

  it('checks expiry again after the previous change is reconciled', async () => {
    const now = Date.now()
    const time = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const complete = () => Response.json({ data: { operationId: change, status: 'completed' } })
      const f = await setup(quoteResponse(), complete())
      const preview = () => f.product.quotePlanChange(subscription, target, 'month', false)
      const first = await preview()
      if (!first.ok) throw new Error(first.code)
      await expect(f.product.confirmPlanChange(first.data.id)).resolves.toMatchObject({ ok: true, data: { status: 'completed' } })
      f.fetch.mockResolvedValueOnce(quoteResponse({ expiresAt: new Date(now + 1000).toISOString() }))
      const second = await preview()
      if (!second.ok) throw new Error(second.code)
      f.fetch.mockImplementationOnce(async () => { time.mockReturnValue(now + 2000); return complete() })
      await expect(f.product.confirmPlanChange(second.data.id)).resolves.toEqual({ ok: false, code: 'quote_changed' })
      expect(f.fetch).toHaveBeenCalledTimes(4)
      expect(f.fetch.mock.lastCall?.[1]?.method).toBe('GET')
    } finally { time.mockRestore() }
  })

  it('rejects an already cancelled agent submission before sending the reviewed quote', async () => {
    const f = await setup(quoteResponse())
    const bound = await f.product.agentBilling()
    if (!bound.ok) throw new Error(bound.code)
    const preview = await bound.data.quoteChange(subscription, target, 'month', f.signal)
    if (!preview.ok) throw new Error(preview.code)
    await expect(preview.data.confirm(AbortSignal.abort())).resolves.toEqual({ ok: false, code: 'account_changed' })
    expect(f.fetch).toHaveBeenCalledTimes(1)
  })

  it('leaves a pending cancellation available through the same agent and subscription', async () => {
    const pending = cancellationReceipt()
    const f = await setup(lifecycleRow(), Response.json({ data: pending }), Response.json({ data: pending }))
    const reviewed = { id: subscription, name: 'Pro', planId: target, status: 'active', renewsAt: accessEnd,
      cancelAtEnd: false, canUpgrade: true, billing: null }
    const bound = await f.product.agentBilling()
    if (!bound.ok) throw new Error(bound.code)
    await expect(bound.data.cancel(reviewed, 'de-DE', f.signal))
      .resolves.toEqual({ ok: true, data: { action: 'cancel', status: 'pending', cancellation: pending } })
    await expect(bound.data.cancellationStatus(subscription, f.signal))
      .resolves.toEqual({ ok: true, data: { action: 'cancel', status: 'pending', cancellation: pending } })
    expect(f.fetch.mock.calls[1]?.[1]?.body).toBe('{"locale":"en"}')
    expect(new Headers(f.fetch.mock.calls[1]?.[1]?.headers).get('x-verboo-operation-id'))
      .toBe(new Headers(f.fetch.mock.calls[2]?.[1]?.headers).get('x-verboo-operation-id'))
  })

  it('honors agent cancellation after the baseline read and before writing renewal changes', async () => {
    const f = await setup()
    const stopped = new AbortController()
    const bound = await f.product.agentBilling()
    if (!bound.ok) throw new Error(bound.code)
    f.fetch.mockImplementationOnce(async () => {
      f.account.getPlatformSession.mockImplementationOnce(async () => { stopped.abort(); return ownerSession })
      return lifecycleRow()
    })
    const selected = { id: subscription, planId: target, name: 'Pro', status: 'active', renewsAt: accessEnd, cancelAtEnd: false,
      canUpgrade: true, billing: null }
    await expect(bound.data.cancel(selected, 'en', stopped.signal)).resolves.toEqual({ ok: false, code: 'account_changed' })
    expect(f.fetch).toHaveBeenCalledTimes(1)
    expect(f.fetch.mock.lastCall?.[1]?.method).toBe('GET')
  })

  it.each(['cancel', 'reactivate'] as const)('drops a late %s reconciliation after the observer is stopped', async (action) => {
    const f = await setup(lifecycleRow({ cancelAtPeriodEnd: true,
      management: { changePlan: true, cancelSubscription: true, reactivateSubscription: true } }), new Response('{}', { status: 503 }))
    const stopped = new AbortController()
    await expect(f.product.updateSubscription(subscription, action)).resolves.toMatchObject({ ok: true, data: { status: 'unconfirmed' } })
    f.fetch.mockImplementationOnce(async () => {
      f.account.getPlatformSession.mockImplementationOnce(async () => { stopped.abort(); return ownerSession })
      return action === 'cancel' ? Response.json({ data: cancellationReceipt({ collectionStatus: 'stopped', localStatus: 'complete' }) }) : lifecycleRow()
    })
    await expect(f.product.currentSubscriptionLifecycle(subscription, false, stopped.signal)).resolves.toEqual({ ok: true, data: null })
    f.fetch.mockResolvedValueOnce(action === 'cancel'
      ? Response.json({ data: cancellationReceipt({ collectionStatus: 'stopped', localStatus: 'complete' }) }) : lifecycleRow())
    await expect(f.product.currentSubscriptionLifecycle(subscription, false, f.signal))
      .resolves.toMatchObject({ ok: true, data: { status: 'confirmed', action } })
  })

  it('binds the Agent commercial capability to the original login before network I/O', async () => {
    const f = fixture(quoteResponse())
    f.account.getPlatformSession.mockResolvedValue(ownerSession)
    const bound = await f.product.agentBilling()
    if (!bound.ok) throw new Error('Expected authenticated commerce')
    const prepared = await bound.data.quoteChange(subscription, plan.id as PlanId, 'month', f.signal)
    if (!prepared.ok) throw new Error('Expected a reviewed plan change')
    f.account.getPlatformSession.mockResolvedValue({ ...session('account-b'), userId: 'other-owner' as AccountUserId })
    expect(await bound.data.plans(f.signal)).toEqual({ ok: false, code: 'account_changed' })
    expect(await prepared.data.confirm(f.signal)).toEqual({ ok: false, code: 'account_changed' })
    expect(f.fetch).toHaveBeenCalledOnce()
  })

  it('uses the signed quote once, recovering the same lost operation and Revenue Journey identity', async () => {
    const f = fixture(quoteResponse(),
      Response.json({ error: 'synthetic lost response' }, { status: 503 }),
      Response.json({ data: { operationId: change, status: 'scheduled', effectiveAt: accessEnd } }),
    )
    await mountBillingStorage(f.ctx)
    f.account.getPlatformSession.mockResolvedValue(ownerSession)
    const bound = await f.product.agentBilling()
    if (!bound.ok) throw new Error('Expected authenticated commerce')
    const preview = await bound.data.quoteChange(subscription, plan.id as PlanId, 'month', f.signal)
    if (!preview.ok) throw new Error('Expected quote')
    expect(JSON.stringify(preview)).not.toContain('signed-private-agent-preview')
    expect(await preview.data.confirm(f.signal)).toMatchObject({
      ok: true, data: { submitted: true, progress: { id: change, status: 'unconfirmed' } },
    })
    expect(await preview.data.confirm(f.signal)).toEqual({ ok: false, code: 'quote_changed' })
    expect(await bound.data.changeStatus({
      id: subscription, planId: plan.id as PlanId, name: 'Pro', status: 'active',
      renewsAt: accessEnd, cancelAtEnd: false, canUpgrade: true, billing: null,
    }, change, f.signal)).toMatchObject({ ok: true, data: { id: change, status: 'scheduled' } })
    const [quote, write, check] = f.fetch.mock.calls
    expect(f.fetch).toHaveBeenCalledTimes(3)
    expect(write?.[1]?.method).toBe('POST')
    expect(check?.[0]).toBe('https://code.verboo.ai/api/me/plan-changes/' + change)
    const previewHeaders = new Headers(quote?.[1]?.headers)
    const writeHeaders = new Headers(write?.[1]?.headers)
    const checkHeaders = new Headers(check?.[1]?.headers)
    expect(writeHeaders.get('x-verboo-journey-id')).toBe(previewHeaders.get('x-verboo-journey-id'))
    for (const key of ['x-verboo-journey-id', 'x-verboo-operation-id', 'x-request-id']) {
      expect(writeHeaders.get(key)).not.toBeNull()
      expect(checkHeaders.get(key)).toBe(writeHeaders.get(key))
    }
    expect(writeHeaders.get('x-verboo-operation-id')).toBe(change)
  })

  it('rejects changed cancellation terms or revoked permission before the write', async () => {
    const f = fixture(Response.json({ data: [ownedSubscription] }), Response.json({ data: [] }),
      Response.json({ data: [{ ...ownedSubscription, currentPeriodEnd: '2027-01-24T12:00:00Z' }] }),
      Response.json({ data: [{ ...ownedSubscription, management: { changePlan: true, cancelSubscription: false } }] }),
    )
    await mountBillingStorage(f.ctx)
    f.account.getPlatformSession.mockResolvedValue(ownerSession)
    const bound = await f.product.agentBilling()
    if (!bound.ok) throw new Error('Expected authenticated commerce')
    const plans = await bound.data.plans(f.signal)
    if (!plans.ok || !plans.data.subscriptions[0]) throw new Error('Expected owned subscription')
    const reviewed = plans.data.subscriptions[0]
    expect(await bound.data.cancel(reviewed, 'pt', f.signal)).toEqual({ ok: false, code: 'quote_changed' })
    expect(await bound.data.cancel(reviewed, 'pt', f.signal)).toEqual({ ok: false, code: 'request_failed' })
    expect(f.fetch.mock.calls.every(([, options]) => options?.method === 'GET')).toBe(true)
  })

  it('keeps signed plan changes on the Host and returns the amounts and exact scheduled operation', async () => {
    const effectiveAt = '2026-12-04T12:00:00Z'
    const f = fixture(Response.json({ data: {
      policyVersion: 2, operationId: change, previewToken: 'signed-private-preview', billingInterval: 'month',
      currency: 'USD', amountDueNowCents: 1400, creditNowCents: 300, nextRenewalAmountCents: 8000,
      nextRenewalAt: effectiveAt, effectiveAt, expiresAt: '2026-12-03T12:00:00Z',
      undoesCancellation: true, removesConcurrencyTier: false, pixAuthorizationRequired: false,
    } }), Response.json({ data: { operationId: change, status: 'scheduled', effectiveAt } }))
    f.account.getPlatformSession.mockResolvedValue({
      ...session('account-a'), userId: 'billing-owner' as AccountUserId,
    })
    const preview = await f.product.quotePlanChange(subscription, plan.id as PlanId, 'month', false)
    expect(preview).toMatchObject({ ok: true, data: { currency: 'USD', amountDueNowCents: 1400, effectiveAt } })
    expect(JSON.stringify(preview)).not.toContain('signed-private-preview')
    expect(await f.product.billingChangeStatus(change, f.signal))
      .toEqual({ ok: true, data: { id: change, status: 'scheduled', effectiveAt, url: null } })
    expect(f.fetch.mock.lastCall?.[0]).toBe('https://code.verboo.ai/api/me/plan-changes/' + change)
  })

  it.each([
    { url: 'https://billing.stripe.com/p/session_private', status: 200, expected: 'succeeded' },
    { url: 'https://checkout.stripe.com/p/session_private', status: 200, expected: 'failed' },
    { url: 'https://billing.stripe.com/p/session_private', status: 503, expected: 'failed' },
  ])('records the portal request and its $expected outcome once', async ({ url, status, expected }) => {
    const f = fixture(Response.json({ data: { url } }, { status }))
    const output = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const result = await f.product.billingPortal(subscription)
      expect(result.ok).toBe(expected === 'succeeded')
      if (result.ok) expect(result.data).toBe(url)
      expect(f.fetch).toHaveBeenCalledTimes(1)
      const [address, options] = f.fetch.mock.lastCall ?? []
      expect(address).toBe('https://code.verboo.ai/api/me/subscriptions/' + subscription + '/portal')
      expect(options?.method).toBe('POST')
      const headers = new Headers(options?.headers)
      const records = output.mock.calls.filter(([tag]) => tag === '[verboo-journey]').map(([, value]) => {
        if (typeof value !== 'string') throw new Error('Expected a JSON journey record')
        const record: unknown = JSON.parse(value)
        if (typeof record !== 'object' || record === null || !('outcome' in record)) {
          throw new Error('Journey record is missing an outcome')
        }
        return record
      })
      expect(records.map(record => record.outcome)).toEqual(['started', expected])
      for (const record of records) {
        expect(record).toMatchObject({
          stage: 'payment_portal',
          journeyId: headers.get('x-verboo-journey-id'),
          operationId: headers.get('x-verboo-operation-id'),
          requestId: headers.get('x-request-id'),
        })
      }
      expect(JSON.stringify(records)).not.toMatch(/session_private|fixture-token|stripe\.com/)
    } finally {
      output.mockRestore()
    }
  })

  it('opens card setup and only reports the change after the server confirms it', async () => {
    const id = '00000000-0000-4000-8000-000000000040'
    const url = 'https://checkout.stripe.com/c/pay/test_card_setup'
    const f = fixture(
      Response.json({ data: { id, status: 'pending', url } }),
      Response.json({ data: { id, status: 'confirmed' } }),
    )
    await expect(f.product.startBillingCardUpdate(subscription, id))
      .resolves.toEqual({ ok: true, data: { id, status: 'pending', url } })
    const [address, write] = f.fetch.mock.calls[0] ?? []
    expect(address).toBe('https://code.verboo.ai/api/me/subscriptions/' + subscription + '/card-update')
    expect(write?.method).toBe('POST')
    if (typeof write?.body !== 'string') throw new Error('Expected a JSON request body')
    expect(JSON.parse(write.body)).toEqual({ requestId: id })
    expect(new Headers(write?.headers).get('x-verboo-operation-id')).toBe(id)
    await expect(f.product.currentBillingCardUpdate(subscription, f.signal))
      .resolves.toEqual({ ok: true, data: { id, status: 'confirmed', url: null } })
  })

  it('binds the native card form to this deployment and releases its secret only to the native start flow', async () => {
    const id = '00000000-0000-4000-8000-000000000040'
    const embedded = { clientSecret: 'cs_test_fixture_secret_fixture%2Bencoded%3D', publishableKey: 'pk_test_fixture' }
    const pending = { id, status: 'pending', embedded }
    const f = fixture(
      Response.json({ data: pending }),
      Response.json({ data: pending }),
      Response.json({ data: { ...pending, embedded: { ...embedded, publishableKey: 'pk_live_fixture' } } }),
      Response.json({ data: pending }),
    )
    await expect(f.product.startBillingCardUpdate(subscription, id, true)).resolves.toEqual({
      ok: true, data: {
        id, status: 'pending', url: null,
        embedded: { ...embedded, url: 'https://code.verboo.ai/api/desktop/card-setup' },
      },
    })
    const body = f.fetch.mock.calls[0]?.[1]?.body
    if (typeof body !== 'string') throw new Error('Expected a JSON request body')
    expect(JSON.parse(body)).toEqual({ requestId: id, presentation: 'embedded' })
    await expect(f.product.startBillingCardUpdate(subscription, id)).resolves.toMatchObject({ ok: false, code: 'request_failed' })
    await expect(f.product.startBillingCardUpdate(subscription, id, true)).resolves.toMatchObject({ ok: false, code: 'request_failed' })
    await expect(f.product.currentBillingCardUpdate(subscription, f.signal))
      .resolves.toEqual({ ok: true, data: { id, status: 'pending', url: null } })
  })

  it('reads invoices for the exact subscription', async () => {
    const created = '2026-12-04T12:00:00Z'
    const f = fixture(Response.json({ data: [{
      id: 'invoice', number: '001', created, amountDue: 1000, amountPaid: 1000,
      currency: 'BRL', status: 'paid', hostedInvoiceUrl: 'https://invoice.stripe.com/test',
    }] }))
    expect(await f.product.billingInvoices(subscription)).toMatchObject({
      ok: true, data: [{ status: 'paid', url: 'https://invoice.stripe.com/test' }],
    })
    expect(f.fetch.mock.lastCall?.[0]).toBe('https://code.verboo.ai/api/me/subscriptions/' + subscription + '/invoices')
  })
})
