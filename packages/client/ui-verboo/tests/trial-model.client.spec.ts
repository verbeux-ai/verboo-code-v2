import { describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { AccountCredentialRevision } from '@deepseek-ai/dsh-deepseek-account/types'
import type { ProductSnapshot } from '../src/client/model.ts'
import { TrialModel, type TrialApi } from '../src/client/trial-model.ts'
import type {
  PlanId, Subscription, TrialStatus, TrialOffer, TrialPayment, Result, TrialId, TrialOfferId, TrialAttemptId,
} from '@deepseek-ai/dsh-api-verboo-product/types'
const plan = '00000000-0000-4000-8000-000000000001' as PlanId
function fixture() {
  const account = createSnapshotStore({
    view: { status: 'credential-stored', credentialRevision: 'one' },
    profile: { id: 'account-a' },
  } as ProductSnapshot)
  const status: TrialStatus = {
    asOf: new Date().toISOString(),
    trials: [{ id: 'trial' as TrialId, groupId: plan, source: 'free_tokens', state: 'ended', tokensRemaining: 0 }],
  }
  const offer: TrialOffer = {
    id: 'offer' as TrialOfferId,
    paymentMethod: 'card',
    pixAvailable: false,
    planId: plan,
    name: 'Pro',
    amountMinor: 6900,
    renewalAmountMinor: 6900,
    currency: 'USD',
    interval: 'month',
    expiresAt: new Date(Date.now() + 300000).toISOString(),
    methods: ['card'],
    card: null,
  }
  const api: TrialApi = {
    status: vi.fn<TrialApi['status']>(async () => ({ ok: true, data: status })),
    offer: vi.fn<TrialApi['offer']>(async () => ({ ok: true, data: offer })),
    confirm: vi.fn<TrialApi['confirm']>(async () => ({
      ok: true,
      data: { status: 'requires_action', attemptId: 'original' as TrialAttemptId, url: 'https://checkout.stripe.com/original' },
    })),
    resume: vi.fn<TrialApi['resume']>(async () => ({
      ok: true,
      data: { status: 'requires_action', attemptId: 'original' as TrialAttemptId, url: 'https://checkout.stripe.com/original' },
    })),
    payment: vi.fn<TrialApi['payment']>(async () => ({ ok: false, code: 'not_found' })),
    open: vi.fn(async () => {}),
    refreshPlans: vi.fn(),
  }
  const saved = new Map<string, string>()
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => {
      saved.set(key, value)
    },
    removeItem: (key: string) => {
      saved.delete(key)
    },
  }
  const model = new TrialModel(api, account, storage)
  return { model, api, account, status, offer, saved, storage }
}
describe('confirmed trial usage refresh', () => {
  it.each(['visible', 'hidden', 'offline', 'disposed', 'new account', 'new grant', 'new receipt'] as const)(
    'owns its delayed status read when %s',
    async (scenario) => {
      const f = fixture()
      f.status.trials = []
      const balance = {
        groupId: plan, subscriptionId: 'grant-a' as TrialId,
        tokenLimit: 10_000_000, tokensRemaining: 1, exhausted: false, accountingBlocked: false,
      }
      vi.stubGlobal('document', { visibilityState: scenario === 'hidden' ? 'hidden' : 'visible' })
      vi.stubGlobal('navigator', { onLine: scenario !== 'offline' })
      vi.useFakeTimers()
      try {
        f.model.refreshAfterAnswer()
        expect(f.api.status).not.toHaveBeenCalled()
        f.status.freeTokenBalance = balance
        await f.model.refresh()

        if (scenario === 'new grant') {
          f.status.freeTokenBalance = { ...balance, subscriptionId: 'grant-b' as TrialId }
        } else if (scenario === 'new receipt') {
          f.status.freeTokenBalance = { ...balance, tokensRemaining: 0, exhausted: true }
        }
        const pending = scenario === 'new account' ? Promise.withResolvers<Result<TrialStatus>>() : null
        if (pending) vi.mocked(f.api.status).mockReturnValueOnce(pending.promise)
        f.model.refreshAfterAnswer()
        if (pending) {
          f.account.set({ ...f.account.getSnapshot(), view: null })
          f.model.adopt()
          pending.resolve({ ok: true, data: f.status })
        }
        await vi.advanceTimersByTimeAsync(0)
        expect(f.api.status).toHaveBeenCalledTimes(2)
        if (scenario === 'disposed') f.model.dispose()

        await vi.advanceTimersByTimeAsync(1_500)
        expect(f.api.status).toHaveBeenCalledTimes(scenario === 'visible' ? 3 : 2)
        if (scenario === 'new receipt') {
          f.model.refreshAfterAnswer()
          expect(f.api.status).toHaveBeenCalledTimes(2)
        }
      } finally {
        f.model.dispose()
        vi.useRealTimers()
        vi.unstubAllGlobals()

      }
    },
  )
})

describe('trial attention lifetime', () => {
  it('remembers a completed conversation only for a return to the same account and trial grant', async () => {
    const f = fixture()
    f.status.trials = []
    f.status.freeTokenBalance = {
      groupId: plan, subscriptionId: 'grant-a' as TrialId,
      tokenLimit: 100, tokensRemaining: 80, exhausted: false, accountingBlocked: false,
    }
    const first = SessionId('first')
    const second = SessionId('second')
    await f.model.refresh()
    f.model.selectGroup(plan, 'pro')
    f.model.focusSession(first)
    f.model.recordTrialAnswer(first)
    expect(f.model.state.getSnapshot().revisitedSession).toBeUndefined()

    f.model.focusSession(second)
    expect(f.model.state.getSnapshot().revisitedSession).toBeUndefined()
    f.model.focusSession(first)
    expect(f.model.state.getSnapshot().revisitedSession).toBe(first)

    const restarted = new TrialModel(f.api, f.account, f.storage)
    restarted.focusSession(first)
    await restarted.refresh()
    expect(restarted.state.getSnapshot().revisitedSession).toBe(first)
    restarted.startTrialTurn()
    expect(restarted.state.getSnapshot().revisitedSession).toBeUndefined()
    restarted.focusSession(second)
    restarted.focusSession(first)
    expect(restarted.state.getSnapshot().revisitedSession).toBeUndefined()

    f.status.freeTokenBalance = { ...f.status.freeTokenBalance, subscriptionId: 'grant-b' as TrialId }
    await f.model.refresh()
    expect(f.model.state.getSnapshot().revisitedSession).toBeUndefined()
    f.model.recordTrialAnswer(first)
    f.account.set({ ...f.account.getSnapshot(), profile: { id: 'account-b' } as ProductSnapshot['profile'] })
    await f.model.refresh()
    expect(f.model.state.getSnapshot().revisitedSession).toBeUndefined()
  })

  it('keeps trial progress optional when the grant or session storage is unavailable', async () => {
    const f = fixture()
    const session = SessionId('local-trial-progress')
    const grant = 'local-trial-grant' as TrialId
    const key = `verboo:trial-progress:account-a:${grant}`
    f.status.trials = []
    await f.model.refresh()
    f.model.startTrialTurn()
    f.model.recordTrialAnswer(session)
    f.status.freeTokenBalance = {
      groupId: plan, tokenLimit: 100, tokensRemaining: 80, exhausted: false, accountingBlocked: false,
    }
    await f.model.refresh()
    f.model.selectGroup(plan, 'pro')
    f.model.recordTrialAnswer(session)
    expect(f.saved.size).toBe(0)
    f.status.freeTokenBalance = { ...f.status.freeTokenBalance, subscriptionId: grant }
    await f.model.refresh()
    f.model.startTrialTurn()
    f.model.selectGroup('another-plan' as PlanId)
    f.model.recordTrialAnswer(session)
    expect(f.saved.size).toBe(0)
    f.model.selectGroup(plan, 'pro')
    f.model.focusSession(session)
    f.model.focusSession(session)
    f.model.startTrialTurn()
    f.model.recordTrialAnswer(session)
    expect(f.saved.get(key)).toBe(session)

    const reject = () => { throw new Error('Fixture storage is unavailable') }
    const reads = vi.spyOn(f.storage, 'getItem').mockImplementation(reject)
    const writes = vi.spyOn(f.storage, 'setItem').mockImplementation(reject)
    const deletes = vi.spyOn(f.storage, 'removeItem').mockImplementation(reject)
    try {
      f.model.focusSession(SessionId('different-session'))
      expect(f.model.state.getSnapshot().revisitedSession).toBeUndefined()
      f.model.focusSession(session)
      f.model.recordTrialAnswer(session)
      expect(writes).toHaveBeenCalledWith(key, session)
      reads.mockRestore()
      f.model.startTrialTurn()
      expect(deletes).toHaveBeenCalledWith(key)
    } finally {
      reads.mockRestore()
      writes.mockRestore()
      deletes.mockRestore()
    }
    f.status.freeTokenBalance = { ...f.status.freeTokenBalance, exhausted: true, tokensRemaining: 0 }
    await f.model.refresh()
    f.saved.delete(key)
    f.model.recordTrialAnswer(session)
    expect(f.saved.has(key)).toBe(false)
    delete f.status.freeTokenBalance
    await f.model.refresh()
    expect(f.model.state.getSnapshot().revisitedSession).toBeUndefined()
  })

  it('opens on real exhaustion, stays dismissed through polling and returns on app launch', async () => {
    const f = fixture()
    await f.model.refresh()
    expect(f.model.state.getSnapshot().open).toBe(true)
    expect(f.model.markModalShown()).toBe('tokens_exhausted')
    f.model.close()
    await f.model.refresh()
    expect(f.model.state.getSnapshot().open).toBe(false)
    const account = f.account.getSnapshot()
    if (!account.view) throw new Error('Fixture account is required')
    f.account.set({ ...account, view: { ...account.view, credentialRevision: 'rotated' as AccountCredentialRevision } })
    await f.model.refresh()
    expect(f.model.state.getSnapshot().open).toBe(false)
    const reopened = new TrialModel(f.api, f.account, f.storage)
    await reopened.refresh()
    expect(reopened.state.getSnapshot().open).toBe(true)
  })
  it('correlates one CTA click to the recorded opening and resets after reopening', async () => {
    const f = fixture()
    await f.model.refresh()
    expect(f.model.markModalCtaClicked()).toBeUndefined()
    const first = f.model.markModalCtaShown()
    expect(first).toMatch(/^[a-f0-9-]{36}$/)
    expect(f.model.markModalCtaShown()).toBeUndefined()
    expect(f.model.markModalCtaClicked()).toBe(first)
    expect(f.model.markModalCtaClicked()).toBeUndefined()
    f.model.close()
    f.model.show()
    const second = f.model.markModalCtaShown()
    expect(second).toMatch(/^[a-f0-9-]{36}$/)
    expect(second).not.toBe(first)
    expect(f.model.markModalCtaClicked()).toBe(second)
  })

  it('shows an early upgrade opportunity without an automatic modal', async () => {
    const f = fixture()
    f.status.trials[0]!.state = 'ending'
    await f.model.refresh()
    expect(f.model.state.getSnapshot()).toMatchObject({ open: false, notices: [{ state: 'ending' }] })
  })
  it('opens as soon as the focused route is refused and stays dismissed during later status reads', async () => {
    const f = fixture()
    f.status.trials = []
    await f.model.refresh()
    f.model.selectGroup(plan, 'pro')
    f.status.inferenceBlocks = [{ slug: 'other', reason: 'balance' }]
    await f.model.refresh()
    expect(f.model.state.getSnapshot().open).toBe(false)

    f.status.inferenceBlocks = [...f.status.inferenceBlocks, { slug: 'pro', reason: 'balance' }]
    await f.model.refresh()
    expect(f.model.state.getSnapshot()).toMatchObject({ open: true, balancePaused: true, openToPlans: false })
    expect(f.model.markModalShown()).toBe('balance_refused')
    expect(f.model.markModalShown()).toBeUndefined()
    f.model.close()
    await f.model.refresh()
    expect(f.model.state.getSnapshot()).toMatchObject({ open: false, balancePaused: true })
    f.model.show(true)
    expect(f.model.state.getSnapshot()).toMatchObject({ open: true, openToPlans: true })
    expect(f.model.markModalShown()).toBe('manual')

    f.status.paidGroupIds = [plan]
    await f.model.refresh()
    expect(f.model.state.getSnapshot()).toMatchObject({ open: false, balancePaused: false })
  })

  it('refreshes a refusal after the active read and reopens when a cleared balance hold returns', async () => {
    const f = fixture()
    f.status.trials = []
    f.status.inferenceBlocks = [{ slug: 'pro', reason: 'balance' }]
    const firstRead = Promise.withResolvers<Result<TrialStatus>>()
    vi.mocked(f.api.status).mockReturnValueOnce(firstRead.promise)
    const pending = f.model.refresh()
    f.model.selectGroup(null, 'pro')
    f.model.refreshAfterRefusal()
    firstRead.resolve({ ok: true, data: f.status })
    await pending
    await vi.waitFor(() => { expect(f.api.status).toHaveBeenCalledTimes(2) })
    expect(f.model.markModalShown()).toBe('balance_refused')
    expect(f.model.state.getSnapshot().notices).toEqual([])
    f.model.close()

    f.status.inferenceBlocks = []
    f.model.refreshAfterRefusal()
    await vi.waitFor(() => { expect(f.model.state.getSnapshot().balancePaused).toBe(false) })
    f.status.inferenceBlocks = [{ slug: 'pro', reason: 'balance' }]
    await f.model.refresh()
    expect(f.model.markModalShown()).toBe('balance_refused')
  })

  it('keeps the open trial-end reason when the same account refreshes its credentials', async () => {
    const f = fixture()
    f.status.trials[0]!.source = 'trial'
    await f.model.refresh()
    const state = f.account.getSnapshot()
    if (state.view === null) throw new Error('Fixture account is required')
    f.account.set({ ...state, view: { ...state.view, credentialRevision: 'refreshed' as AccountCredentialRevision } })
    f.model.adopt()
    expect(f.model.state.getSnapshot().open).toBe(true)
    expect(f.model.markModalShown()).toBe('trial_ended')
  })

  it('retains the last trial reading on failure but prevents charging from stale data', async () => {
    const f = fixture()
    await f.model.refresh()
    await f.model.quote(plan)
    vi.mocked(f.api.status).mockResolvedValueOnce({ ok: false, code: 'unavailable' })
    await f.model.refresh()
    await f.model.confirm('card')
    expect(f.model.state.getSnapshot().notices).toHaveLength(1)
    expect(f.api.confirm).not.toHaveBeenCalled()
  })
  it('fences late replies when the owning account changes', async () => {
    const f = fixture()
    let settle!: (status: Result<TrialStatus>) => void
    vi.mocked(f.api.status).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve
        }),
    )
    const read = f.model.refresh()
    f.account.set({ ...f.account.getSnapshot(), profile: null })
    f.model.adopt()
    settle({ ok: true, data: f.status })
    await read
    expect(f.model.state.getSnapshot().notices).toEqual([])
    expect(f.model.state.getSnapshot().open).toBe(false)
  })
  it('saves the original payment identity before a write and suppresses repeated clicks', async () => {
    const f = fixture()
    await f.model.refresh()
    await f.model.quote(plan)
    vi.mocked(f.api.confirm).mockImplementationOnce(async () => {
      expect(f.saved.size).toBe(1)
      return { ok: true, data: { status: 'pending', attemptId: 'original' as TrialAttemptId, url: null } }
    })
    await Promise.all([f.model.confirm('card'), f.model.confirm('card')])
    expect(f.api.confirm).toHaveBeenCalledTimes(1)
    expect(f.model.state.getSnapshot().payment?.status).toBe('pending')
  })
  it('does not treat browser navigation or collector failures as a successful payment', async () => {
    const f = fixture()
    await f.model.refresh()
    await f.model.quote(plan)
    await f.model.confirm('card')
    expect(f.api.open).toHaveBeenCalled()
    expect(f.api.refreshPlans).not.toHaveBeenCalled()
    expect(f.model.state.getSnapshot().payment?.status).toBe('requires_action')
  })
})

it('requires another explicit confirmation after saving a card', async () => {
  const f = fixture()
  await f.model.refresh()
  await f.model.quote(plan)
  vi.mocked(f.api.confirm).mockResolvedValueOnce({
    ok: true,
    data: { status: 'setup_required', attemptId: null, url: 'https://checkout.stripe.com/setup' },
  })
  await f.model.confirm('card')
  expect(f.api.confirm).toHaveBeenCalledTimes(1)
  vi.mocked(f.api.offer).mockResolvedValueOnce({
    ok: true,
    data: { ...f.offer, card: { brand: 'visa', last4: '4242' } },
  })
  await f.model.refresh()
  expect(f.model.state.getSnapshot().offer?.card?.last4).toBe('4242')
  expect(f.model.state.getSnapshot().payment).toBeNull()
  expect(f.api.confirm).toHaveBeenCalledTimes(1)
})

it('reconciles a response lost after the server started checkout without another write', async () => {
  const f = fixture()
  await f.model.refresh()
  await f.model.quote(plan)
  vi.mocked(f.api.confirm).mockResolvedValueOnce({ ok: false, code: 'request_failed' })
  await f.model.confirm('card')
  const originalRequest = vi.mocked(f.api.confirm).mock.calls[0]![2]
  const reopened = new TrialModel(f.api, f.account, f.storage)
  vi.mocked(f.api.payment).mockResolvedValueOnce({ ok: true, data: { status: 'requires_action' } })
  await reopened.refresh()
  expect(f.api.payment).toHaveBeenCalledWith(originalRequest)
  expect(reopened.state.getSnapshot().payment?.status).toBe('pending')
  expect(f.api.confirm).toHaveBeenCalledTimes(1)
})

it('closes trial offers for an account with a different active plan and ignores a late quote', async () => {
  const f = fixture()
  f.model.selectGroup(plan, 'pro')
  await f.model.refresh()
  const quote = Promise.withResolvers<Result<TrialOffer>>()
  vi.mocked(f.api.offer).mockReturnValueOnce(quote.promise)
  const quoting = f.model.quote(plan)
  expect(f.model.state.getSnapshot()).toMatchObject({ open: true, quoting: true })

  const paid = '00000000-0000-4000-8000-000000000009' as PlanId
  f.status.paidGroupIds = [paid]
  f.status.inferenceBlocks = [{ slug: 'pro', reason: 'balance' }]
  await f.model.refresh()
  quote.resolve({ ok: true, data: f.offer })
  await quoting
  f.model.selectGroup(paid, 'max')
  f.model.selectGroup(plan, 'pro')
  f.model.show(true)
  expect(f.model.state.getSnapshot()).toMatchObject({
    open: false, notices: [], allNotices: [], inferenceBlocks: [], balancePaused: false, offer: null, quoting: false,
  })

  f.status.paidGroupIds = []
  await f.model.refresh()
  expect(f.model.state.getSnapshot()).toMatchObject({ open: true, balancePaused: true, notices: f.status.trials })
})

it('clears an in-flight quote when the composer resolves to the trial group', async () => {
  const f = fixture()
  await f.model.refresh()
  let settle!: (offer: Result<TrialOffer>) => void
  vi.mocked(f.api.offer).mockImplementationOnce(() => new Promise((resolve) => { settle = resolve }))
  const oldQuote = f.model.quote(plan)
  expect(f.model.state.getSnapshot().quoting).toBe(true)

  f.model.selectGroup(plan)
  expect(f.model.state.getSnapshot()).toMatchObject({ open: true, offer: null, quoting: false })

  settle({ ok: true, data: f.offer })
  await oldQuote
  expect(f.model.state.getSnapshot().offer).toBeNull()
  await f.model.quote(plan)
  expect(f.model.state.getSnapshot()).toMatchObject({ offer: f.offer, quoting: false })
})

it('persists the server quote attempt before charging a saved card and recovers it after timeout',async()=>{
  const f=fixture();const serverAttempt='00000000-0000-4000-8000-000000000007' as TrialAttemptId
  f.offer.attemptId=serverAttempt;f.offer.card={ brand:'visa',last4:'4242' }
  await f.model.refresh();await f.model.quote(plan)
  vi.mocked(f.api.confirm).mockResolvedValueOnce({ ok:false,code:'request_failed' })
  await f.model.confirm('card')
  const restored=new TrialModel(f.api,f.account,f.storage)
  vi.mocked(f.api.payment).mockResolvedValueOnce({ ok:true,data:{ status:'requires_action' } })
  await restored.refresh()
  expect(f.api.payment).toHaveBeenCalledWith(serverAttempt)
  expect(f.api.confirm).toHaveBeenCalledTimes(1)
})

it('requires a new quote and another explicit confirmation when the server rejects before charging', async () => {
  const f = fixture()
  await f.model.refresh()
  await f.model.quote(plan)
  vi.mocked(f.api.confirm).mockResolvedValueOnce({ ok: false, code: 'quote_changed' })
  await f.model.confirm('card')
  expect(f.model.state.getSnapshot()).toMatchObject({ offer: null, payment: null, error: 'quote' })
  expect(f.saved.size).toBe(0)
  expect(f.api.confirm).toHaveBeenCalledTimes(1)
  await f.model.quote(plan)
  expect(f.api.confirm).toHaveBeenCalledTimes(1)
  await f.model.confirm('card')
  expect(f.api.confirm).toHaveBeenCalledTimes(2)
})

it('does not repeat an unconfirmed financial write even when its original response was lost', async () => {
  const f = fixture()
  await f.model.refresh()
  await f.model.quote(plan)
  vi.mocked(f.api.confirm).mockRejectedValueOnce(new Error('response lost'))
  await f.model.confirm('card')
  await f.model.confirm('card')
  expect(f.api.confirm).toHaveBeenCalledTimes(1)
  expect(f.saved.size).toBe(1)
})

it('closes and retires the paid offer after confirmed payment even while the old group notice remains', async () => {
  const f = fixture()
  await f.model.refresh()
  await f.model.quote(plan)
  vi.mocked(f.api.confirm).mockResolvedValueOnce({ ok: true, data: { status: 'completed', attemptId: 'paid' as TrialAttemptId, url: null } })
  await f.model.confirm('card')
  expect(f.model.state.getSnapshot()).toMatchObject({ open: false, offer: null, payment: { status: 'completed' } })
  await f.model.confirm('card')
  expect(f.api.confirm).toHaveBeenCalledTimes(1)
})

const savedKey = 'verboo-trial-purchase:account-a'
const requestId = '00000000-0000-4000-8000-000000000011' as TrialAttemptId
const attemptId = '00000000-0000-4000-8000-000000000012' as TrialAttemptId
const recovery = { requestId, planId: plan, attemptId }
const otherPlan = '00000000-0000-4000-8000-000000000013' as PlanId
const providerUrl = 'https://checkout.stripe.com/restored'

it.each([
  'not-json',
  JSON.stringify(true),
  JSON.stringify({}),
  JSON.stringify({ ...recovery, requestId: 123 }),
  JSON.stringify({ ...recovery, requestId: 'wrong-id' }),
  JSON.stringify({ requestId, attemptId }),
  JSON.stringify({ ...recovery, planId: 123 }),
  JSON.stringify({ requestId, planId: plan }),
  JSON.stringify({ ...recovery, attemptId: 123 }),
])('ignores an unreadable previous receipt without marking it paid', async (stored) => {
  const f = fixture()
  f.saved.set(savedKey, stored)
  await f.model.refresh()
  expect(f.model.state.getSnapshot()).toMatchObject({ payment: null, error: null })
  expect(f.api.payment).not.toHaveBeenCalled()
  expect(f.api.confirm).not.toHaveBeenCalled()
})

it.each(['absent', 'blocked'] as const)('prevents charges while durable recovery storage is %s', async (scenario) => {
  const f = fixture()
  const storage = scenario === 'absent' ? undefined : {
    ...f.storage,
    setItem() { throw new Error('Fixture storage unavailable') },
  }
  const model = new TrialModel(f.api, f.account, storage)
  await model.refresh()
  await model.quote(plan)
  await model.confirm('card')
  expect(model.state.getSnapshot()).toMatchObject({ paying: false, error: 'unconfirmed' })
  expect(f.api.confirm).not.toHaveBeenCalled()
  expect(f.api.open).not.toHaveBeenCalled()
})

it('joins concurrent status reads and pauses without inventing a valid offer', async () => {
  const f = fixture()
  f.account.set({ ...f.account.getSnapshot(), view: null })
  f.model.pause()
  await f.model.refresh()
  expect(f.api.status).not.toHaveBeenCalled()
  expect(f.model.state.getSnapshot().stale).toBe(false)
  const known = fixture()
  const pending = Promise.withResolvers<Result<TrialStatus>>()
  vi.mocked(known.api.status).mockReturnValueOnce(pending.promise)
  const first = known.model.refresh()
  expect(known.model.refresh()).toBe(first)
  known.model.pause()
  expect(vi.mocked(known.api.status).mock.calls[0]?.[0].aborted).toBe(true)
  pending.reject(new Error('Retired status reader'))
  await first
  expect(known.model.state.getSnapshot()).toMatchObject({ stale: true, notices: [], loading: false })
  await known.model.refresh()
  expect(known.model.state.getSnapshot().stale).toBe(false)
  vi.mocked(known.api.status).mockRejectedValueOnce(new Error('Current status reader failed'))
  await known.model.refresh()
  expect(known.model.state.getSnapshot()).toMatchObject({ stale: true, notices: known.status.trials })
  known.model.show()
  expect(known.model.state.getSnapshot().open).toBe(true)
})

it.each(['resolves', 'rejects'] as const)('retires a quote that %s after the selected group changes', async (outcome) => {
  const f = fixture()
  f.model.selectGroup(otherPlan)
  f.status.trials.push({ ...f.status.trials[0]!, id: 'other-trial' as TrialId, groupId: otherPlan, state: 'ending' })
  await f.model.refresh()
  f.model.selectGroup(plan)
  const pending = Promise.withResolvers<Result<TrialOffer>>()
  vi.mocked(f.api.offer).mockReturnValueOnce(pending.promise)
  const quote = f.model.quote(plan)
  expect(f.model.state.getSnapshot().quoting).toBe(true)
  f.model.selectGroup(otherPlan)
  expect(f.model.state.getSnapshot().quoting).toBe(false)
  if (outcome === 'resolves') pending.resolve({ ok: true, data: f.offer })
  else pending.reject(new Error('Retired quote'))
  await quote
  expect(f.model.state.getSnapshot()).toMatchObject({ offer: null, error: null, notices: [{ groupId: otherPlan }] })
})

it('makes no write for an expired quote and reports current refusals or transport failures', async () => {
  const f = fixture()
  await f.model.quote(plan)
  await f.model.confirm('card')
  expect(f.api.offer).not.toHaveBeenCalled()
  await f.model.refresh()
  vi.mocked(f.api.offer)
    .mockResolvedValueOnce({ ok: false, code: 'unavailable' })
    .mockRejectedValueOnce(new Error('Fixture quote transport failed'))
    .mockResolvedValueOnce({ ok: true, data: { ...f.offer, expiresAt: '2024-01-01T00:00:00Z' } })
  for (let index = 0; index < 2; index++) {
    await f.model.quote(plan)
    expect(f.model.state.getSnapshot()).toMatchObject({ offer: null, error: 'quote' })
  }
  await f.model.quote(plan)
  await f.model.confirm('card')
  expect(f.model.state.getSnapshot()).toMatchObject({ offer: null, error: 'quote' })
  await f.model.quote(plan)
  expect(f.model.state.getSnapshot().offer).toEqual(f.offer)
  expect(f.api.confirm).not.toHaveBeenCalled()
})

it('restores card setup and refuses a charge against a different plan’s receipt', async () => {
  const f = fixture()
  f.saved.set(savedKey, JSON.stringify({ ...recovery, setup: true, attemptId: null }))
  vi.mocked(f.api.offer).mockResolvedValueOnce({ ok: false, code: 'unavailable' })
    .mockResolvedValueOnce({ ok: true, data: { ...f.offer, planId: otherPlan } })
  await f.model.refresh()
  expect(f.model.state.getSnapshot().payment?.status).toBe('setup_required')
  await f.model.quote(otherPlan)
  expect(f.model.state.getSnapshot().offer?.planId).toBe(otherPlan)
  await f.model.confirm('card')
  expect(f.model.state.getSnapshot().error).toBe('unconfirmed')
  expect(f.api.confirm).not.toHaveBeenCalled()
  expect(f.saved.get(savedKey)).toContain(requestId)
})

it('blocks a same-plan confirmation until card setup finishes', async () => {
  const f = fixture()
  f.saved.set(savedKey, JSON.stringify({ ...recovery, setup: true, attemptId: null }))
  await f.model.refresh()
  await f.model.quote(plan)
  await f.model.confirm('card')
  expect(f.model.state.getSnapshot().payment?.status).toBe('setup_required')
  expect(f.api.confirm).not.toHaveBeenCalled()
  expect(f.saved.get(savedKey)).toContain(requestId)
})

it.each(['failed', 'succeeded'] as const)('reconciles a previously saved attempt reported as %s', async (status) => {
  const f = fixture()
  f.saved.set(savedKey, JSON.stringify(recovery))
  vi.mocked(f.api.payment).mockResolvedValueOnce({ ok: true, data: { status: 'pending' } })
    .mockResolvedValueOnce({ ok: true, data: { status } })
  await f.model.refresh()
  expect(f.api.payment).toHaveBeenCalledExactlyOnceWith(attemptId)
  expect(f.model.state.getSnapshot().payment).toEqual({ status: 'pending', attemptId, url: null })
  await f.model.quote(plan)
  await f.model.refresh()
  expect(f.saved.has(savedKey)).toBe(false)
  expect(f.model.state.getSnapshot().payment?.status).toBe(status === 'succeeded' ? 'completed' : undefined)
  expect(f.model.state.getSnapshot().error).toBe(status === 'succeeded' ? null : 'payment')
  expect(f.api.refreshPlans).toHaveBeenCalledTimes(status === 'succeeded' ? 1 : 0)
  expect(f.api.offer).not.toHaveBeenCalled()
  expect(f.api.confirm).not.toHaveBeenCalled()
})

it('recovers the original attempt on reopen and keeps its identity across a navigation failure', async () => {
  const f = fixture()
  await f.model.reopen()
  expect(f.api.open).not.toHaveBeenCalled()
  f.saved.set(savedKey, JSON.stringify(recovery))
  await f.model.refresh()
  vi.mocked(f.api.resume)
    .mockResolvedValueOnce({ ok: false, code: 'not_found' })
    .mockResolvedValueOnce({ ok: true, data: { status: 'requires_action', attemptId, url: providerUrl } })
  await f.model.reopen()
  expect(f.model.state.getSnapshot().error).toBe('unconfirmed')
  vi.mocked(f.api.open).mockRejectedValueOnce(new Error('Fixture navigation unavailable'))
  await f.model.reopen()
  expect(f.model.state.getSnapshot().error).toBe('navigation')
  expect(f.api.resume).toHaveBeenLastCalledWith(attemptId, f.status.trials[0]?.id)
  expect(f.api.open).toHaveBeenCalledExactlyOnceWith(providerUrl)
  await f.model.reopen()
  expect(f.api.open).toHaveBeenCalledTimes(2)
  expect(f.api.resume).toHaveBeenCalledTimes(2)
  expect(f.api.confirm).not.toHaveBeenCalled()
  expect(f.saved.get(savedKey)).toContain(attemptId)
})

it('retires a completed attempt returned by resume without another payment', async () => {
  const f = fixture()
  f.saved.set(savedKey, JSON.stringify(recovery))
  await f.model.refresh()
  vi.mocked(f.api.resume).mockResolvedValueOnce({
    ok: true, data: { status: 'completed', attemptId, url: null },
  })
  await f.model.reopen()
  expect(f.model.state.getSnapshot()).toMatchObject({ payment: { status: 'completed' }, open: false, offer: null })
  expect(f.api.confirm).not.toHaveBeenCalled()
  expect(f.api.open).not.toHaveBeenCalled()
  expect(f.api.refreshPlans).toHaveBeenCalledOnce()
  expect(f.saved.has(savedKey)).toBe(false)
})

it('remembers an existing payment discovered by the quote endpoint', async () => {
  const f = fixture()
  await f.model.refresh()
  const payment: TrialPayment = { status: 'pending', attemptId, url: null }
  vi.mocked(f.api.offer).mockResolvedValueOnce({ ok: true, data: { ...f.offer, pending: payment } })
  await f.model.quote(plan)
  expect(f.model.state.getSnapshot().payment).toEqual(payment)
  expect(f.saved.get(savedKey)).toContain(attemptId)
  await f.model.confirm('card')
  expect(f.api.confirm).not.toHaveBeenCalled()
})

it('requires explicit confirmation again when the server asks to reconfirm', async () => {
  const f = fixture()
  await f.model.refresh()
  await f.model.quote(plan)
  vi.mocked(f.api.confirm).mockResolvedValueOnce({
    ok: true, data: { status: 'reconfirm', attemptId: null, url: null },
  })
  await f.model.confirm('card')
  expect(f.api.offer).toHaveBeenCalledTimes(2)
  expect(f.api.confirm).toHaveBeenCalledOnce()
  expect(f.api.open).not.toHaveBeenCalled()
  expect(f.api.refreshPlans).toHaveBeenCalledOnce()
  expect(f.saved.has(savedKey)).toBe(false)
})

function retireAccount(f: ReturnType<typeof fixture>): void {
  f.account.set({ ...f.account.getSnapshot(), view: null, profile: null })
  f.model.adopt()
}

it.each(['payment', 'card'] as const)('discards a retired account’s late %s recovery reading', async (kind) => {
  const f = fixture()
  f.saved.set(savedKey, JSON.stringify(kind === 'card' ? { ...recovery, attemptId: null, setup: true } : recovery))
  const payment = Promise.withResolvers<Result<{ status: string }>>()
  const card = Promise.withResolvers<Result<TrialOffer>>()
  vi.mocked(f.api.payment).mockReturnValueOnce(payment.promise)
  vi.mocked(f.api.offer).mockReturnValueOnce(card.promise)
  const read = f.model.refresh()
  await Promise.resolve()
  if (kind === 'card') expect(f.api.offer).toHaveBeenCalledOnce()
  else expect(f.api.payment).toHaveBeenCalledOnce()
  retireAccount(f)
  payment.resolve({ ok: true, data: { status: 'succeeded' } })
  card.resolve({ ok: true, data: { ...f.offer, card: { brand: 'visa', last4: '4242' } } })
  await read
  expect(f.model.state.getSnapshot()).toMatchObject({ payment: null, offer: null, open: false, loading: false })
  expect(f.api.refreshPlans).not.toHaveBeenCalled()
  expect(f.saved.get(savedKey)).toContain(requestId)
})

it('expires an unsent quote while preserving the receipt once a write is pending', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    const f = fixture()
    await f.model.refresh()
    f.model.selectGroup(null)
    await f.model.quote(plan)
    const whilePaying = Promise.withResolvers<Result<TrialPayment>>()
    vi.mocked(f.api.confirm).mockReturnValueOnce(whilePaying.promise)
    const write = f.model.confirm('card')
    vi.setSystemTime(new Date(Date.now() + 360_000))
    await f.model.refresh()
    expect(f.model.state.getSnapshot().offer).toEqual(f.offer)
    whilePaying.resolve({ ok: true, data: { status: 'pending', attemptId, url: null } })
    await write
    await f.model.refresh()
    expect(f.model.state.getSnapshot()).toMatchObject({ offer: f.offer, payment: { status: 'pending', attemptId } })
    const idle = fixture()
    await idle.model.refresh()
    vi.mocked(idle.api.offer).mockResolvedValueOnce({ ok: true, data: { ...idle.offer, expiresAt: f.offer.expiresAt } })
    await idle.model.quote(plan)
    await idle.model.refresh()
    expect(idle.model.state.getSnapshot()).toMatchObject({ offer: null, error: 'quote' })
    expect(idle.api.confirm).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

it.each(['success', 'failure'] as const)('ignores a confirmation whose %s arrives after sign-out', async (outcome) => {
  const f = fixture()
  await f.model.refresh()
  await f.model.quote(plan)
  const pending = Promise.withResolvers<Result<TrialPayment>>()
  vi.mocked(f.api.confirm).mockReturnValueOnce(pending.promise)
  const write = f.model.confirm('card')
  retireAccount(f)
  if (outcome === 'success') pending.resolve({ ok: true, data: { status: 'requires_action', attemptId, url: providerUrl } })
  else pending.reject(new Error('Retired confirmation'))
  await write
  expect(f.model.state.getSnapshot()).toMatchObject({ payment: null, open: false, error: null, paying: false })
  expect(f.api.open).not.toHaveBeenCalled()
  expect(f.saved.has(savedKey)).toBe(true)
})

it.each(['active', 'retired'] as const)('scopes a confirmation navigation failure to the %s window', async (owner) => {
  const f = fixture()
  await f.model.refresh()
  vi.mocked(f.api.offer).mockResolvedValueOnce({ ok: true, data: { ...f.offer, card: { brand: 'visa', last4: '4242' } } })
  await f.model.quote(plan)
  const browser = Promise.withResolvers<undefined>()
  vi.mocked(f.api.open).mockReturnValueOnce(browser.promise)
  const write = f.model.confirm('card')
  await Promise.resolve()
  expect(f.api.open).toHaveBeenCalledOnce()
  if (owner === 'retired') retireAccount(f)
  browser.reject(new Error('Fixture navigation failed'))
  await write
  expect(f.model.state.getSnapshot().error).toBe(owner === 'active' ? 'navigation' : null)
  expect(f.api.refreshPlans).not.toHaveBeenCalled()
})

it.each(['success', 'failure'] as const)('keeps a disposed window from applying a resume %s', async (outcome) => {
  const f = fixture()
  f.saved.set(savedKey, JSON.stringify(recovery))
  await f.model.refresh()
  const pending = Promise.withResolvers<Result<TrialPayment>>()
  vi.mocked(f.api.resume).mockReturnValueOnce(pending.promise)
  const reopen = f.model.reopen()
  f.model.dispose()
  if (outcome === 'success') pending.resolve({ ok: true, data: { status: 'requires_action', attemptId, url: providerUrl } })
  else pending.reject(new Error('Window disposed'))
  await reopen
  expect(f.model.state.getSnapshot().error).toBeNull()
  expect(f.api.open).not.toHaveBeenCalled()
  expect(f.saved.get(savedKey)).toContain(attemptId)
})


it('hides a previous trial as soon as the account loads a manual Max plan, even if trial status fails or lags', async () => {
  const f = fixture()
  f.status.inferenceBlocks = [{ slug: 'pro', reason: 'balance' }]
  f.model.selectGroup(plan, 'pro')
  await f.model.refresh()
  expect(f.model.state.getSnapshot().open).toBe(true)

  const activePlan: Subscription = {
    id: 'manual-max', planId: 'manual-max' as PlanId, name: 'Max', status: 'active',
    renewsAt: null, cancelAtEnd: false, canUpgrade: false, billing: null,
  }
  f.account.set({ ...f.account.getSnapshot(), plans: { subscriptions: [activePlan], catalog: [] } })
  f.model.adopt()
  expect(f.model.state.getSnapshot()).toMatchObject({
    paidGroupIds: [activePlan.planId], notices: [], allNotices: [], inferenceBlocks: [],
    balancePaused: false, open: false,
  })

  vi.mocked(f.api.status).mockResolvedValueOnce({ ok: false, code: 'request_failed' })
  await f.model.refresh()
  await f.model.refresh()
  f.model.selectGroup(plan, 'pro')
  f.model.show(true)
  expect(f.model.state.getSnapshot()).toMatchObject({
    paidGroupIds: [activePlan.planId], notices: [], inferenceBlocks: [], open: false,
  })

  f.account.set({ ...f.account.getSnapshot(), plans: { subscriptions: [
    { ...activePlan, renewsAt: '2000-01-01T00:00:00Z' },
    { ...activePlan, id: 'free', freeTokenTrial: true },
  ], catalog: [] } })
  f.model.adopt()
  expect(f.model.state.getSnapshot().paidGroupIds).toEqual([])
  expect(f.model.state.getSnapshot().inferenceBlocks).toEqual(f.status.inferenceBlocks)
})

it('clears the plan verified by billing when it expires before the first trial status', async () => {
  const f = fixture()
  const activePlan: Subscription = {
    id: 'manual-max', planId: plan, name: 'Max', status: 'active', renewsAt: null,
    cancelAtEnd: false, canUpgrade: false, billing: null,
  }
  f.account.set({ ...f.account.getSnapshot(), plans: { subscriptions: [activePlan], catalog: [] } })
  f.model.adopt()
  expect(f.model.state.getSnapshot().paidGroupIds).toEqual([plan])

  f.account.set({ ...f.account.getSnapshot(), plans: { subscriptions: [], catalog: [] } })
  f.model.adopt()
  expect(f.model.state.getSnapshot()).toMatchObject({ paidGroupIds: [], allNotices: [], open: false })
  await f.model.refresh()
  expect(f.model.state.getSnapshot().open).toBe(true)
})
