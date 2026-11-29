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
 * Cache isolation includes both the account and its accepted credential revision.
 * @param account - The current profile and credential state.
 * @returns The isolated resource address, or an empty string while the account is unavailable.
 */
export function usageWindowsAddress(account: Account): string {
  const { view, profile } = account
  return view?.status === 'credential-stored' && view.credentialRevision !== undefined && profile?.id != null
    ? `dsh-resource://verboo-usage-windows/${encodeURIComponent(view.credentialRevision)}/${encodeURIComponent(profile.id)}`
    : ''
}

/**
 * Build the Plans-only poller and its explicit retry.
 * @param read - Remote call that reads the account allowance windows.
 * @param account - Current account state used to fence reads during account changes.
 * @param intervalMs - Interval between refreshes while Plans is visible.
 * @returns The allowance resource provider and manual refresh command.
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
