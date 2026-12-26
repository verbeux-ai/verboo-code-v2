// @vitest-environment jsdom
/**
 * The composer's external-subscription control: it stays absent until the
 * reading matters, and it never presents a number the provider did not state.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState, type ComponentProps } from 'react'
import { resetText, CODEX_PROVIDER, subscriptionUsageState, subscriptionUsageVisible } from '../src/client/subscription-usage-resource.ts'
import type { SubscriptionUsage as Reading } from '../src/client/subscription-usage-resource.ts'
import { SubscriptionUsage } from '../src/client/SubscriptionUsage.tsx'
import { pt } from '../src/client/locales.ts'
import { initialProductSnapshot } from '../src/client/model.ts'

afterEach(cleanup)

/** A confirmed reading with the fields a healthy window reports. */
function reading(overrides: Partial<Reading> = {}): Reading {
  return {
    usedPercent: 42,
    windowSeconds: 18_000,
    resetAfterSeconds: 3_600,
    credits: 12_480,
    unlimited: false,
    planType: 'team',
    activeUntil: '2027-03-12T00:00:00+00:00',
    additionalLimits: [{ id: 'gpt-5', usedPercent: 12 }],
    asOf: '2026-11-13T02:00:00.000Z',
    ...overrides,
  }
}

describe('subscription usage classification', () => {
  it('reports unavailable when no reading was obtained, never zero percent', () => {
    expect(subscriptionUsageState(undefined)).toBe('unavailable')
    expect(subscriptionUsageVisible('unavailable')).toBe(false)
  })

  it('stays silent on a healthy window so the dock keeps its resting height', () => {
    const state = subscriptionUsageState(reading({ usedPercent: 12 }))
    expect(state).toBe('normal')
    expect(subscriptionUsageVisible(state)).toBe(false)
  })

  it('warns from eighty percent, before the window is actually spent', () => {
    expect(subscriptionUsageState(reading({ usedPercent: 80 }))).toBe('warn')
    expect(subscriptionUsageVisible('warn')).toBe(true)
  })

  it('reports exhausted when the provider names a reached limit', () => {
    expect(subscriptionUsageState(reading({ usedPercent: 40, reachedType: 'workspace_owner_usage_limit_reached' })))
      .toBe('exhausted')
    expect(subscriptionUsageState(reading({ usedPercent: 100 }))).toBe('exhausted')
  })

  it('reports unlimited only when the reading says so', () => {
    expect(subscriptionUsageState(reading({ unlimited: true }))).toBe('unlimited')
    // A full window is not an unlimited plan, and an absent reading is not one either.
    expect(subscriptionUsageState(reading({ usedPercent: 100 }))).not.toBe('unlimited')
    expect(subscriptionUsageState(undefined)).not.toBe('unlimited')
  })

  it('counts long resets in days, dropping an empty remainder', () => {
    expect([86_400, 108_000, 172_800, 82_800].map(seconds => resetText(seconds, 'en'))).toEqual(['1 day', '1 day 6 hr', '2 days', '23 hr'])
  })

  it('keeps the states a Verboo route can never paint out of the visible set', () => {
    // The control is exclusive to the external route; a Verboo model shows the
    // stamina instead, so only these three states ever render a pill.
    const visible = (['normal', 'warn', 'exhausted', 'unlimited', 'unavailable'] as const)
      .filter(state => subscriptionUsageVisible(state))
    expect(visible).toEqual(['warn', 'exhausted', 'unlimited'])
  })
})

describe('subscription usage copy', () => {
  it('always pairs a percentage with the word that says what it measures', async () => {
    const { en } = await import('../src/client/locales.ts')
    const copy = en['subscription.used']
    // A bare "%" reads as the stamina's remaining share; the word disambiguates.
    expect(copy).toContain('{percent}%')
    expect(copy).toContain('used')
    expect(copy).toContain('{plan}')
  })

  it('names the external plan in every state so it cannot read as a Verboo plan', async () => {
    const { en, pt } = await import('../src/client/locales.ts')
    for (const dictionary of [en, pt]) {
      for (const key of ['subscription.used', 'subscription.exhausted', 'subscription.unlimited'] as const) {
        expect(dictionary[key]).toContain('{plan}')
      }
    }
  })

  it('offers a route out of the limit instead of only reporting it', async () => {
    const { en, pt } = await import('../src/client/locales.ts')
    expect(en['quota.switchModel']).toBeTruthy()
    expect(pt['quota.switchModel']).toBeTruthy()
    expect(en['quota.openAiBody']).toContain('Verboo')
  })
})

type UsageProps = ComponentProps<typeof SubscriptionUsage>
const locale = 'pt-BR'
const labels: Readonly<Record<string, string>> = pt

function dock(value: Reading | undefined, status: 'live' | 'failed' = 'live', provider = CODEX_PROVIDER) {
  const useResource = () => ({ status, value, failure: undefined })
  const useStaminaModel = (select: (snapshot: unknown) => unknown) => select({ current: { provider } })
  function usePreferences(select: (state: { locale: string }) => string): string {
    const [preferences] = useState({ locale })
    return select(preferences)
  }
  const props = {
    useResource: useResource as UsageProps['useResource'],
    useStaminaModel: useStaminaModel as UsageProps['useStaminaModel'],
    usePreferences: usePreferences as UsageProps['usePreferences'],
    useSubscriptionUsageAddress: select => select(initialProductSnapshot()),
    t: (key, params) => (labels[key] ?? key).replace(/\{(\w+)\}/g, (_match: string, name: string) => String(params?.[name])),
  } satisfies Partial<UsageProps>
  return <SubscriptionUsage {...props as UsageProps} />
}

describe('subscription usage at the composer', () => {
  it('opens only for the accepted ChatGPT route and keeps the locale hook mounted while readings change', () => {
    const healthy = reading({ usedPercent: 42 })
    const warning = reading({ usedPercent: 83.6, resetAfterSeconds: 1_800 })
    const view = render(dock(undefined))
    expect(screen.queryByRole('button')).toBeNull()
    view.rerender(dock(healthy))
    expect(screen.queryByRole('button')).toBeNull()
    view.rerender(dock(warning, 'live', 'verboo'))
    expect(screen.queryByRole('button')).toBeNull()
    view.rerender(dock(warning))
    const pill = screen.getByRole('button', { name: /ChatGPT team · 84% usado/ })
    expect(pill.textContent).toContain(new Intl.NumberFormat(locale, { style: 'unit', unit: 'minute', unitDisplay: 'short' }).format(30))
    fireEvent.click(pill)
    expect(pill.getAttribute('aria-expanded')).toBe('true')
    const panel = within(screen.getByRole('dialog', { name: 'ChatGPT team' }))
    expect(panel.getByText('12480')).toBeTruthy()
    expect(panel.getByText(new Date(warning.asOf).toLocaleTimeString(locale))).toBeTruthy()
    fireEvent.click(screen.getByRole('presentation'))
    expect(pill.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('dialog')).toBeNull()
    view.rerender(dock(healthy))
    expect(screen.queryByRole('button')).toBeNull()
  })

  it.each([
    [undefined, false, undefined],
    [0, true, undefined],
    [Number.NaN, true, undefined],
    [3_600, true, [1, 0]],
    [5_460, true, [1, 31]],
  ] as const)('renders a stale reading with the reset information the provider gave (%s)', (seconds, hasReset, duration) => {
    const value: Reading = {
      usedPercent: 80, unlimited: false, asOf: '2026-11-13T02:00:00.000Z',
      ...(seconds === undefined ? {} : { resetAfterSeconds: seconds }),
    }
    render(dock(value, 'failed'))
    const pill = screen.getByRole('button', { name: /ChatGPT · 80% usado/ })
    expect(pill.closest('[data-verboo-subscription-usage]')?.getAttribute('data-stale')).toBe('true')
    fireEvent.click(pill)
    expect(screen.getByText(pt['subscription.stale'])).toBeTruthy()
    expect(screen.queryByText(pt['subscription.credits'])).toBeNull()
    expect(screen.queryByText(pt['subscription.resetsIn']) !== null).toBe(hasReset)
    if (duration !== undefined) {
      const hours = new Intl.NumberFormat(locale, { style: 'unit', unit: 'hour', unitDisplay: 'short' }).format(duration[0])
      const minutes = new Intl.NumberFormat(locale, { style: 'unit', unit: 'minute', unitDisplay: 'short' }).format(duration[1])
      expect(within(screen.getByRole('dialog')).getByText(duration[1] ? `${hours} ${minutes}` : hours)).toBeTruthy()
    } else if (hasReset) {
      expect(screen.getByText(pt['subscription.unknown'])).toBeTruthy()
    }
  })

  it.each([
    [reading({ usedPercent: 100 }), 'limite atingido'],
    [reading({ unlimited: true }), 'ilimitado'],
  ] as const)('shows a confirmed %s reading in the applicable state', (value, status) => {
    render(dock(value))
    expect(screen.getByRole('button', { name: `ChatGPT team · ${status}` })).toBeTruthy()
  })
})
