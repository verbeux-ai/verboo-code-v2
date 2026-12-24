/** Choose the next paid tier for the enrolled plan that supplied the Stamina reading. */
import type { Plan, PlanId, Plans, Subscription } from '@deepseek-ai/dsh-api-verboo-product/types'

const paidTiers: readonly string[] = ['lite', 'pro', 'max', 'ultra']

/** An exact current subscription and the higher plan offered for its billing cycle. */
export interface StaminaUpgradeOffer {
  subscription: Subscription
  plan: Plan
}

/**
 * Find an unambiguous, server-authorized subscription with a higher available tier.
 * @param plans - the current account's subscription and change catalogs.
 * @param groupId - the selected model's exact group with a confirmed Stamina reading.
 * @returns the nearest higher tier in the current currency and cycle, when available.
 */
export function selectStaminaUpgrade(plans: Plans, groupId: PlanId): StaminaUpgradeOffer | undefined {
  const subscriptions = plans.subscriptions.filter(row =>
    row.planId === groupId && row.status === 'active' && row.freeTokenTrial !== true && row.billing !== null)
  const subscription = subscriptions[0]
  if (subscriptions.length !== 1 || subscription === undefined || !subscription.canUpgrade ||
    subscription.activeChangeId !== undefined || subscription.cancelAtEnd || subscription.cancellation != null) return
  const billing = subscription.billing
  const currentTier = paidTiers.indexOf(subscription.slug ?? '')
  if (billing === null || billing.amountMinor <= 0 || currentTier < 0) return
  const currency = billing.currency.toUpperCase()
  const eligible = (plans.changeCatalog ?? plans.catalog).filter(plan =>
    !plan.unavailable && plan.id !== groupId && plan.interval === billing.interval && plan.currency?.toUpperCase() === currency &&
    plan.priceCents !== null && plan.priceCents > billing.amountMinor && paidTiers.indexOf(plan.slug ?? '') > currentTier)
  const nextTier = paidTiers.slice(currentTier + 1).find(tier => eligible.some(plan => plan.slug === tier))
  const offers = eligible.filter(plan => plan.slug === nextTier)
  return offers.length === 1 && offers[0] ? { subscription, plan: offers[0] } : undefined
}
