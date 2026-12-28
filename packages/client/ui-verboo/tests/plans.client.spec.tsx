// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import type { Plan, PlanId, Subscription, UsageWindowsStatus } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { AccountCredentialRevision, AccountUserId } from '@deepseek-ai/dsh-deepseek-account/types'
import type { BillingState } from '../src/client/billing-model.ts'
import type { BillingQuoteId, BillingSubscriptionId, PlanChangeId, PurchaseAttemptId } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { ProductSnapshot } from '../src/client/model.ts'
import { CheckoutPanel, SubscriptionPanel } from '../src/client/PlanBilling.tsx'
import { PlanPage } from '../src/client/Plans.tsx'
import { en, pt, zh } from '../src/client/locales.ts'
import type { TrialSnapshot } from '../src/client/trial-model.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
const plan = (name: string, priceCents: number, interval = 'month'): Plan & { priceCents: number } => ({
  id: name as PlanId, name, description: `Description: ${name}`, priceCents, currency: 'BRL', interval,
  ...(name === 'Lite' ? { usageLimitsEnabled: true } : {}),
})
const pro = plan('Pro', 24900)
const max = plan('Max', 49900)
const annual = plan('Pro annual', 249000, 'year')
const attemptId = 'original-attempt' as PurchaseAttemptId
const subscription = (status = 'active', name = 'Pro'): Subscription => ({
  id: `subscription-${name}`, planId: name as PlanId, name, status,
  renewsAt: '2026-12-04T12:00:00Z', cancelAtEnd: false, canUpgrade: true,
  billing: { amountMinor: 24900, currency: 'BRL', interval: 'month' },
})
/** Answer the plan allowance only; the page also reads the account's credits. */
function allowanceOnly(read: (address: string) => object): ComponentProps<typeof PlanPage>['useResource'] {
  const answer = (address: string) => address.startsWith('dsh-resource://verboo-usage-windows/')
    ? read(address) : { status: 'none', value: undefined, failure: undefined }
  return answer as ComponentProps<typeof PlanPage>['useResource']
}
function fixture(locale = 'pt') {
  const state: ProductSnapshot = {
    view: null, profile: null, profilePreviouslyVerified: false, initialized: true, accountFailed: false, actionFailed: null,
    starting: false, plans: { subscriptions: [subscription()], catalog: [max, pro] },
    connections: null, plansFailed: false, connectionsFailed: false, servers: null, serversFailed: false,
    loadingPlans: false, loadingConnections: false, busy: null, handoff: null,
    handoffUntil: 0, connectedTarget: null, feedback: null, modelFailed: false,
    initializingModel: false, browserBlocked: false, navigationFailed: false, authorizationIds: [],
    mcpServers: null, loadingMcp: false, mcpFailed: false, mcpProbe: null, probingMcp: false, mcpError: null,
  }
  const copy: Readonly<Record<string, string>> = locale === 'pt' ? pt : locale === 'zh' ? zh : en
  const billingState: BillingState = {
    selectedPlan: null, recommendation: null, offer: null, purchase: null, selectedSubscription: null,
    changeOffer: null, change: null, invoices: null, lifecycle: null, cancellation: null, busy: false, notice: null,
  }
  const trialState: TrialSnapshot = {
    paidGroupIds: [], notices: [], open: false, loading: false, stale: false, quoting: false,
    paying: false, offer: null, payment: null, error: null,
  }
  const props: ComponentProps<typeof PlanPage> = {
    useTrial: <T,>(select: (state: TrialSnapshot) => T) => select(trialState),
    useProduct: selector => selector(state),
    usePreferences: selector => selector({ locale, theme: 'system', languages: [],
      fontSizes: { text: 14, code: 13, terminal: 13 }, conversationWidth: 'standard', canSetConversationWidth: true }),
    useResource: () => ({ status: 'none', value: undefined, failure: undefined }),
    refreshUsageWindows: vi.fn(),
    useCreditTopup: selector => selector({ phase: 'idle' }),
    refreshCredits: vi.fn(), startCreditTopup: vi.fn(), reopenCreditTopup: vi.fn(), openCreditTerms: vi.fn(),
    dismissCreditTopup: vi.fn(), acknowledgeCreditTopup: vi.fn(),
    useBillingPanel: selector => selector(billingState),
    selectBillingInterval: vi.fn(), choosePurchase: vi.fn(), manageSubscription: vi.fn(), confirmPurchase: vi.fn(), reopenPurchase: vi.fn(),
    retryPurchase: vi.fn(), abandonPurchase: vi.fn(), openBillingTerms: vi.fn(), closePurchase: vi.fn(), refreshBilling: vi.fn(),
    previewPlanChange: vi.fn(), confirmPlanChange: vi.fn(),
    reviewSubscriptionAction: vi.fn(), updateSubscription: vi.fn(), loadBillingInvoices: vi.fn(),
    updateBillingCard: vi.fn(), openBillingPortal: vi.fn(), openBillingLink: vi.fn(),
    billing: vi.fn(), loadPlans: vi.fn(), start: vi.fn(),
    t: (key, values) => (copy[key] ?? key).replace(/\{(\w+)\}/g, (_match: string, name: string) => {
      const value = values?.[name]
      return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
    }),
  }
  return { props, state, billingState, trialState }
}

describe('subscription comparison', () => {
  it.each([
    ['pt', pt, 'US$ 357,00 / trimestre'],
    ['en', en, '$357.00 / quarter'],
    ['zh', zh, 'US$357.00 / 季度'],
  ] as const)('labels the full quarterly amount and honors management permissions in %s', (locale, copy, expected) => {
    const { props, state } = fixture(locale)
    state.plans!.subscriptions = [{
      ...subscription('active', 'Max'), canUpgrade: false,
      billing: { amountMinor: 35700, currency: 'USD', interval: 'quarter' },
      permissions: { cancel: true, invoices: true, paymentMethod: false, reactivate: false },
    }]
    render(<PlanPage {...props} />)
    const price = screen.getByText(copy.billingCurrentPrice).nextElementSibling
    expect(price?.textContent?.replace(/\s+/g, ' ')).toBe(expected)
    expect(screen.queryByRole('button', { name: copy.billingChangePlan })).toBeNull()
    expect(screen.getByRole('button', { name: copy.billingCancelSubscription })).toBeTruthy()
  })

  it('hides a free trial in the subscription switcher when Max is active', () => {
    const { props, state, trialState } = fixture()
    state.plans!.subscriptions = [
      { ...subscription('active', 'Pro'), freeTokenTrial: true, billing: null },
      subscription('active', 'Max'),
    ]
    delete trialState.paidGroupIds
    const view = render(<PlanPage {...props} />)
    expect(screen.getByRole('combobox', { name: pt.yourSubscriptions })).toBeTruthy()
    trialState.paidGroupIds = [max.id]
    view.rerender(<PlanPage {...props} />)
    expect(screen.queryByRole('combobox', { name: pt.yourSubscriptions })).toBeNull()
    expect(screen.getByRole('button', { name: pt.currentPlanNamed.replace('{name}', 'Max') }).hasAttribute('disabled')).toBe(true)
  })

  it('orders prices within each currency, marks the current plan and hides catalog descriptions', () => {
    const { props, state } = fixture()
    state.plans!.catalog.push(plan('Lite', 9900))
    const view = render(<PlanPage {...props} />)
    expect([...view.container.querySelectorAll('[data-plan-id]')].map(el => el.getAttribute('data-plan-id'))).toEqual(['Lite', 'Pro', 'Max'])
    expect(screen.getByRole('button', { name: 'Plano atual: Pro' }).hasAttribute('disabled')).toBe(true)
    expect(within(view.container.querySelector('[data-plan-id="Lite"]') as HTMLElement).getByText('Uso limitado')).toBeTruthy()
    expect(screen.queryByText('Description: Pro')).toBeNull()
    expect(screen.getByText(/499,00/)).toBeTruthy()
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByText(/Recomendado|Popular/)).toBeNull()
  })

  it('keeps management and acquisition addressed to the selected server plan', () => {
    const { props } = fixture()
    render(<PlanPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: pt.billingChangePlan }))
    expect(props.manageSubscription).toHaveBeenLastCalledWith(subscription())
    fireEvent.click(screen.getByRole('button', { name: 'Escolher plano: Max' }))
    expect(props.choosePurchase).toHaveBeenLastCalledWith(max)
    fireEvent.click(screen.getByRole('button', { name: 'Plano atual: Pro' }))
    expect(props.choosePurchase).toHaveBeenCalledTimes(1)
  })

  it('shows server-reported benefits and keeps additional models in a disclosure', () => {
    const { props, state } = fixture()
    const selected = state.plans!.catalog.find(item => item.name === 'Max')!
    selected.usageLimitsEnabled = false
    selected.concurrentRequests = 2
    selected.apiRateLimitRpm = 100
    selected.models = [
      { name: 'Model A', temporary: false }, { name: 'Model B', temporary: true },
      { name: 'Model C', temporary: false }, { name: 'Model D', temporary: false },
    ]
    const view = render(<PlanPage {...props} />)
    const card = within(view.container.querySelector('[data-plan-id="Max"]') as HTMLElement)
    expect(card.getByText('Sem limite por janela de uso')).toBeTruthy()
    expect(card.getByText('100 requisições por minuto')).toBeTruthy()
    expect(card.getByText('2 requisições simultâneas')).toBeTruthy()
    expect(card.getByText(/Model B/).textContent).toContain('temporário')
    const disclosure = card.getByText('Ver todos os modelos').closest('details')!
    expect(disclosure.open).toBe(false)
    fireEvent.click(card.getByText('Ver todos os modelos'))
    expect(disclosure.open).toBe(true)
    expect(card.getByText('Model D')).toBeTruthy()
    expect(within(view.container.querySelector('[data-plan-id="Pro"]') as HTMLElement).queryByText('Sem limite por janela de uso')).toBeNull()
  })

  it('folds ended subscriptions while keeping payment issues and unknown statuses visible', () => {
    const { props, state } = fixture()
    state.plans!.subscriptions = [subscription('canceled', 'Old'), subscription('past_due'), subscription('unpaid', 'Unpaid'), subscription('provider_status', 'Unknown')]
    const view = render(<PlanPage {...props} />)
    const historyButton = screen.getByRole('button', { name: new RegExp(pt.subscriptionHistory) })
    const history = view.container.ownerDocument.getElementById(historyButton.getAttribute('aria-controls')!)!
    expect(historyButton.getAttribute('aria-expanded')).toBe('false')
    expect(history.hasAttribute('inert')).toBe(true)
    expect(history.textContent).toContain('Old')
    expect(history.textContent).not.toContain('Próxima renovação')
    expect(within(screen.getByRole('region', { name: 'Pro' })).getByText('Pagamento pendente')).toBeTruthy()
    for (const [name, status] of [['Unpaid', 'Pagamento necessário'], ['Unknown', 'Verificar assinatura']] as const) {
      const entry = state.plans!.subscriptions.find(row => row.name === name)!
      fireEvent.change(screen.getByRole('combobox', { name: pt.yourSubscriptions }), { target: { value: entry.id } })
      expect(props.manageSubscription).toHaveBeenLastCalledWith(entry)
      expect(within(screen.getByRole('region', { name })).getByText(status)).toBeTruthy()
      expect(screen.queryByRole('region', { name: 'Pro' })).toBeNull()
    }
  })

  it('keeps historical invoice controls with the ended subscription that opened them', () => {
    const { props, state, billingState } = fixture()
    const ended = { ...subscription('canceled', 'Old'), canUpgrade: false,
      permissions: { invoices: true, cancel: false, reactivate: false, paymentMethod: false } }
    state.plans!.subscriptions.push(ended)
    const view = render(<PlanPage {...props} />)
    const historyButton = screen.getByRole('button', { name: new RegExp(pt.subscriptionHistory) })
    fireEvent.click(historyButton)
    const history = view.container.ownerDocument.getElementById(historyButton.getAttribute('aria-controls')!)!
    const trigger = within(history).getByRole('button', { name: 'Gerenciar assinatura: Old' })
    fireEvent.click(trigger)
    expect(props.manageSubscription).toHaveBeenCalledWith(ended)

    billingState.selectedSubscription = ended.id
    view.rerender(<PlanPage {...props} />)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const details = within(history).getByRole('region', { name: 'Old' })
    fireEvent.click(within(details).getByRole('button', { name: pt.billingInvoices }))
    expect(props.loadBillingInvoices).toHaveBeenCalledWith(ended.id)
    expect(within(screen.getByRole('dialog', { name: pt.billingInvoices })).getByText(ended.name)).toBeTruthy()
    expect(within(screen.getByRole('region', { name: 'Pro' })).queryByRole('region', { name: 'Old' })).toBeNull()
  })

  it('retries a failed invoice refresh while keeping the last loaded invoices visible', () => {
    const { props, state, billingState } = fixture()
    const active = state.plans!.subscriptions[0]!
    active.permissions = { invoices: true, cancel: false, reactivate: false, paymentMethod: false }
    billingState.selectedSubscription = active.id
    const invoice = {
      id: 'invoice-1', number: 'INV-001', created: '2026-11-04T12:00:00Z',
      amountDue: 24900, amountPaid: 24900, currency: 'BRL', status: 'paid', url: null,
    }
    billingState.invoices = [invoice]
    const view = render(<PlanPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: pt.billingInvoices }))
    const dialog = within(screen.getByRole('dialog', { name: pt.billingInvoices }))
    expect(dialog.queryByRole('button', { name: pt.retry })).toBeNull()

    billingState.notice = 'billingUnavailable'
    view.rerender(<PlanPage {...props} />)
    expect(dialog.getByText('INV-001')).toBeTruthy()
    expect(dialog.getByText(pt.billingUnavailable)).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: pt.retry }))
    expect(props.loadBillingInvoices).toHaveBeenLastCalledWith(active.id)
    expect(props.loadBillingInvoices).toHaveBeenCalledTimes(2)

    billingState.notice = null
    billingState.invoices = [{ ...invoice, number: 'INV-002' }]
    view.rerender(<PlanPage {...props} />)
    expect(dialog.getByText('INV-002')).toBeTruthy()
    expect(dialog.queryByText('INV-001')).toBeNull()
    expect(dialog.queryByRole('button', { name: pt.retry })).toBeNull()
  })

  it('never presents a zero catalog price as a free offer', () => {
    const { props, state } = fixture()
    const unpriced = plan('Custom', 0)
    state.plans!.catalog.push(unpriced)
    render(<PlanPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ver preço atualizado: Custom' }))
    expect(props.choosePurchase).toHaveBeenLastCalledWith(unpriced)
    expect(screen.queryByText(/^R\$\s*0,00/)).toBeNull()
    expect(screen.queryByText(/Grátis|Gratuito/)).toBeNull()
  })

  it('shows a missing offer as unavailable and reports only explicit Lite limits', () => {
    const { props, state } = fixture()
    state.plans!.catalog.push(
      { ...plan('Unavailable', 0), unavailable: true, priceCents: null, currency: null },
      { ...plan('Lite', 9900), usageLimitsEnabled: true, concurrentRequests: 8, apiRateLimitRpm: 100,
        apiAccessEnabled: true, structuredOutputEnabled: true, enableRanking: false, seatPurchasesEnabled: false },
    )
    const view = render(<PlanPage {...props} />)
    const lite = within(view.container.querySelector('[data-plan-id="Lite"]') as HTMLElement)
    expect(lite.getByText('8 requisições simultâneas')).toBeTruthy()
    expect(lite.getByText('100 requisições por minuto')).toBeTruthy()
    expect(lite.getByText('Indisponível: ranking e compra de assentos')).toBeTruthy()
    const unavailable = within(view.container.querySelector('[data-plan-id="Unavailable"]') as HTMLElement)
    expect(unavailable.getByText('Preço indisponível')).toBeTruthy()
    expect(unavailable.queryByRole('button')).toBeNull()
  })

  it('shows the owned Lite allowance and preserves it during an unsuccessful refresh', () => {
    const { props, state } = fixture()
    const lite = { ...subscription('active', 'Lite'), limitedUsage: { concurrentRequests: 9, apiRateLimitRpm: 100 } }
    state.plans!.subscriptions = [lite]
    state.view = { status: 'credential-stored', credentialRevision: 'fixture' as AccountCredentialRevision,
      attempt: null, links: { usageUrl: '', topUpUrl: '' } }
    state.profile = { id: 'owner' as AccountUserId, name: 'Fixture', contact: null }
    const rows = [{ groupId: lite.planId, groupName: 'Lite', limited: true, blocked: false, accountingPending: false,
      availableAt: null, windows: [{ id: 'week', durationSeconds: 604800, usedPercent: 23.5, resetsAt: null }] }]
    const read = vi.fn((_address: string) => ({ status: 'failed', value: rows, failure: undefined }))
    props.useResource = allowanceOnly(read)
    render(<PlanPage {...props} />)
    const allowance = within(screen.getByRole('region', { name: pt.planUsageTitle }))
    expect(allowance.getByText('Janela de 7 dias')).toBeTruthy()
    expect(allowance.getByText('23,5% utilizado')).toBeTruthy()
    expect(allowance.getByText('9 requisições simultâneas')).toBeTruthy()
    expect(allowance.getByText(pt.planUsageStale)).toBeTruthy()
    fireEvent.click(allowance.getByRole('button', { name: pt.retry }))
    expect(props.refreshUsageWindows).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledWith('dsh-resource://verboo-usage-windows/fixture/owner')
  })

  it('distinguishes pending accounting, exhausted allowance and missing readings', () => {
    const { props, state } = fixture()
    const lite = { ...subscription('active', 'Lite'), limitedUsage: { concurrentRequests: 0, apiRateLimitRpm: 0 } }
    state.plans!.subscriptions = [lite]
    state.view = { status: 'credential-stored', credentialRevision: 'fixture' as AccountCredentialRevision,
      attempt: null, links: { usageUrl: '', topUpUrl: '' } }
    state.profile = { id: 'owner' as AccountUserId, name: 'Fixture', contact: null }
    const reading: UsageWindowsStatus = {
      groupId: lite.planId, groupName: 'Lite', limited: true, blocked: true, accountingPending: true,
      availableAt: '2026-12-04T12:00:00Z',
      windows: [
        { id: 'short', durationSeconds: 90, usedPercent: 99.999, resetsAt: '2026-12-04T12:00:00Z' },
        { id: 'long', durationSeconds: 3600, usedPercent: 100, resetsAt: null },
      ],
    }
    const read = vi.fn<(address: string) => {
      status: 'none' | 'loading' | 'live' | 'failed'
      value: UsageWindowsStatus[] | undefined
      failure: undefined
    }>().mockReturnValue({ status: 'none', value: undefined, failure: undefined })
    props.useResource = allowanceOnly(read)
    const view = render(<PlanPage {...props} />)
    expect(screen.queryByRole('region', { name: pt.planUsageTitle })).toBeNull()
    read.mockReturnValue({ status: 'loading', value: undefined, failure: undefined })
    view.rerender(<PlanPage {...props} />)
    expect(within(screen.getByRole('region', { name: pt.planUsageTitle })).getByRole('status').textContent).toBe(pt.loading)
    read.mockReturnValue({ status: 'failed', value: undefined, failure: undefined })
    view.rerender(<PlanPage {...props} />)
    expect(screen.getByText(pt.planUsageUnavailable)).toBeTruthy()
    read.mockReturnValue({ status: 'live', value: [{ ...reading, limited: false }], failure: undefined })
    view.rerender(<PlanPage {...props} />)
    expect(screen.queryByRole('region', { name: pt.planUsageTitle })).toBeNull()
    read.mockReturnValue({ status: 'live', value: [reading], failure: undefined })
    view.rerender(<PlanPage {...props} />)
    const allowance = within(screen.getByRole('region', { name: pt.planUsageTitle }))
    expect(allowance.getByText(pt.planUsagePending)).toBeTruthy()
    expect(allowance.getByText(/Franquia esgotada até/)).toBeTruthy()
    expect(allowance.getByText('Janela de 90 segundos')).toBeTruthy()
    expect(allowance.getByText('99,9% utilizado')).toBeTruthy()
    expect(allowance.getByText('100% utilizado')).toBeTruthy()
    expect(allowance.getByText(pt.planUsageNotStarted)).toBeTruthy()
    expect(allowance.queryByText(/requisições (por minuto|simultâneas)/)).toBeNull()
    state.plans!.subscriptions = [subscription('active', 'Lite')]
    read.mockReturnValue({ status: 'live', value: [{ ...reading, availableAt: null }], failure: undefined })
    view.rerender(<PlanPage {...props} />)
    expect(allowance.getByText(pt.planUsageBlocked)).toBeTruthy()
  })

  it('shows the whole first cycle and renewal separately, keeping annual checkout at the regular price', () => {
    const { props, state } = fixture('en')
    const regular = { ...pro, currency: 'USD' }
    const monthly = { ...regular, priceCents: 4900,
      campaign: { id: 'holiday-2026' as const, initialAmountMinor: 2900, renewalAmountMinor: 4900 } }
    const quarterly = { ...regular, interval: 'quarter', priceCents: 14700,
      campaign: { id: 'holiday-2026' as const, initialAmountMinor: 11100, renewalAmountMinor: 14700 } }
    const yearly = { ...regular, interval: 'year', priceCents: 49000 }
    state.plans = { subscriptions: [], catalog: [yearly, monthly, quarterly] }
    render(<PlanPage {...props} />)
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual([en.monthlyBilling, en.quarterlyBilling, en.annualBilling])
    expect(screen.getByRole('tab', { name: en.monthlyBilling }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('$29.00')).toBeTruthy()
    expect(screen.getByText('Renewal · $49.00 / month')).toBeTruthy()
    expect(props.selectBillingInterval).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('tab', { name: en.quarterlyBilling }))
    expect(props.selectBillingInterval).toHaveBeenCalledExactlyOnceWith('quarter')
    expect(screen.getByText('$111.00')).toBeTruthy()
    expect(screen.getByText(en.firstBillingQuarter)).toBeTruthy()
    expect(screen.getByText('Renewal · $147.00 / quarter')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Choose plan: Pro' }))
    expect(props.choosePurchase).toHaveBeenCalledExactlyOnceWith(quarterly)
    fireEvent.click(screen.getByRole('tab', { name: en.annualBilling }))
    expect(screen.queryByText(en.firstBillingQuarter)).toBeNull()
    expect(screen.getByText('$490.00')).toBeTruthy()
    expect(screen.getByText(en.yearly)).toBeTruthy()
  })

  it('compares only real billing periods and supports keyboard selection without changing annual prices', () => {
    const { props, state } = fixture()
    state.plans!.catalog.push(annual)
    const view = render(<PlanPage {...props} />)
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Mensal' }), { key: 'ArrowRight' })
    expect(screen.getByRole('tab', { name: 'Anual' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tabpanel').id).toBe('verboo-billing-year-panel')
    expect(screen.queryByRole('button', { name: 'Escolher plano: Max' })).toBeNull()
    expect(screen.getByText(/2\.490,00/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Escolher plano: Pro annual' }))
    expect(props.choosePurchase).toHaveBeenLastCalledWith(annual)
    state.plans = { subscriptions: [], catalog: [max] }
    view.rerender(<PlanPage {...props} />)
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.getByRole('button', { name: 'Escolher plano: Max' })).toBeTruthy()
    expect(screen.queryByText('Pro annual')).toBeNull()
    expect(props.loadPlans).not.toHaveBeenCalled()
  })

  it('retains confirmed plans after refresh failures and never treats a browser handoff as payment', () => {
    const { props, state } = fixture()
    state.plansFailed = true
    state.handoff = 'billing'
    render(<PlanPage {...props} />)
    expect(screen.getByRole('alert').textContent).toContain(pt.readPlansTitle)
    expect(screen.getByRole('alert').textContent).toContain(pt.readStale)
    expect(screen.getByRole('status').textContent).toContain(pt.purchasePending)
    expect(screen.getByRole('button', { name: 'Escolher plano: Max' })).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Atualizar' })[0]!)
    expect(props.loadPlans).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: pt.retry }))
    expect(props.loadPlans).toHaveBeenCalledTimes(2)
  })

  it('offers sign-in and retry when the account is signed out', () => {
    const { props, state } = fixture()
    state.plansFailed = true
    state.plansFailureReason = 'signed_out'
    render(<PlanPage {...props} />)
    expect(screen.getByRole('alert').textContent).toContain(pt.readAuthDescription)
    fireEvent.click(screen.getByRole('button', { name: pt.readSignIn }))
    expect(props.start).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: pt.retry }))
    expect(props.loadPlans).toHaveBeenCalledOnce()
  })

  it('does not invent a plan before the first response and gives an empty catalog a working destination', () => {
    const { props, state } = fixture()
    state.plans = null
    state.loadingPlans = true
    const view = render(<PlanPage {...props} />)
    expect(screen.getByRole('status', { name: pt.loading })).toBeTruthy()
    expect(screen.queryByText(pt.noPlan)).toBeNull()
    state.loadingPlans = false
    state.plans = { subscriptions: [], catalog: [] }
    view.rerender(<PlanPage {...props} />)
    expect(screen.getByText(pt.plansEmpty)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: pt.viewPlansWebsite }))
    expect(props.billing).toHaveBeenLastCalledWith(null, false)
  })

  it('reviews the card amount and renewal in Plans before confirming', () => {
    const { props, billingState } = fixture()
    billingState.selectedPlan = max
    billingState.offer = {
      id: 'quote' as BillingQuoteId, planId: max.id, interval: 'month',
      initialAmountMinor: 29900, renewalAmountMinor: 49900, currency: 'BRL', expiresAt: '2026-12-04T12:00:00Z',
    }
    render(<PlanPage {...props} />)
    const checkout = screen.getByRole('region', { name: /Compra do plano/ })
    expect(within(checkout).getByText(/299,00/)).toBeTruthy()
    expect(within(checkout).getByText(/499,00/)).toBeTruthy()
    fireEvent.click(within(checkout).getByRole('button', { name: pt.billingConfirmCard }))
    expect(props.confirmPurchase).toHaveBeenCalledOnce()
    expect(props.billing).not.toHaveBeenCalled()
  })

  it('resumes the original annual attempt even when the catalog can only show the monthly plan', () => {
    const { props, state, billingState } = fixture()
    const refreshed = { ...annual, id: pro.id }
    billingState.selectedPlan = pro
    billingState.purchase = { id: attemptId, planId: pro.id, interval: 'year', status: 'pending', url: null }
    const page = render(<PlanPage {...props} />)
    const checkout = within(screen.getByRole('region', { name: pt.billingCheckout }))
    fireEvent.click(checkout.getByRole('button', { name: pt.billingContinuePayment }))
    expect(props.reopenPurchase).toHaveBeenCalledExactlyOnceWith(attemptId)
    fireEvent.click(checkout.getByRole('button', { name: pt.refresh }))
    expect(props.refreshBilling).toHaveBeenCalledOnce()
    state.plans!.catalog.push(refreshed)
    page.rerender(<PlanPage {...props} />)
    expect(checkout.getByRole('heading', { name: `${pt.billingCheckout} · ${refreshed.name}` })).toBeTruthy()
  })

  it.each([
    ['succeeded', {}, 'billingPaid', 'positive'],
    ['reactivated', {}, 'billingReactivated', 'positive'],
    ['failed', { declined: true }, 'billingCardDeclined', 'attention'],
    ['requires_action', { declined: true }, 'billingTryAnotherCard', 'attention'],
    ['abandoned', { closedUnstarted: true }, 'billingCheckoutClosedUnstarted', 'neutral'],
    ['review', {}, 'billingReview', 'attention'],
  ] as const)('shows the authoritative checkout status %s', (status, flags, message, tone) => {
    const { props, billingState } = fixture()
    billingState.purchase = { id: attemptId, planId: max.id, interval: 'month', status, url: null, ...flags }
    render(<PlanPage {...props} />)
    const checkout = within(screen.getByRole('region', { name: `${pt.billingCheckout} · ${max.name}` }))
    expect(checkout.getByText(pt[message]).closest('[role=status]')?.getAttribute('data-tone')).toBe(tone)
    if (['succeeded', 'reactivated', 'failed', 'abandoned'].includes(status)) {
      expect(checkout.queryByRole('button', { name: pt.refresh })).toBeNull()
      fireEvent.click(checkout.getByRole('button', { name: pt.close }))
      expect(props.closePurchase).toHaveBeenCalledOnce()
    }
  })

  it.each(['unconfirmed', 'pending'] as const)('requires confirmation to abandon a %s attempt', (status) => {
    const { props, state, billingState } = fixture()
    billingState.selectedPlan = max
    billingState.notice = 'billingTermsRequired'
    billingState.purchase = {
      id: attemptId, planId: max.id, interval: 'month', status, url: null, canAbandon: true, canRetry: true,
    }
    state.plans!.catalog = [pro]
    render(<PlanPage {...props} />)
    const checkout = within(screen.getByRole('region', { name: `${pt.billingCheckout} · ${max.name}` }))
    fireEvent.click(checkout.getByRole('button', { name: pt.billingOpenTerms }))
    expect(props.openBillingTerms).toHaveBeenCalledOnce()
    fireEvent.click(checkout.getByRole('button', { name: pt.billingRetryOriginal }))
    expect(props.retryPurchase).toHaveBeenCalledExactlyOnceWith(attemptId)
    const markForAbandonment = () => fireEvent.click(checkout.getByRole('button', { name: pt.billingAbandon }))
    markForAbandonment()
    expect(checkout.getByText(pt[status === 'unconfirmed' ? 'billingCloseUnstartedExplanation' : 'billingAbandonExplanation'])).toBeTruthy()
    expect(props.abandonPurchase).not.toHaveBeenCalled()
    fireEvent.click(checkout.getByRole('button', { name: pt.close }))
    expect(props.abandonPurchase).not.toHaveBeenCalled()
    markForAbandonment()
    markForAbandonment()
    expect(props.abandonPurchase).toHaveBeenCalledExactlyOnceWith(attemptId)
  })

  it('keeps each recommended action bound to its subscription or attempt', () => {
    const { props, state, billingState } = fixture()
    const owned = subscription()
    const archived = { ...subscription('canceled', 'Archived'), canUpgrade: false }
    state.plans!.subscriptions = [owned, archived]
    billingState.selectedPlan = max
    billingState.recommendation = { action: 'choose', subscriptions: [
      { subscriptionId: 'resume' as BillingSubscriptionId, action: 'resume', attemptId },
      { subscriptionId: 'missing' as BillingSubscriptionId, action: 'resume' },
      { subscriptionId: owned.id as BillingSubscriptionId, action: 'change' },
      { subscriptionId: archived.id as BillingSubscriptionId, action: 'change' },
    ] }
    render(<PlanPage {...props} />)
    const checkout = within(screen.getByRole('region', { name: `${pt.billingCheckout} · ${max.name}` }))
    expect(checkout.getByText(pt.billingExistingSubscription)).toBeTruthy()
    fireEvent.click(checkout.getByRole('button', { name: pt.billingContinuePayment }))
    expect(props.reopenPurchase).toHaveBeenCalledExactlyOnceWith(attemptId)
    fireEvent.click(checkout.getByRole('button', { name: `${pt.manage} · ${owned.name}` }))
    expect(props.manageSubscription).toHaveBeenLastCalledWith(owned)
    expect(props.previewPlanChange).toHaveBeenCalledExactlyOnceWith(owned.id, max)
    fireEvent.click(checkout.getByRole('button', { name: `${pt.billingDetails} · ${archived.name}` }))
    expect(props.manageSubscription).toHaveBeenLastCalledWith(archived)
    expect(props.previewPlanChange).toHaveBeenCalledTimes(1)
  })

  it('keeps the collapsed checkout unfocused and hides it without an attempt or offer', () => {
    const { props, billingState } = fixture()
    const renderCheckout = () => <CheckoutPanel {...props} t={props.t} state={billingState} locale="pt"
      expanded={false} subscriptions={[]} catalog={[]} />
    const page = render(renderCheckout())
    expect(screen.queryByRole('region')).toBeNull()
    billingState.selectedPlan = annual
    billingState.offer = {
      id: 'annual-quote' as BillingQuoteId, planId: annual.id, interval: 'year', initialAmountMinor: 50_000,
      renewalAmountMinor: 249_000, currency: 'BRL', expiresAt: '2027-01-01T12:00:00Z',
    }
    page.rerender(renderCheckout())
    const checkout = within(screen.getByRole('region'))
    expect(checkout.getByText(pt.yearly)).toBeTruthy()
    expect(document.activeElement).not.toBe(checkout.getByRole('heading'))
  })

  it('shows an invoice payment action only on the open invoice with a link', () => {
    const { props, state, billingState } = fixture()
    const owned = state.plans!.subscriptions[0]!
    owned.permissions = { invoices: true, cancel: false, reactivate: false, paymentMethod: false }
    billingState.selectedSubscription = owned.id
    const page = render(<PlanPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: pt.billingInvoices }))
    const dialog = within(screen.getByRole('dialog', { name: pt.billingInvoices }))
    expect(dialog.getByRole('status', { name: pt.loading })).toBeTruthy()
    billingState.invoices = []
    page.rerender(<PlanPage {...props} />)
    expect(dialog.getByText(pt.billingNoInvoices)).toBeTruthy()
    const due = { id: 'due', number: '', created: '2026-12-02T12:00:00Z',
      amountDue: 5999, amountPaid: 0, currency: 'BRL', status: 'open', url: 'https://invoice.example.invalid/due' }
    billingState.invoices = [due, { ...due, id: 'void', status: 'void', number: 'VOID-001' }]
    page.rerender(<PlanPage {...props} />)
    expect(dialog.getByText(pt.billingInvoiceOpen)).toBeTruthy()
    expect(dialog.getByText(pt.billingInvoiceOther)).toBeTruthy()
    expect(dialog.getByText('VOID-001')).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: pt.billingPayInvoice }))
    expect(props.openBillingLink).toHaveBeenCalledExactlyOnceWith(due.url)
  })

  it('keeps the full quarterly renewal visible when reviewing reactivation', () => {
    const { props, state, billingState } = fixture('en')
    const owned: Subscription = {
      ...subscription('active', 'Max'), canUpgrade: false, cancelAtEnd: true,
      billing: { amountMinor: 35700, currency: 'USD', interval: 'quarter' },
      permissions: { invoices: false, cancel: false, reactivate: true, paymentMethod: false },
    }
    state.plans!.subscriptions = [owned]
    billingState.selectedSubscription = owned.id
    const page = render(<PlanPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: en.billingReactivate }))
    billingState.lifecycle = 'reactivate'
    page.rerender(<PlanPage {...props} />)
    const dialog = within(screen.getByRole('dialog', { name: en.billingReactivate }))
    const price = dialog.getByText(en.billingCurrentPrice).nextElementSibling
    expect(price?.textContent).toMatchInlineSnapshot('"$357.00 / quarter"')
  })

  it('shows reactivation terms and follows the subscription until renewal is restored', () => {
    const { props, state, billingState } = fixture()
    const billing: NonNullable<Subscription['billing']> = { amountMinor: 10000, currency: 'BRL', interval: 'year' }
    const owned = { ...subscription(), cancelAtEnd: true, billing,
      permissions: { invoices: false, cancel: false, reactivate: true, paymentMethod: false } }
    state.plans!.subscriptions = [owned]
    billingState.selectedSubscription = owned.id
    const page = render(<PlanPage {...props} />)
    const details = within(screen.getByRole('region', { name: owned.name }))
    expect(details.getByText(pt.ends)).toBeTruthy()
    fireEvent.click(details.getByRole('button', { name: pt.billingReactivate }))
    expect(props.reviewSubscriptionAction).toHaveBeenCalledWith('reactivate')

    const dialog = within(screen.getByRole('dialog', { name: pt.billingReactivate }))
    billingState.lifecycle = 'reactivate'
    billingState.notice = 'billingTermsRequired'
    page.rerender(<PlanPage {...props} />)
    expect(dialog.getByText(pt.billingReactivateExplanation)).toBeTruthy()
    expect(dialog.getByText(pt.billingRenewal)).toBeTruthy()
    expect(dialog.getByText(/100,00/).textContent).toContain(pt.yearly)
    fireEvent.click(dialog.getByRole('button', { name: pt.billingOpenTerms }))
    expect(props.openBillingTerms).toHaveBeenCalledOnce()
    fireEvent.click(dialog.getByRole('button', { name: pt.billingReactivate }))
    expect(props.updateSubscription).toHaveBeenCalledExactlyOnceWith(owned.id)
    owned.billing.interval = 'month'
    page.rerender(<PlanPage {...props} />)
    expect(dialog.getByText(/100,00/).textContent).toContain(pt.monthly)

    billingState.lifecycle = null
    billingState.notice = null
    billingState.busy = true
    billingState.lifecycleProgress = { action: 'reactivate', status: 'reconciliation_required', cancellation: null }
    page.rerender(<PlanPage {...props} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(dialog.getByRole('status', { name: pt.loading })).toBeTruthy()
    expect(dialog.getByText(pt.billingReview)).toBeTruthy()
    expect(dialog.getByRole('button', { name: pt.refresh }).hasAttribute('disabled')).toBe(true)
    billingState.busy = false
    billingState.lifecycleProgress.status = 'pending'
    page.rerender(<PlanPage {...props} />)
    expect(dialog.getByText(pt.billingCancelPending)).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: pt.refresh }))
    expect(props.refreshBilling).toHaveBeenCalledOnce()
    billingState.lifecycleProgress.status = 'confirmed'
    page.rerender(<PlanPage {...props} />)
    expect(dialog.getByText(pt.billingReactivated)).toBeTruthy()
    fireEvent.click(dialog.getAllByRole('button', { name: pt.close })[1]!)
    expect(screen.queryByRole('dialog', { name: pt.billingReactivate })).toBeNull()
  })

  it('shows a cancellation as pending before confirming access without a date', () => {
    const { props, state, billingState } = fixture()
    const owned = { ...subscription(), canUpgrade: false, renewsAt: null,
      permissions: { invoices: false, cancel: true, reactivate: false, paymentMethod: true },
      cancellation: { collectionStatus: 'pending', localStatus: 'pending', accessUntil: null } }
    state.plans!.subscriptions = [owned]
    const page = render(<PlanPage {...props} />)
    const details = within(screen.getByRole('region', { name: owned.name }))
    expect(details.queryByRole('button', { name: pt.billingCancelSubscription })).toBeNull()
    expect(details.getByText(pt.billingCancelPending)).toBeTruthy()
    fireEvent.click(details.getByRole('button', { name: pt.refresh }))
    expect(props.manageSubscription).toHaveBeenCalledExactlyOnceWith(owned)
    billingState.selectedSubscription = owned.id
    billingState.cancellation = { collectionStatus: 'stopped', localStatus: 'complete', accessUntil: null }
    page.rerender(<PlanPage {...props} />)
    expect(details.getByText(pt.billingCancellationConfirmed)).toBeTruthy()
    expect(details.queryByText(/Acesso até/)).toBeNull()
    fireEvent.click(details.getByRole('button', { name: pt.billingCancelSubscription }))
    expect(props.reviewSubscriptionAction).toHaveBeenCalledWith('cancel')
  })

  it.each(['month', 'quarter', 'year'] as const)('offers all other cycles and tiers from a %s subscription', (interval) => {
    const { props, state } = fixture('en')
    const prices = { month: 4900, quarter: 14700, year: 49000 }
    const owned: Subscription = { ...subscription(), billing: { amountMinor: prices[interval], interval, currency: 'USD' } }
    const cycles = ['month', 'quarter', 'year'] as const
    const changeCatalog = cycles.flatMap(period => [pro, max].map(p => ({
      ...p, currency: 'USD', interval: period, priceCents: prices[period],
    })))
    state.plans = { subscriptions: [owned], catalog: [pro, max], changeCatalog }
    render(<PlanPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: en.billingChangePlan }))
    const dialog = within(screen.getByRole('dialog', { name: en.billingChangePlan }))
    for (const target of changeCatalog) {
      const name = new RegExp(`${target.name} / ${target.interval}`)
      if (target.id === owned.planId && target.interval === interval) {
        expect(dialog.queryByRole('button', { name })).toBeNull()
        continue
      }
      fireEvent.click(dialog.getByRole('button', { name }))
      expect(props.previewPlanChange).toHaveBeenLastCalledWith(owned.id, target, false)
    }
    expect(props.previewPlanChange).toHaveBeenCalledTimes(5)
  })

  it('reviews an immediate cycle change with unused-time credit and no charge today', () => {
    const { props, state, billingState } = fixture('en')
    const owned: Subscription = { ...subscription(), billing: { amountMinor: 14700, currency: 'USD', interval: 'quarter' } }
    const monthly = { ...pro, priceCents: 4900, currency: 'USD' }
    state.plans = { subscriptions: [owned], catalog: [monthly], changeCatalog: [monthly] }
    billingState.selectedSubscription = owned.id
    billingState.changeOffer = {
      id: 'quote' as BillingQuoteId, subscriptionId: owned.id as BillingSubscriptionId, targetPlanId: monthly.id,
      interval: 'month', currency: 'USD', amountDueNowCents: 0, creditNowCents: 5550, nextRenewalAmountCents: 4900,
      nextRenewalAt: '2027-01-23T12:00:00Z', effectiveAt: '2026-12-23T12:00:00Z', expiresAt: '2026-12-23T12:10:00Z',
      undoesCancellation: false, removesConcurrencyTier: false,
    }
    render(<PlanPage {...props} />)
    const review = within(screen.getByRole('dialog', { name: en.billingChangePlan }))
    const price = (key: string) => review.getByText(key).nextElementSibling?.textContent
    expect([price(en.billingAmountNow), price(en.billingCredit), price(en.billingRenewal), price(en.billingEffective)])
      .toEqual(['$0.00', '$55.50', '$49.00 / month · Jan 23, 2027', 'Dec 23, 2026'])
    expect(props.confirmPlanChange).not.toHaveBeenCalled()
  })

  it('restores a selected plan change with all quote terms and a separate payment link', () => {
    const { props, state, billingState } = fixture()
    const owned = { ...subscription(), canRemoveTier: true }
    const candidate = { ...annual, priceCents: null, currency: null }
    state.plans = { subscriptions: [owned], catalog: [pro, candidate] }
    billingState.selectedSubscription = owned.id
    const page = render(<PlanPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: pt.billingChangePlan }))
    const dialog = within(screen.getByRole('dialog', { name: pt.billingChangePlan }))
    fireEvent.click(dialog.getByRole('checkbox', { name: pt.billingRemoveTier }))
    fireEvent.click(dialog.getByRole('button', { name: /Pro annual/ }))
    expect(props.previewPlanChange).toHaveBeenCalledExactlyOnceWith(owned.id, candidate, true)

    billingState.changeOffer = {
      id: 'quote' as BillingQuoteId, subscriptionId: owned.id as BillingSubscriptionId, targetPlanId: candidate.id,
      interval: 'year', currency: 'BRL', amountDueNowCents: 123, creditNowCents: 321,
      nextRenewalAt: '2027-12-04T12:00:00Z', effectiveAt: '2026-12-04T12:00:00Z', expiresAt: '2026-12-01T12:00:00Z',
      nextRenewalAmountCents: 10000, undoesCancellation: true, removesConcurrencyTier: true, pixMandateAmountCents: 10000,
    }
    state.plans.catalog = [pro, max]
    page.rerender(<PlanPage {...props} />)
    expect(document.activeElement?.textContent).toBe(pt.billingNewPlan)
    expect(dialog.getByText(pt.billingCredit)).toBeTruthy()
    expect(dialog.getByText(pt.billingChangeUndoCancel)).toBeTruthy()
    expect(dialog.getByText(pt.billingChangeRemoveTier)).toBeTruthy()
    expect(dialog.getByText(pt.billingPixMandate.replace('{amount}', 'R$ 100,00'))).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: pt.billingChooseAnotherPlan }))
    expect(props.reviewSubscriptionAction).toHaveBeenLastCalledWith(null)
    fireEvent.click(dialog.getByRole('button', { name: pt.billingConfirmChange }))
    expect(props.confirmPlanChange).toHaveBeenCalledOnce()
    const url = 'https://card.example.invalid/change'
    billingState.changeOffer = null
    billingState.change = { id: 'change' as PlanChangeId, status: 'requires_action', effectiveAt: null, url }
    billingState.busy = true
    page.rerender(<PlanPage {...props} />)
    expect(dialog.getByRole('status', { name: pt.loading })).toBeTruthy()
    expect(dialog.getByRole('button', { name: pt.billingContinuePayment }).hasAttribute('disabled')).toBe(true)
    billingState.busy = false
    page.rerender(<PlanPage {...props} />)
    fireEvent.click(dialog.getByRole('button', { name: pt.refresh }))
    fireEvent.click(dialog.getByRole('button', { name: pt.billingContinuePayment }))
    expect(props.refreshBilling).toHaveBeenCalledOnce()
    expect(props.openBillingLink).toHaveBeenCalledExactlyOnceWith(url)
    billingState.change = { ...billingState.change, status: 'failed', url: null }
    billingState.busy = true
    page.rerender(<PlanPage {...props} />)
    expect(dialog.getByRole('status', { name: pt.loading })).toBeTruthy()
    expect(dialog.getByRole('button', { name: /Max/ }).hasAttribute('disabled')).toBe(true)
  })

  it('retains focus in a review opened from outside its historical subscription panel', () => {
    const { props, billingState } = fixture()
    const owned = subscription('canceled')
    billingState.selectedSubscription = owned.id
    billingState.reviewingChange = true
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
    const panel = (expanded: boolean) => <SubscriptionPanel {...props} state={billingState} locale="pt"
      subscription={owned} statusLabel={pt.canceled} catalog={[max]} expanded={expanded} />
    const page = render(panel(true))
    const details = within(screen.getByRole('region', { name: owned.name }))
    const dialog = within(screen.getByRole('dialog', { name: pt.billingChangePlan }))
    expect(dialog.getByRole('button', { name: /Max/ })).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: pt.close }))
    expect(props.reviewSubscriptionAction).toHaveBeenLastCalledWith(null)
    expect(document.activeElement).toBe(details.getByRole('heading'))
    billingState.reviewingChange = false
    page.rerender(panel(false))
    expect(screen.queryByRole('dialog')).toBeNull()
    page.rerender(panel(true))
    expect(document.activeElement).toBe(details.getByRole('heading'))
  })

  it.each([
    ['completed', 'billingChangeComplete', 'positive'], ['failed', 'billingChangeFailed', 'attention'],
  ] as const)('renders a %s change alongside the existing read-only price', (status, message, tone) => {
    const { props, billingState } = fixture()
    const owned = { ...subscription('canceled'), canUpgrade: false }
    billingState.selectedSubscription = owned.id
    billingState.change = { id: 'settled-change' as PlanChangeId, status, effectiveAt: null, url: null }
    render(<SubscriptionPanel {...props} state={billingState} locale="pt" subscription={owned}
      statusLabel={pt.canceled} catalog={[max]} expanded />)
    const details = within(screen.getByRole('region', { name: owned.name }))
    expect(details.getByText(pt[message]).closest('[role=status]')?.getAttribute('data-tone')).toBe(tone)
    expect(details.getByText(/249,00/).textContent).toContain(pt.monthly)
  })

  it('shows the plan details when billing actions are unavailable', () => {
    const { props, state } = fixture()
    const access = { ...subscription('active', 'Ultra'), canUpgrade: false, billing: null }
    state.plans!.subscriptions = [access]
    render(<PlanPage {...props} />)
    const details = within(screen.getByRole('region', { name: 'Ultra' }))
    expect(details.getByRole('heading', { name: 'Ultra', level: 2 })).toBeTruthy()
    expect(details.getByText('Ativo')).toBeTruthy()
    expect(details.getByText(pt.billingPeriodEnd)).toBeTruthy()
    expect(details.getByText(pt.billingNoActions)).toBeTruthy()
    expect(details.queryByRole('button', { name: pt.billingCancelSubscription })).toBeNull()
    expect(screen.queryByRole('combobox', { name: pt.yourSubscriptions })).toBeNull()
  })

  it('shows invoices and cancellation access only for the selected subscription', () => {
    const { props, state, billingState } = fixture()
    const owned = state.plans!.subscriptions[0]!
    owned.permissions = { cancel: true, reactivate: false, invoices: true, paymentMethod: true }
    billingState.selectedSubscription = owned.id
    billingState.lifecycle = 'cancel'
    billingState.invoices = [{
      id: 'invoice', number: '001', created: '2026-11-04T12:00:00Z',
      amountDue: 24900, amountPaid: 24900, status: 'paid', currency: 'BRL', url: null,
    }]
    const view = render(<PlanPage {...props} />)
    const cancellation = within(screen.getByRole('dialog', { name: pt.billingCancelSubscription }))
    expect(cancellation.getByText(/Acesso até/)).toBeTruthy()
    expect(screen.queryByText(pt.billingInvoicePaid)).toBeNull()
    fireEvent.click(cancellation.getByRole('button', { name: pt.billingConfirmCancel }))
    expect(props.updateSubscription).toHaveBeenCalledWith(owned.id)
    billingState.lifecycle = null
    view.rerender(<PlanPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: pt.billingInvoices }))
    const invoices = within(screen.getByRole('dialog', { name: pt.billingInvoices }))
    expect(invoices.getByText(pt.billingInvoicePaid)).toBeTruthy()
    expect(invoices.queryByRole('button', { name: pt.billingPayInvoice })).toBeNull()
  })

  it('quotes plan changes from the subscription dialog without opening a provider page', () => {
    const { props, state, billingState } = fixture()
    const owned = state.plans!.subscriptions[0]!
    const lite = plan('Lite', 9900)
    state.plans!.catalog.push(lite)
    billingState.selectedSubscription = owned.id
    render(<PlanPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: pt.billingChangePlan }))
    const dialog = within(screen.getByRole('dialog', { name: pt.billingChangePlan }))
    fireEvent.click(dialog.getByRole('button', { name: /Lite.*Uso limitado/ }))
    expect(props.previewPlanChange).toHaveBeenCalledWith(owned.id, lite, false)
    expect(props.openBillingLink).not.toHaveBeenCalled()
  })

  it('keeps a plan change opened from the catalog visible through scheduled confirmation', () => {
    const { props, state, billingState } = fixture()
    const owned = state.plans!.subscriptions[0]!
    billingState.selectedSubscription = owned.id
    billingState.reviewingChange = true
    billingState.changeOffer = {
      id: 'quote' as BillingQuoteId, subscriptionId: owned.id as BillingSubscriptionId, targetPlanId: max.id,
      interval: 'month', currency: 'BRL', amountDueNowCents: 0, creditNowCents: 0,
      nextRenewalAt: '2026-12-04T12:00:00Z', effectiveAt: '2026-12-04T12:00:00Z', expiresAt: '2026-12-01T12:00:00Z',
      nextRenewalAmountCents: max.priceCents, undoesCancellation: false, removesConcurrencyTier: false,
    }
    const view = render(<PlanPage {...props} />)
    const dialog = within(screen.getByRole('dialog', { name: pt.billingChangePlan }))
    expect(dialog.getByText(/Novo plano · Max/)).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: pt.billingConfirmChange }))
    expect(props.confirmPlanChange).toHaveBeenCalledOnce()
    billingState.changeOffer = null
    billingState.change = { id: 'change' as PlanChangeId, status: 'scheduled', effectiveAt: '2026-12-04T12:00:00Z', url: null }
    view.rerender(<PlanPage {...props} />)
    expect(dialog.getByText(/Troca de plano agendada/)).toBeTruthy()
    expect(props.openBillingLink).not.toHaveBeenCalled()
  })

  it('keeps a subscription mutation unavailable while its original response is reconciled', () => {
    const { props, state, billingState } = fixture()
    const owned = state.plans!.subscriptions[0]!
    owned.permissions = { cancel: true, reactivate: false, invoices: true, paymentMethod: true }
    billingState.selectedSubscription = owned.id
    billingState.lifecycleProgress = { action: 'cancel', status: 'unconfirmed', cancellation: null }
    render(<PlanPage {...props} />)
    const details = within(screen.getByRole('region', { name: owned.name }))
    expect(details.getByText(pt.billingUpdateUnconfirmed)).toBeTruthy()
    expect(details.queryByRole('button', { name: pt.billingCancelSubscription })).toBeNull()
    expect(details.getByRole('button', { name: pt.billingInvoices })).toBeTruthy()
    fireEvent.click(details.getByRole('button', { name: pt.refresh }))
    expect(props.refreshBilling).toHaveBeenCalledOnce()
  })

  it('changes the selected subscription card and shows the server-confirmed outcome', () => {
    const { props, state, billingState } = fixture()
    const owned = state.plans!.subscriptions[0]!
    owned.permissions = { cancel: true, reactivate: false, invoices: true, paymentMethod: true, cardUpdate: true }
    billingState.selectedSubscription = owned.id
    const screenView = render(<PlanPage {...props} />)
    const details = within(screen.getByRole('region', { name: owned.name }))
    const trigger = details.getByRole('button', { name: pt.billingChangeCard })
    trigger.focus()
    fireEvent.click(trigger)
    expect(props.updateBillingCard).not.toHaveBeenCalled()
    const dialog = within(screen.getByRole('dialog', { name: pt.billingChangeCard }))
    fireEvent.click(dialog.getByRole('button', { name: pt.billingOpenStripe }))
    expect(props.updateBillingCard).toHaveBeenCalledWith(owned.id)
    billingState.cardUpdate = { id: '00000000-0000-4000-8000-000000000040', status: 'pending', url: null }
    screenView.rerender(<PlanPage {...props} />)
    expect(dialog.getByText(pt.billingCardUpdatePending)).toBeTruthy()
    expect(dialog.queryByText(pt.billingCardUpdated)).toBeNull()
    expect(dialog.getByRole('button', { name: pt.billingOpenStripe })).toBeTruthy()
    billingState.cardUpdate = { ...billingState.cardUpdate, status: 'confirmed' }
    screenView.rerender(<PlanPage {...props} />)
    expect(dialog.getByText(pt.billingCardUpdated)).toBeTruthy()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: pt.billingChangeCard })).toBeNull()
    expect(dialog.getByText(pt.billingCardUpdated).closest('[inert]')).not.toBeNull()
    expect(document.activeElement).toBe(trigger)
    fireEvent.click(trigger)
    const reopened = within(screen.getByRole('dialog', { name: pt.billingChangeCard }))
    expect(reopened.queryByText(pt.billingCardUpdated)).toBeNull()
    expect(reopened.getByRole('button', { name: pt.billingOpenStripe })).toBeTruthy()
  })

  it('opens the native card form once and waits for the server after submission', () => {
    const { props, state, billingState } = fixture()
    const owned = state.plans!.subscriptions[0]!
    owned.permissions = { cancel: true, reactivate: false, invoices: true, paymentMethod: true, cardUpdate: true }
    billingState.selectedSubscription = owned.id
    vi.stubGlobal('__VERBOO_DESKTOP__', { openCardSetup: vi.fn() })
    const view = render(<PlanPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: pt.billingChangeCard }))
    const modal = within(screen.getByRole('dialog', { name: pt.billingChangeCard }))
    expect(props.updateBillingCard).toHaveBeenCalledWith(owned.id, expect.objectContaining({ title: pt.billingChangeCard }))
    expect(modal.queryByRole('button', { name: pt.billingOpenStripe })).toBeNull()

    billingState.cardUpdate = { id: 'fake-operation', status: 'pending', url: null }
    billingState.busy = true
    view.rerender(<PlanPage {...props} />)
    expect(modal.getByRole('status', { name: pt.loading })).toBeTruthy()
    expect(modal.getByRole('button', { name: pt.billingContinueCardUpdate }).hasAttribute('disabled')).toBe(true)
    billingState.busy = false
    billingState.cardAwaitingConfirmation = true
    view.rerender(<PlanPage {...props} />)
    expect(modal.getByText(pt.billingProcessing)).toBeTruthy()
    expect(modal.queryByText(pt.billingCardUpdated)).toBeNull()
    expect(props.updateBillingCard).toHaveBeenCalledOnce()
    expect(props.openBillingLink).not.toHaveBeenCalled()
    fireEvent.click(modal.getByRole('button', { name: pt.refresh }))
    expect(props.updateBillingCard).toHaveBeenCalledTimes(2)
    billingState.cardAwaitingConfirmation = false
    billingState.cardUpdate.status = 'expired'
    view.rerender(<PlanPage {...props} />)
    expect(modal.getByText(pt.billingCardUpdateExpired).closest('[role=status]')?.getAttribute('data-tone')).toBe('attention')
  })

  it('manages the matching current subscription from an unpriced offer with several periods', () => {
    const { props, state } = fixture()
    const older: Subscription = {
      ...subscription('active'), id: 'yearly', billing: { amountMinor: 1_000, currency: 'BRL', interval: 'year' },
    }
    const unpaid = { ...subscription('unpaid'), id: 'unpaid-copy' }
    const current = { ...subscription('trialing'), id: 'current-monthly' }
    state.plans = {
      subscriptions: [older, unpaid, current],
      catalog: [{ ...pro, priceCents: null, currency: null, unavailable: true }],
    }
    render(<PlanPage {...props} />)
    const manage = screen.getByRole('button', { name: 'Gerenciar assinatura: Pro' })
    fireEvent.click(manage)
    expect(props.manageSubscription).toHaveBeenCalledExactlyOnceWith(current)
    expect(props.choosePurchase).not.toHaveBeenCalled()
    fireEvent.change(screen.getByRole('combobox', { name: pt.yourSubscriptions }), { target: { value: 'retired-option' } })
    expect(props.manageSubscription).toHaveBeenCalledOnce()
  })

  it('displays confirmed access dates in read-only history and closes the same details row', () => {
    const { props, state, billingState } = fixture()
    const until = '2026-12-20T12:00:00Z'
    const expired: Subscription = {
      ...subscription('incomplete_expired', 'Expired annual'), canUpgrade: false,
      billing: { amountMinor: 1_119, currency: 'BRL', interval: 'year' }, renewsAt: null,
      permissions: { invoices: false, cancel: false, reactivate: false, paymentMethod: false },
      cancellation: { collectionStatus: 'stopped', localStatus: 'complete', accessUntil: until },
    }
    const archived: Subscription = {
      ...subscription('canceled', 'Legacy access'), billing: null, renewsAt: null, canUpgrade: false,
      permissions: expired.permissions!,
      cancellation: { collectionStatus: 'stopped', localStatus: 'pending', accessUntil: until },
    }
    state.plans = { subscriptions: [expired, archived], catalog: [] }
    const view = render(<PlanPage {...props} />)
    const history = screen.getByRole('button', { name: new RegExp(pt.subscriptionHistory) })
    fireEvent.click(history)
    const trigger = screen.getByRole('button', { name: 'Ver detalhes da assinatura: Expired annual' })
    const annual = within(trigger.closest('article')!)
    expect(annual.getByText(pt.planExpired)).toBeTruthy()
    expect(annual.getByText(pt.yearly)).toBeTruthy()
    expect(annual.getByText(pt.ends).nextElementSibling?.querySelector('time')?.dateTime).toBe(until)
    const legacy = screen.getByRole('button', { name: 'Ver detalhes da assinatura: Legacy access' })
    expect(legacy.closest('article')?.querySelector('dl')).toBeNull()
    fireEvent.click(trigger)
    expect(props.manageSubscription).toHaveBeenLastCalledWith(expired)
    billingState.selectedSubscription = expired.id
    view.rerender(<PlanPage {...props} />)
    fireEvent.click(trigger)
    expect(props.manageSubscription).toHaveBeenLastCalledWith(null)
    expect(document.activeElement).toBe(trigger)
    fireEvent.click(history)
    expect(history.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(history)
  })

  it('keeps optional limits and remaining models tied to the plan that published them', () => {
    const { props, state } = fixture()
    const detailed: Plan = {
      ...plan('Detailed plan', 1_000), apiAccessEnabled: true, apiRateLimitRpm: 0, concurrentRequests: 0,
      models: ['A', 'B', 'C', 'D', 'E'].map(name => ({ name: `Model ${name}`, temporary: name === 'D' })),
    }
    const none: Plan = { ...plan('No models', 2_000), models: [], apiAccessEnabled: false, structuredOutputEnabled: false }
    state.plans = { subscriptions: [], catalog: [detailed, none] }
    const view = render(<PlanPage {...props} />)
    const details = screen.getByRole('heading', { name: detailed.name }).closest('article')!
    expect(within(details).getByText(/Model D/).textContent).toContain(pt.planModelTemporary)
    expect(within(details).getByText('Model E')).toBeTruthy()
    expect(within(details).queryByText(/0 requisições/)).toBeNull()
    const empty = view.container.querySelector('[data-plan-id="No models"]')
    expect(empty?.textContent).toContain(pt.planFeatureApi)
    expect(empty?.textContent).toContain(pt.planFeatureStructuredOutput)
    expect(empty?.textContent).not.toContain(pt.planIncludedModels)
  })

  it('restores focus to the selected catalog offer when closing a checkout preview', () => {
    const { props, billingState } = fixture()
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
    const view = render(<PlanPage {...props} />)
    const active = screen.getByRole('button', { name: pt.choosePlanNamed.replace('{name}', max.name) })
    fireEvent.click(active)
    billingState.selectedPlan = max
    view.rerender(<PlanPage {...props} />)
    const checkout = within(screen.getByRole('region', { name: /Compra do plano/ }))
    fireEvent.click(checkout.getByRole('button', { name: pt.close }))
    expect(props.closePurchase).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(active)
  })

  it('shows an outstanding subscription change as pending even before opening its billing panel', () => {
    const { props, state } = fixture()
    const owned: Subscription = { ...subscription(), activeChangeId: 'change-in-progress' as PlanChangeId }
    state.plans = { subscriptions: [owned], catalog: [pro] }
    render(<PlanPage {...props} />)
    expect(within(screen.getByRole('region', { name: owned.name })).getByText(pt.billingProcessing)).toBeTruthy()
  })

  it.each(['pt', 'en', 'zh'])('localizes the comparison and billing controls in %s', (locale) => {
    const { props, state } = fixture(locale)
    state.plans!.catalog.push(annual)
    const view = render(<PlanPage {...props} />)
    expect(view.container.textContent).toMatchSnapshot()
  })
})
