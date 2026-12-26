/** The account's credit balance: one slow poller for every mounted view, with a refresh after a top-up and when a paid turn stops. */
import type { ClientRemote } from '@deepseek-ai/dsh-api-remotes/client'
import type { CreditWallet } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { accountAddress, createAccountResource, type AccountResource, type AddressedAccount } from './account-resource.ts'

/**
 * Address the balance of one account and credential revision.
 * @param account - current credential and profile snapshots.
 * @returns a resource address, or an empty string while no account is addressable.
 */
export function creditsAddress(account: AddressedAccount): string {
  return accountAddress('verboo-credits', account)
}

/**
 * Build the balance poller and its explicit refresh.
 * @param read - Host read; authentication stays on the Host.
 * @param account - observed credential and profile snapshots.
 * @param intervalMs - delay between balance reads.
 * @returns the resource provider and its refresh action.
 */
export function createCreditsResource(
  read: ClientRemote['verboo']['getCredits'], account: ObservableSnapshot<AddressedAccount>, intervalMs: number,
): AccountResource<'verboo-credits'> {
  return createAccountResource('verboo-credits', read, account, intervalMs)
}

/** The balance as the interface shows it. */
export interface CreditsReading {
  /** Signed amount in US dollars. */
  balance: number
  /** Share left of the last credited balance, from 0 through 100; absent without that reference. */
  remaining: number | undefined
  /** Amount used since credits were last added; zero without that reference. */
  used: number
}

/**
 * Project a wallet for display.
 * @param wallet - Host balance.
 * @returns the balance and what was used of the last credited value.
 */
export function creditsReading(wallet: CreditWallet): CreditsReading {
  const balance = Number(wallet.balanceUsd)
  const full = wallet.fullUsd === undefined ? 0 : Number(wallet.fullUsd)
  if (balance <= 0) return { balance, remaining: 0, used: Math.max(0, full - balance) }
  if (full <= 0) return { balance, remaining: undefined, used: 0 }
  return { balance, remaining: Math.min(100, balance / full * 100), used: Math.max(0, full - balance) }
}

/**
 * Amount in US dollars. It rounds down, so the balance never reads higher than it is.
 * @param usd - signed amount.
 * @param locale - BCP-47 tag of the interface language.
 * @returns the localized amount with cents.
 */
export function usdText(usd: number, locale: string): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', roundingMode: 'floor' }).format(usd)
}

/**
 * Whole top-up amount without cents when it has none.
 * @param usd - offered amount.
 * @param locale - BCP-47 tag of the interface language.
 * @param currencyDisplay - `narrowSymbol` for a row of amounts, `symbol` where the currency has to be unmistakable.
 * @returns the localized amount.
 */
export function topupText(usd: number, locale: string, currencyDisplay: 'symbol' | 'narrowSymbol'): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency', currency: 'USD', currencyDisplay, trailingZeroDisplay: 'stripIfInteger',
  }).format(usd)
}

/**
 * Amount that fits inside a usage ball, rounded down.
 * @param usd - signed amount.
 * @returns whole dollars, or cents below one dollar.
 */
export function shortUsd(usd: number): string {
  if (usd <= 0) return '$0'
  if (usd < 0.01) return '<1¢'
  if (usd < 1) return `${Math.floor(Number((usd * 100).toFixed(4)))}¢`
  return usd < 1000 ? `$${Math.floor(usd)}` : `$${Math.floor(usd / 1000)}k`
}
