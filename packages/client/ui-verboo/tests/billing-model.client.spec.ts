/** Exercise checkout and subscription presentation against isolated account snapshots. */
import type { ProductBillingActivity } from '@deepseek-ai/dsh-host-verboo-analytics/types'
import { expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { AccountCredentialRevision, AccountUserId } from '@deepseek-ai/dsh-deepseek-account/types'
import type {
  BillingQuoteId, BillingSubscriptionId, Plan, PlanChangeId, PlanChangeProgress, PlanChangeQuote, PlanId, ProductError,
  PurchaseAttemptId, PurchaseProgress, PurchaseQuote, Result, Subscription, SubscriptionCancellation, SubscriptionCardUpdate,
  SubscriptionInvoice, SubscriptionLifecycleProgress,
} from '@deepseek-ai/dsh-api-verboo-product/types'
import { BillingModel, initialBillingState, type BillingApi } from '../src/client/billing-model.ts'
import { initialProductSnapshot, type ProductSnapshot } from '../src/client/model.ts'

const plan: Plan = { id: 'standard' as PlanId, name: 'Standard', description: '', priceCents: 1000, currency: 'USD', interval: 'month' }
const year: Plan = { ...plan, interval: 'year' }
const subscriptionId = 'fixture-subscription' as BillingSubscriptionId
const subscription: Subscription = { id: subscriptionId, planId: plan.id, name: plan.name, status: 'active',
  renewsAt: null, cancelAtEnd: false, canUpgrade: true, billing: null }
const expiresAt = '2026-12-30T12:00:00.000Z'
const quote: PurchaseQuote = { id: 'fixture-quote' as BillingQuoteId, planId: plan.id, interval: 'month',
  initialAmountMinor: 1000, renewalAmountMinor: 1000, currency: 'USD', expiresAt }
const checkoutUrl = 'https://processor.example.invalid/checkout'
const purchase: PurchaseProgress = { id: 'exact-purchase' as PurchaseAttemptId, planId: plan.id, interval: 'month',
  status: 'requires_action', url: checkoutUrl }
const change: PlanChangeProgress = { id: 'fixture-change' as PlanChangeId, status: 'pending', effectiveAt: null, url: null }
const changeQuote: PlanChangeQuote = { id: 'fixture-change-quote' as BillingQuoteId, subscriptionId, targetPlanId: plan.id,
  interval: 'year', currency: 'USD', amountDueNowCents: 1200, creditNowCents: 0, nextRenewalAmountCents: 1200,
  nextRenewalAt: expiresAt, effectiveAt: expiresAt, expiresAt, undoesCancellation: true, removesConcurrencyTier: false }
const cancellation: SubscriptionCancellation = { collectionStatus: 'stopping', localStatus: 'pending', accessUntil: expiresAt,
  operationId: 'original-cancellation' }
const invoice: SubscriptionInvoice = { id: 'fixture-invoice', number: '001', created: expiresAt, amountDue: 1000,
  amountPaid: 1000, currency: 'USD', status: 'paid', url: null }
const card: SubscriptionCardUpdate = { id: 'server-card-operation', status: 'pending', url: 'https://processor.example.invalid/card' }
const setup = { url: 'https://processor.example.invalid/native', clientSecret: 'fixture-only', publishableKey: 'fixture-only' }
const labels = { title: 'Card update', description: 'Update the card for this subscription', close: 'Close', loading: 'Loading', failed: 'Failed' }
const ok = <T>(data: T): Result<T> => ({ ok: true, data })
const fail = (code: ProductError = 'request_failed'): Result<never> => ({ ok: false, code })

function fixture(options: {
  signedOut?: boolean
  subscription?: Subscription
  embedded?: boolean
  capture?: BillingApi['captureBilling']
} = {}) {
  const events: ProductBillingActivity[] = []
  const owned = options.subscription ?? subscription
  const account = createSnapshotStore<ProductSnapshot>(initialProductSnapshot())
  const openCardSetup = vi.fn<NonNullable<BillingApi['openCardSetup']>>().mockResolvedValue(false)
  const api = {
    captureBilling: options.capture ?? (() => (event) => { events.push(event) }),
    options: vi.fn<BillingApi['options']>().mockResolvedValue(ok({ action: 'checkout', subscriptions: [] })),
    quote: vi.fn<BillingApi['quote']>().mockResolvedValue(ok(quote)),
    confirm: vi.fn<BillingApi['confirm']>().mockResolvedValue(ok(purchase)),
    current: vi.fn<BillingApi['current']>().mockResolvedValue(ok(null)),
    retry: vi.fn<BillingApi['retry']>().mockResolvedValue(ok(purchase)),
    abandon: vi.fn<BillingApi['abandon']>().mockResolvedValue(ok({ ...purchase, status: 'abandoned', url: null })),
    terms: vi.fn<BillingApi['terms']>().mockResolvedValue(ok('https://code.verboo.ai/terms')),
    reopen: vi.fn<BillingApi['reopen']>().mockResolvedValue(ok(checkoutUrl)),
    dismiss: vi.fn<BillingApi['dismiss']>().mockResolvedValue(ok(true)),
    quoteChange: vi.fn<BillingApi['quoteChange']>().mockResolvedValue(ok(changeQuote)),
    confirmChange: vi.fn<BillingApi['confirmChange']>().mockResolvedValue(ok(change)),
    currentChange: vi.fn<BillingApi['currentChange']>().mockResolvedValue(ok(null)),
    changeStatus: vi.fn<BillingApi['changeStatus']>().mockResolvedValue(ok(change)),
    update: vi.fn<BillingApi['update']>().mockResolvedValue(ok({ action: 'cancel', status: 'pending', cancellation })),
    currentLifecycle: vi.fn<BillingApi['currentLifecycle']>().mockResolvedValue(ok(null)),
    invoices: vi.fn<BillingApi['invoices']>().mockResolvedValue(ok([invoice])),
    portal: vi.fn<BillingApi['portal']>().mockResolvedValue(ok('https://processor.example.invalid/portal')),
    startCardUpdate: vi.fn<BillingApi['startCardUpdate']>().mockResolvedValue(ok(card)),
    currentCardUpdate: vi.fn<BillingApi['currentCardUpdate']>().mockResolvedValue(ok(null)),
    open: vi.fn<BillingApi['open']>().mockResolvedValue(undefined),
    refreshPlans: vi.fn<BillingApi['refreshPlans']>().mockResolvedValue(undefined),
    ...(options.embedded ? { openCardSetup } : {}),
  } satisfies BillingApi
  const model = new BillingModel(api, account)
  const signIn = (user: string, revision = 'test-login') => {
    account.set({ ...initialProductSnapshot(),
      view: { status: 'credential-stored', credentialRevision: revision as AccountCredentialRevision, attempt: null,
        links: { usageUrl: '/usage', topUpUrl: '/top-up' } },
      profile: { id: user as AccountUserId, name: user, contact: null },
      plans: { catalog: [plan], subscriptions: [owned] },
    })
    model.adopt()
  }
  if (!options.signedOut) signIn('first-owner')
  return { api, model, events, snapshot: () => model.state.getSnapshot(), signIn, account, openCardSetup }
}

it('links the selected period, reviewed purchase and changing results without reporting rendered defaults or polling twice', async () => {
  const { api, model, events } = fixture()
  expect(events).toEqual([])
  model.selectInterval('private cycle')
  model.selectInterval('year')
  api.quote.mockResolvedValueOnce(ok({ ...quote, interval: 'year' }))
  api.confirm.mockResolvedValueOnce(ok({ ...purchase, interval: 'year' }))
  await model.choose({ ...year, slug: 'pro', name: 'Private account plan' })
  model.selectInterval('month')
  await Promise.all([model.confirm(), model.confirm()])
  for (const status of ['requires_action', 'pending', 'pending', 'succeeded'] as const) {
    api.current.mockResolvedValueOnce(ok({ ...purchase, interval: 'year', status }))
    await model.refresh()
  }
  await model.closePurchase()
  expect(api.confirm).toHaveBeenCalledTimes(1)
  const operationId = events[0]?.operationId
  expect(events.filter(event => event.operationId === operationId)).toMatchObject([
    { feature: 'billing_interval_selected', outcome: 'completed', toInterval: 'year', billingFlow: 'purchase' },
    { feature: 'billing_plan_selected', toPlan: 'pro' }, { feature: 'billing_preview', outcome: 'completed' },
    { feature: 'billing_confirm', outcome: 'started' }, { feature: 'billing_result', billingStatus: 'requires_action' },
    { feature: 'billing_result', billingStatus: 'pending' },
    { feature: 'billing_result', billingStatus: 'confirmed', outcome: 'completed' },
  ])
  expect(events).toHaveLength(8)
  expect(events.every(event => !event.fromPlan && !event.fromInterval)).toBe(true)
  expect(JSON.stringify(events)).not.toMatch(/Private|exact-purchase|fixture-quote|processor|AmountMinor|first-owner/)
})

it('attributes the source and target of a scheduled cycle change and suppresses repeat or unrelated progress', async () => {
  const source: Subscription = { ...subscription, slug: 'ultra', billing: { amountMinor: 59700, currency: 'USD', interval: 'quarter' } }
  const { api, model, events } = fixture({ subscription: source })
  model.manage(source)
  await model.preview(subscriptionId, { ...year, slug: 'max' })
  api.confirmChange.mockResolvedValueOnce(ok({ ...change, status: 'scheduled' }))
  await model.confirmChange()
  model.reviewLifecycle(null)
  api.changeStatus.mockResolvedValueOnce(ok({ ...change, status: 'scheduled' }))
    .mockResolvedValueOnce(ok({ ...change, id: 'other' as PlanChangeId, status: 'pending' }))
    .mockResolvedValueOnce(ok({ ...change, status: 'completed' }))
  await model.refresh()
  await model.refresh()
  await model.refresh()
  expect(events.map(event => event.billingStatus ?? event.feature)).toEqual([
    'billing_interval_selected', 'billing_plan_selected', 'billing_preview', 'billing_confirm', 'scheduled', 'confirmed',
  ])
  for (const event of events) expect(event).toMatchObject({
    operationId: events[0]?.operationId, fromPlan: 'ultra', fromInterval: 'quarter', toPlan: 'max', toInterval: 'year',
    billingFlow: 'change',
  })
  expect(JSON.stringify(events)).not.toMatch(/amountMinor|fixture-change|fixture-subscription/)
})

it('distinguishes dismissals, preview failures, failed writes and explicit abandonment', async () => {
  const { api, model, events } = fixture()
  await model.choose(plan)
  await model.closePurchase()
  await model.closePurchase()
  api.quote.mockResolvedValueOnce(fail())
  await model.choose(plan)
  await model.closePurchase()
  await model.choose(plan)
  api.confirm.mockResolvedValueOnce(fail('checkout_rejected'))
  await model.confirm()
  await model.choose(plan)
  await model.confirm()
  await model.abandonPurchase(purchase.id)
  expect(events.filter(event => event.feature === 'billing_cancelled')).toHaveLength(2)
  expect(events.filter(event => event.feature === 'billing_preview' && event.outcome === 'failed')).toHaveLength(1)
  expect(events.filter(event => event.feature === 'billing_result').map(event => event.billingStatus))
    .toEqual(['failed', 'requires_action', 'cancelled'])
  expect(new Set(events.map(event => event.operationId)).size).toBe(4)
  expect(events.every(event => event.toPlan === 'other')).toBe(true)
})

it.each([
  ['cancelled', 'cancelled'], ['canceled', 'cancelled'], ['expired', 'failed'],
  ['processing', 'pending'], ['verifying', 'pending'],
])('normalizes %s on a same-period tier change without inventing another period selection', async (status, expected) => {
  const source: Subscription = { ...subscription, slug: 'pro', billing: { amountMinor: 4900, currency: 'USD', interval: 'year' } }
  const { api, model, events } = fixture({ subscription: source })
  model.manage(source)
  await model.preview(subscriptionId, { ...year, slug: 'max' })
  api.confirmChange.mockResolvedValueOnce(ok({ ...change, status }))
  await model.confirmChange()
  expect(events.map(event => event.feature)).toEqual(['billing_plan_selected', 'billing_preview', 'billing_confirm', 'billing_result'])
  expect(events.at(-1)).toMatchObject({ billingStatus: expected, fromPlan: 'pro', toPlan: 'max', toInterval: 'year' })
})

it('opens the required Desktop payment once after confirming the reviewed change', async () => {
  const { api, model, snapshot } = fixture()
  const awaiting = { ...change, status: 'requires_action', url: checkoutUrl }
  api.confirmChange.mockResolvedValueOnce(ok(awaiting))
  model.manage(subscription)
  await model.preview(subscriptionId, year)
  expect(api.open).not.toHaveBeenCalled()
  await Promise.all([model.confirmChange(true), model.confirmChange(true)])
  expect(api.confirmChange).toHaveBeenCalledExactlyOnceWith(changeQuote.id)
  expect(api.open).toHaveBeenCalledExactlyOnceWith(checkoutUrl)
  expect(snapshot().change).toEqual(awaiting)

  api.changeStatus.mockResolvedValueOnce(ok({ ...change, status: 'completed' }))
  await model.refresh()
  expect(api.changeStatus).toHaveBeenCalledExactlyOnceWith(change.id, expect.any(AbortSignal))
  expect(api.refreshPlans).toHaveBeenCalledOnce()
  expect(api.open).toHaveBeenCalledTimes(1)
})

it('retains the original payment link after a blocked browser without resubmitting the change', async () => {
  const { api, model, snapshot } = fixture()
  const awaiting = { ...change, status: 'requires_action', url: checkoutUrl }
  api.confirmChange.mockResolvedValueOnce(ok(awaiting))
  api.open.mockRejectedValueOnce(new Error('browser blocked'))
  model.manage(subscription)
  await model.preview(subscriptionId, year)
  await model.confirmChange(true)
  expect(snapshot()).toMatchObject({ change: awaiting, notice: 'trialNavigationFailed', busy: false })
  await model.open(checkoutUrl)
  expect(api.open.mock.calls).toEqual([[checkoutUrl], [checkoutUrl]])
  expect(api.confirmChange).toHaveBeenCalledTimes(1)
})

it('does not open a pending payment after the account changes', async () => {
  const { api, model, signIn } = fixture()
  const result = Promise.withResolvers<Result<PlanChangeProgress>>()
  api.confirmChange.mockReturnValueOnce(result.promise)
  model.manage(subscription)
  await model.preview(subscriptionId, year)
  const confirming = model.confirmChange(true)
  signIn('second-owner')
  result.resolve(ok({ ...change, status: 'requires_action', url: checkoutUrl }))
  await confirming
  expect(api.open).not.toHaveBeenCalled()
})

it('ignores a payment navigation failure after the account changes', async () => {
  const { api, model, signIn, snapshot } = fixture()
  const navigation = Promise.withResolvers<undefined>()
  api.confirmChange.mockResolvedValueOnce(ok({ ...change, status: 'requires_action', url: checkoutUrl }))
  api.open.mockReturnValueOnce(navigation.promise)
  model.manage(subscription)
  await model.preview(subscriptionId, year)
  const confirming = model.confirmChange(true)
  await vi.waitFor(() => { expect(api.open).toHaveBeenCalledExactlyOnceWith(checkoutUrl) })
  signIn('second-owner')
  navigation.reject(new Error('Browser blocked the old account payment'))
  await confirming
  expect(snapshot()).toMatchObject({ change: null, notice: null, busy: false })
})

it('drops abandoned changes, stale account responses and unavailable observers without affecting checkout', async () => {
  const { api, model, events, signIn } = fixture()
  model.manage(subscription)
  await model.preview(subscriptionId, year)
  model.reviewLifecycle(null)
  model.reviewLifecycle(null)
  expect(events.map(event => event.feature)).toEqual(['billing_plan_selected', 'billing_preview', 'billing_cancelled'])
  const request = Promise.withResolvers<Result<PlanChangeQuote>>()
  api.quoteChange.mockReturnValueOnce(request.promise)
  const pending = model.preview(subscriptionId, year)
  signIn('second-owner')
  request.resolve(ok(changeQuote))
  await pending
  expect(events).toHaveLength(4)
  const throwing = () => { throw new Error('Optional analytics unavailable') }
  for (const capture of [throwing, () => throwing, () => undefined]) {
    const next = fixture({ capture })
    next.model.selectInterval('month')
    await next.model.choose(plan)
    await next.model.confirm()
    expect(next.api.confirm).toHaveBeenCalledTimes(1)
    expect(next.events).toEqual([])
  }
})

it.each(['refresh', 'retry'])('keeps the UI correlation after the server resolves a checkout request ID by %s', async (action) => {
  const { api, model, events } = fixture()
  const pending = { ...purchase, id: 'checkout-request' as PurchaseAttemptId, status: 'unconfirmed' as const, url: null }
  api.confirm.mockResolvedValueOnce(ok(pending))
  await model.choose(plan)
  await model.confirm()
  if (action === 'retry') {
    api.retry.mockResolvedValueOnce(ok(purchase))
    await model.retryPurchase(pending.id)
  } else {
    api.current.mockResolvedValueOnce(ok(purchase))
    await model.refresh()
  }
  api.current.mockResolvedValueOnce(ok({ ...purchase, status: 'succeeded', url: null }))
  await model.refresh()
  expect(events.filter(e => e.billingStatus).map(e => e.billingStatus)).toEqual(['unconfirmed', 'requires_action', 'confirmed'])
  expect(new Set(events.map(e => e.operationId)).size).toBe(1)
  expect(JSON.stringify(events)).not.toMatch(/checkout-request|exact-purchase/)
})

it('tracks unavailable previews and ambiguous writes without conflating provider link errors with payment failures', async () => {
  const { api, model, events } = fixture()
  api.options.mockRejectedValueOnce(new Error('unavailable'))
  await model.choose(plan)
  expect(events.at(-1)).toMatchObject({ feature: 'billing_preview', outcome: 'failed' })
  await model.choose(plan)
  api.confirm.mockRejectedValueOnce(new Error('unconfirmed'))
  await model.confirm()
  expect(events.at(-1)).toMatchObject({ feature: 'billing_result', billingStatus: 'unconfirmed', outcome: 'started' })
  await model.choose(plan)
  api.open.mockRejectedValueOnce(new Error('browser unavailable'))
  await model.confirm()
  expect(events.at(-1)).toMatchObject({ feature: 'billing_result', billingStatus: 'requires_action' })
})

it('never sends a quarterly selection as a monthly purchase or plan change', async () => {
  const f = fixture()
  const quarterly = { ...plan, interval: 'quarter' }
  await f.model.choose(quarterly)
  expect(f.api.options).not.toHaveBeenCalled()
  expect(f.api.quote).not.toHaveBeenCalled()
  expect(f.snapshot()).toMatchObject({ offer: null, notice: 'billingUnavailable', busy: false })

  f.model.manage(subscription)
  await f.model.preview(subscriptionId, { ...plan, interval: 'unknown' })
  expect(f.api.quoteChange).not.toHaveBeenCalled()
  expect(f.snapshot()).toMatchObject({ changeOffer: null, notice: 'billingChangeUnavailable', busy: false })
  f.api.quoteChange.mockResolvedValueOnce(ok({ ...changeQuote, interval: 'quarter' }))
  await f.model.preview(subscriptionId, quarterly)
  expect(f.api.quoteChange).toHaveBeenCalledExactlyOnceWith(subscriptionId, plan.id, 'quarter', false)
  expect(f.snapshot().changeOffer?.interval).toBe('quarter')
})

it('binds a campaign to new purchases only and rejects changes to the displayed amount', async () => {
  const { model, api, snapshot } = fixture()
  const campaign = { id: 'holiday-2026' as const, initialAmountMinor: 11100, renewalAmountMinor: 14700 }
  const selected = { ...plan, interval: 'quarter', priceCents: 14700, campaign }
  const signed = { ...quote, interval: 'quarter' as const, initialAmountMinor: 11100, renewalAmountMinor: 14700 }
  api.options.mockResolvedValueOnce(ok({ action: 'change', subscriptions: [{ subscriptionId, action: 'change' }] }))
  await model.choose(selected)
  expect(api.quote).not.toHaveBeenCalled()
  expect(snapshot().recommendation?.action).toBe('change')
  api.quote.mockResolvedValueOnce(ok({ ...signed, initialAmountMinor: 14700 }))
  await model.choose(selected)
  expect(snapshot()).toMatchObject({ notice: 'billingQuoteUnavailable', offer: null })
  await model.confirm()
  expect(api.confirm).not.toHaveBeenCalled()
  api.quote.mockResolvedValueOnce(ok(signed))
  await model.choose(selected)
  expect(api.options).toHaveBeenLastCalledWith(plan.id, 'quarter')
  expect(api.quote).toHaveBeenLastCalledWith(plan.id, 'quarter', campaign)
  expect(snapshot().offer).toEqual(signed)
  await model.choose({ ...selected, interval: 'year' })
  expect(snapshot()).toMatchObject({ notice: 'billingUnavailable', offer: null })
  expect(api.options).toHaveBeenCalledTimes(3)
})

it('requires the verified account and one action in flight, including during reauthorization', async () => {
  const f = fixture({ signedOut: true })
  f.model.selectInterval('year')
  expect(f.events).toEqual([])
  await f.model.choose(plan)
  f.model.manage(subscription)
  await f.model.refresh()
  expect(f.snapshot()).toEqual(initialBillingState)
  expect(f.api.options).not.toHaveBeenCalled()
  expect(f.api.current).not.toHaveBeenCalled()
  f.signIn('verified')
  const options = Promise.withResolvers<Awaited<ReturnType<BillingApi['options']>>>()
  f.api.options.mockReturnValueOnce(options.promise)
  const inflight = f.model.choose(plan)
  expect(f.snapshot()).toMatchObject({ selectedPlan: plan, busy: true })
  f.model.manage(subscription)
  f.model.reviewLifecycle('cancel')
  await f.model.confirm()
  await f.model.refresh()
  f.model.adopt()
  expect(f.snapshot()).toMatchObject({ selectedSubscription: null, lifecycle: null, busy: true })
  expect(f.api.confirm).not.toHaveBeenCalled()
  expect(f.api.current).not.toHaveBeenCalled()
  f.signIn('verified', 'new-login-revision')
  options.resolve(ok({ action: 'checkout', subscriptions: [] }))
  await inflight
  expect(f.snapshot()).toEqual(initialBillingState)
  expect(f.api.quote).not.toHaveBeenCalled()
})

it('requires a verified identity even with a stored login and supports older credential snapshots', async () => {
  const f = fixture({ signedOut: true })
  const view = { status: 'credential-stored', attempt: null, links: { usageUrl: '/usage', topUpUrl: '/top-up' } } as const
  f.account.set({ ...initialProductSnapshot(), view })
  f.model.adopt()
  await f.model.choose(plan)
  expect(f.api.options).not.toHaveBeenCalled()
  f.account.set({ ...f.account.getSnapshot(), profile: { id: 'legacy-account' as AccountUserId, name: null, contact: null } })
  f.model.adopt()
  await f.model.choose(plan)
  expect(f.snapshot().offer).toEqual(quote)
  f.account.set({ ...f.account.getSnapshot(), view: { ...view, status: 'signed-out' } })
  f.model.adopt()
  expect(f.snapshot()).toEqual(initialBillingState)
})

it('shows the server recommendation and classifies failed options and quote reads', async () => {
  const { api, model, snapshot } = fixture()
  const recommendation = { action: 'resume' as const, subscriptions: [{ subscriptionId, action: 'resume' as const, attemptId: purchase.id }] }
  api.options.mockResolvedValueOnce(ok(recommendation)).mockResolvedValueOnce(fail())
  api.quote.mockResolvedValueOnce(fail('quote_changed'))
  await model.choose(year)
  expect(api.options).toHaveBeenLastCalledWith(year.id, 'year')
  expect(snapshot()).toMatchObject({ selectedPlan: year, recommendation, offer: null })
  expect(api.quote).not.toHaveBeenCalled()
  await model.choose(plan)
  expect(snapshot()).toMatchObject({ selectedPlan: plan, recommendation: null, notice: 'billingUnavailable' })
  await model.choose(plan)
  expect(snapshot()).toMatchObject({ offer: null, notice: 'billingQuoteUnavailable', busy: false })
  await model.choose({ ...plan, interval: 'legacy' })
  expect(api.quote).toHaveBeenLastCalledWith(plan.id, 'month')
  expect(snapshot().offer).toEqual(quote)
})

it.each([
  ['terms_required', 'billingTermsRequired'], ['quote_changed', 'billingQuoteUnavailable'],
  ['checkout_rejected', 'billingCheckoutRejected'], ['unavailable', 'billingCheckoutUnavailable'], ['request_failed', 'billingUnavailable'],
] as const)('requires a fresh quote after confirmation returns %s', async (code, notice) => {
  const { api, model, snapshot } = fixture()
  await model.confirm()
  expect(api.confirm).not.toHaveBeenCalled()
  await model.choose(plan)
  api.confirm.mockResolvedValueOnce(fail(code))
  await model.confirm()
  expect(api.confirm).toHaveBeenCalledExactlyOnceWith(quote.id)
  expect(snapshot()).toMatchObject({ offer: null, purchase: null, notice, busy: false })
  expect(api.open).not.toHaveBeenCalled()
})

it('reopens, reconciles and dismisses the same persisted purchase attempt', async () => {
  const { api, model, snapshot } = fixture()
  await model.choose(plan)
  await model.confirm()
  expect(snapshot()).toMatchObject({ purchase, offer: null })
  expect(api.open).toHaveBeenCalledExactlyOnceWith(checkoutUrl)
  await model.choose(year)
  expect(api.options).toHaveBeenCalledTimes(1)
  await model.reopen(purchase.id)
  expect(api.open).toHaveBeenCalledTimes(2)
  expect(api.reopen).not.toHaveBeenCalled()
  api.abandon.mockResolvedValueOnce(fail())
  await model.abandonPurchase(purchase.id)
  expect(snapshot()).toMatchObject({ notice: 'billingUnknown', purchase })
  await model.abandonPurchase(purchase.id)
  expect(snapshot().purchase).toMatchObject({ id: purchase.id, status: 'abandoned' })
  api.reopen.mockResolvedValueOnce(fail())
  await model.reopen(purchase.id)
  expect(snapshot().notice).toBe('billingReopenUnavailable')
  await model.reopen(purchase.id)
  expect(api.reopen.mock.calls).toEqual([[purchase.id], [purchase.id]])
  api.dismiss.mockResolvedValueOnce(fail()).mockResolvedValueOnce(ok(false))
  await model.closePurchase()
  expect(snapshot().notice).toBe('billingUnavailable')
  await model.closePurchase()
  expect(snapshot().purchase?.id).toBe(purchase.id)
  await model.closePurchase()
  expect(api.dismiss.mock.calls).toEqual([[purchase.id], [purchase.id], [purchase.id]])
  expect(snapshot()).toEqual(initialBillingState)
})

it('refreshes account plans on verified purchase recovery and opens only explicit handoffs', async () => {
  const { api, model, snapshot } = fixture()
  api.retry.mockResolvedValueOnce(fail()).mockResolvedValueOnce(ok({ ...purchase, status: 'succeeded', url: null }))
    .mockResolvedValueOnce(ok({ ...purchase, status: 'reactivated', url: null }))
  await model.retryPurchase(purchase.id)
  expect(snapshot().notice).toBe('billingUnavailable')
  await model.retryPurchase(purchase.id)
  await model.retryPurchase(purchase.id)
  expect(api.refreshPlans).toHaveBeenCalledTimes(2)
  expect(api.open).not.toHaveBeenCalled()
  await model.refresh()
  expect(api.current).not.toHaveBeenCalled()
  await model.closePurchase()
  expect(api.dismiss).not.toHaveBeenCalled()
  await model.retryPurchase(purchase.id)
  expect(api.retry.mock.calls).toEqual(Array.from({ length: 4 }, () => [purchase.id]))
  expect(api.open).toHaveBeenCalledExactlyOnceWith(checkoutUrl)
})

it('keeps terms feedback visible and reports an explicit navigation failure', async () => {
  const { api, model, snapshot } = fixture()
  api.terms.mockResolvedValueOnce(fail('unavailable'))
  await model.openTerms()
  expect(snapshot().notice).toBe('billingTermsRequired')
  expect(api.open).not.toHaveBeenCalled()
  await model.openTerms()
  expect(api.open).toHaveBeenCalledWith('https://code.verboo.ai/terms')
  api.open.mockRejectedValueOnce(new Error('Fixture navigation blocked'))
  await model.open(checkoutUrl)
  expect(snapshot()).toMatchObject({ busy: false, notice: 'billingUnavailable' })
  await model.open(checkoutUrl)
  expect(snapshot().notice).toBeNull()
})

it('discards an old quote and confirmation across a credential change', async () => {
  const f = fixture()
  const quoted = Promise.withResolvers<Result<PurchaseQuote>>()
  f.api.quote.mockReturnValueOnce(quoted.promise)
  const choosing = f.model.choose(plan)
  await vi.waitFor(() => { expect(f.api.quote).toHaveBeenCalledTimes(1) })
  f.signIn('second-owner')
  quoted.resolve(ok(quote))
  await choosing
  expect(f.snapshot()).toEqual(initialBillingState)
  await f.model.choose(year)
  const confirmed = Promise.withResolvers<Result<PurchaseProgress>>()
  f.api.confirm.mockReturnValueOnce(confirmed.promise)
  const confirming = f.model.confirm()
  f.model.dispose()
  confirmed.resolve(ok(purchase))
  await confirming
  expect(f.api.open).not.toHaveBeenCalled()
  f.model.adopt()
  expect(f.snapshot()).toEqual(initialBillingState)
})

it('clears a reactivated purchase without a second checkout or a stale redirect', async () => {
  const f = fixture()
  const plans = Promise.withResolvers<undefined>()
  f.api.confirm.mockResolvedValueOnce(ok({ ...purchase, status: 'reactivated' }))
    .mockResolvedValueOnce(ok({ ...purchase, status: 'reactivated', url: null }))
  f.api.refreshPlans.mockReturnValueOnce(plans.promise)
  await f.model.choose(plan)
  const pending = f.model.confirm()
  await vi.waitFor(() => { expect(f.api.refreshPlans).toHaveBeenCalledTimes(1) })
  f.signIn('second-owner')
  plans.resolve(undefined)
  await pending
  expect(f.api.open).not.toHaveBeenCalled()
  expect(f.snapshot()).toEqual(initialBillingState)
  await f.model.choose(plan)
  await f.model.confirm()
  expect(f.snapshot().purchase?.status).toBe('reactivated')
  await f.model.closePurchase()
  expect(f.api.dismiss).not.toHaveBeenCalled()
  expect(f.snapshot()).toEqual(initialBillingState)
})

it('preserves the original hosted URL only while polling the same actionable attempt', async () => {
  const { api, model, snapshot } = fixture()
  await model.choose(plan)
  await model.confirm()
  const read = Promise.withResolvers<Result<PurchaseProgress | null>>()
  api.current.mockReturnValueOnce(read.promise)
    .mockResolvedValueOnce(ok({ ...purchase, id: 'different-saved-purchase' as PurchaseAttemptId }))
    .mockResolvedValueOnce(ok({ ...purchase, status: 'succeeded' }))
  const pending = model.refresh()
  await model.refresh()
  expect(api.current).toHaveBeenCalledTimes(1)
  read.resolve(ok({ ...purchase, url: 'https://processor.example.invalid/unreviewed' }))
  await pending
  expect(snapshot().purchase).toEqual(purchase)
  await model.refresh()
  expect(snapshot().purchase).toMatchObject({ id: 'different-saved-purchase', url: null })
  await model.refresh()
  expect(snapshot().purchase).toMatchObject({ status: 'succeeded', url: null })
  expect(api.refreshPlans).toHaveBeenCalledTimes(1)
  await model.refresh()
  expect(api.current).toHaveBeenCalledTimes(3)
  expect(api.open).toHaveBeenCalledTimes(1)
})

it('previews a plan change, applies the exact quote and waits for the original change status', async () => {
  const { api, model, snapshot } = fixture()
  model.manage({ ...subscription, activeChangeId: change.id, cancellation })
  expect(snapshot()).toMatchObject({ selectedSubscription: subscriptionId, change: { id: change.id, status: 'verifying' }, cancellation })
  api.quoteChange.mockResolvedValueOnce(fail())
  await model.confirmChange()
  expect(api.confirmChange).not.toHaveBeenCalled()
  await model.preview(subscriptionId, year, true)
  expect(api.quoteChange).toHaveBeenLastCalledWith(subscriptionId, plan.id, 'year', true)
  expect(snapshot()).toMatchObject({ reviewingChange: true, notice: 'billingChangeUnavailable' })
  api.confirmChange.mockResolvedValueOnce(fail('terms_required')).mockResolvedValueOnce(fail()).mockResolvedValueOnce(ok({ ...change, status: 'scheduled' }))
  for (const notice of ['billingTermsRequired', 'billingChangeUnavailable', null]) {
    await model.preview(subscriptionId, year)
    expect(snapshot().changeOffer).toEqual(changeQuote)
    await model.confirmChange()
    expect(snapshot()).toMatchObject({ changeOffer: null, notice })
  }
  expect(api.confirmChange.mock.calls).toEqual(Array.from({ length: 3 }, () => [changeQuote.id]))
  expect(api.refreshPlans).toHaveBeenCalledTimes(1)
  api.changeStatus.mockResolvedValueOnce(fail()).mockResolvedValueOnce(ok({ ...change, status: 'scheduled' }))
    .mockResolvedValueOnce(ok({ ...change, status: 'pending' })).mockResolvedValueOnce(ok({ ...change, status: 'completed' }))
  await model.refresh()
  expect(api.refreshPlans).toHaveBeenCalledTimes(1)
  await model.refresh()
  await model.refresh()
  expect(api.refreshPlans).toHaveBeenCalledTimes(1)
  await model.refresh()
  expect(api.changeStatus.mock.calls.every(([id, signal]) => id === change.id && !signal.aborted)).toBe(true)
  expect(api.refreshPlans).toHaveBeenCalledTimes(2)
  expect(snapshot().change?.status).toBe('completed')
  await model.refresh()
  expect(api.changeStatus).toHaveBeenCalledTimes(4)
  model.manage(null)
  expect(snapshot()).toEqual({ ...initialBillingState, reviewingChange: false, lifecycleProgress: null, portalOpened: false,
    cardUpdate: null, cardAwaitingConfirmation: false })
})

it('reconciles cancellation and reactivation from persisted lifecycle evidence', async () => {
  const { api, model, snapshot } = fixture()
  model.manage(subscription)
  await model.update(subscriptionId)
  expect(api.update).not.toHaveBeenCalled()
  model.reviewLifecycle('cancel')
  api.update.mockResolvedValueOnce(fail('terms_required')).mockResolvedValueOnce(fail())
  await model.update(subscriptionId)
  expect(snapshot().notice).toBe('billingTermsRequired')
  model.reviewLifecycle('cancel')
  await model.update(subscriptionId)
  expect(snapshot().notice).toBe('billingUnavailable')
  model.reviewLifecycle('cancel')
  await model.update(subscriptionId)
  expect(snapshot()).toMatchObject({ lifecycle: null, cancellation, lifecycleProgress: { status: 'pending' } })
  model.reviewLifecycle('reactivate')
  expect(snapshot().lifecycle).toBeNull()
  const stopped = { ...cancellation, localStatus: 'confirmed', collectionStatus: 'stopped' }
  const cancelled: SubscriptionLifecycleProgress = { action: 'cancel', status: 'confirmed', cancellation: stopped }
  api.currentLifecycle.mockResolvedValueOnce(fail()).mockResolvedValueOnce(ok(cancelled)).mockResolvedValueOnce(ok(cancelled))
  await model.refresh()
  expect(api.currentLifecycle).toHaveBeenLastCalledWith(subscriptionId, expect.any(AbortSignal), true)
  await model.refresh()
  await model.refresh()
  expect(api.currentLifecycle).toHaveBeenLastCalledWith(subscriptionId, expect.any(AbortSignal), false)
  expect(api.refreshPlans).toHaveBeenCalledTimes(1)
  model.reviewLifecycle('reactivate')
  api.update.mockResolvedValueOnce(ok({ action: 'reactivate', status: 'pending', cancellation: null }))
  await model.update(subscriptionId)
  expect(snapshot().cancellation).toEqual(stopped)
  model.manage(subscription)
  model.reviewLifecycle('reactivate')
  api.update.mockResolvedValueOnce(ok({ action: 'reactivate', status: 'confirmed', cancellation: null }))
  await model.update(subscriptionId)
  expect(snapshot()).toMatchObject({ cancellation: null, lifecycleProgress: { status: 'confirmed' } })
  expect(api.refreshPlans).toHaveBeenCalledTimes(2)
})

it('refreshes invoices after a provider return and keeps the last valid invoice list', async () => {
  const { api, model, snapshot } = fixture()
  model.manage(subscription)
  api.invoices.mockResolvedValueOnce(fail())
  await model.loadInvoices(subscriptionId)
  expect(snapshot()).toMatchObject({ invoices: null, notice: 'billingUnavailable' })
  await model.loadInvoices(subscriptionId)
  api.portal.mockResolvedValueOnce(fail())
  await model.portal(subscriptionId)
  expect(snapshot()).toMatchObject({ portalOpened: false, notice: 'billingUnavailable' })
  await model.portal(subscriptionId)
  expect(snapshot().portalOpened).toBe(true)
  await model.refresh()
  expect(api.refreshPlans).not.toHaveBeenCalled()
  api.invoices.mockResolvedValueOnce(fail())
  await model.refresh(true)
  expect(snapshot()).toMatchObject({ portalOpened: false, invoices: [invoice] })
  await model.portal(subscriptionId)
  const second = { ...invoice, id: 'second-invoice', number: '002' }
  api.invoices.mockResolvedValueOnce(ok([second, invoice]))
  await model.refresh(true)
  expect(snapshot()).toMatchObject({ invoices: [second, invoice], portalOpened: false })
  expect(api.refreshPlans).toHaveBeenCalledTimes(2)
  model.manage(subscription)
  await model.portal(subscriptionId)
  await model.refresh(true)
  expect(snapshot().invoices).toBeNull()
  expect(api.invoices).toHaveBeenCalledTimes(4)
})

it('reuses the original card operation through a hosted retry and server reconciliation', async () => {
  const { api, model, snapshot } = fixture()
  await model.updateCard(subscriptionId)
  expect(api.startCardUpdate).not.toHaveBeenCalled()
  model.manage(subscription)
  api.startCardUpdate.mockResolvedValueOnce(fail())
  await model.updateCard(subscriptionId, labels)
  expect(snapshot()).toMatchObject({ notice: 'billingCardUpdateUnavailable', cardUpdate: null })
  const requestId = api.startCardUpdate.mock.calls[0]?.[1]
  expect(requestId).toMatch(/^[a-f0-9-]{36}$/u)
  await model.refresh()
  expect(api.currentCardUpdate).toHaveBeenCalledWith(subscriptionId, expect.any(AbortSignal))
  await model.updateCard(subscriptionId)
  expect(api.startCardUpdate).toHaveBeenLastCalledWith(subscriptionId, requestId, false)
  expect(api.open).toHaveBeenCalledExactlyOnceWith(card.url)
  api.startCardUpdate.mockResolvedValueOnce(ok({ ...card, status: 'confirmed', url: null }))
  await model.updateCard(subscriptionId)
  expect(api.startCardUpdate).toHaveBeenLastCalledWith(subscriptionId, card.id, false)
  expect(snapshot().cardUpdate?.status).toBe('confirmed')
  expect(api.open).toHaveBeenCalledTimes(1)
})

it('retains only display-safe native card state and reconciles after the window returns', async () => {
  const owned = { ...subscription, permissions: { cancel: true, reactivate: true, invoices: true, paymentMethod: true, cardUpdate: true } }
  const { api, model, snapshot, openCardSetup } = fixture({ embedded: true, subscription: owned })
  model.manage(owned)
  const native = { ...card, embedded: setup, url: null }
  api.startCardUpdate.mockResolvedValueOnce(ok({ ...card, status: 'confirmed', url: null }))
    .mockResolvedValueOnce(ok(card)).mockResolvedValue(ok(native))
  await model.updateCard(subscriptionId, labels)
  expect(openCardSetup).not.toHaveBeenCalled()
  await model.updateCard(subscriptionId, labels)
  expect(snapshot().notice).toBe('billingCardUpdateUnavailable')
  openCardSetup.mockRejectedValueOnce(new Error('Fixture setup unavailable')).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  await model.updateCard(subscriptionId, labels)
  expect(snapshot().notice).toBe('billingCardUpdateUnavailable')
  await model.updateCard(subscriptionId, labels)
  expect(snapshot().cardAwaitingConfirmation).toBe(false)
  api.currentCardUpdate.mockResolvedValueOnce(ok({ ...card, url: null }))
  await model.updateCard(subscriptionId, labels)
  expect(openCardSetup).toHaveBeenLastCalledWith(card.id, setup, labels, expect.any(AbortSignal))
  expect(api.startCardUpdate).toHaveBeenLastCalledWith(subscriptionId, card.id, true)
  expect(snapshot()).toMatchObject({ cardUpdate: { id: card.id, status: 'pending' }, cardAwaitingConfirmation: true })
  expect(snapshot().cardUpdate).not.toHaveProperty('embedded')
  const confirmed = { ...card, url: null, status: 'confirmed' as const }
  api.currentCardUpdate.mockResolvedValueOnce(ok(confirmed))
  await model.refresh()
  expect(snapshot()).toMatchObject({ cardUpdate: confirmed, cardAwaitingConfirmation: false })
  expect(api.open).not.toHaveBeenCalled()
})

type Fixture = ReturnType<typeof fixture>

const handoffs: {
  name: string
  prepare?: (f: Fixture) => Promise<void>
  start: (f: Fixture, gate: Promise<Result<never>>) => Promise<void>
}[] = [
  { name: 'reopen', start: (f, gate) => { f.api.reopen.mockReturnValueOnce(gate); return f.model.reopen(purchase.id) } },
  { name: 'retry', start: (f, gate) => { f.api.retry.mockReturnValueOnce(gate); return f.model.retryPurchase(purchase.id) } },
  { name: 'terms', start: (f, gate) => { f.api.terms.mockReturnValueOnce(gate); return f.model.openTerms() } },
  { name: 'abandon', start: (f, gate) => { f.api.abandon.mockReturnValueOnce(gate); return f.model.abandonPurchase(purchase.id) } },
  { name: 'preview', start: (f, gate) => { f.api.quoteChange.mockReturnValueOnce(gate); return f.model.preview(subscriptionId, year) } },
  { name: 'confirm change', prepare: f => f.model.preview(subscriptionId, year), start: (f, gate) => {
    f.api.confirmChange.mockReturnValueOnce(gate)
    return f.model.confirmChange()
  } },
  { name: 'cancel', start: (f, gate) => {
    f.model.reviewLifecycle('cancel')
    f.api.update.mockReturnValueOnce(gate)
    return f.model.update(subscriptionId)
  } },
  { name: 'invoices', start: (f, gate) => { f.api.invoices.mockReturnValueOnce(gate); return f.model.loadInvoices(subscriptionId) } },
  { name: 'portal', start: (f, gate) => { f.api.portal.mockReturnValueOnce(gate); return f.model.portal(subscriptionId) } },
  { name: 'card update', start: (f, gate) => { f.api.startCardUpdate.mockReturnValueOnce(gate); return f.model.updateCard(subscriptionId) } },
]

it.each(handoffs)('discards a late $name outcome when its owner changes', async ({ prepare, start }) => {
  const f = fixture()
  const replied = Promise.withResolvers<Result<never>>()
  f.model.manage(subscription)
  await prepare?.(f)
  const pending = start(f, replied.promise)
  await vi.waitFor(() => { expect(f.snapshot().busy).toBe(true) })
  f.signIn('replacement')
  replied.resolve(fail())
  await pending
  expect(f.snapshot()).toEqual(initialBillingState)
  expect(f.api.open).not.toHaveBeenCalled()
  expect(f.api.refreshPlans).not.toHaveBeenCalled()
})

it('drops stale dismissal, hosted navigation and rejected writes after a login change', async () => {
  const f = fixture()
  await f.model.choose(plan)
  await f.model.confirm()
  const dismiss = Promise.withResolvers<Result<boolean>>()
  f.api.dismiss.mockReturnValueOnce(dismiss.promise)
  const closing = f.model.closePurchase()
  f.signIn('next-owner')
  await f.model.choose(year)
  dismiss.resolve(ok(true))
  await closing
  expect(f.snapshot().selectedPlan).toEqual(year)
  const navigation = Promise.withResolvers<undefined>()
  f.api.open.mockReturnValueOnce(navigation.promise)
  const opening = f.model.portal(subscriptionId)
  await vi.waitFor(() => { expect(f.api.open).toHaveBeenCalledTimes(2) })
  f.signIn('third-owner')
  navigation.resolve(undefined)
  await opening
  expect(f.snapshot()).toEqual(initialBillingState)
  const failure = Promise.withResolvers<Result<string>>()
  f.api.portal.mockReturnValueOnce(failure.promise)
  const failing = f.model.portal(subscriptionId)
  f.signIn('fourth-owner')
  failure.reject(new Error('Fixture response from a previous owner'))
  await failing
  expect(f.snapshot()).toEqual(initialBillingState)
})

it('aborts the native card window and fences its completion from a new account', async () => {
  const f = fixture({ embedded: true })
  const previous = Promise.withResolvers<boolean>()
  const current = Promise.withResolvers<boolean>()
  f.api.startCardUpdate.mockResolvedValue(ok({ ...card, embedded: setup }))
  f.openCardSetup.mockReturnValueOnce(previous.promise).mockReturnValueOnce(current.promise)
  f.model.manage(subscription)
  const first = f.model.updateCard(subscriptionId, labels)
  await vi.waitFor(() => { expect(f.openCardSetup).toHaveBeenCalledTimes(1) })
  const firstSignal = f.openCardSetup.mock.lastCall?.[3]
  f.signIn('replacement')
  expect(firstSignal?.aborted).toBe(true)
  f.model.manage(subscription)
  const second = f.model.updateCard(subscriptionId, labels)
  await vi.waitFor(() => { expect(f.openCardSetup).toHaveBeenCalledTimes(2) })
  const secondSignal = f.openCardSetup.mock.lastCall?.[3]
  previous.reject(new Error('Fixture window was interrupted by sign-out'))
  await first
  expect(f.api.current).not.toHaveBeenCalled()
  expect(f.snapshot().notice).toBeNull()
  f.model.dispose()
  expect(secondSignal?.aborted).toBe(true)
  current.resolve(true)
  await second
  expect(f.api.current).not.toHaveBeenCalled()
  expect(f.snapshot().cardAwaitingConfirmation).toBe(false)
})

it('ignores the final native dialog response when the account changes without another write', async () => {
  const f = fixture({ embedded: true })
  const native = Promise.withResolvers<boolean>()
  f.api.startCardUpdate.mockResolvedValue(ok({ ...card, embedded: setup }))
  f.openCardSetup.mockReturnValueOnce(native.promise)
  f.model.manage(subscription)
  const update = f.model.updateCard(subscriptionId, labels)
  await vi.waitFor(() => { expect(f.openCardSetup).toHaveBeenCalledTimes(1) })
  f.signIn('replacement')
  f.model.manage(subscription)
  native.resolve(true)
  await update
  expect(f.api.current).not.toHaveBeenCalled()
  expect(f.snapshot()).toMatchObject({ cardUpdate: null, cardAwaitingConfirmation: false })
})

const polls: { name: string; prepare: (f: Fixture, gate: Promise<Result<never>>) => () => AbortSignal | undefined }[] = [
  { name: 'purchase', prepare: (f, gate) => {
    f.api.current.mockReturnValueOnce(gate)
    return () => f.api.current.mock.lastCall?.[0]
  } },
  { name: 'saved plan change', prepare: (f, gate) => {
    f.api.currentChange.mockReturnValueOnce(gate)
    return () => f.api.currentChange.mock.lastCall?.[1]
  } },
  { name: 'plan change status', prepare: (f, gate) => {
    f.model.manage({ ...subscription, activeChangeId: change.id })
    f.api.changeStatus.mockReturnValueOnce(gate)
    return () => f.api.changeStatus.mock.lastCall?.[1]
  } },
  { name: 'card setup status', prepare: (f, gate) => {
    f.api.currentCardUpdate.mockReturnValueOnce(gate)
    return () => f.api.currentCardUpdate.mock.lastCall?.[1]
  } },
  { name: 'lifecycle status', prepare: (f, gate) => {
    f.api.currentLifecycle.mockReturnValueOnce(gate)
    return () => f.api.currentLifecycle.mock.lastCall?.[1]
  } },
]

it.each(polls)('aborts the $name read on reauthentication and ignores its reply', async ({ prepare }) => {
  const owned = { ...subscription, permissions: { cancel: true, reactivate: true, invoices: true, paymentMethod: true, cardUpdate: true } }
  const f = fixture({ subscription: owned })
  const reply = Promise.withResolvers<Result<never>>()
  f.model.manage(owned)
  const signal = prepare(f, reply.promise)
  const reading = f.model.refresh()
  await vi.waitFor(() => { expect(signal()?.aborted).toBe(false) })
  f.signIn('new-owner')
  expect(signal()?.aborted).toBe(true)
  reply.resolve(fail())
  await reading
  expect(f.snapshot()).toEqual(initialBillingState)
  await f.model.refresh()
  expect(f.api.current).toHaveBeenCalledTimes(2)
})

it('recovers a saved plan change and reports failed reconciliation only with active work', async () => {
  const f = fixture()
  f.api.current.mockRejectedValueOnce(new Error('Fixture catalog unavailable'))
  await f.model.refresh()
  expect(f.snapshot().notice).toBeNull()
  f.model.manage({ ...subscription, cancellation: { ...cancellation, localStatus: 'confirmed' } })
  f.api.current.mockResolvedValueOnce(fail())
  f.api.currentChange.mockResolvedValueOnce(ok(change))
  await f.model.refresh()
  expect(f.snapshot().change).toEqual(change)
  expect(f.api.currentLifecycle).toHaveBeenLastCalledWith(subscriptionId, expect.any(AbortSignal), true)
  f.api.changeStatus.mockRejectedValueOnce(new Error('Fixture status unavailable'))
  await f.model.refresh()
  expect(f.snapshot()).toMatchObject({ change, notice: 'billingUnavailable' })
  f.model.manage(null)
  await f.model.choose(plan)
  await f.model.confirm()
  f.api.current.mockRejectedValueOnce(new Error('Fixture purchase read unavailable'))
  await f.model.refresh()
  expect(f.snapshot()).toMatchObject({ purchase, notice: 'billingUnavailable' })
  const read = Promise.withResolvers<Result<PurchaseProgress | null>>()
  f.api.current.mockReturnValueOnce(read.promise)
  const refreshing = f.model.refresh()
  f.signIn('replacement')
  read.reject(new Error('Fixture stopped old read after cancellation'))
  await refreshing
  expect(f.snapshot()).toEqual(initialBillingState)
})

it.each(['purchase', 'change', 'lifecycle', 'portal'] as const)('stops subsequent reads after the %s plan refresh loses ownership', async (source) => {
  const f = fixture()
  const plans = Promise.withResolvers<undefined>()
  f.api.refreshPlans.mockReturnValueOnce(plans.promise)
  f.model.manage(subscription)
  if (source === 'purchase') f.api.current.mockResolvedValueOnce(ok({ ...purchase, status: 'succeeded' }))
  if (source === 'change') {
    f.model.manage({ ...subscription, activeChangeId: change.id })
    f.api.changeStatus.mockResolvedValueOnce(ok({ ...change, status: 'completed' }))
  }
  if (source === 'lifecycle') {
    await f.model.portal(subscriptionId)
    f.api.currentLifecycle.mockResolvedValueOnce(ok({ action: 'cancel', status: 'confirmed', cancellation }))
  }
  if (source === 'portal') await f.model.portal(subscriptionId)
  const reading = f.model.refresh(true)
  await vi.waitFor(() => { expect(f.api.refreshPlans).toHaveBeenCalledTimes(1) })
  f.signIn('replacement')
  plans.resolve(undefined)
  await reading
  expect(f.snapshot()).toEqual(initialBillingState)
  expect(f.api.invoices).not.toHaveBeenCalled()
  expect(f.api.refreshPlans).toHaveBeenCalledTimes(1)
  expect(f.api.currentLifecycle).toHaveBeenCalledTimes(source === 'lifecycle' || source === 'portal' ? 1 : 0)
})

it('drops invoices from the previous account when a portal return is still reconciling', async () => {
  const f = fixture()
  const reply = Promise.withResolvers<Result<SubscriptionInvoice[]>>()
  f.model.manage(subscription)
  await f.model.loadInvoices(subscriptionId)
  await f.model.portal(subscriptionId)
  f.api.invoices.mockReturnValueOnce(reply.promise)
  const reading = f.model.refresh(true)
  await vi.waitFor(() => { expect(f.api.invoices).toHaveBeenCalledTimes(2) })
  f.signIn('replacement')
  reply.resolve(ok([invoice]))
  await reading
  expect(f.snapshot()).toEqual(initialBillingState)
})
