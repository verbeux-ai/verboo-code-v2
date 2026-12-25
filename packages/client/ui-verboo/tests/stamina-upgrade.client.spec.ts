import { describe, expect, it } from 'vitest'
import type { PlanId, Plans, Subscription } from '@deepseek-ai/dsh-api-verboo-product/types'
import { advanceStaminaUpgradeHistory, selectStaminaUpgrade, staminaUpgradeCooldownMs } from '../src/client/stamina-upgrade.ts'

const pro = 'pro' as PlanId
const max = 'max' as PlanId
const ultra = 'ultra' as PlanId
const subscription: Subscription = {
  id: 'pro-subscription', planId: pro, slug: 'pro', name: 'PRO', status: 'active',
  renewsAt: null, cancelAtEnd: false, canUpgrade: true,
  billing: { amountMinor: 2000, currency: 'USD', interval: 'month' },
}
const maxPlan = { id: max, slug: 'max', name: 'MAX', description: '', currency: 'usd', priceCents: 4000, interval: 'month' }
const ultraPlan = { ...maxPlan, id: ultra, slug: 'ultra', name: 'ULTRA', priceCents: 8000 }
const plans: Plans = { subscriptions: [subscription], catalog: [ultraPlan, maxPlan] }

describe('Stamina upgrade eligibility', () => {
  it('chooses the closest higher tier for the exact active subscription', () => {
    expect(selectStaminaUpgrade(plans, pro)).toEqual({ subscription, plan: maxPlan })
    expect(selectStaminaUpgrade(plans, max)).toBeUndefined()
    expect(selectStaminaUpgrade({ ...plans, changeCatalog: [ultraPlan] }, pro)?.plan).toEqual(ultraPlan)
  })

  it.each<Partial<Subscription>>([
    { canUpgrade: false }, { freeTokenTrial: true }, { status: 'trialing' }, { status: 'past_due' },
    { cancelAtEnd: true }, { billing: null }, { slug: 'ultra' }, { slug: 'unknown' },
  ])('withholds a CTA when the source subscription is ineligible (%o)', (fields) => {
    expect(selectStaminaUpgrade({ ...plans, subscriptions: [{ ...subscription, ...fields }] }, pro)).toBeUndefined()
  })

  it('requires one matching source and a purchasable higher tier on its existing cycle', () => {
    const withoutSlug = { ...subscription }
    delete withoutSlug.slug
    const unnamed: import('@deepseek-ai/dsh-api-verboo-product/types').Plan = { ...maxPlan }
    delete unnamed.slug
    expect(selectStaminaUpgrade({ ...plans, subscriptions: [withoutSlug] }, pro)).toBeUndefined()
    expect(selectStaminaUpgrade({ ...plans, changeCatalog: [unnamed] }, pro)).toBeUndefined()
    expect(selectStaminaUpgrade({ ...plans, subscriptions: [subscription, { ...subscription, id: 'other' }] }, pro)).toBeUndefined()
    expect(selectStaminaUpgrade({ ...plans, changeCatalog: [maxPlan, { ...maxPlan, id: 'duplicate' as PlanId }] }, pro)).toBeUndefined()
    expect(selectStaminaUpgrade({ ...plans, changeCatalog: [
      { ...maxPlan, currency: 'BRL' }, { ...maxPlan, interval: 'quarter' }, { ...maxPlan, unavailable: true },
    ] }, pro)).toBeUndefined()
  })
})

describe('Stamina upgrade frequency', () => {
  const now = Date.UTC(2026, 11, 24)
  const shown = { shownAt: now, groupId: pro, recovered: false }

  it('shows first at exact zero and never repeats during a sustained depletion', () => {
    expect(advanceStaminaUpgradeHistory(undefined, pro, 12, now)).toBeUndefined()
    expect(advanceStaminaUpgradeHistory(undefined, pro, 0.01, now)).toBeUndefined()
    expect(advanceStaminaUpgradeHistory(undefined, pro, 0, now)).toEqual({ history: shown, show: true })
    expect(advanceStaminaUpgradeHistory(shown, pro, 0, now + staminaUpgradeCooldownMs * 2)).toBeUndefined()
  })

  it('requires enough recovery and a fresh exhaustion after the cooldown', () => {
    const canRepeatAt = now + staminaUpgradeCooldownMs
    expect(advanceStaminaUpgradeHistory(shown, pro, 49.99, now)).toBeUndefined()
    const recovered = advanceStaminaUpgradeHistory(shown, pro, 50, now)
    expect(recovered).toEqual({ history: { ...shown, recovered: true }, show: false })
    const tooEarly = advanceStaminaUpgradeHistory(recovered?.history, pro, 0, canRepeatAt - 1)
    expect(tooEarly).toEqual({ history: shown, show: false })
    expect(advanceStaminaUpgradeHistory(tooEarly?.history, pro, 0, canRepeatAt)).toBeUndefined()
    expect(advanceStaminaUpgradeHistory(recovered?.history, pro, 0, canRepeatAt))
      .toEqual({ history: { ...shown, shownAt: canRepeatAt }, show: true })
  })

  it('does not treat a different plan’s zero as a new exhaustion', () => {
    const recovered = { ...shown, recovered: true }
    const canRepeatAt = now + staminaUpgradeCooldownMs
    expect(advanceStaminaUpgradeHistory(recovered, max, 0, canRepeatAt)).toBeUndefined()
    const newGroup = advanceStaminaUpgradeHistory(recovered, max, 65, canRepeatAt)
    expect(newGroup).toEqual({ history: { ...recovered, groupId: max }, show: false })
    expect(advanceStaminaUpgradeHistory(newGroup?.history, max, 0, canRepeatAt)?.show).toBe(true)
  })
})
