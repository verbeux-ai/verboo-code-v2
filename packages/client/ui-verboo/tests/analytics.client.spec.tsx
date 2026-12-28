// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import type { AccountCredentialRevision, AccountUserId } from '@deepseek-ai/dsh-deepseek-account/types'
import type { PlanId, SpeedFrame, Subscription, UsageSummary } from '@deepseek-ai/dsh-api-verboo-product/types'
import { AnalyticsPage, type AnalyticsActions } from '../src/client/Analytics.tsx'
import { initialProductSnapshot } from '../src/client/model.ts'
import { pt } from '../src/client/locales.ts'
import type { TrialSnapshot } from '../src/client/trial-model.ts'

const summary = { timezone: 'America/Sao_Paulo', bucket: 'day' as const, reqTotal: 4, tokensInTotal: 1000, tokensOutTotal: 300, cachedTokens: 250, buckets: [{ bucket: '2026-11-25T00:00:00-03:00', reqCount: 4, tokensIn: 1000, tokensOut: 300, cachedTokens: 250 }] }
const planId = '00000000-0000-4000-8000-000000000001' as PlanId
const subscriptions: Subscription[] = [{
  id: 'subscription', planId, name: 'Pro', status: 'active', renewsAt: null,
  cancelAtEnd: false, canUpgrade: false, billing: null,
}]
const profile = { id: 'account-a' as AccountUserId, name: null, contact: null }
const product = {
  ...initialProductSnapshot(),
  view: {
    status: 'credential-stored' as const, credentialRevision: 'revision' as AccountCredentialRevision,
    links: { usageUrl: 'https://example.test/usage', topUpUrl: 'https://example.test/top-up' }, attempt: null,
  },
  profile,
}
const copy: Record<string, string> = pt
function fixture() {
  const summaryRead = vi.fn<AnalyticsActions['summary']>().mockResolvedValue({ ok: true, data: summary })
  const activity = vi.fn<AnalyticsActions['activity']>().mockResolvedValue({ ok: true, data: [{ date: '2026-11-25', count: 4 }] })
  type Props = ComponentProps<typeof AnalyticsPage>
  const trialState: TrialSnapshot = {
    paidGroupIds: [], notices: [], open: false, loading: false, stale: false, quoting: false,
    paying: false, offer: null, payment: null, error: null,
  }
  const props = {
    useTrial: <T,>(select: (state: TrialSnapshot) => T) => select(trialState),
    t: (key, args) => (copy[key] ?? key).replace(/\{(\w+)\}/g, (_match: string, name: string) => {
      const value = args?.[name]
      return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
    }),
    useProduct: selector => selector(product),
    usePreferences: selector => selector({
      locale: 'pt-BR', theme: 'system', languages: [], conversationWidth: 'standard',
      canSetConversationWidth: true, fontSizes: { text: 14, code: 13, terminal: 13 },
    }),
    useResource: () => ({ status: 'none', value: undefined, failure: undefined }),
    retryAccount: vi.fn(), start: vi.fn(), refreshStamina: vi.fn(), summary: summaryRead, activity,
    subscriptions: vi.fn<AnalyticsActions['subscriptions']>().mockResolvedValue({ ok: true, data: subscriptions }),
    speed: async function* (signal: AbortSignal) {
      await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    },
  } satisfies Partial<Props>
  return { props: props as Props, summaryRead, activity, trialState }
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers() })

it('shows an account speed measurement and marks the last reading', async () => {
  const f = fixture()
  const gate = Promise.withResolvers<undefined>()
  const speed: AnalyticsActions['speed'] = async function* (signal) {
    yield { at: '2026-11-26T12:00:00Z', stale: false, requests: 1, measurement: { value: 123.4, quality: 'estimated', partial: false, at: '2026-11-26T12:00:00Z', previous: false } }
    await gate.promise
    if (!signal.aborted) yield { at: '2026-11-26T12:00:01Z', stale: false, requests: 1, measurement: null }
    await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
  }
  render(<AnalyticsPage {...f.props} speed={speed} />)
  expect(await screen.findByText('123,4')).toBeTruthy()
  expect(screen.getByText('Estimativa atual')).toBeTruthy()
  gate.resolve(undefined)
  expect(await screen.findByText(/Última leitura às/)).toBeTruthy()
  expect(screen.queryByText(/concorrência|simultânea/i)).toBeNull()
})

it.each([26, 28])('shows subscription metrics and all 365 activity days for November %i', async (day) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, day, 12))
  const f = fixture()
  render(<AnalyticsPage {...f.props} />)
  expect(await screen.findByText('1.000')).toBeTruthy()
  expect(screen.getByText('300')).toBeTruthy()
  expect(screen.getByText('250')).toBeTruthy()
  expect(screen.queryByText('Custo equivalente')).toBeNull()
  expect(screen.getByRole('img', { name: 'Atividade diária' }).querySelectorAll('[data-level]').length).toBe(365)
  expect(screen.getByRole('img', { name: 'Tokens por período' })).toBeTruthy()
  expect(screen.queryByText(/concorrência|simultânea/i)).toBeNull()
  expect(f.summaryRead).toHaveBeenCalledWith('30d', null, expect.any(AbortSignal))
  await waitFor(() => { expect(f.summaryRead).toHaveBeenCalledWith('30d', planId, expect.any(AbortSignal)) })
  fireEvent.change(screen.getByRole('combobox', { name: 'Período' }), { target: { value: '7d' } })
  await waitFor(() => { expect(f.summaryRead).toHaveBeenCalledWith('7d', null, expect.any(AbortSignal)) })
}, 15000)

it('reports an activity failure rather than showing a fabricated empty calendar', async () => {
  const f = fixture()
  f.activity.mockResolvedValue({ ok: false, code: 'unavailable' })
  render(<AnalyticsPage {...f.props} />)
  expect(await screen.findByText('Não foi possível carregar a atividade.')).toBeTruthy()
  expect(screen.queryByRole('img', { name: 'Atividade diária' })).toBeNull()
})

it('does not show a previous period after a slower request finishes', async () => {
  const f = fixture()
  const delayed = Promise.withResolvers<Awaited<ReturnType<AnalyticsActions['summary']>>>()
  f.summaryRead.mockImplementation(async period => period === '30d' ? delayed.promise : { ok: true, data: { ...summary, tokensInTotal: 7000 } })
  render(<AnalyticsPage {...f.props} />)
  fireEvent.change(screen.getByRole('combobox', { name: 'Período' }), { target: { value: '7d' } })
  expect(await screen.findByText('7.000')).toBeTruthy()
  delayed.resolve({ ok: true, data: summary })
  await waitFor(() => { expect(screen.getByText('7.000')).toBeTruthy() })
  expect(screen.queryByText('1.000')).toBeNull()
})

it('discards results belonging to the previous account', async () => {
  const f = fixture()
  const delayed = Promise.withResolvers<Awaited<ReturnType<AnalyticsActions['summary']>>>()
  let current = product
  f.summaryRead.mockImplementation(async () => current.profile.id === 'account-a' ? delayed.promise : { ok: true, data: { ...summary, tokensInTotal: 9000 } })
  const props: ComponentProps<typeof AnalyticsPage> = { ...f.props, useProduct: select => select(current) }
  const view = render(<AnalyticsPage {...props} />)
  current = { ...product, view: { ...product.view, credentialRevision: 'next-revision' as AccountCredentialRevision }, profile: { ...profile, id: 'account-b' as AccountUserId } }
  view.rerender(<AnalyticsPage {...props} />)
  expect(await screen.findByText('9.000')).toBeTruthy()
  delayed.resolve({ ok: true, data: summary })
  await waitFor(() => { expect(screen.getByText('9.000')).toBeTruthy() })
  expect(screen.queryByText('1.000')).toBeNull()
})

it('keeps the totals when one plan read fails', async () => {
  const f = fixture()
  f.summaryRead.mockImplementation(async (_period, group) => group === null ? { ok: true, data: summary } : { ok: false, code: 'unavailable' })
  render(<AnalyticsPage {...f.props} />)
  expect(await screen.findByText('O uso deste plano está indisponível.')).toBeTruthy()
  expect(screen.getByText('1.000')).toBeTruthy()
})

it('shows totals without waiting for a slow plan read', async () => {
  const f = fixture()
  const delayed = Promise.withResolvers<Awaited<ReturnType<AnalyticsActions['summary']>>>()
  f.summaryRead.mockImplementation(async (_period, group) => group === null ? { ok: true, data: summary } : delayed.promise)
  render(<AnalyticsPage {...f.props} />)
  expect(await screen.findByText('1.000')).toBeTruthy()
  expect(screen.getAllByText('Carregando uso…').length).toBeGreaterThan(0)
  delayed.resolve({ ok: true, data: summary })
  await waitFor(() => { expect(screen.queryByText('Carregando uso…')).toBeNull() })
})

it('does not restart account totals when subscriptions arrive and renders plans independently', async () => {
  const f = fixture()
  const plans = Promise.withResolvers<Awaited<ReturnType<AnalyticsActions['subscriptions']>>>()
  const total = Promise.withResolvers<Awaited<ReturnType<AnalyticsActions['summary']>>>()
  const readSubscriptions = vi.fn<AnalyticsActions['subscriptions']>().mockReturnValue(plans.promise)
  f.summaryRead.mockImplementation(async (_period, group) => group === null ? total.promise : { ok: true, data: summary })
  render(<AnalyticsPage {...f.props} subscriptions={readSubscriptions} />)
  plans.resolve({ ok: true, data: subscriptions })
  expect(await screen.findByText(/1\.000.*300/)).toBeTruthy()
  expect(f.summaryRead.mock.calls.filter(([, group]) => group === null)).toHaveLength(1)
  expect(screen.queryByText('1.000')).toBeNull()
  total.resolve({ ok: true, data: summary })
  expect(await screen.findByText('1.000')).toBeTruthy()
})

it('keeps only active plan usage cards when a trial coexists with Max', async () => {
  const f = fixture()
  const max = '00000000-0000-4000-8000-000000000002' as PlanId
  const read = vi.fn<AnalyticsActions['subscriptions']>().mockResolvedValue({
    ok: true, data: [
      { ...subscriptions[0]!, status: 'trialing' },
      { ...subscriptions[0]!, id: 'subscription-max', planId: max, name: 'Max' },
    ],
  })
  delete f.trialState.paidGroupIds
  const view = render(<AnalyticsPage {...f.props} subscriptions={read} />)
  expect(await screen.findByText('Pro')).toBeTruthy()
  f.summaryRead.mockClear()
  f.trialState.paidGroupIds = [max]
  view.rerender(<AnalyticsPage {...f.props} subscriptions={read} />)
  expect(await screen.findByText('Max')).toBeTruthy()
  expect(screen.queryByText('Pro')).toBeNull()
  await waitFor(() => { expect(f.summaryRead).toHaveBeenCalledWith('30d', max, expect.any(AbortSignal)) })
  expect(f.summaryRead).not.toHaveBeenCalledWith('30d', planId, expect.any(AbortSignal))
})

it('keeps account totals available when the subscription list fails', async () => {
  const f = fixture()
  const subscriptions = vi.fn<AnalyticsActions['subscriptions']>().mockResolvedValue({ ok: false, code: 'request_failed' })
  render(<AnalyticsPage {...f.props} subscriptions={subscriptions} />)
  expect(await screen.findByText('1.000')).toBeTruthy()
  expect(screen.getByText(pt.planUnavailable)).toBeTruthy()
  expect(f.summaryRead).toHaveBeenCalledWith('30d', null, expect.any(AbortSignal))
})

it('does not display subscriptions returned after an account change', async () => {
  const f = fixture()
  const delayed = Promise.withResolvers<Awaited<ReturnType<AnalyticsActions['subscriptions']>>>()
  let current = product
  const readSubscriptions = vi.fn<AnalyticsActions['subscriptions']>().mockImplementation(async () => current.profile.id === 'account-a'
    ? delayed.promise : { ok: true, data: [] })
  const props: ComponentProps<typeof AnalyticsPage> = {
    ...f.props, subscriptions: readSubscriptions, useProduct: select => select(current),
  }
  const view = render(<AnalyticsPage {...props} />)
  current = { ...product, view: { ...product.view, credentialRevision: 'next-revision' as AccountCredentialRevision }, profile: { ...profile, id: 'account-b' as AccountUserId } }
  view.rerender(<AnalyticsPage {...props} />)
  expect(await screen.findByText(pt.analyticsNoPlans)).toBeTruthy()
  delayed.resolve({ ok: true, data: subscriptions })
  await waitFor(() => { expect(screen.getByText(pt.analyticsNoPlans)).toBeTruthy() })
  expect(f.summaryRead.mock.calls.some(([, group]) => group === planId)).toBe(false)
})

it('offers account retry when the owner cannot be verified', () => {
  const f = fixture()
  const account = { ...product, accountFailed: true, profile: null }
  const retryAccount = vi.fn()
  const props: ComponentProps<typeof AnalyticsPage> = { ...f.props, retryAccount, useProduct: select => select(account) }
  render(<AnalyticsPage {...props} />)
  expect(screen.getByText('Não foi possível carregar o uso.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }))
  expect(retryAccount).toHaveBeenCalledOnce()
  expect(f.summaryRead).not.toHaveBeenCalled()
})

it('offers sign-in when the usage API reports a disconnected account', async () => {
  const f = fixture()
  const start = vi.fn()
  f.summaryRead.mockResolvedValue({ ok: false, code: 'signed_out' })
  render(<AnalyticsPage {...f.props} start={start} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Entrar novamente' }))
  expect(start).toHaveBeenCalledOnce()
})

it('reads each active plan once and keeps usage from a second plan when the first read throws', async () => {
  const f = fixture()
  const first = subscriptions[0]!
  const group = '00000000-0000-4000-8000-000000000002' as PlanId
  const rows = [
    first, { ...first, id: 'duplicate', name: 'Duplicate plan' },
    { ...first, id: 'expired', name: 'Expired plan', renewsAt: '2025-11-01T00:00:00Z' },
    { ...first, id: 'canceled', name: 'Ended plan', status: 'canceled' },
    { ...first, id: 'addon', planId: group, name: 'Add-on', status: 'trialing', renewsAt: '2030-11-01T00:00:00Z' },
  ]
  const read = vi.fn<AnalyticsActions['subscriptions']>().mockResolvedValue({ ok: true, data: rows })
  f.summaryRead.mockImplementation(async (_period, plan) => {
    if (plan === planId) throw new Error('Plan usage read failed')
    return { ok: true, data: summary }
  })
  render(<AnalyticsPage {...f.props} subscriptions={read} />)
  expect(await screen.findByText(pt.analyticsPlanFailure)).toBeTruthy()
  expect(screen.getByText('Add-on')).toBeTruthy()
  expect(screen.queryByText(/Duplicate plan|Expired plan|Ended plan/)).toBeNull()
  expect(f.summaryRead.mock.calls.filter(([, plan]) => plan === planId)).toHaveLength(1)
  expect(f.summaryRead).toHaveBeenCalledWith('30d', group, expect.any(AbortSignal))
  expect(screen.getByText('1.000')).toBeTruthy()
})

it('preserves the new period after an older group read completes', async () => {
  const f = fixture()
  const pending = Promise.withResolvers<Awaited<ReturnType<AnalyticsActions['summary']>>>()
  f.summaryRead.mockImplementation(async (period, plan) => {
    if (period === '30d' && plan !== null) return pending.promise
    return { ok: true, data: { ...summary, tokensInTotal: 7_500 } }
  })
  render(<AnalyticsPage {...f.props} />)
  await waitFor(() => { expect(f.summaryRead).toHaveBeenCalledWith('30d', planId, expect.any(AbortSignal)) })
  fireEvent.change(screen.getByRole('combobox', { name: pt.analyticsPeriod }), { target: { value: '7d' } })
  await screen.findByText(/7\.500.*300/)
  await act(async () => { pending.resolve({ ok: true, data: summary }); await pending.promise })
  expect(screen.queryByText(/1\.000.*300/)).toBeNull()
})

it('retries subscription, activity and usage readers after a transport failure', async () => {
  const f = fixture()
  const error = new Error('Fixture transport disconnected')
  const subscriptionsRead = vi.fn<AnalyticsActions['subscriptions']>()
    .mockRejectedValueOnce(error).mockResolvedValue({ ok: true, data: subscriptions })
  f.summaryRead.mockRejectedValueOnce(error)
  f.activity.mockRejectedValueOnce(error)
  render(<AnalyticsPage {...f.props} subscriptions={subscriptionsRead} />)
  await screen.findByText(pt.analyticsActivityFailure)
  expect(screen.getByText(pt.planUnavailable)).toBeTruthy()
  const usage = within(screen.getByRole('region', { name: pt.analyticsUsage }))
  fireEvent.click(usage.getByRole('button', { name: pt.retry }))
  expect(f.props.refreshStamina).toHaveBeenCalledOnce()
  await screen.findByText('1.000')
  expect(screen.getByRole('img', { name: pt.analyticsActivityLabel })).toBeTruthy()
  expect(subscriptionsRead).toHaveBeenCalledTimes(2)
})

it('can refresh the account when its previous profile has no valid owner', () => {
  const f = fixture()
  const broken = { ...product, profile: { ...profile, id: null } }
  render(<AnalyticsPage {...f.props} useProduct={select => select(broken)} />)
  fireEvent.click(screen.getByRole('button', { name: pt.retry }))
  expect(f.props.retryAccount).toHaveBeenCalledOnce()
  expect(f.summaryRead).not.toHaveBeenCalled()
})

it('shows an empty chart, then handles hourly and unknown bucket formats for the same account', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 5, 12))
  const f = fixture()
  const conflicting: UsageSummary = {
    ...summary, timezone: 'Invalid/Timezone', bucket: 'hour',
    buckets: [...summary.buckets, { bucket: 'unknown-bucket', reqCount: 0, tokensIn: 0, tokensOut: 0, cachedTokens: 0 }],
  }
  f.summaryRead.mockImplementation(async period => ({
    ok: true, data: period === '30d' ? { ...summary, buckets: [] } : conflicting,
  }))
  render(<AnalyticsPage {...f.props} />)
  await screen.findByText(pt.analyticsNoData)
  expect(screen.getByRole('img', { name: pt.analyticsActivityLabel }).querySelectorAll('[data-level]')).toHaveLength(365)
  fireEvent.change(screen.getByRole('combobox', { name: pt.analyticsPeriod }), { target: { value: '24h' } })
  const chart = await screen.findByRole('img', { name: pt.analyticsChartLabel })
  expect(chart.querySelector('[title^="unknown-bucket"]')).toBeTruthy()
  expect(screen.getByText('unknown-bucket')).toBeTruthy()
})

it('reconnects an interrupted speed read and renders only confirmed fresh frames', async () => {
  vi.useFakeTimers()
  const f = fixture()
  const at = '2026-11-26T12:00:00Z'
  const measured = { value: 14.2, quality: 'measured' as const, partial: false, at, previous: false }
  const frames: SpeedFrame[] = [
    { at, stale: false, measurement: null, requests: 1 },
    { at, stale: false, measurement: measured, requests: 1 },
    { at, stale: false, measurement: { ...measured, partial: true }, requests: 1 },
    { at, stale: true, measurement: measured, requests: 1 },
  ]
  const gates = frames.map(() => Promise.withResolvers<undefined>())
  const speed = vi.fn<AnalyticsActions['speed']>()
    .mockImplementationOnce(async function* () { throw new Error('Fixture stream dropped') })
    .mockImplementation(async function* (signal) {
      for (const [index, frame] of frames.entries()) {
        await gates[index]!.promise
        yield frame
      }
      await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    })
  render(<AnalyticsPage {...f.props} speed={speed} />)
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
  expect(speed).toHaveBeenCalledTimes(2)
  const states = [pt.analyticsSpeedWaiting, pt.analyticsSpeedLive, pt.analyticsSpeedPartial, pt.analyticsSpeedOffline]
  for (const [index, label] of states.entries()) {
    await act(async () => { gates[index]!.resolve(undefined); await gates[index]!.promise })
    expect(screen.getByText(label)).toBeTruthy()
  }
  expect(screen.queryByText('14,2')).toBeNull()
})

it('ignores a late speed frame after the page releases its reader', async () => {
  const f = fixture()
  const pending = Promise.withResolvers<SpeedFrame>()
  const speed = vi.fn<AnalyticsActions['speed']>().mockImplementation(async function* () { yield await pending.promise })
  const view = render(<AnalyticsPage {...f.props} speed={speed} />)
  view.unmount()
  expect(speed.mock.calls[0]?.[0].aborted).toBe(true)
  await act(async () => { pending.resolve({ at: '2026-11-26T12:00:00Z', stale: true, measurement: null, requests: null }); await pending.promise })
  expect(speed).toHaveBeenCalledOnce()
})
