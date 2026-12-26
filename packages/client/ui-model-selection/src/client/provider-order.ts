/** Shared provider names and display order for the composer and command model pickers. */
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'

/** Routes shown before every other provider: the account's plan, its credits, then the official API. */
const LEADING = ['deepseek-account', 'verboo-credits', 'deepseek-official']

function rank(id: string): number {
  const at = LEADING.indexOf(id)
  return at < 0 ? LEADING.length : at
}

/**
 * Put the account and official providers first, preserving every other relative order.
 * @param groups - Provider groups in catalog order.
 * @returns a sorted copy; model order within each group is unchanged.
 */
export function orderModelProviders<T extends { readonly id: string }>(groups: readonly T[]): T[] {
  return groups.toSorted((left, right) => rank(left.id) - rank(right.id))
}

/**
 * Name a provider; the routes served with the signed-in account have localized names.
 * @param provider - catalog group or listing failure.
 * @param t - translate bound to the `model` namespace.
 * @returns the name to display.
 */
export function providerLabel(provider: { readonly id: string; readonly name: string }, t: TranslateNS<'model'>): string {
  return provider.id === 'deepseek-account' ? t('provider.account')
    : provider.id === 'verboo-credits' ? t('provider.credits') : provider.name
}
