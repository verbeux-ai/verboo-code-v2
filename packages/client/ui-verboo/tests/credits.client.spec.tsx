// @vitest-environment jsdom
/** Pay-as-you-go credits: amounts as shown, one top-up at a time, and the three places that offer more. */
import { useSyncExternalStore, type ComponentProps } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { CreditTopup, CreditTopupId, CreditWallet, Result } from '@deepseek-ai/dsh-api-verboo-product/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { AccountCredentialRevision, AccountUserId } from '@deepseek-ai/dsh-deepseek-account/types'
import { CreditTopups, type CreditTopupApi } from '../src/client/credit-topup.ts'
import { CreditsCard, CreditsDock, CreditsMeter } from '../src/client/Credits.tsx'
import { creditsReading, shortUsd, topupText, usdText } from '../src/client/credits-resource.ts'
import { pt } from '../src/client/locales.ts'
import { initialProductSnapshot } from '../src/client/model.ts'

afterEach(cleanup)

const id = '00000000-0000-4000-8000-000000000001' as CreditTopupId
const url = 'https://checkout.stripe.com/c/pay/fixture'
const pending: Result<CreditTopup> = { ok: true, data: { id, status: 'pending', url } }
const amounts = { presetsUsd: [10, 25, 50, 100], suggestedUsd: 25 }
const spaces = (text: string | null | undefined) => text?.replace(/\s+/g, ' ')

describe('credit amounts', () => {
  it.each([
    [0, '$0'], [-3.2, '$0'], [0.004, '<1¢'], [0.29, '29¢'], [0.999, '99¢'], [1, '$1'], [12.99, '$12'], [999.99, '$999'], [1250, '$1k'],
  ])('fits %s inside the ball as %s', (usd, text) => { expect(shortUsd(usd)).toBe(text) })

  it('never rounds a balance up and shows whole top-ups without cents', () => {
    expect(spaces(usdText(12.509, 'pt-BR'))).toBe('US$ 12,50')
    expect(spaces(usdText(-0.001, 'en'))).toBe('-$0.01')
    expect(spaces(topupText(25, 'pt-BR', 'narrowSymbol'))).toBe('$ 25')
    expect(spaces(topupText(25, 'pt-BR', 'symbol'))).toBe('US$ 25')
    expect(topupText(12.5, 'en', 'symbol')).toBe('$12.50')
  })

  it.each<[Omit<CreditWallet, 'topup'>, ReturnType<typeof creditsReading>]>([
    [{ balanceUsd: '12.5', fullUsd: '50' }, { balance: 12.5, remaining: 25, used: 37.5 }],
    [{ balanceUsd: '60', fullUsd: '50' }, { balance: 60, remaining: 100, used: 0 }],
    [{ balanceUsd: '12.5' }, { balance: 12.5, remaining: undefined, used: 0 }],
    [{ balanceUsd: '3', fullUsd: '-2' }, { balance: 3, remaining: undefined, used: 0 }],
    [{ balanceUsd: '-0.5', fullUsd: '10' }, { balance: -0.5, remaining: 0, used: 10.5 }],
    [{ balanceUsd: '0' }, { balance: 0, remaining: 0, used: 0 }],
  ])('reads %j', (wallet, reading) => { expect(creditsReading({ ...wallet, topup: amounts })).toEqual(reading) })
})

function topups() {
  const account = createSnapshotStore({ profile: { id: 'owner' as AccountUserId, name: 'Fixture', contact: null } })
  const api = {
    start: vi.fn<CreditTopupApi['start']>().mockResolvedValue(pending),
    status: vi.fn<CreditTopupApi['status']>().mockResolvedValue(pending),
    terms: vi.fn<CreditTopupApi['terms']>().mockResolvedValue({ ok: true, data: 'https://code.verboo.ai/terms' }),
    open: vi.fn<CreditTopupApi['open']>().mockResolvedValue(undefined),
    paid: vi.fn<CreditTopupApi['paid']>(),
  }
  const model = new CreditTopups(api, account)
  return { account, api, model, phase: () => model.state.getSnapshot().phase }
}

describe('top-up progress', () => {
  it('opens the payment page and announces the credits once the payment is confirmed', async () => {
    const f = topups()
    await f.model.check()
    await f.model.reopen()
    expect(f.api.status).not.toHaveBeenCalled()
    const started = f.model.start(25)
    expect(f.phase()).toBe('starting')
    await started
    expect(f.phase()).toBe('waiting')
    expect(f.api.open).toHaveBeenCalledExactlyOnceWith(url)
    await f.model.reopen()
    expect(f.api.open).toHaveBeenCalledTimes(2)

    // A status answer has no page; the known one stays available.
    f.api.status.mockResolvedValueOnce({ ok: true, data: { id, status: 'pending' } })
    await f.model.check()
    await f.model.reopen()
    expect(f.api.open).toHaveBeenCalledTimes(3)
    f.api.status.mockResolvedValueOnce({ ok: false, code: 'unavailable' }).mockRejectedValueOnce(new Error('offline'))
    await f.model.check()
    await f.model.check()
    expect(f.phase()).toBe('waiting')
    f.api.status.mockResolvedValueOnce({ ok: true, data: { id, status: 'paid' } })
    await f.model.check()
    expect(f.phase()).toBe('paid')
    expect(f.api.paid).toHaveBeenCalledTimes(1)
    await f.model.check()
    expect(f.api.status).toHaveBeenCalledTimes(4)
  })

  it('reads a followed payment once at a time', async () => {
    const f = topups()
    await f.model.start(25)
    const read = Promise.withResolvers<Result<CreditTopup>>()
    f.api.status.mockReturnValueOnce(read.promise)
    const first = f.model.check()
    await f.model.check()
    expect(f.api.status).toHaveBeenCalledTimes(1)
    read.resolve({ ok: true, data: { id, status: 'expired' } })
    await first
    expect(f.phase()).toBe('unpaid')
  })

  it('names a refused start and offers the terms the account has to accept', async () => {
    const f = topups()
    f.api.start.mockResolvedValueOnce({ ok: false, code: 'terms_required' })
    await f.model.start(25)
    expect(f.phase()).toBe('terms')
    f.model.acknowledge()
    expect(f.phase()).toBe('terms')
    await f.model.openTerms()
    expect(f.api.open).toHaveBeenCalledExactlyOnceWith('https://code.verboo.ai/terms')
    f.api.terms.mockResolvedValueOnce({ ok: false, code: 'unavailable' })
    await f.model.openTerms()
    expect(f.api.open).toHaveBeenCalledTimes(1)

    f.api.start.mockResolvedValueOnce({ ok: false, code: 'unavailable' })
    await f.model.start(25)
    expect(f.phase()).toBe('failed')
    f.api.start.mockRejectedValueOnce(new Error('offline'))
    await f.model.start(25)
    expect(f.phase()).toBe('failed')
    f.model.acknowledge()
    expect(f.phase()).toBe('idle')
  })

  it('discards late answers after another account signs in', async () => {
    const f = topups()
    const refused = Promise.withResolvers<Result<CreditTopup>>()
    const accepted = Promise.withResolvers<Result<CreditTopup>>()
    const next = (name: string) => { f.account.set({ profile: { id: name as AccountUserId, name, contact: null } }); f.model.adopt() }
    f.api.start.mockReturnValueOnce(refused.promise).mockReturnValueOnce(accepted.promise)
    const first = f.model.start(25)
    f.model.adopt()
    expect(f.phase()).toBe('starting')
    next('second')
    expect(f.phase()).toBe('idle')
    const second = f.model.start(25)
    next('third')
    refused.reject(new Error('offline'))
    accepted.resolve(pending)
    await Promise.all([first, second])
    expect(f.phase()).toBe('idle')
    expect(f.api.open).not.toHaveBeenCalled()

    await f.model.start(25)
    const read = Promise.withResolvers<Result<CreditTopup>>()
    f.api.status.mockReturnValueOnce(read.promise)
    const check = f.model.check()
    next('fourth')
    read.resolve({ ok: true, data: { id, status: 'paid' } })
    await check
    expect(f.phase()).toBe('idle')
    expect(f.api.paid).not.toHaveBeenCalled()

    await f.model.start(25)
    const lost = Promise.withResolvers<Result<CreditTopup>>()
    f.api.status.mockReturnValueOnce(lost.promise)
    const failing = f.model.check()
    f.model.dismiss()
    lost.reject(new Error('offline'))
    await failing
    expect(f.phase()).toBe('idle')
  })
})

const wallet: CreditWallet = { balanceUsd: '12.500000000', fullUsd: '50.000000000', topup: amounts }

type ViewProps = ComponentProps<typeof CreditsMeter> & ComponentProps<typeof CreditsDock>

function show(View: typeof CreditsCard | typeof CreditsMeter | typeof CreditsDock, options: {
  wallet?: CreditWallet | undefined
  failed?: boolean
  model?: { provider: string; model: string }
} = { wallet }) {
  const f = topups()
  const account = initialProductSnapshot()
  account.view = { status: 'credential-stored', attempt: null, credentialRevision: 'fixture' as AccountCredentialRevision,
    links: { usageUrl: '', topUpUrl: '' } }
  account.profile = { id: 'owner' as AccountUserId, name: 'Fixture', contact: null }
  const copy: Readonly<Record<string, string>> = pt
  const resource = vi.fn(() => ({ status: options.failed ? 'failed' : 'live', failure: undefined, value: options.wallet }))
  const refreshCredits = vi.fn()
  const props: Partial<ViewProps> = {
    wide: true,
    t: (key, values) =>
      (copy[key] ?? key).replace(/\{(\w+)\}/g, (_match: string, name: string) => String(values?.[name])),
    useProduct: select => select(account),
    usePreferences: select => select({
      locale: 'pt-BR', theme: 'system', languages: [], conversationWidth: 'standard', canSetConversationWidth: true,
      fontSizes: { text: 14, code: 11, terminal: 13 },
    }),
    useResource: resource as ViewProps['useResource'],
    useStaminaModel: select => select({ current: options.model ?? null }),
    useCreditTopup: select => select(useSyncExternalStore(
      onChange => f.model.state.subscribe(onChange), () => f.model.state.getSnapshot(),
    )),
    refreshCredits,
    startCreditTopup: (amount) => { void f.model.start(amount) },
    reopenCreditTopup: () => { void f.model.reopen() },
    openCreditTerms: () => { void f.model.openTerms() },
    dismissCreditTopup: () => { f.model.dismiss() },
    acknowledgeCreditTopup: () => { f.model.acknowledge() },
  }
  const view = render(<View {...props as ViewProps} />)
  return { ...f, ...view, resource, refreshCredits }
}
const press = async (name: string | RegExp) => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
}
const add = (amount: string) => new RegExp(`^${pt.creditsAdd.replace('{amount}', () => `US\\$\\s${amount}`)}$`)

describe('credits beside the account', () => {
  it('shows the amount inside the ball, the share left around it and the details on click', () => {
    const f = show(CreditsMeter)
    const ball = f.container.querySelector<HTMLElement>('[data-usage-meter="credits"]')!
    expect(ball.querySelector('[data-usage-value]')?.textContent).toBe('$12')
    expect(ball.querySelector<SVGElement>('[data-usage-arc]')?.dataset.usageArc).toBe('25')
    expect(spaces(ball.getAttribute('aria-label'))).toBe('US$ 12,50 em créditos')
    expect(f.resource).toHaveBeenCalledWith('dsh-resource://verboo-credits/fixture/owner')
    fireEvent.click(ball)
    const panel = within(screen.getByRole('dialog'))
    expect(panel.getByText(pt.creditsBalance)).toBeTruthy()
    expect(spaces(panel.getByText(pt.creditsUsed).parentElement?.textContent)).toContain('US$ 37,50')
    fireEvent.click(panel.getByRole('button', { name: pt.refresh }))
    expect(f.refreshCredits).toHaveBeenCalledTimes(1)
  })

  it('states only the balance without a reference and marks an old reading', () => {
    const f = show(CreditsMeter, { wallet: { balanceUsd: '3', topup: amounts }, failed: true })
    const ball = f.container.querySelector<HTMLElement>('[data-usage-meter="credits"]')!
    expect(ball.getAttribute('aria-label')).toContain(pt.creditsStale)
    expect(ball.querySelector('[data-usage-arc]')).toBeNull()
    fireEvent.click(ball)
    const panel = screen.getByRole('dialog')
    expect(spaces(panel.textContent)).toContain('US$ 3,00')
    expect(panel.textContent).toContain(pt.creditsStale)
    expect(panel.textContent).not.toContain(pt.creditsUsed)
  })

  it('leaves out the amount used right after a top-up', () => {
    const f = show(CreditsMeter, { wallet: { ...wallet, balanceUsd: '50' } })
    fireEvent.click(f.container.querySelector('[data-usage-meter="credits"]')!)
    expect(screen.getByRole('dialog').textContent).not.toContain(pt.creditsUsed)
  })

  it.each([undefined, { ...wallet, balanceUsd: '0.000000000' }])('occupies no space for %j', (value) => {
    expect(show(CreditsMeter, { wallet: value }).container.childElementCount).toBe(0)
  })
})

describe('credits on the Plans page', () => {
  it('offers credits before the first top-up and follows the payment to its result', async () => {
    const f = show(CreditsCard, { wallet: { balanceUsd: '0.000000000', topup: amounts } })
    expect(spaces(f.container.querySelector('strong')?.textContent)).toBe('US$ 0,00')
    expect(screen.getByText(pt.creditsHint)).toBeTruthy()
    const group = within(screen.getByRole('group', { name: pt.creditsAmounts }))
    expect(group.getAllByRole('button').map(button => [spaces(button.textContent), button.getAttribute('aria-pressed')]))
      .toEqual([['$ 10', 'false'], ['$ 25', 'true'], ['$ 50', 'false'], ['$ 100', 'false']])
    fireEvent.click(group.getByRole('button', { name: /50/ }))
    await press(add('50'))
    expect(f.api.start).toHaveBeenCalledExactlyOnceWith(50)
    expect(screen.getByRole('status').textContent).toBe(pt.creditsWaiting)
    await press(pt.billingContinuePayment)
    expect(f.api.open.mock.calls).toEqual([[url], [url]])

    f.api.status.mockResolvedValueOnce({ ok: true, data: { id, status: 'paid' } })
    await act(() => f.model.check())
    expect(screen.getByRole('status').textContent).toBe(pt.creditsPaid)
    // Adding again from the result starts a new payment instead of clearing it.
    await press(add('50'))
    expect(f.phase()).toBe('waiting')
    await press(pt.creditsOther)
    expect(f.phase()).toBe('idle')
  })

  it('keeps the amounts disabled while the payment page is prepared', async () => {
    const f = show(CreditsCard)
    f.api.start.mockReturnValueOnce(new Promise(() => {}))
    await press(add('25'))
    expect(screen.getAllByRole('button').every(button => button.hasAttribute('disabled'))).toBe(true)
  })

  it.each([
    [{ ok: true, data: { id, status: 'failed' } }, pt.creditsUnpaid], [{ ok: false, code: 'unavailable' }, pt.creditsFailed],
  ] as [Result<CreditTopup>, string][])('shows the result %j once', async (result, text) => {
    const f = show(CreditsCard)
    f.api.start.mockResolvedValueOnce(result)
    await press(add('25'))
    expect(screen.getByRole('status').textContent).toBe(text)
    f.unmount()
    expect(f.phase()).toBe('idle')
  })

  it('opens the terms before the first top-up when the account has to accept them', async () => {
    const f = show(CreditsCard)
    f.api.start.mockResolvedValueOnce({ ok: false, code: 'terms_required' })
    await press(add('25'))
    expect(screen.getByRole('status').textContent).toBe(pt.creditsTerms)
    await press(pt.billingOpenTerms)
    expect(f.api.open).toHaveBeenCalledExactlyOnceWith('https://code.verboo.ai/terms')
  })

  it('stays out of the page without a readable wallet and marks an old balance', () => {
    expect(show(CreditsCard, {}).container.childElementCount).toBe(0)
    cleanup()
    show(CreditsCard, { wallet, failed: true })
    expect(screen.getByText(pt.creditsStale)).toBeTruthy()
  })
})

describe('credits in a conversation', () => {
  const paid = { provider: 'verboo-credits', model: 'flash' }
  const empty = { ...wallet, balanceUsd: '-0.010000000' }

  it('offers more when the balance that pays for the model has run out', () => {
    show(CreditsDock, { wallet: empty, model: paid })
    expect(screen.getByRole('status').textContent).toBe(pt.creditsEmpty)
    expect(screen.getByRole('button', { name: add('25') })).toBeTruthy()
  })

  it.each([
    [{ wallet, model: paid }], [{ wallet: empty, model: { provider: 'deepseek-account', model: 'max/flash' } }], [{ wallet: empty }], [{ model: paid }],
  ])('says nothing while the conversation can continue: %j', (options) => {
    expect(show(CreditsDock, options).container.childElementCount).toBe(0)
  })
})
