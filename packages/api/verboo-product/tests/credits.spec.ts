/** Credit balance and top-ups through the product service, with the account server answered at the HTTP call. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { DeepSeekAccount } from '@deepseek-ai/dsh-deepseek-account'
import type { PlatformSession } from '@deepseek-ai/dsh-deepseek-account'
import type { AccountSessionId, AccountUserId } from '@deepseek-ai/dsh-deepseek-account/types'
import { VerbooProduct, type Config } from '../src/index.ts'
import type { CreditTopupId } from '../src/types.ts'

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

const session = (id: string, user = 'user-a'): PlatformSession => ({
  origin: 'https://code.verboo.ai', token: 'fixture-token', userId: user as AccountUserId, sessionId: id as AccountSessionId,
})
const page = 'https://checkout.stripe.com/c/pay/fixture'
const entry = (balanceAfterUsd: string, createdAt: string, amountUsd = '10.000000000') => ({ amountUsd, balanceAfterUsd, createdAt })

const contexts: Context[] = []
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  while (contexts.length > 0) await contexts.pop()!.fiber.dispose()
})

function fixture(config: Config = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  const account = new FixtureAccount(ctx)
  account.getPlatformSession.mockResolvedValue(session('login-a'))
  account.resolveToken.mockResolvedValue('fixture-token')
  const state = {
    balance: '12.500000000',
    entries: { topup: [entry('50.000000000', '2026-12-20T10:00:00Z')] } as Record<string, ReturnType<typeof entry>[]>,
    entriesStatus: 200,
    /** Answers of the top-up endpoints, in order; the last one repeats. */
    topups: [{ status: 201, topup: { status: 'pending', url: page } }] as { status: number; topup?: { status: string; url?: string } }[],
  }
  const calls: { path: string; method: string; body?: Record<string, unknown> }[] = []
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const path = url.pathname + url.search
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined
    calls.push({ path, method: init?.method ?? 'GET', ...(body && { body }) })
    if (url.pathname.endsWith('/token-wallet')) return Response.json({ data: { id: 'private', balanceUsd: state.balance } })
    if (url.pathname.endsWith('/entries'))
      return Response.json({ data: state.entries[url.searchParams.get('kind')!] ?? [] }, { status: state.entriesStatus })
    const answer = state.topups.length > 1 ? state.topups.shift()! : state.topups[0]!
    if (answer.topup === undefined) return Response.json({ error: 'refused' }, { status: answer.status })
    const id = body?.['requestId'] ?? url.pathname.split('/').at(-1)
    return Response.json({ data: {
      id, status: answer.topup.status, ...(answer.topup.url === undefined ? {} : { action: { kind: 'redirect', url: answer.topup.url } }),
    } }, { status: answer.status })
  }))
  const available = vi.fn()
  ctx.on('verboo-account/credits-availability', available)
  const product = new VerbooProduct(ctx, config)
  const posts = () => calls.filter(call => call.method === 'POST').map(call => call.body!)
  return { account, product, state, calls, posts, available, signal: new AbortController().signal }
}

it('returns the balance with the value right after the newest credit and the configured choices', async () => {
  const f = fixture()
  f.state.entries = {
    topup: [entry('50.000000000', '2026-12-20T10:00:00Z')],
    signup_bonus: [entry('5.000000000', '2026-12-01T10:00:00Z')],
    admin_adjustment: [entry('9.000000000', '2026-12-22T10:00:00Z', '-41.000000000')],
  }
  expect(await f.product.getCredits(f.signal)).toEqual({ ok: true, data: {
    balanceUsd: '12.500000000', fullUsd: '50.000000000', topup: { presetsUsd: [10, 25, 50, 100], suggestedUsd: 25 },
  } })
  expect(f.available).toHaveBeenLastCalledWith('login-a', true)
})

it('reads the ledger again only after the balance rises or the login changes', async () => {
  const f = fixture({ creditTopupPresetsUsd: [20], creditTopupSuggestedUsd: 20 })
  const ledgerReads = () => f.calls.filter(call => call.path.includes('/entries')).length
  expect(await f.product.getCredits(f.signal)).toMatchObject({ data: { topup: { presetsUsd: [20], suggestedUsd: 20 } } })
  expect(ledgerReads()).toBe(3)
  f.state.balance = '4.000000000'
  expect(await f.product.getCredits(f.signal)).toMatchObject({ data: { balanceUsd: '4.000000000', fullUsd: '50.000000000' } })
  expect(ledgerReads()).toBe(3)
  f.state.balance = '29.000000000'
  f.state.entries = { topup: [entry('29.000000000', '2026-12-25T10:00:00Z')] }
  expect(await f.product.getCredits(f.signal)).toMatchObject({ data: { fullUsd: '29.000000000' } })
  expect(ledgerReads()).toBe(6)
  f.account.getPlatformSession.mockResolvedValue(session('login-b', 'user-b'))
  await f.product.getCredits(f.signal)
  expect(ledgerReads()).toBe(9)
})

it('leaves an account that never had credits without a reference', async () => {
  const f = fixture()
  f.state.balance = '0.000000000'
  expect(await f.product.getCredits(f.signal)).toEqual({ ok: true, data: {
    balanceUsd: '0.000000000', topup: { presetsUsd: [10, 25, 50, 100], suggestedUsd: 25 },
  } })
  expect(f.calls).toHaveLength(1)
  expect(f.available).toHaveBeenLastCalledWith('login-a', false)
})

it('keeps the balance when the ledger cannot be read', async () => {
  const f = fixture()
  f.state.entriesStatus = 404
  const reading = await f.product.getCredits(f.signal)
  expect(reading).toMatchObject({ ok: true, data: { balanceUsd: '12.500000000' } })
  expect(reading).not.toHaveProperty('data.fullUsd')
})

it('requires an account and a readable balance', async () => {
  const f = fixture()
  f.state.balance = 'unknown'
  expect(await f.product.getCredits(f.signal)).toEqual({ ok: false, code: 'contract_error' })
  f.account.getPlatformSession.mockResolvedValue(null)
  expect(await f.product.getCredits(f.signal)).toEqual({ ok: false, code: 'signed_out' })
  expect(await f.product.startCreditTopup(10)).toEqual({ ok: false, code: 'signed_out' })
  expect(f.available).not.toHaveBeenCalled()
})

it('reopens the same unpaid checkout for a repeated click and publishes the confirmed payment', async () => {
  const f = fixture()
  const first = await f.product.startCreditTopup(25)
  expect(first).toMatchObject({ ok: true, data: { status: 'pending', url: page } })
  const id = (first as { data: { id: CreditTopupId } }).data.id
  expect(f.posts()).toEqual([{ requestId: id, amountUsd: '25.00', provider: 'stripe' }])
  expect(await f.product.startCreditTopup(25)).toEqual(first)
  await f.product.startCreditTopup(50)
  const [, repeated, other] = f.posts()
  expect(repeated!['requestId']).toBe(id)
  expect(other!['requestId']).not.toBe(id)

  expect(await f.product.getCreditTopup(id, f.signal)).toMatchObject({ data: { id, status: 'pending' } })
  expect(f.available).not.toHaveBeenCalled()
  f.state.topups = [{ status: 200, topup: { status: 'paid' } }]
  expect(await f.product.getCreditTopup(id, f.signal)).toEqual({ ok: true, data: { id, status: 'paid' } })
  expect(f.available).toHaveBeenCalledExactlyOnceWith('login-a', true)
  f.state.topups = [{ status: 201, topup: { status: 'pending', url: page } }]
  await f.product.startCreditTopup(25)
  expect(f.posts().at(-1)!['requestId']).not.toBe(id)
})

it('starts a new checkout when the one being reopened has expired, but not when it was paid', async () => {
  const f = fixture()
  await f.product.startCreditTopup(10)
  f.state.topups = [{ status: 201, topup: { status: 'expired' } }, { status: 201, topup: { status: 'pending', url: page } }]
  expect(await f.product.startCreditTopup(10)).toMatchObject({ data: { status: 'pending', url: page } })
  const ids = f.posts().map(post => post['requestId'])
  expect(ids[1]).toBe(ids[0])
  expect(ids[2]).not.toBe(ids[0])
  f.state.topups = [{ status: 201, topup: { status: 'paid' } }]
  expect(await f.product.startCreditTopup(10)).toMatchObject({ data: { status: 'paid' } })
  expect(f.posts()).toHaveLength(4)
})

it('finds the checkout of a lost response and forgets a refused attempt', async () => {
  const f = fixture()
  f.state.topups = [{ status: 503 }]
  expect(await f.product.startCreditTopup(10)).toEqual({ ok: false, code: 'unavailable' })
  const [lost] = f.posts()
  f.state.topups = [{ status: 428 }]
  expect(await f.product.startCreditTopup(10)).toEqual({ ok: false, code: 'terms_required' })
  f.state.topups = [{ status: 201, topup: { status: 'pending', url: page } }]
  await f.product.startCreditTopup(10)
  const ids = f.posts().map(post => post['requestId'])
  expect(ids.at(-2)).toBe(lost!['requestId'])
  expect(ids.at(-1)).not.toBe(lost!['requestId'])
})

it.each([
  ['a fraction of a cent', 10.001, undefined], ['a page outside the payment provider', 10, { status: 'pending', url: 'https://example.com/pay' }],
  ['a page of another payment feature', 10, { status: 'pending', url: 'https://billing.stripe.com/session' }],
  ['an unpaid attempt without a page', 10, { status: 'pending' }],
])('refuses %s', async (_case, amount, topup) => {
  const f = fixture()
  if (topup !== undefined) f.state.topups = [{ status: 201, topup }]
  expect(await f.product.startCreditTopup(amount)).toEqual({ ok: false, code: 'request_failed' })
})

it('publishes a payment whose attempt this Host no longer keeps', async () => {
  const f = fixture()
  f.state.topups = [{ status: 200, topup: { status: 'paid' } }]
  const id = '00000000-0000-4000-8000-000000000009' as CreditTopupId
  expect(await f.product.getCreditTopup(id, f.signal)).toEqual({ ok: true, data: { id, status: 'paid' } })
  expect(f.available).toHaveBeenCalledExactlyOnceWith('login-a', true)
})

it('checks only a top-up with a valid identity', async () => {
  const f = fixture()
  expect(await f.product.getCreditTopup('../wallet' as CreditTopupId, f.signal)).toEqual({ ok: false, code: 'contract_error' })
  expect(f.calls).toEqual([])
})
