/** Read account allowance only while the Plans page has a visible reader. */
import type { ClientRemote } from '@deepseek-ai/dsh-api-remotes/client'
import type { ProductError, UsageWindowsStatus } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { ResourceProvider } from '@deepseek-ai/dsh-client-resources/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ProductSnapshot } from './model.ts'
import { pollAccountResource } from './polled-resource.ts'

type Account = Pick<ProductSnapshot, 'profile' | 'view'>
type Failure = ProductError | 'offline'
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'verboo/usage-windows-unavailable': { reason: Failure }
  }
}

/**
 * Address the cache entry for one account and credential revision.
 * @param account - The current credential and profile snapshots.
 * @returns A resource address or an empty string while no account is addressable.
 */
export function usageWindowsAddress(account: Account): string {
  const { view, profile } = account
  return view?.status === 'credential-stored' && view.credentialRevision !== undefined && profile?.id != null
    ? `dsh-resource://verboo-usage-windows/${encodeURIComponent(view.credentialRevision)}/${encodeURIComponent(profile.id)}`
    : ''
}

/**
 * Build the Plans-only poller and its explicit retry.
 * @param read - Fetches allowances from the Host.
 * @param account - The observed credential and profile snapshots.
 * @param intervalMs - The delay between allowance reads.
 * @returns The resource provider and its refresh action.
 */
export function createUsageWindowsResource(read: ClientRemote['verboo']['getUsageWindows'],
  account: ObservableSnapshot<Account>, intervalMs: number): { provider: ResourceProvider<'verboo-usage-windows'>; refresh(): void } {
  const refreshers = new Set<() => void>()
  const failure = (reason: Failure): RemoteResult<UsageWindowsStatus[]> => ({
    ok: false, error: new RemoteError('verboo/usage-windows-unavailable', 'Allowance refresh is unavailable.', { reason }),
  })
  return {
    refresh: () => { for (const refresh of refreshers) refresh() },
    provider: {
      protocol: 'verboo-usage-windows',
      open: (address, { signal }) => pollAccountResource(read, {
        signal, intervalMs, refreshers,
        owned: () => address !== '' && usageWindowsAddress(account.getSnapshot()) === address,
        subscribe: onChange => account.subscribe(onChange),
        offline: () => failure('offline'),
        failed: () => failure('contract_error'),
        interpret: result => !result.ok ? [result] : result.value.ok
          ? [{ ok: true, value: result.value.data }]
          : [failure(result.value.code)],
      }),
    },
  }
}
