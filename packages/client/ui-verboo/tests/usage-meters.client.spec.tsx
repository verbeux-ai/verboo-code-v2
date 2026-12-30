// @vitest-environment jsdom
/** Account usage beside the sidebar account: each ball states only its own confirmed reading. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { CreditWallet, PlanId, SpeedFrame, StaminaStatus } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { AccountCredentialRevision, AccountUserId } from '@deepseek-ai/dsh-deepseek-account/types'
import type { OpenAiStatus } from '../src/client/contracts.ts'
import type { CreditTopupState } from '../src/client/credit-topup.ts'
import type { StaminaModelState } from '../src/client/stamina-selection.ts'
import type { SubscriptionUsage } from '../src/client/subscription-usage-resource.ts'
import { UsageMeters, type UsageMetersProps } from '../src/client/UsageMeters.tsx'
import { initialProductSnapshot } from '../src/client/model.ts'
import { pt } from '../src/client/locales.ts'

afterEach(cleanup)
const verboo = { provider: 'deepseek-account', model: 'unlimited/fixture' }
const stamina: StaminaStatus = {
  groupId: '00000000-0000-4000-8000-000000000001' as PlanId, groupName: 'Unlimited',
  remainingPercent: 50, nextOutputTps: 67, recovering: false,
  fullAt: null, accountingPending: false, asOf: '2026-11-04T15:00:00Z',
}
const other: StaminaStatus = { ...stamina, groupId: '00000000-0000-4000-8000-000000000002' as PlanId, groupName: 'Testes', remainingPercent: 7 }
const codex: SubscriptionUsage = { usedPercent: 42, unlimited: false, planType: 'team', asOf: '2026-12-13T02:00:00.000Z' }

function show(options: {
  rows?: StaminaStatus[]
  usage?: SubscriptionUsage
  credits?: CreditWallet
  topup?: CreditTopupState['phase']
  model?: StaminaModelState['current']
  /** Model of the latest listed conversation. */
  listed?: string
  status?: OpenAiStatus
  failed?: boolean
  wide?: boolean
  speed?: UsageMetersProps['usageSpeed']
} = {}) {
  const state = initialProductSnapshot()
  state.view = { status: 'credential-stored', attempt: null, credentialRevision: 'fixture' as AccountCredentialRevision,
    links: { usageUrl: '', topUpUrl: '' } }
  state.profile = { id: 'owner' as AccountUserId, name: 'Fixture', contact: null }
  state.plans = {
    subscriptions: [{ id: 'fixture-plan', planId: stamina.groupId, name: stamina.groupName, slug: 'unlimited',
      status: 'active', billing: null, cancelAtEnd: false, canUpgrade: false, renewsAt: null },
    { id: 'other-plan', planId: other.groupId, name: other.groupName, slug: 'testes',
      status: 'active', billing: null, cancelAtEnd: false, canUpgrade: false, renewsAt: null }],
    catalog: [],
  }
  const session = 'listed' as SessionId
  const copy: Readonly<Record<string, string>> = pt
  const read = vi.fn((address: string) => ({
    status: options.failed ? 'failed' : 'live', failure: undefined,
    value: address.startsWith('dsh-resource://verboo-stamina/') ? options.rows
      : address.startsWith('dsh-resource://verboo-subscription-usage/') ? options.usage
        : address.startsWith('dsh-resource://verboo-credits/') ? options.credits : undefined,
  }))
  const refresh = vi.fn()
  const refreshStamina = vi.fn()
  const credits = { refreshCredits: vi.fn(), startCreditTopup: vi.fn(), reopenCreditTopup: vi.fn(), openCreditTerms: vi.fn(),
    dismissCreditTopup: vi.fn(), acknowledgeCreditTopup: vi.fn() }
  const props: UsageMetersProps = {
    ...credits,
    useCreditTopup: select => select({ phase: options.topup ?? 'idle' }),
    refreshSubscriptionUsage: refresh,
    refreshStamina,
    refreshServerUsage: vi.fn(),
    usePinnedServers: select => select({ status: 'ready', value: { pinnedServers: {} } } as Parameters<typeof select>[0]),
    pinServer: vi.fn(async () => true),
    usageSpeed: options.speed ?? (async function* () { /* A closed stream reports nothing. */ }),
    wide: options.wide ?? false,
    t: (key, values) => (copy[key] ?? key).replace(/\{(\w+)\}/g, (_match: string, name: string) => String(values?.[name])),
    useProduct: select => select(state),
    usePreferences: select => select({
      locale: 'pt-BR', theme: 'system', languages: [], conversationWidth: 'standard', canSetConversationWidth: true,
      fontSizes: { text: 14, code: 11, terminal: 13 },
    }),
    useSessions: select => select({ ids: [session], phase: 'ready', projectionsBySession: {}, byId: options.listed === undefined ? {} : {
      [session]: { id: session, displayTitle: 'Listed', running: false, blank: false, updatedAt: 1, retainedBy: {},
        projectionValues: { modelSelection: { lastUsed: { provider: 'deepseek-account', model: options.listed }, next: null } } },
    } }),
    useStaminaModel: select => select({ current: options.model === undefined ? verboo : options.model }),
    useExternalStatus: select => select(options.status ?? { signedIn: true }),
    useResource: read as UsageMetersProps['useResource'],
  }
  const view = render(<UsageMeters {...props} />)
  const ball = (kind: 'codex' | 'credits' | 'stamina') => view.container.querySelector<HTMLElement>(`[data-usage-meter="${kind}"]`)
  return { ...view, read, refresh, refreshStamina, credits, ball,
    arc: (kind: 'codex' | 'credits' | 'stamina') => ball(kind)?.querySelector<SVGElement>('[data-usage-arc]')?.dataset.usageArc,
    number: (kind: 'codex' | 'credits' | 'stamina') => ball(kind)?.querySelector('[data-usage-value]')?.textContent }
}

describe('usage readings beside the account', () => {
  it('places ChatGPT before stamina, with the number inside each focusable ball and no tooltip', () => {
    const { container, ball, arc, number } = show({ rows: [stamina], usage: codex })
    const balls = [...container.querySelectorAll<HTMLElement>('[data-usage-meter]')]
    expect(balls).toEqual([ball('codex'), ball('stamina')])
    expect(balls.map(node => node.tabIndex)).toEqual([0, 0])
    expect(balls.map(node => node.getAttribute('aria-label'))).toEqual(['ChatGPT team · ChatGPT · 58% restante', 'Stamina (Unlimited) · 50% restante'])
    expect([arc('codex'), arc('stamina')]).toEqual(['58', '50'])
    // Each ring surrounds its own provider's mark.
    expect(ball('codex')?.querySelector('[data-usage-mark]')?.firstElementChild?.hasAttribute('data-openai-mark')).toBe(true)
    expect(ball('stamina')?.querySelector('[data-usage-mark]')?.firstElementChild?.hasAttribute('data-verboo-mark')).toBe(true)
    expect([number('codex'), number('stamina')]).toEqual(['58%', '50%'])
    expect(container.querySelector('[title]')).toBeNull()
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('keeps credits between the external subscription and the plan stamina', () => {
    const { container, ball } = show({ rows: [stamina], usage: codex,
      credits: { balanceUsd: '12.5', topup: { presetsUsd: [10], suggestedUsd: 10 } } })
    expect([...container.querySelectorAll('[data-usage-meter]')]).toEqual([ball('codex'), ball('credits'), ball('stamina')])
  })

  it.each([
    [0, '0%', '0% restante', 'critical'], [0.4, '<1%', '0,4% restante', 'critical'], [10.5, '10%', '10,5% restante', 'low'],
    [37.8, '37%', '37,8% restante', undefined], [99.9999, '99%', '99,99% restante', undefined], [100, '100%', '100% restante', undefined],
  ])('rounds %s down in the ball and keeps the precise share for assistive technology', (remainingPercent, text, detail, level) => {
    const { ball, number, arc } = show({ rows: [{ ...stamina, remainingPercent }] })
    expect(number('stamina')).toBe(text)
    expect(arc('stamina')).toBe(remainingPercent === 0 ? undefined : String(remainingPercent))
    expect(ball('stamina')?.getAttribute('aria-label')).toBe(`Stamina (Unlimited) · ${detail}`)
    expect(ball('stamina')?.dataset.level).toBe(level)
  })

  it('retains confirmed levels as stale after a failed refresh and reports pending accounting', () => {
    const failed = show({ rows: [{ ...stamina, accountingPending: true }], usage: codex, failed: true })
    expect([failed.number('codex'), failed.arc('stamina')]).toEqual(['58%', '50'])
    for (const kind of ['codex', 'stamina'] as const) expect(failed.ball(kind)?.hasAttribute('data-stale')).toBe(true)
    expect(failed.ball('codex')?.getAttribute('aria-label')).toContain(pt['subscription.stale'])
    expect(failed.ball('stamina')?.getAttribute('aria-label')).toContain(pt.staminaStale)
    failed.unmount()
    const pending = show({ rows: [{ ...stamina, accountingPending: true }] })
    expect(pending.ball('stamina')?.hasAttribute('data-stale')).toBe(false)
    expect(pending.ball('stamina')?.getAttribute('aria-label')).toContain(pt.staminaPending)
    fireEvent.click(pending.ball('stamina')!)
    expect(screen.getByRole('dialog').textContent).toContain(pt.staminaPending)
  })
})

describe('stamina ownership', () => {
  it('follows the Verboo group of the focused conversation before any other', () => {
    expect(show({ rows: [other, stamina], listed: 'testes/fixture' }).number('stamina')).toBe('50%')
  })

  it('stays beside ChatGPT with the last used group, naming it, when the focused group has no stamina', () => {
    const third: StaminaStatus = { ...other, groupId: '00000000-0000-4000-8000-000000000003' as PlanId, groupName: 'Third' }
    const { ball, number } = show({ rows: [third, other], listed: 'testes/fixture', usage: codex })
    expect(number('stamina')).toBe('7%')
    expect(ball('stamina')?.getAttribute('aria-label')).toBe('Stamina (Testes) · 7% restante')
    expect(ball('codex')).not.toBeNull()
  })

  it('shows the only reading without a used group, and nothing while several could apply', () => {
    expect(show({ rows: [other], model: null }).number('stamina')).toBe('7%')
    cleanup()
    expect(show({ rows: [other, stamina], model: null }).ball('stamina')).toBeNull()
    cleanup()
    expect(show({ model: null }).ball('stamina')).toBeNull()
  })
})

describe('Verboo activity panel', () => {
  const at = '2026-12-24T12:00:00.000Z'
  const frame: SpeedFrame = { at, stale: false, requests: 3,
    measurement: { value: 1234.56, quality: 'measured', partial: false, at, previous: false } }
  /** A stream the test feeds one frame at a time, recording each reader's lifetime. */
  function stream() {
    const readers: AbortSignal[] = []
    let deliver: (next: SpeedFrame) => void = () => {}
    async function* speed(signal: AbortSignal): AsyncIterable<SpeedFrame> {
      readers.push(signal)
      while (!signal.aborted) yield await new Promise<SpeedFrame>((resolve) => { deliver = resolve })
    }
    return { readers, speed, send: (next: SpeedFrame) => act(async () => { deliver(next); await Promise.resolve() }) }
  }
  const rows = () => [...screen.getByRole('dialog').querySelectorAll('[data-usage-live] > div')].map(row => [...row.children].map(cell => cell.textContent))

  it('reads the account speed and parallel requests only while open', async () => {
    const { readers, speed, send } = stream()
    const { ball, refreshStamina } = show({ rows: [stamina], speed })
    expect(readers).toHaveLength(0)
    fireEvent.click(ball('stamina')!)
    const panel = screen.getByRole('dialog', { name: pt.staminaTitle })
    expect(document.activeElement).toBe(panel)
    expect(panel.querySelector('[data-usage-window]')?.textContent).toBe('Unlimited50% restante')
    expect(rows()).toEqual([[pt.analyticsSpeed, `— ${pt.analyticsSpeedUnit}`], [pt.usageParallel, '—']])
    expect(within(panel).getByRole('status').textContent).toBe(pt.loading)
    await send(frame)
    expect(rows()).toEqual([[pt.analyticsSpeed, `1.234,6 ${pt.analyticsSpeedUnit}`], [pt.usageParallel, '3']])
    expect(within(panel).getByRole('status').textContent).toBe(pt.analyticsSpeedLive)
    // Zero requests is a real reading, unlike a service that reports none.
    await send({ ...frame, measurement: null, requests: 0 })
    expect(rows()[1]).toEqual([pt.usageParallel, '0'])
    await send({ ...frame, stale: true, measurement: null, requests: null })
    expect(rows()[1]).toEqual([pt.usageParallel, '—'])
    expect(within(panel).getByRole('status').textContent).toBe(pt.analyticsSpeedOffline)
    fireEvent.click(within(panel).getByRole('button', { name: pt.refresh }))
    expect(refreshStamina).toHaveBeenCalledOnce()
    expect(readers.map(reader => reader.aborted)).toEqual([false])
    fireEvent.click(ball('stamina')!)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(readers.map(reader => reader.aborted)).toEqual([true])
  })
})

describe('ChatGPT usage', () => {
  // The account's real situation: the short window looks healthy while the week is nearly spent.
  const spent: SubscriptionUsage = {
    ...codex, usedPercent: 18, windowSeconds: 18_000, resetAfterSeconds: 9_000,
    additionalLimits: [
      { id: 'Model meter', usedPercent: 99 },
      { id: 'secondary', usedPercent: 97, windowSeconds: 604_800, resetAfterSeconds: 108_000 },
    ],
  }
  const openPanel = (ball: HTMLElement | null) => {
    fireEvent.click(ball!)
    return screen.getByRole('dialog')
  }

  it('shows the weekly share in the ring and every account window in the panel', () => {
    const { ball, number, refresh } = show({ usage: spent })
    const trigger = ball('codex')
    expect(trigger?.querySelector('[data-openai-mark]')).not.toBeNull()
    expect(trigger?.querySelector('[data-usage-arc]')?.getAttribute('data-usage-arc')).toBe('3')
    expect(trigger?.dataset.level).toBe('critical')
    expect(number('codex')).toBe('3%')
    expect(trigger?.getAttribute('aria-label')).toBe('ChatGPT team · Limite semanal · 3% restante')
    const panel = openPanel(trigger)
    expect(trigger?.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(panel)
    const windows = [...panel.querySelectorAll<HTMLElement>('[data-usage-window]')]
    expect(windows.map(window => [window.dataset.usageWindow, window.dataset.level])).toEqual([['secondary', 'critical'], ['primary', undefined]])
    const cells = (window: HTMLElement | undefined) => [...window!.querySelectorAll('span:not([aria-hidden], [aria-hidden] *)')]
      .map(cell => cell.textContent?.replaceAll('\u00a0', ' '))
    expect(cells(windows[0])).toEqual(['Limite semanal', '3% restante', 'Reinicia em', '1 dia 6 h'])
    expect(cells(windows[1])).toEqual(['Limite de 5 h', '82% restante', 'Reinicia em', '2 h 30 min'])
    expect(panel.textContent).not.toContain('Model meter')
    fireEvent.click(within(panel).getByRole('button', { name: pt.refresh }))
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('closes with Escape or an outside press and returns the keyboard to the ball', () => {
    const { ball } = show({ usage: spent })
    openPanel(ball('codex'))
    fireEvent.keyDown(document, { key: 'a' })
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(ball('codex'))
    openPanel(ball('codex'))
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('does not read or show a retained value once the account is disconnected', () => {
    const { ball, read } = show({ usage: codex, status: { signedIn: false } })
    expect(ball('codex')).toBeNull()
    expect(read).not.toHaveBeenCalledWith(expect.stringContaining('subscription-usage'))
  })

  it('keeps a connected account visible while its usage loads or cannot be read', () => {
    const loading = show({ status: { signedIn: true, planType: 'team' } })
    expect(loading.number('codex')).toBe('–')
    expect(loading.ball('codex')?.querySelector('[data-usage-arc]')).toBeNull()
    expect(loading.ball('codex')?.getAttribute('aria-label')).toBe(`ChatGPT team · ${pt.loading}`)
    loading.unmount()
    const failed = show({ failed: true })
    expect(within(openPanel(failed.ball('codex'))).getByRole('status').textContent).toBe(pt['subscription.unread'])
  })

  it.each([
    [79, undefined], [80, 'low'], [90, 'critical'], [100, 'critical'],
  ])('colors the ring only when little remains (%s%% used)', (usedPercent, level) => {
    expect(show({ usage: { ...codex, usedPercent } }).ball('codex')?.dataset.level).toBe(level)
  })

  it.each([[172_800, 'Limite de 2 dias'], [1_800, 'Limite de 30 min'], [undefined, 'ChatGPT']])('names a window by its length (%s)', (windowSeconds, name) => {
    const { ball } = show({ usage: { ...codex, ...windowSeconds === undefined ? {} : { windowSeconds } } })
    expect(openPanel(ball('codex')).querySelector('[data-usage-window] span')?.textContent?.replaceAll('\u00a0', ' ')).toBe(name)
  })

  it('empties at a reached limit and stays full without windows for an unlimited plan', () => {
    const { planType: _planType, ...unnamed } = codex
    const reached = show({ usage: { ...spent, reachedType: 'primary' } })
    expect(reached.number('codex')).toBe('0%')
    expect(reached.ball('codex')?.querySelector('[data-usage-arc]')).toBeNull()
    expect(reached.ball('codex')?.getAttribute('aria-label')).toBe('ChatGPT team · limite atingido')
    reached.unmount()
    const unlimited = show({ usage: { ...unnamed, unlimited: true }, wide: true })
    expect(unlimited.number('codex')).toBe('∞')
    expect(unlimited.ball('codex')?.getAttribute('aria-label')).toBe('ChatGPT · ilimitado')
    const panel = openPanel(unlimited.ball('codex'))
    expect(panel.querySelector('[data-usage-window]')).toBeNull()
    expect(panel.textContent).toContain('ChatGPT · ilimitado')
  })
})
