import { describe, expect, it } from 'vitest'
import type { PlanId, Plans, Subscription } from '@deepseek-ai/dsh-api-verboo-product/types'
import { selectStaminaUpgrade } from '../src/client/stamina-upgrade.ts'

const pro = 'pro' as PlanId
const max = 'max' as PlanId
const ultra = 'ultra' as PlanId
const subscription: Subscription = {
  id: 'pro-subscription', planId: pro, slug: 'pro', name: 'PRO', status: 'active',
  renewsAt: null, cancelAtEnd: false, canUpgrade: true,
  billing: { amountMinor: 2000, currency: 'USD', interval: 'month' },
}
const maxPlan = { id: max, slug: 'max', name: 'MAX', description: '', currency: 'USD', priceCents: 4000, interval: 'month' }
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
    expect(selectStaminaUpgrade({ ...plans, subscriptions: [subscription, { ...subscription, id: 'other' }] }, pro)).toBeUndefined()
    expect(selectStaminaUpgrade({ ...plans, changeCatalog: [maxPlan, { ...maxPlan, id: 'duplicate' as PlanId }] }, pro)).toBeUndefined()
    expect(selectStaminaUpgrade({ ...plans, changeCatalog: [
      { ...maxPlan, currency: 'BRL' }, { ...maxPlan, interval: 'quarter' }, { ...maxPlan, unavailable: true },
    ] }, pro)).toBeUndefined()
  })
})
