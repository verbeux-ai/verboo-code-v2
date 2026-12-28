/** Read account allowance only while the Plans page has a visible reader. */
import type { ClientRemote } from '@deepseek-ai/dsh-api-remotes/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { accountAddress, createAccountResource, type AccountResource, type AddressedAccount } from './account-resource.ts'

/**
 * Address the allowance of one account and credential revision.
 * @param account - The current credential and profile snapshots.
 * @returns A resource address or an empty string while no account is addressable.
 */
export function usageWindowsAddress(account: AddressedAccount): string {
  return accountAddress('verboo-usage-windows', account)
}

/**
 * Build the Plans-only poller and its explicit retry.
 * @param read - Fetches allowances from the Host.
 * @param account - The observed credential and profile snapshots.
 * @param intervalMs - The delay between allowance reads.
 * @returns The resource provider and its refresh action.
 */
export function createUsageWindowsResource(
  read: ClientRemote['verboo']['getUsageWindows'], account: ObservableSnapshot<AddressedAccount>, intervalMs: number,
): AccountResource<'verboo-usage-windows'> {
  return createAccountResource('verboo-usage-windows', read, account, intervalMs)
}
