/** Account-owned Host reads that share one address format, failure code and polling loop. */
import type { ServerRunError } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { ResourceProtocolMap, ResourceProvider } from '@deepseek-ai/dsh-client-resources/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ProductSnapshot } from './model.ts'
import { pollAccountResource } from './polled-resource.ts'
import type {} from './contracts.ts'

/** Account facts that identify one cache entry. */
export type AddressedAccount = Pick<ProductSnapshot, 'profile' | 'view'>
type Protocol = 'verboo-usage-windows' | 'verboo-credits' | 'verboo-server-usage'
type Failure = ServerRunError | 'offline'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'verboo/account-read-unavailable': { reason: Failure }
  }
}

/** One Host answer: a value, or a fixed reason for its absence. */
type AccountReading<Value> = { ok: true; data: Value } | { ok: false; code: ServerRunError }

/** Resource provider and the refresh shared by its mounted views. */
export interface AccountResource<P extends Protocol> {
  provider: ResourceProvider<P>
  refresh(): void
}

/**
 * Address the cache entry for one account and credential revision.
 * @param protocol - resource protocol.
 * @param account - current credential and profile snapshots.
 * @param item - what the entry is about, for an account with several of them.
 * @returns a resource address, or an empty string while no account is addressable.
 */
export function accountAddress(protocol: Protocol, account: AddressedAccount, item?: string): string {
  const { view, profile } = account
  return view?.status === 'credential-stored' && view.credentialRevision !== undefined && profile?.id != null
    ? `dsh-resource://${protocol}/${encodeURIComponent(view.credentialRevision)}/${encodeURIComponent(profile.id)}${item === undefined ? '' : `/${encodeURIComponent(item)}`}`
    : ''
}

/**
 * Build one account poller and its explicit refresh.
 * @param protocol - resource protocol.
 * @param read - Host read of one address; authentication stays on the Host.
 * @param account - observed credential and profile snapshots.
 * @param intervalMs - delay between reads.
 * @returns the resource provider and its refresh action.
 */
export function createAccountResource<P extends Protocol>(
  protocol: P,
  read: (signal: AbortSignal, item: string | undefined) => Promise<RemoteResult<AccountReading<ResourceProtocolMap[P]>>>,
  account: ObservableSnapshot<AddressedAccount>,
  intervalMs: number,
): AccountResource<P> {
  const refreshers = new Set<() => void>()
  const failure = (reason: Failure): RemoteResult<ResourceProtocolMap[P]> => ({
    ok: false, error: new RemoteError('verboo/account-read-unavailable', 'The account reading is unavailable.', { reason }),
  })
  return {
    refresh: () => { for (const refresh of refreshers) refresh() },
    provider: {
      protocol,
      open: (address, { signal }) => {
        const item = address.split('/')[5]
        const id = item === undefined ? undefined : decodeURIComponent(item)
        return pollAccountResource(reading => read(reading, id), {
          signal, intervalMs, refreshers,
          owned: () => address !== '' && accountAddress(protocol, account.getSnapshot(), id) === address,
          subscribe: onChange => account.subscribe(onChange),
          offline: () => failure('offline'),
          failed: () => failure('contract_error'),
          interpret: result => !result.ok ? [result] : result.value.ok
            ? [{ ok: true, value: result.value.data }]
            : [failure(result.value.code)],
        })
      },
    },
  }
}
