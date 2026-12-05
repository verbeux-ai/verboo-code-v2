import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { AccountSessionId } from '@deepseek-ai/dsh-deepseek-account/types'
import { AccountRequestError } from '@deepseek-ai/dsh-verboo-account'
import { TrialCommerce, paymentURL } from '../src/trial.ts'
import type { PlanId, TrialId, TrialAttemptId } from '../src/types.ts'
const group = '00000000-0000-4000-8000-000000000001' as PlanId
const requestId = '00000000-0000-4000-8000-000000000003' as TrialAttemptId
const subscription = '00000000-0000-4000-8000-000000000004' as TrialId
const targetGroup = '00000000-0000-4000-8000-000000000005' as PlanId
const originalSession = 'a' as AccountSessionId
const replacementSession = 'b' as AccountSessionId
const plan = { id: group, name: 'Pro', interval: 'month' }
const notice = {
  id: ('tokens:' + group) as TrialId,
  groupId: group,
  source: 'free_tokens',
  state: 'ended',
  tokensRemaining: 0,
}
const expiry = () => new Date(Date.now() + 300_000).toISOString()
const stripeTrial = { id: subscription, groupId: group, source: 'stripe_trial', state: 'ended', canConvert: true }
const notices = (...trials: object[]) => ({ data: { asOf: new Date().toISOString(), paidGroupIds: [group], trials } })
const savedCard = { brand: 'visa', last4: '4242' }
const conversion = (fields: Record<string, unknown>) => ({ data: {
  contractVersion: 2, state: 'confirm_card', amountCents: 6_900, currency: 'usd',
  billingInterval: 'month', expiresAt: expiry(), conversionToken: 'fixture-conversion',
  card: savedCard, ...fields,
} })
const quote = (fields: Record<string, unknown> = {}) => ({ data: {
  available: true, quoteId: 'host-only-signed-quote', expiresAt: expiry(),
  currency: 'usd', initialAmountMinor: 6900, renewalAmountMinor: 6900,
  paymentMethods: ['card'], billingInterval: 'month', ...fields,
} })
function fixture() {
  let owner = originalSession
  const request = vi.fn(
    async (
      path: string,
      method?: string,
      body?: unknown,
      _correlation?: string,
      _owner?: AccountSessionId,
    ): Promise<unknown> => {
      if (path === '/api/me/trial-status')
        return { data: { asOf: new Date().toISOString(), trials: [notice] } }
      if (path === '/api/me/checkout/quotes') return quote()
      if (path.endsWith('/checkout') && method === 'POST' && body)
        return {
          data: {
            mode: 'stripe',
            attemptId: requestId,
            url: 'https://checkout.stripe.com/c/pay/original',
          },
        }
      throw new Error('unexpected fixture request')
    },
  )
  const commerce = new TrialCommerce(
    (path, session, method, body, correlation) => request(path, method, body, correlation, session),
    async () => owner,
  )
  return {
    request,
    commerce,
    switchAccount: () => {
      owner = replacementSession
    },
    offer: () =>
      commerce.offer(notice.id, { id: group, name: 'Pro', interval: 'month' }),
  }
}
describe('native trial authorization', () => {
  it('keeps signed quotes on the Host and does not create a checkout while viewing', async () => {
    const f = fixture()
    const offer = await f.offer()
    expect(offer).toMatchObject({
      currency: 'USD',
      amountMinor: 6900,
      methods: ['card'],
      card: null,
    })
    expect(JSON.stringify(offer)).not.toContain('host-only-signed-quote')
    expect(
      f.request.mock.calls.some(([path]) => path.endsWith('/checkout')),
    ).toBe(false)
  })
  it('joins repeated clicks and charges only the explicitly displayed quote', async () => {
    const f = fixture()
    const offer = await f.offer()
    const results = await Promise.all([
      f.commerce.confirm(offer.id, 'card', requestId),
      f.commerce.confirm(offer.id, 'card', requestId),
    ])
    expect(results[0]).toEqual(results[1])
    const writes = f.request.mock.calls.filter(([path]) =>
      path.endsWith('/checkout'),
    )
    expect(writes).toHaveLength(1)
    expect(writes[0]![2]).toMatchObject({
      requestId,
      subscribeNow: true,
      checkoutQuoteId: 'host-only-signed-quote',
    })
    expect(writes[0]![3]).toBe(requestId)
  })
  it('refuses another account and payment methods absent from the quote before writing', async () => {
    const f = fixture()
    const offer = await f.offer()
    await expect(
      f.commerce.confirm(offer.id, 'pix', requestId),
    ).rejects.toThrow()
    f.switchAccount()
    await expect(
      f.commerce.confirm(offer.id, 'card', requestId),
    ).rejects.toThrow()
    expect(
      f.request.mock.calls.filter(([path]) => path.endsWith('/checkout')),
    ).toHaveLength(0)
  })
  it('requires fresh explicit confirmation when a quote expires', async () => {
    const f = fixture()
    const offer = await f.offer()
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(offer.expiresAt) + 1)
    try {
      await expect(
        f.commerce.confirm(offer.id, 'card', requestId),
      ).rejects.toThrow()
    } finally {
      vi.restoreAllMocks()
    }
    expect(
      f.request.mock.calls.filter(([path]) => path.endsWith('/checkout')),
    ).toHaveLength(0)
  })
  it.each([
    'https://evil.test/pay',
    'http://checkout.stripe.com/pay',
    'https://u:p@checkout.stripe.com/pay',
  ])('rejects an untrusted payment destination: %s', (url) => {
    expect(() => paymentURL(url)).toThrow()
  })
})

it('shows a separate BRL Pix quote and cannot pay it as a USD card offer', async () => {
  const f = fixture()
  const original = f.request.getMockImplementation()!
  f.request.mockImplementation(async (path, method, body, correlation) => {
    if (
      path === '/api/me/checkout/quotes' &&
      (body as { paymentMethod?: string })?.paymentMethod === 'pix'
    )
      return {
        data: {
          available: true,
          quoteId: 'pix-quote',
          expiresAt: expiry(),
          currency: 'brl',
          initialAmountMinor: 36118,
          renewalAmountMinor: 36118,
          paymentMethods: ['pix'],
          billingInterval: 'month',
          pixAvailable: true,
          pixMandateAmountMinor: 37383,
        },
      }
    return original(path, method, body, correlation)
  })
  const offer = await f.commerce.offer(
    notice.id,
    { id: group, name: 'Pro', interval: 'month' },
    'pix',
  )
  expect(offer).toMatchObject({
    paymentMethod: 'pix',
    currency: 'BRL',
    amountMinor: 36118,
    pixMandateAmountMinor: 37383,
  })
  await expect(
    f.commerce.confirm(offer.id, 'card', requestId),
  ).rejects.toThrow()
  await f.commerce.confirm(offer.id, 'pix', requestId)
  expect(
    f.request.mock.calls.find(([path]) => path.endsWith('/checkout'))?.[2],
  ).toMatchObject({
    quotedPaymentMethod: 'pix',
    checkoutQuoteId: 'pix-quote',
    subscribeNow: true,
  })
})

it('converts a saved-card subscription only after explicit confirmation and keeps renewal separate', async () => {
  const f = fixture()
  const trial = '00000000-0000-4000-8000-000000000004' as TrialId
  f.request.mockImplementation(async (path, method) => {
    if (path === '/api/me/trial-status')
      return {
        data: {
          asOf: new Date().toISOString(),
          trials: [
            {
              id: trial,
              groupId: group,
              source: 'stripe_trial',
              state: 'ended',
              canConvert: true,
            },
          ],
        },
      }
    if (path.includes('/trial-conversion?'))
      return {
        data: {
          contractVersion: 2,
          state: 'confirm_card',
          amountCents: 6500,
          baseAmountCents: 6900,
          currency: 'USD',
          billingInterval: 'month',
          expiresAt: expiry(),
          conversionToken: 'secret-conversion',
          card: { brand: 'visa', last4: '4242' },
          paymentMethods: ['saved_card'],
        },
      }
    if (path.endsWith('/card/confirm') && method === 'POST')
      return { data: { status: 'completed', attemptId: requestId } }
    throw new Error('unexpected fixture')
  })
  const offer = await f.commerce.offer(trial, {
    id: group,
    name: 'Pro',
    interval: 'month',
  })
  expect(offer).toMatchObject({
    card: { brand: 'visa', last4: '4242' },
    amountMinor: 6500,
    renewalAmountMinor: 6900,
  })
  expect(JSON.stringify(offer)).not.toContain('secret-conversion')
  expect(
    f.request.mock.calls.some(([path]) => path.endsWith('/card/confirm')),
  ).toBe(false)
  expect(await f.commerce.confirm(offer.id, 'card', requestId)).toMatchObject({
    status: 'completed',
    attemptId: requestId,
  })
})

it('offers a fresh Pix quote as an alternative to a saved card for a token trial', async () => {
  const f = fixture()
  const original = f.request.getMockImplementation()!
  f.request.mockImplementation(async (path, method, body, correlation) => {
    if (path === '/api/me/trial-status') return { data: { asOf: new Date().toISOString(), trials: [{ ...notice, hasSavedCard: true }] } }
    if (path === '/api/me/free-tokens/activation') return { data: { token: 'activation-secret', attemptId: requestId, groupId: group, amountCents: 6900, renewalAmountCents: 6900, currency: 'usd', billingInterval: 'month', expiresAt: expiry(), card: { brand: 'visa', last4: '4242' } } }
    const result = await original(path, method, body, correlation)
    if (path === '/api/me/checkout/quotes') return { data: { ...(result as { data: object }).data, pixAvailable: true } }
    return result
  })
  const offer = await f.offer()
  expect(offer).toMatchObject({ pixAvailable: true, card: { last4: '4242' }, attemptId: requestId })
  expect(f.request.mock.calls.some(([path]) => path.endsWith('/activate'))).toBe(false)
})

it('never opens a parallel Pix acquisition for a live legacy Stripe trial', async () => {
  const f = fixture()
  const trial = '00000000-0000-4000-8000-000000000004' as TrialId
  f.request.mockResolvedValue({ data: { asOf: new Date().toISOString(), trials: [{ id: trial, groupId: group, source: 'stripe_trial', state: 'ended', canConvert: true }] } })
  await expect(f.commerce.offer(trial, { id: group, name: 'Pro', interval: 'month' }, 'pix')).rejects.toThrow()
  expect(f.request).toHaveBeenCalledTimes(1)
})

it('binds the first request identity even if the provider response is lost', async () => {
  const f = fixture()
  const offer = await f.offer()
  const original = f.request.getMockImplementation()!
  f.request.mockImplementation(async (path, method, body, correlation) => {
    if (path.endsWith('/checkout')) throw new Error('response lost after provider accepted')
    return original(path, method, body, correlation)
  })
  await expect(f.commerce.confirm(offer.id, 'card', requestId)).rejects.toThrow()
  await expect(f.commerce.confirm(offer.id, 'card', '00000000-0000-4000-8000-000000000009' as TrialAttemptId)).rejects.toThrow()
  expect(f.request.mock.calls.filter(([path]) => path.endsWith('/checkout'))).toHaveLength(1)
})

it.each(['choose_payment', 'pix_pending', 'requires_action'] as const)('keeps %s separate from a charge authorization', async (state) => {
  const f = fixture()
  const trial = '00000000-0000-4000-8000-000000000004' as TrialId
  f.request.mockImplementation(async (path, method) => {
    if (path === '/api/me/trial-status') return { data: { asOf: new Date().toISOString(), trials: [{ id: trial, groupId: group, source: 'stripe_trial', state: 'ended', canConvert: true }] } }
    if (path.includes('/trial-conversion?')) return { data: {
      contractVersion: 2, state, amountCents: 6900, currency: 'usd', billingInterval: 'month',
      expiresAt: expiry(), conversionToken: 'host-secret', attemptId: requestId,
      ...(state === 'choose_payment' ? {} : { hostedInvoiceUrl: 'https://invoice.stripe.com/original' }),
    } }
    if (path.endsWith('/card/setup') && method === 'POST') return { data: { url: 'https://checkout.stripe.com/setup' } }
    throw new Error('No other financial operation is authorized')
  })
  const offer = await f.commerce.offer(trial, { id: group, name: 'Pro', interval: 'month' })
  if (state === 'choose_payment') {
    expect(offer.card).toBeNull()
    expect(await f.commerce.confirm(offer.id, 'card', requestId)).toMatchObject({ status: 'setup_required' })
  } else {
    expect(offer.pending).toMatchObject({ attemptId: requestId, url: 'https://invoice.stripe.com/original' })
    await expect(f.commerce.confirm(offer.id, 'card', requestId)).rejects.toThrow()
  }
  expect(f.request.mock.calls.some(([path]) => path.endsWith('/card/confirm') || path.endsWith('/checkout'))).toBe(false)
})

it('returns the existing attempt when the notice carries a pending payment', async () => {
  const f = fixture()
  f.request.mockResolvedValue(notices({ ...notice, pendingAttemptId: requestId }))
  const shown = await f.offer()
  expect(shown).toMatchObject({ pending: { status: 'pending', attemptId: requestId, url: null }, methods: [] })
  await expect(f.commerce.confirm(shown.id, 'card', requestId)).rejects.toMatchObject({ code: 'contract_error' })
  expect(f.request).toHaveBeenCalledExactlyOnceWith('/api/me/trial-status', undefined, undefined, undefined, originalSession)
})

it('discards a pending attempt when the original login changes during the read', async () => {
  const f = fixture()
  f.request.mockImplementationOnce(async () => {
    f.switchAccount()
    return notices({ ...notice, pendingAttemptId: requestId })
  })
  await expect(f.offer()).rejects.toMatchObject({ code: 'request_cancelled' })
})

it.each([
  ['there is no longer a trial notice', notices()],
  ['checkout is unavailable', quote({ available: false })],
  ['the signed quote is missing', quote({ quoteId: undefined })],
  ['the validity window is missing', quote({ expiresAt: undefined })],
])('withholds an offer when %s', async (_scenario, response) => {
  const f = fixture()
  if ('trials' in response.data) f.request.mockResolvedValueOnce(response)
  else f.request.mockResolvedValueOnce(notices(notice)).mockResolvedValueOnce(response)
  await expect(f.offer()).rejects.toMatchObject({ code: 'contract_error' })
})

function savedTokenTrial(fields: Record<string, unknown> = {}) {
  const f = fixture()
  f.request.mockResolvedValueOnce(notices({ ...notice, hasSavedCard: true })).mockResolvedValueOnce({ data: {
    token: 'fixture-activation', attemptId: requestId, groupId: group, amountCents: 3_000,
    renewalAmountCents: 6_900, currency: 'usd', billingInterval: 'month', expiresAt: expiry(),
    card: savedCard, ...fields,
  } })
  return f
}

it.each([
  ['without a saved card', { card: null }],
  ['for a different plan', { groupId: targetGroup }],
  ['for a different billing interval', { billingInterval: 'year' }],
])('rejects a token activation quote %s', async (_scenario, fields) => {
  const f = savedTokenTrial(fields)
  await expect(f.offer()).rejects.toMatchObject({ code: 'contract_error' })
  expect(f.request).toHaveBeenCalledTimes(2)
})

it.each([
  ['converted', requestId, undefined, 'completed'],
  ['activating', undefined, undefined, 'pending'],
  ['checkout_required', requestId, 'https://checkout.stripe.com/activate', 'requires_action'],
  ['pending_payment', requestId, undefined, 'pending'],
] as const)('preserves the actual token activation state %s', async (state, attemptId, checkoutUrl, status) => {
  const f = savedTokenTrial()
  f.request.mockResolvedValueOnce(quote({ available: false, pixAvailable: true }))
  const offered = await f.offer()
  expect(offered).toMatchObject({ pixAvailable: false, amountMinor: 3_000, renewalAmountMinor: 6_900 })
  expect(f.request).toHaveBeenCalledTimes(3)
  f.request.mockResolvedValueOnce({ data: { state, attemptId, checkoutUrl } })
  expect(await f.commerce.confirm(offered.id, 'card', requestId)).toEqual({
    status, attemptId: attemptId ?? null, url: checkoutUrl ?? null,
  })
  expect(f.request).toHaveBeenLastCalledWith('/api/me/free-tokens/activate', 'POST',
    { token: 'fixture-activation' }, requestId, originalSession)
})

it('returns the provider handoff only after authorized saved-card confirmation', async () => {
  const f = fixture()
  f.request.mockResolvedValueOnce(notices(stripeTrial)).mockResolvedValueOnce(conversion({}))
  const offered = await f.commerce.offer(subscription, plan)
  const url = 'https://invoice.stripe.com/current'
  f.request.mockResolvedValueOnce({ data: { status: 'requires_action', attemptId: requestId, hostedInvoiceUrl: url } })
  expect(await f.commerce.confirm(offered.id, 'card', requestId)).toEqual({ status: 'requires_action', attemptId: requestId, url })
})

it.each([
  { state: 'active' }, { conversionToken: undefined }, { expiresAt: undefined },
  { currency: undefined }, { billingInterval: undefined }, { card: null },
])('rejects incomplete Stripe authorization %o', async (fields) => {
  const f = fixture()
  f.request.mockResolvedValueOnce(notices(stripeTrial)).mockResolvedValueOnce(conversion(fields))
  await expect(f.commerce.offer(subscription, plan)).rejects.toMatchObject({ code: 'contract_error' })
  expect(f.request).toHaveBeenCalledTimes(2)
})

it.each([false, true])('maps a pending conversion with omitted display fields, login changed: %s', async (changed) => {
  const f = fixture()
  f.request.mockResolvedValueOnce(notices(stripeTrial)).mockImplementationOnce(async () => {
    if (changed) f.switchAccount()
    return { data: { contractVersion: 2, state: 'pix_pending', amountCents: 4_100, attemptId: requestId } }
  })
  const offered = f.commerce.offer(subscription, plan)
  if (changed) await expect(offered).rejects.toMatchObject({ code: 'request_cancelled' })
  else await expect(offered).resolves.toMatchObject({
    amountMinor: 4_100, renewalAmountMinor: 4_100, currency: 'USD', interval: 'month', card: null,
    pending: { status: 'pending', attemptId: requestId, url: null },
  })
})

it.each([
  ['closed', notices({ ...stripeTrial, canConvert: false })],
  ['still convertible', notices(stripeTrial)],
  ['removed', notices()],
] as const)('reconciles a provider conflict when the original trial is %s', async (state, refreshed) => {
  const f = fixture()
  const conflict = new AccountRequestError('contract_error', 409)
  f.request.mockResolvedValueOnce(notices(stripeTrial)).mockRejectedValueOnce(conflict).mockResolvedValueOnce(refreshed)
  if (state === 'closed') {
    f.request.mockResolvedValueOnce(refreshed)
    await expect(f.commerce.offer(subscription, plan)).resolves.toMatchObject({ amountMinor: 6_900, card: null })
    expect(f.request.mock.calls.map(call => call[4])).toEqual(Array(5).fill(originalSession))
  } else {
    await expect(f.commerce.offer(subscription, plan)).rejects.toBe(conflict)
    expect(f.request).toHaveBeenCalledTimes(3)
  }
})

it('stops after a second provider conflict even when the notice oscillates', async () => {
  const f = fixture()
  const conflict = new AccountRequestError('contract_error', 409)
  f.request.mockResolvedValueOnce(notices(stripeTrial)).mockRejectedValueOnce(conflict)
    .mockResolvedValueOnce(notices({ ...stripeTrial, canConvert: false }))
    .mockResolvedValueOnce(notices(stripeTrial)).mockRejectedValueOnce(conflict)
  await expect(f.commerce.offer(subscription, plan)).rejects.toBe(conflict)
  expect(f.request).toHaveBeenCalledTimes(5)
})

it.each([new Error('fixture connection closed'), new AccountRequestError('contract_error', 503)])(
  'propagates a conversion failure without a trial status refresh: %s', async (error) => {
    const f = fixture()
    f.request.mockResolvedValueOnce(notices(stripeTrial)).mockRejectedValueOnce(error)
    await expect(f.commerce.offer(subscription, plan)).rejects.toBe(error)
    expect(f.request).toHaveBeenCalledTimes(2)
  },
)

it.each([false, true])('requires fresh authorization after a trial transfer, operation matched: %s', async (matches) => {
  const f = fixture()
  const operationId = '00000000-0000-4000-8000-000000000010'
  f.request.mockResolvedValueOnce(notices(stripeTrial)).mockResolvedValueOnce({ data: {
    policyVersion: 2, timing: 'trial', trialTransfer: true, operationId, previewToken: 'fixture-preview',
    nextRenewalAmountCents: 12_000, currency: 'usd', billingInterval: 'month', expiresAt: expiry(),
  } })
  const offered = await f.commerce.offer(subscription, { ...plan, id: targetGroup })
  expect(offered).toMatchObject({ planId: targetGroup, amountMinor: 12_000, renewalAmountMinor: 12_000, currency: 'USD' })
  expect(f.request).toHaveBeenLastCalledWith(`/api/me/subscriptions/${subscription}/change-plan/preview`, 'POST', expect.objectContaining({
    targetGroupId: targetGroup, targetBillingInterval: 'month', policyVersion: 2,
  }), undefined, originalSession)
  f.request.mockResolvedValueOnce({ data: { status: 'completed', operationId: matches ? operationId : requestId } })
  const result = f.commerce.confirm(offered.id, 'card', requestId)
  if (matches) await expect(result).resolves.toEqual({ status: 'reconfirm', attemptId: null, url: null })
  else await expect(result).rejects.toMatchObject({ code: 'contract_error' })
  expect(f.request).toHaveBeenLastCalledWith(`/api/me/subscriptions/${subscription}/change-plan`, 'POST',
    expect.objectContaining({ targetGroupId: targetGroup, previewToken: 'fixture-preview' }), operationId, originalSession)
})

it('requires that the authorized payment method match the displayed quote', async () => {
  const f = fixture()
  f.request.mockResolvedValueOnce(notices(notice)).mockResolvedValueOnce(quote({ paymentMethods: ['card', 'pix'] }))
  const displayed = await f.offer()
  await expect(f.commerce.confirm(displayed.id, 'pix', requestId)).rejects.toMatchObject({ code: 'contract_error' })
  expect(f.request).toHaveBeenCalledTimes(2)
})

it('drops expired and old-login quotes while keeping a bounded offer cache', async () => {
  const f = fixture()
  const older = await f.offer()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(older.expiresAt) + 1)
  onTestFinished(() => { clock.mockRestore() })
  await f.offer()
  await expect(f.commerce.confirm(older.id, 'card', requestId)).rejects.toMatchObject({ code: 'contract_error' })
  f.switchAccount()
  const earliest = await f.offer()
  for (let index = 0; index < 20; index++) await f.offer()
  await expect(f.commerce.confirm(earliest.id, 'card', requestId)).rejects.toMatchObject({ code: 'contract_error' })
  expect(f.request.mock.calls.some(([path]) => path.endsWith('/checkout'))).toBe(false)
})

it.each(['quote', 'checkout'] as const)('withholds the %s result from a replacement login', async (phase) => {
  const f = fixture()
  if (phase === 'quote') {
    f.request.mockResolvedValueOnce(notices(notice)).mockImplementationOnce(async () => {
      f.switchAccount()
      return quote()
    })
    await expect(f.offer()).rejects.toMatchObject({ code: 'request_cancelled' })
  } else {
    const offered = await f.offer()
    f.request.mockImplementationOnce(async () => {
      f.switchAccount()
      return { data: { mode: 'stripe', attemptId: requestId, url: 'https://checkout.stripe.com/old' } }
    })
    await expect(f.commerce.confirm(offered.id, 'card', requestId)).rejects.toMatchObject({ code: 'request_cancelled' })
    expect(f.request).toHaveBeenLastCalledWith(`/api/me/groups/${group}/checkout`, 'POST',
      expect.objectContaining({ requestId }), requestId, originalSession)
  }
})
