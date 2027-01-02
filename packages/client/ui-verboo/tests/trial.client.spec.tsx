// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { PlanId, TrialId, TrialOfferId, TrialAttemptId } from '@deepseek-ai/dsh-api-verboo-product/types'
import { TrialModal, TrialDock, TrialGauge, TrialPromptNotice } from '../src/client/Trial.tsx'
import { TrialModel, type TrialSnapshot } from '../src/client/trial-model.ts'
import type { OpenAiStatus, PreferenceSnapshot } from '../src/client/contracts.ts'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { ProductSnapshot } from '../src/client/model.ts'
import type { AccountProfile } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountCredentialRevision } from '@deepseek-ai/dsh-deepseek-account/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { DesktopComposerNotice } from '../src/client/StaminaUpgrade.tsx'
import { en, pt, zh } from '../src/client/locales.ts'
afterEach(() => { cleanup(); sessionStorage.clear() })
function fixture(locale = 'pt') {
  const state: TrialSnapshot = {
    notices: [{ id: 'trial' as TrialId, groupId: 'pro' as never, source: 'free_tokens', state: 'ended', tokensRemaining: 0, tokenLimit: 5000000 }],
    open: true,
    loading: false,
    stale: false,
    quoting: false,
    paying: false,
    error: null,
    payment: null,
    offer: {
      id: 'quote' as TrialOfferId,
      paymentMethod: 'card',
      pixAvailable: true,
      planId: 'pro' as never,
      name: 'Pro',
      amountMinor: 6900,
      renewalAmountMinor: 6900,
      currency: 'USD',
      interval: 'month',
      expiresAt: new Date(Date.now() + 300000).toISOString(),
      card: { brand: 'visa', last4: '4242' },
      methods: ['card'],
    },
  }
  const dictionary = locale === 'pt' ? pt : locale === 'zh' ? zh : en
  const product: ProductSnapshot = {
    view: null,
    profile: { id: 'owner' } as AccountProfile,
    profilePreviouslyVerified: true,
    initialized: true,
    accountFailed: false,
    actionFailed: null,
    starting: false,
    connections: null,
    plansFailed: false,
    connectionsFailed: false, servers: null, serversFailed: false,
    loadingPlans: false,
    loadingConnections: false,
    busy: null,
    handoff: null,
    handoffUntil: 0,
    connectedTarget: null,
    feedback: null,
    modelFailed: false,
    initializingModel: false,
    browserBlocked: false,
    navigationFailed: false,
    authorizationIds: [],
    mcpServers: null,
    loadingMcp: false,
    mcpFailed: false,
    mcpProbe: null,
    probingMcp: false,
    mcpError: null,
    plans: {
      subscriptions: [],
      catalog: [
        {
          id: 'lite' as PlanId,
          slug: 'lite',
          name: 'Lite',
          description: 'For occasional use',
          currency: 'USD',
          priceCents: 2000,
          interval: 'month',
        },
        {
          id: 'max' as PlanId,
          slug: 'max',
          name: 'Max',
          description: 'More parallel projects',
          currency: 'USD',
          priceCents: 12900,
          interval: 'month',
        },
        {
          id: 'pro' as PlanId,
          slug: 'pro',
          name: 'Pro',
          description: 'Daily coding projects',
          currency: 'USD',
          priceCents: 6900,
          interval: 'month',
        },
      ],
    },
  }
  type TrialFixture = ComponentProps<typeof TrialModal> & Pick<ComponentProps<typeof TrialDock>, 'useStaminaModel' | 'beginTrialComposerCta'>
  const props: TrialFixture = {
    useTrial: <T,>(select: (s: TrialSnapshot) => T): T => select(state),
    useProduct: <T,>(select: (s: typeof product) => T): T => select(product),
    useStaminaModel: <T,>(select: (s: { current: null }) => T): T => select({ current: null }),
    useNavigation: <T,>(select: (s: readonly { id: MainPanelId; label: string }[]) => T): T =>
      select([]),
    useExternalStatus: <T,>(select: (s: OpenAiStatus) => T): T => select({ signedIn: false }),
    useClaudeStatus: <T,>(select: (s: { connected: boolean; installed: boolean }) => T): T =>
      select({ connected: false, installed: true }),
    usePreferences: <T,>(select: (s: PreferenceSnapshot) => T): T =>
      select({
        theme: 'system', locale, languages: [], fontSizes: { text: 14, code: 13, terminal: 13 },
        conversationWidth: 'standard', canSetConversationWidth: true,
      }),
    t: ((key: string, params: Record<string, string> = {}) =>
      (dictionary as Record<string, string>)[key]?.replace(/\{(\w+)\}/g, (_, name: string) => params[name] ?? name) ??
      key) as TrialFixture['t'],
    selectTrialGroup: vi.fn(),
    beginTrialComposerCta: vi.fn(),
    trackTrialModalShown: vi.fn(),
    trackTrialModalPlansClicked: vi.fn(),
    start: vi.fn(),
    reopen: vi.fn(),
    cancel: vi.fn(),
    retryAccount: vi.fn(),
    getProfileSettings: vi.fn(),
    updateProfileSettings: vi.fn(),
    updateAccountPassword: vi.fn(),
    signOutAll: vi.fn(),
    signOut: vi.fn(async () => true),
    startSession: vi.fn(),
    openSession: vi.fn(),
    openWorkspace: vi.fn(),
    addProject: vi.fn(async () => undefined),
    renameProject: vi.fn(async () => undefined),
    removeProject: vi.fn(async () => undefined),
    sessionMenu: vi.fn(),
    selectPanel: vi.fn(),
    toggleSidebar: vi.fn(),
    loadConnections: vi.fn(),
    beginOpenAiSignIn: vi.fn(async () => undefined),
    completeOpenAiSignIn: vi.fn(async () => false),
    openAiStatus: vi.fn(async () => ({ signedIn: false })),
    signOutOpenAi: vi.fn(async () => undefined),
    refreshSubscriptionUsage: vi.fn(),
    openOpenAiDialog: vi.fn(),
    closeOpenAiDialog: vi.fn(),
    openClaudeDialog: vi.fn(),
    refreshStamina: vi.fn(),
    refreshServerUsage: vi.fn(),
    connect: vi.fn(async () => true),
    reopenConnection: vi.fn(),
    disconnect: vi.fn(async () => true),
    loadMcpServers: vi.fn(),
    serverMcp: vi.fn(async () => []),
    saveMcpServer: vi.fn(async () => true),
    deleteMcpServer: vi.fn(async () => true),
    setMcpEnabled: vi.fn(async () => true),
    probeMcpServer: vi.fn(async () => true),
    signInMcpServer: vi.fn(async () => true),
    setMcpToken: vi.fn(async () => true),
    signOutMcpServer: vi.fn(async () => true),
    clearMcpProbe: vi.fn(),
    billing: vi.fn(),
    dismiss: vi.fn(),
    setTheme: vi.fn(),
    setFontSize: vi.fn(),
    setConversationWidth: vi.fn(),
    openShortcuts: vi.fn(),
    setLocale: vi.fn(),
    retryModel: vi.fn(),
    help: vi.fn(),
    loadPlans: vi.fn(),
    showTrial: vi.fn(),
    closeTrial: vi.fn(),
    quoteTrial: vi.fn(),
    confirmTrial: vi.fn(),
    refreshTrial: vi.fn(),
    reopenTrial: vi.fn(),
  }
  return { state, props, product }
}
it('shows the upgrade only for a focused session with a confirmed reading and reports visible actions', () => {
  const { product, props, state } = fixture()
  const sessionId = 'fixture-session' as SessionId
  const groupId = 'pro' as PlanId
  product.view = { status: 'credential-stored', attempt: null, credentialRevision: 'fixture' as AccountCredentialRevision,
    links: { usageUrl: '', topUpUrl: '' } }
  const subscription = {
    id: 'fixture-pro', planId: groupId, name: 'Pro', slug: 'pro', status: 'active', renewsAt: null,
    canUpgrade: true, cancelAtEnd: false, billing: { amountMinor: 6900, currency: 'USD', interval: 'month' as const },
  }
  const plan = product.plans!.catalog.find(row => row.slug === 'max')!
  product.plans!.subscriptions = [subscription]
  state.notices = []
  const save = vi.fn()
  const observe = vi.fn()
  const open = vi.fn()
  const dismiss = vi.fn()
  const offer = { id: 'display', sessionId, key: JSON.stringify(['dsh-resource://verboo-stamina/fixture/owner', subscription.id, plan.id]) }
  let presentation: typeof offer | null = null
  let focused = false
  let writable = false
  const reading = { groupId, groupName: 'Pro', remainingPercent: 0, nextOutputTps: 5, recovering: false,
    fullAt: null, accountingPending: false, asOf: '2026-11-04T15:00:00Z' }
  let status = 'live'
  const renderNotice = () => {
    const input = {
      ...props, staminaSession: sessionId, setTrialPromptBlock: vi.fn(),
      useStaminaPanes: select => select({
        layout: { version: 1, root: { kind: 'pane', id: 'pane', sessionId }, focused: 'pane' },
        references: new Map([['pane', { sessionId: focused ? sessionId : null } as import('@deepseek-ai/dsh-api-session-controller/client').SessionReference]]),
        restoring: false, choosing: null, busy: null, failure: null, focusRequest: null,
      }),
      useStaminaModel: select => select({ current: { provider: 'deepseek-account', model: 'pro/flash' } }),
      useUpgradeSettings: select => select({ revision: 1, writable }),
      useUpgradePresentation: select => select(presentation),
      useResource: () => ({ status, value: [reading], failure: undefined }),
      saveStaminaUpgradeReading: save, observeStaminaUpgrade: observe, dismissStaminaUpgrade: dismiss, openStaminaUpgrade: open,
    } as ComponentProps<typeof DesktopComposerNotice>
    return <DesktopComposerNotice {...input} />
  }
  let intersect: ((value: boolean) => void) | undefined
  const disconnect = vi.fn()
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly report: (entries: Pick<IntersectionObserverEntry, 'isIntersecting' | 'intersectionRatio'>[]) => void) {}
    observe() {
      intersect = (visible) => { this.report([{ isIntersecting: visible, intersectionRatio: visible ? 1 : 0 }]) }
    }
    disconnect = disconnect
  })
  try {
    const view = render(renderNotice())
    expect(save).not.toHaveBeenCalled()
    writable = true
    view.rerender(renderNotice())
    expect(save).not.toHaveBeenCalled()
    focused = true
    reading.accountingPending = true
    view.rerender(renderNotice())
    reading.accountingPending = false
    status = 'failed'
    view.rerender(renderNotice())
    expect(save).not.toHaveBeenCalled()
    status = 'live'
    view.rerender(renderNotice())
    expect(save).toHaveBeenCalledExactlyOnceWith('dsh-resource://verboo-stamina/fixture/owner', offer.key, groupId, 0)
    presentation = { ...offer, sessionId: 'other-session' as SessionId }
    view.rerender(renderNotice())
    expect(view.container.textContent).toBe('')
    presentation = offer
    view.rerender(renderNotice())
    intersect?.(false)
    intersect?.(true)
    expect(observe).not.toHaveBeenCalled()
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(observe).toHaveBeenCalledExactlyOnceWith(offer.id)
    fireEvent.click(screen.getByRole('button', { name: 'Fazer upgrade' }))
    expect(open).toHaveBeenCalledWith('dsh-resource://verboo-stamina/fixture/owner', offer.key, offer.id, { subscription, plan })
    fireEvent.click(screen.getByRole('button', { name: pt.staminaUpgradeDismiss }))
    expect(dismiss).toHaveBeenCalledWith(offer.id)
    reading.remainingPercent = 50
    view.rerender(renderNotice())
    expect(view.container.textContent).toBe('')
    expect(disconnect).toHaveBeenCalledOnce()
    product.view = null
    view.rerender(renderNotice())
    product.view = { status: 'credential-stored', attempt: null, credentialRevision: 'fixture' as AccountCredentialRevision,
      links: { usageUrl: '', topUpUrl: '' } }
    product.plansFailed = true
    view.rerender(renderNotice())
    expect(view.container.textContent).toBe('')
  } finally {
    visibility.mockRestore()
    vi.unstubAllGlobals()
  }
})

describe('trial conversion interface', () => {
  it('opens the Boo offer before fetching plans, with a dismissible subscription invitation', () => {
    const f = fixture()
    const view = render(<TrialModal {...f.props} />)
    const dialog = screen.getByRole('dialog', { name: 'Você não precisa parar por aqui.' })
    expect(dialog.querySelector('[data-verboo-trial-mascot]')).not.toBeNull()
    expect(dialog.textContent).toContain('Seu trial gratuito acabou. Escolha um plano e continue de onde parou com o Verboo Code.')
    expect(f.props.loadPlans).not.toHaveBeenCalled()
    expect(f.props.quoteTrial).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: pt.trialLater }))
    expect(f.props.closeTrial).toHaveBeenCalledOnce()
    f.state.open = false
    view.rerender(<TrialModal {...f.props} />)
    f.state.open = true
    f.state.offer = null
    view.rerender(<TrialModal {...f.props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ver planos' }))
    expect(f.props.loadPlans).toHaveBeenCalledOnce()
    expect(f.props.quoteTrial).toHaveBeenCalledWith('max')
    expect(f.props.confirmTrial).not.toHaveBeenCalled()
  })
  it.each(['pt', 'en', 'zh'])('shows USD prices, masked card, comparison and explicit authorization in %s', (locale) => {
    const f = fixture(locale)
    render(<TrialModal {...f.props} />)
    fireEvent.click(screen.getByRole('button', { name: (locale === 'pt' ? pt : locale === 'zh' ? zh : en).trialUpgrade }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('USD')
    expect(dialog.textContent).toContain('4242')
    expect(dialog.textContent).toContain('Daily coding projects')
    expect(dialog.textContent).toContain('More parallel projects')
    expect(f.props.confirmTrial).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(f.props.closeTrial).toHaveBeenCalledOnce()
  })
  it('marks Max as recommended and Lite as limited, and only offers card payment', () => {
    const f = fixture()
    render(<TrialModal {...f.props} />)
    fireEvent.click(screen.getByRole('button', { name: pt.trialUpgrade }))
    expect(screen.getByRole('button', { name: /^Max\s*Recomendado/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Lite\s*Limitado/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Pix/ })).toBeNull()
    expect(f.props.confirmTrial).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Confirmar e pagar/ }))
    expect(f.props.confirmTrial).toHaveBeenCalledWith('card')
  })
  it('retries the chosen plan after a quote fails', () => {
    const f = fixture()
    const view = render(<TrialModal {...f.props} />)
    fireEvent.click(screen.getByRole('button', { name: pt.trialUpgrade }))
    fireEvent.click(screen.getByRole('button', { name: /^Lite/ }))
    f.state.offer = null
    f.state.error = 'quote'
    view.rerender(<TrialModal {...f.props} />)
    fireEvent.click(screen.getByRole('button', { name: pt.retry }))
    expect(f.props.quoteTrial).toHaveBeenLastCalledWith('lite')
    expect(f.props.confirmTrial).not.toHaveBeenCalled()
  })
  it('offers recovery without another payment button while confirmation is pending', () => {
    const f = fixture()
    f.state.payment = { status: 'requires_action', attemptId: 'original' as TrialAttemptId, url: 'https://checkout.stripe.com/original' }
    render(<TrialModal {...f.props} />)
    expect(screen.queryByRole('button', { name: /Confirmar e pagar/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retomar pagamento' }))
    expect(f.props.reopenTrial).toHaveBeenCalledOnce()
  })
  it('shows the same gauge and plans entry from the first turn even without an attention notice', () => {
    const f = fixture()
    f.state.open = false
    f.state.notices = []
    f.state.freeTokenBalance = {
      groupId: 'pro' as PlanId, tokenLimit: 10_000_000, tokensRemaining: 10_000_000,
      exhausted: false, accountingBlocked: false,
    }
    render(<TrialGauge {...f.props as ComponentProps<typeof TrialGauge>} />)
    const meter = screen.getByRole('meter', { name: pt.trialFreeBalance })
    expect(meter.getAttribute('aria-valuenow')).toBe('100')
    const gauge = screen.getByRole('button', { name: pt.trialGaugeTitle })
    fireEvent.click(gauge)
    expect(screen.getByText('100% do trial')).toBeTruthy()
    fireEvent.keyDown(gauge, { key: 'Escape' })
    expect(gauge.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(gauge)
    fireEvent.click(screen.getByRole('button', { name: pt.trialViewPlans }))
    expect(f.props.selectPanel).toHaveBeenCalledWith('verboo.plan')
    expect(f.props.showTrial).not.toHaveBeenCalled()
  })

  it('uses the web conversion stages and keeps each dismissal scoped to the grant and stage', () => {
    const f = fixture()
    const balance = {
      groupId: 'pro' as PlanId, subscriptionId: 'grant' as TrialId, tokenLimit: 100, tokensRemaining: 60,
      exhausted: false, accountingBlocked: false,
    }
    f.state.notices = []
    f.state.freeTokenBalance = balance
    const composer = (trialSessionId = 'reopened') =>
      <TrialDock {...f.props as ComponentProps<typeof TrialDock>} trialSessionId={trialSessionId} />
    const view = render(composer())
    expect(screen.queryByRole('complementary')).toBeNull()
    f.state.revisitedSession = 'reopened'
    view.rerender(composer())
    expect(screen.getByText(pt.trialRevisitedText)).toBeTruthy()
    view.rerender(composer('another'))
    expect(screen.queryByText(pt.trialRevisitedText)).toBeNull()
    balance.tokensRemaining = 50
    view.rerender(composer())
    expect(screen.getByText('Curtindo o Verboo Code?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: pt.trialDismissConversion }))
    expect(screen.queryByRole('complementary')).toBeNull()
    view.unmount()
    const remounted = render(composer())
    expect(screen.queryByRole('complementary')).toBeNull()
    balance.tokensRemaining = 10
    remounted.rerender(composer())
    expect(screen.getByText(pt.trialLowText)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: pt.trialLowAction }))
    expect(f.props.selectPanel).toHaveBeenCalledWith('verboo.plan')
    balance.tokensRemaining = 0
    balance.exhausted = true
    remounted.rerender(composer())
    expect(screen.getByText(pt.trialExhaustedText)).toBeTruthy()
    expect(screen.getByRole('button', { name: pt.trialExhaustedAction })).toBeTruthy()
  })

  it('opens the gauge with mouse, keyboard or touch and closes it when focus leaves', () => {
    const f = fixture()
    f.state.stale = true
    f.state.freeTokenBalance = {
      groupId: 'pro' as PlanId, subscriptionId: 'gauge-grant' as TrialId, tokenLimit: 100, tokensRemaining: 0,
      exhausted: true, accountingBlocked: false,
    }
    const trackClick = vi.fn()
    vi.mocked(f.props.beginTrialComposerCta).mockReturnValue(trackClick)
    const meter = () => <TrialGauge {...f.props as ComponentProps<typeof TrialGauge>} />
    const view = render(<>{meter()}<button type="button">Outside</button></>)
    const gauge = screen.getByRole('button', { name: pt.trialGaugeTitle })
    const outside = screen.getByRole('button', { name: 'Outside' })
    expect(gauge.getAttribute('aria-expanded')).toBe('false')
    fireEvent.keyDown(gauge, { key: 'Enter' })
    fireEvent.pointerOver(gauge, { pointerType: 'touch' })
    expect(gauge.getAttribute('aria-expanded')).toBe('false')
    fireEvent.pointerOver(gauge, { pointerType: 'mouse' })
    expect(gauge.getAttribute('aria-expanded')).toBe('true')
    fireEvent.pointerOver(gauge, { pointerType: 'mouse' })
    fireEvent.pointerOut(gauge)
    expect(gauge.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(gauge)
    fireEvent.pointerOut(gauge)
    expect(gauge.getAttribute('aria-expanded')).toBe('true')
    fireEvent.pointerDown(gauge)
    fireEvent.click(screen.getByRole('button', { name: pt.trialStale }))
    expect(f.props.refreshTrial).toHaveBeenCalledOnce()
    fireEvent.pointerDown(outside)
    expect(gauge.getAttribute('aria-expanded')).toBe('false')

    const matches = vi.spyOn(gauge, 'matches').mockReturnValueOnce(false).mockReturnValueOnce(true)
    try {
      act(() => { gauge.focus() })
      expect(gauge.getAttribute('aria-expanded')).toBe('false')
      act(() => { outside.focus(); gauge.focus() })
    } finally { matches.mockRestore() }
    expect(gauge.getAttribute('aria-expanded')).toBe('true')
    const plans = screen.getByRole('button', { name: pt.trialViewPlans })
    act(() => { plans.focus() })
    fireEvent.pointerOut(plans)
    expect(gauge.getAttribute('aria-expanded')).toBe('true')
    act(() => { outside.focus() })
    expect(gauge.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(gauge)
    fireEvent.keyDown(gauge, { key: 'Escape' })
    expect(gauge.getAttribute('aria-expanded')).toBe('false')
    fireEvent.keyDown(gauge, { key: 'Escape' })
    fireEvent.click(gauge)
    fireEvent.click(gauge)
    expect(gauge.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(gauge)
    fireEvent.click(screen.getByRole('button', { name: pt.trialViewPlans }))
    expect(f.props.beginTrialComposerCta).toHaveBeenCalledOnce()
    expect(trackClick).toHaveBeenCalledOnce()
    expect(f.props.showTrial).toHaveBeenCalledWith(true)

    f.state.paidGroupIds = ['pro' as PlanId]
    view.rerender(meter())
    expect(screen.queryByRole('meter')).toBeNull()
  })

  it('waits for a visible document before recording the gauge impression', () => {
    const f = fixture()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const click = vi.fn()
    vi.mocked(f.props.beginTrialComposerCta).mockReturnValue(click)
    try {
      render(<TrialGauge {...f.props as ComponentProps<typeof TrialGauge>} />)
      fireEvent.click(screen.getByRole('button', { name: pt.trialGaugeTitle }))
      expect(f.props.beginTrialComposerCta).not.toHaveBeenCalled()
      visibility.mockReturnValue('visible')
      fireEvent(document, new Event('visibilitychange'))
      fireEvent(document, new Event('visibilitychange'))
      fireEvent.click(screen.getByRole('button', { name: pt.trialViewPlans }))
      expect(f.props.beginTrialComposerCta).toHaveBeenCalledOnce()
      expect(click).toHaveBeenCalledOnce()
    } finally { visibility.mockRestore() }
  })

  it('preserves a positive displayed balance during a 503 accounting hold', () => {
    const f = fixture()
    f.state.notices = []
    f.state.freeTokenBalance = {
      groupId: 'pro' as PlanId, tokenLimit: 10_000_000, tokensRemaining: 497_784,
      exhausted: false, accountingBlocked: true,
    }
    render(<>
      <TrialGauge {...f.props as ComponentProps<typeof TrialGauge>} />
      <TrialDock {...f.props as ComponentProps<typeof TrialDock>} />
    </>)
    fireEvent.click(screen.getByRole('button', { name: pt.trialGaugeTitle }))
    expect(screen.getByRole('meter', { name: pt.trialFreeBalance }).getAttribute('aria-valuenow')).toBe('5')
    const gauge = screen.getByRole('button', { name: pt.trialGaugeTitle })
    expect(gauge.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 24 24')
    expect(gauge.querySelector('path[pathLength]')?.getAttribute('d')).toBe('M 2.5 17 A 9.5 9.5 0 0 1 21.5 17')
    expect(gauge.querySelector('path[pathLength]')?.getAttribute('stroke-dashoffset')).toBe('95')
    expect(gauge.querySelector('g')?.style.transform).toBe('rotate(-81deg)')
    expect(screen.getByText('5% do trial')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe(pt.trialGaugePending)
    expect(screen.queryByText(pt.trialLowText)).toBeNull()
    expect(screen.queryByText(pt.trialExhaustedAction)).toBeNull()
  })

  it('scopes trial balance to the selected plan and can dismiss with unavailable storage', () => {
    const f = fixture()
    const storage = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('Fixture storage is unavailable')
    })
    const balance = {
      groupId: 'pro' as PlanId, tokenLimit: 100, tokensRemaining: 50, exhausted: false, accountingBlocked: false,
    }
    try {
      f.state.notices = []
      f.state.freeTokenBalance = balance
      let model: string | undefined = 'max/fixture'
      const props = () => ({
        ...f.props,
        useStaminaModel: select => select({
          current: model === undefined ? null : { provider: 'deepseek-account', model },
        }),
      } as ComponentProps<typeof TrialDock>)
      const view = render(<TrialDock {...props()} />)
      expect(screen.queryByRole('complementary')).toBeNull()
      model = 'pro/fixture'
      f.state.freeTokenBalance = { ...balance, subscriptionId: 'storage-unavailable' as TrialId }
      view.rerender(<TrialDock {...props()} />)
      expect(screen.getByText(pt.trialMidpointText)).toBeTruthy()
      f.state.freeTokenBalance = balance
      view.rerender(<TrialDock {...props()} />)
      expect(screen.getByText(pt.trialMidpointText)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: pt.trialDismissConversion }))
      expect(screen.queryByRole('complementary')).toBeNull()

      model = undefined
      delete f.state.freeTokenBalance
      f.state.notices = [{ id: 'legacy' as TrialId, groupId: balance.groupId, source: 'trial', state: 'ended' }]
      view.rerender(<TrialDock {...props()} />)
      fireEvent.click(screen.getByRole('button', { name: pt.trialUpgrade }))
      expect(f.props.selectTrialGroup).toHaveBeenCalledWith(null, undefined)
    } finally { storage.mockRestore() }
  })

  it('opens the Boo invitation on a balance hold and offers plans with the current trial', () => {
    const f = fixture()
    f.state.notices[0]!.state = 'ending'
    f.state.balancePaused = true
    render(<TrialModal {...f.props} />)
    const dialog = screen.getByRole('dialog', { name: pt.trialExhaustedTitle })
    expect(within(dialog).getByText(pt.trialBalanceIntro)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: pt.trialUpgrade }))
    expect(screen.getByRole('dialog', { name: pt.trialHeadline })).toBeTruthy()
  })

  it('reports the displayed modal only when the app becomes visible', () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    try {
      const f = fixture()
      render(<TrialModal {...f.props} />)
      expect(f.props.trackTrialModalShown).not.toHaveBeenCalled()
      visibility.mockReturnValue('visible')
      document.dispatchEvent(new Event('visibilitychange'))
      expect(f.props.trackTrialModalShown).toHaveBeenCalledExactlyOnceWith(true)
    } finally {
      visibility.mockRestore()
    }
  })

  it('records a direct catalog opening without a plans CTA impression', () => {
    const f = fixture()
    f.state.openToPlans = true
    render(<TrialModal {...f.props} />)
    expect(f.props.trackTrialModalShown).toHaveBeenCalledExactlyOnceWith(false)
    expect(f.props.trackTrialModalPlansClicked).not.toHaveBeenCalled()
  })

  it('takes a paused trial without a checkout notice to the app plans page', () => {
    const f = fixture()
    f.state.notices = []
    f.state.balancePaused = true
    f.state.offer = null
    render(<TrialModal {...f.props} />)
    fireEvent.click(screen.getByRole('button', { name: pt.trialUpgrade }))
    expect(f.props.closeTrial).toHaveBeenCalledOnce()
    expect(f.props.selectPanel).toHaveBeenCalledExactlyOnceWith('verboo.plan')
    expect(f.props.trackTrialModalPlansClicked).toHaveBeenCalledOnce()
    expect(f.props.quoteTrial).not.toHaveBeenCalled()
  })

  it('keeps the exhausted shortcut and the meter empty after the trial ends', () => {
    const f = fixture()
    f.state.open = false
    const notice = f.state.notices[0]!
    const view = render(<>
      <TrialGauge {...f.props as ComponentProps<typeof TrialGauge>} />
      <TrialDock {...f.props as ComponentProps<typeof TrialDock>} />
    </>)
    expect(screen.getByText(pt.trialExhaustedText)).toBeTruthy()
    expect(screen.getByRole('meter', { name: pt.trialFreeBalance }).getAttribute('aria-valuenow')).toBe('0')
    notice.tokensRemaining = 30
    view.rerender(<TrialDock {...f.props as ComponentProps<typeof TrialDock>} />)
    expect(screen.getByText(pt.trialEnded)).toBeTruthy()
  })

  it('keeps sending available with one token left and highlights plans at confirmed exhaustion', () => {
    const f = fixture()
    f.state.open = false
    const notice = f.state.notices[0]!
    notice.state = 'ending'
    notice.tokensRemaining = 1
    const setTrialPromptBlock = vi.fn()
    const useStaminaModel: ComponentProps<typeof TrialDock>['useStaminaModel'] = select =>
      select({ current: { provider: 'deepseek-account', model: 'pro/flash' } })
    const props = { ...f.props, useStaminaModel } as ComponentProps<typeof TrialDock>
    const promptNotice = () => <TrialPromptNotice
      {...props as ComponentProps<typeof TrialPromptNotice>} setTrialPromptBlock={setTrialPromptBlock} />
    const view = render(promptNotice())
    const dock = render(<TrialDock {...props} />)
    expect(setTrialPromptBlock).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: pt.trialExhaustedAction })).toBeNull()

    notice.state = 'ended'
    notice.tokensRemaining = 0
    view.rerender(promptNotice())
    dock.rerender(<TrialDock {...props} />)
    expect(setTrialPromptBlock).toHaveBeenCalledWith(expect.any(Symbol), pt.trialExhaustedDescription)
    fireEvent.click(screen.getByRole('button', { name: pt.trialExhaustedAction }))
    expect(f.props.showTrial).toHaveBeenCalledWith(true)
    expect(f.props.selectTrialGroup).toHaveBeenCalledWith('pro', 'pro')
  })

  it('blocks Send and routes the plans action when the selected trial cannot fund a request', () => {
    const f = fixture()
    const groupId = 'pro' as PlanId
    const setTrialPromptBlock = vi.fn()
    const useStaminaModel: ComponentProps<typeof TrialDock>['useStaminaModel'] = select =>
      select({ current: { provider: 'deepseek-account', model: 'pro/flash' } })
    const props = { ...f.props, useStaminaModel, setTrialPromptBlock } as ComponentProps<typeof TrialPromptNotice>
    f.state.inferenceBlocks = [{ slug: 'pro', reason: 'balance' }]
    const view = render(<TrialPromptNotice {...props} />)
    expect(setTrialPromptBlock).toHaveBeenCalledWith(expect.any(Symbol), pt.trialBalancePaused)
    fireEvent.click(screen.getByRole('button', { name: pt.trialUpgrade }))
    expect(f.props.selectTrialGroup).toHaveBeenCalledWith(groupId, 'pro')
    expect(f.props.showTrial).toHaveBeenCalledWith(true)

    f.state.notices = []
    view.rerender(<TrialPromptNotice {...props} />)
    fireEvent.click(screen.getByRole('button', { name: pt.trialUpgrade }))
    expect(f.props.selectPanel).toHaveBeenCalledWith('verboo.plan')
    const dockProps = { ...f.props, useStaminaModel } as ComponentProps<typeof TrialDock>
    const dock = render(<TrialDock {...dockProps} />)
    expect(screen.queryByRole('meter', { name: pt.trialFreeBalance })).toBeNull()
    dock.unmount()

    f.state.inferenceBlocks = [{ slug: 'pro', reason: 'exhausted' }]
    view.rerender(<TrialPromptNotice {...props} />)
    expect(screen.queryByRole('button', { name: pt.trialUpgrade })).toBeNull()
    expect(setTrialPromptBlock).toHaveBeenLastCalledWith(expect.any(Symbol), pt.trialExhaustedDescription)

    f.state.paidGroupIds = ['max' as PlanId]
    view.rerender(<TrialPromptNotice {...props} />)
    expect(setTrialPromptBlock).toHaveBeenLastCalledWith(expect.any(Symbol))
  })

  it('opens the existing modal only after a delayed receipt confirms zero', async () => {
    const f = fixture('en')
    const account = createSnapshotStore<ProductSnapshot>({
      ...f.product,
      view: { status: 'credential-stored', attempt: null, links: { usageUrl: '', topUpUrl: '' } },
    })
    const grant = f.state.notices[0]!
    const confirmed = (tokensRemaining: number): Awaited<ReturnType<ConstructorParameters<typeof TrialModel>[0]['status']>> => ({
      ok: true,
      data: {
        asOf: new Date().toISOString(),
        trials: [{ ...grant, state: tokensRemaining === 0 ? 'ended' : 'ending', tokensRemaining }],
        freeTokenBalance: {
          groupId: grant.groupId, subscriptionId: grant.id, tokenLimit: 10_000_000,
          tokensRemaining, accountingBlocked: false, exhausted: tokensRemaining === 0,
        },
      },
    })
    const status = vi.fn()
      .mockResolvedValueOnce(confirmed(1)).mockResolvedValueOnce(confirmed(1)).mockResolvedValue(confirmed(0))
    const model = new TrialModel({
      status, offer: vi.fn(), confirm: vi.fn(), payment: vi.fn(), resume: vi.fn(), open: vi.fn(), refreshPlans: vi.fn(),
    }, account)
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    vi.useFakeTimers()
    try {
      await model.refresh()
      model.refreshAfterAnswer()
      await vi.advanceTimersByTimeAsync(1_499)
      expect(status).toHaveBeenCalledTimes(2)
      expect(model.state.getSnapshot().open).toBe(false)

      await vi.advanceTimersByTimeAsync(1)
      expect(status).toHaveBeenCalledTimes(3)
      expect(model.state.getSnapshot()).toMatchObject({ open: true, modalReason: 'tokens_exhausted' })
      model.close()
      await model.refresh()
      expect(model.state.getSnapshot().open).toBe(false)
    } finally {
      model.dispose()
      vi.useRealTimers()
      online.mockRestore()
      visibility.mockRestore()
    }
  })

  it('removes the balance hold when Max access arrives through the plans read', async () => {
    const f = fixture('en')
    const account = createSnapshotStore<ProductSnapshot>({
      ...f.product,
      view: { status: 'credential-stored', attempt: null, links: { usageUrl: '', topUpUrl: '' } },
    })
    const model = new TrialModel({
      status: async () => ({ ok: true, data: {
        asOf: new Date().toISOString(), trials: [], inferenceBlocks: [{ slug: 'pro', reason: 'balance' }],
      } }),
      offer: vi.fn(), confirm: vi.fn(), payment: vi.fn(), resume: vi.fn(), open: vi.fn(), refreshPlans: vi.fn(),
    }, account)
    await model.refresh()
    const props = {
      ...f.props,
      useTrial: <T,>(select: (state: TrialSnapshot) => T): T => select(model.state.getSnapshot()),
      useStaminaModel: select => select({ current: { provider: 'deepseek-account', model: 'pro/deepseek-v4.1-flash-1017' } }),
    } as ComponentProps<typeof TrialDock>
    const setTrialPromptBlock = vi.fn()
    const renderComposer = () => <>
      <TrialPromptNotice {...props as ComponentProps<typeof TrialPromptNotice>} setTrialPromptBlock={setTrialPromptBlock} />
      <TrialDock {...props} />
    </>
    const view = render(renderComposer())
    expect(screen.getByText(en.trialBalancePaused)).toBeTruthy()
    expect(screen.queryByRole('meter', { name: en.trialFreeBalance })).toBeNull()
    expect(setTrialPromptBlock).toHaveBeenCalledWith(expect.any(Symbol), en.trialBalancePaused)

    account.set({ ...account.getSnapshot(), plans: { catalog: [], subscriptions: [{
      id: 'manual-max', planId: 'max' as PlanId, name: 'Max', status: 'active', renewsAt: null,
      cancelAtEnd: false, canUpgrade: false, billing: null,
    }] } })
    model.adopt()
    view.rerender(renderComposer())
    expect(screen.queryByText(en.trialBalancePaused)).toBeNull()
    expect(screen.queryByRole('meter', { name: en.trialFreeBalance })).toBeNull()
    expect(setTrialPromptBlock).toHaveBeenLastCalledWith(expect.any(Symbol))
  })

  it('hides the Pro trial notice and dialog when the account has Max', () => {
    const f = fixture()
    const groupId = 'pro' as PlanId
    f.state.notices = []
    const props = {
      ...f.props,
      useStaminaModel: select => select({ current: { provider: 'deepseek-account', model: 'pro/flash' } }),
    } as ComponentProps<typeof TrialDock>
    const view = render(<TrialDock {...props} />)
    expect(screen.queryByRole('complementary')).toBeNull()
    f.state.notices = [{ id: 'trial-id' as TrialId, groupId, source: 'free_tokens', state: 'ending' }]
    f.state.stale = true
    view.rerender(<TrialDock {...props} />)
    expect(screen.getByText(pt.trialEnding)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: pt.trialStale }))
    expect(f.props.refreshTrial).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: pt.trialUpgrade }))
    expect(f.props.selectTrialGroup).toHaveBeenCalledExactlyOnceWith(groupId, 'pro')
    f.state.allNotices = f.state.notices
    f.state.notices = []
    f.state.paidGroupIds = []
    view.rerender(<TrialDock {...props} />)
    expect(screen.getByRole('complementary')).toBeTruthy()
    f.state.paidGroupIds = ['max' as PlanId]
    view.rerender(<TrialDock {...props} />)
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(f.state.open).toBe(true)
    render(<TrialModal {...f.props} />)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('waits for an authenticated window and only quotes published monthly USD offers', () => {
    const f = fixture()
    const profile = f.product.profile
    const base = f.product.plans!.catalog[0]!
    f.product.profile = null
    f.state.offer = null
    f.state.notices = []
    f.product.plans!.catalog = [
      { ...base, id: 'annual' as PlanId, name: 'Annual only', interval: 'year' },
      { ...base, id: 'unpriced' as PlanId, name: 'No price', priceCents: null },
      { ...base, id: 'free' as PlanId, name: 'Zero price', priceCents: 0 },
      { ...base, id: 'local' as PlanId, name: 'Local currency', currency: 'BRL' },
      { ...base, id: 'null-currency' as PlanId, name: 'No currency', currency: null },
      { ...base, id: 'unavailable' as PlanId, name: 'Unavailable', unavailable: true },
      base,
    ]
    const view = render(<TrialModal {...f.props} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(f.props.loadPlans).not.toHaveBeenCalled()
    f.product.profile = profile
    f.state.quoting = true
    view.rerender(<TrialModal {...f.props} />)
    expect(f.props.loadPlans).toHaveBeenCalledOnce()
    expect(f.props.quoteTrial).not.toHaveBeenCalled()
    expect(screen.getByText(pt.trialQuoting)).toBeTruthy()
    expect(screen.queryByText(/Annual only|No price|Zero price|Local currency|No currency|Unavailable/)).toBeNull()
    f.state.quoting = false
    view.rerender(<TrialModal {...f.props} />)
    expect(f.props.quoteTrial).toHaveBeenCalledExactlyOnceWith(base.id)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(base.name) }))
    expect(f.props.quoteTrial).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: pt.close }))
    expect(f.props.closeTrial).toHaveBeenCalledOnce()
  })

  it.each([
    ['quote', pt.trialQuoteFailed, true],
    ['payment', pt.trialPaymentFailed, true],
    ['navigation', pt.trialNavigationFailed, false],
    ['unconfirmed', pt.trialPaymentUnconfirmed, false],
  ] as const)('recovers from %s without submitting any payment from the alert', (error, label, requote) => {
    const f = fixture()
    f.state.offer = null
    f.state.notices[0]!.state = 'ending'
    f.state.error = error
    render(<TrialModal {...f.props} />)
    const alert = within(screen.getByRole('alert'))
    expect(alert.getByText(label)).toBeTruthy()
    expect(f.props.quoteTrial).not.toHaveBeenCalled()
    fireEvent.click(alert.getByRole('button', { name: pt.retry }))
    expect(f.props.quoteTrial).toHaveBeenCalledTimes(requote ? 1 : 0)
    expect(f.props.refreshTrial).toHaveBeenCalledTimes(requote ? 0 : 1)
    expect(f.props.confirmTrial).not.toHaveBeenCalled()
  })

  it('can refresh the catalog and recover the old attempt while no offer is available', () => {
    const f = fixture()
    f.state.notices[0]!.state = 'ending'
    f.product.plans = null
    f.state.offer = null
    f.state.error = 'quote'
    f.state.stale = true
    render(<TrialModal {...f.props} />)
    fireEvent.click(within(screen.getByText(pt.trialCatalogUnavailable).closest('[role="status"]')!).getByRole('button', { name: pt.retry }))
    expect(f.props.loadPlans).toHaveBeenCalledTimes(2)
    fireEvent.click(within(screen.getByText(pt.trialStale).closest('[role="status"]')!).getByRole('button', { name: pt.retry }))
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: pt.retry }))
    expect(f.props.refreshTrial).toHaveBeenCalledTimes(2)
    expect(f.props.quoteTrial).not.toHaveBeenCalled()
  })

  it('keeps authorization disabled while an offer is stale, expired, re-quoting or awaiting confirmation', () => {
    const f = fixture()
    f.state.notices[0]!.state = 'ending'
    const offer = f.state.offer!
    f.state.offer = { ...offer, card: null, interval: 'year', pixAvailable: false, expiresAt: '2025-01-01T00:00:00Z' }
    const view = render(<TrialModal {...f.props} />)
    const action = (name: RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
    expect(action(/Continuar com cartão/).disabled).toBe(true)
    f.state.offer = offer
    for (const pending of [{ stale: true }, { quoting: true }, { error: 'unconfirmed' }] as const) {
      Object.assign(f.state, { stale: false, quoting: false, error: null }, pending)
      view.rerender(<TrialModal {...f.props} />)
      expect(action(/Confirmar e pagar/).disabled).toBe(true)
      fireEvent.click(action(/Confirmar e pagar/))
    }
    f.state.error = null
    f.state.paying = true
    view.rerender(<TrialModal {...f.props} />)
    expect(action(new RegExp(pt.trialProcessing)).disabled).toBe(true)
    expect(f.props.confirmTrial).not.toHaveBeenCalled()
  })

  it('allows a card quote after Pix and preserves a card setup without a usable reopen link', () => {
    const f = fixture()
    f.state.notices[0]!.state = 'ending'
    f.state.offer = { ...f.state.offer!, paymentMethod: 'pix', pixAvailable: false, card: null }
    const view = render(<TrialModal {...f.props} />)
    expect(f.props.quoteTrial).toHaveBeenCalledExactlyOnceWith('max')
    expect(f.props.confirmTrial).not.toHaveBeenCalled()
    f.state.offer = null
    f.state.payment = { status: 'setup_required', attemptId: null, url: null }
    view.rerender(<TrialModal {...f.props} />)
    expect(screen.getByText(pt.trialSetupPending)).toBeTruthy()
    expect(screen.queryByRole('button', { name: pt.trialReopenPayment })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: pt.trialCheckPayment }))
    expect(f.props.refreshTrial).toHaveBeenCalledOnce()
    f.state.payment = { status: 'pending', attemptId: 'original' as TrialAttemptId, url: null }
    view.rerender(<TrialModal {...f.props} />)
    fireEvent.click(screen.getByRole('button', { name: pt.trialReopenPayment }))
    expect(f.props.reopenTrial).toHaveBeenCalledOnce()
    f.state.payment.status = 'completed'
    view.rerender(<TrialModal {...f.props} />)
    expect(screen.queryByRole('button', { name: pt.trialReopenPayment })).toBeNull()
    expect(f.props.confirmTrial).not.toHaveBeenCalled()
  })
})
