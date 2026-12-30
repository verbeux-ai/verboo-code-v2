/** Readings of a server as the interface shows them. */
import type { CloudServer, CloudServerId, ServerUsage } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { ResourceSnapshot } from '@deepseek-ai/dsh-client-resources/client'
import { accountAddress, type AddressedAccount } from './account-resource.ts'
import type { ProductProps } from './contracts.ts'

/** Plans state memory in binary and disk in decimal gigabytes, as the servers are sold. */
const MEMORY_GB = 1024 ** 3
const DISK_GB = 1000 ** 3

/**
 * Address the readings of one server.
 * @param account - current credential and profile snapshots.
 * @param id - server identity.
 * @returns a resource address, or an empty string while no account is addressable.
 */
export function serverUsageAddress(account: AddressedAccount, id: CloudServerId): string {
  return accountAddress('verboo-server-usage', account, id)
}

/** One resource of a server. */
export interface ServerMeter {
  id: 'memory' | 'cpu' | 'disk'
  icon: 'memory-stick' | 'cpu' | 'hard-drive'
  name: string
  /** Used share from 0 through 100; undefined before a reading. */
  used: number | undefined
  /** Amounts behind the share. */
  detail: string
}

/** What the page and the sidebar show about one server. */
export interface ServerReading {
  meters: readonly [memory: ServerMeter, cpu: ServerMeter, disk: ServerMeter]
  /** Why the meters are empty or old. */
  notice: string | undefined
  stale: boolean
}

/**
 * Project the latest reading of a server.
 * @param server - server with the resources of its plan.
 * @param resource - its polled readings.
 * @param locale - BCP-47 tag of the interface language.
 * @param t - product copy.
 * @returns three meters, empty while there is no reading or the server is off.
 */
export function serverReading(
  server: CloudServer, resource: ResourceSnapshot<ServerUsage>, locale: string, t: ProductProps['t'],
): ServerReading {
  const { failure } = resource
  const off = failure?.code === 'verboo/account-read-unavailable' && failure.details.reason === 'server_stopped'
  const usage = off ? undefined : resource.value
  const gb = (value: number) => new Intl.NumberFormat(locale, {
    style: 'unit', unit: 'gigabyte', maximumFractionDigits: 1,
  }).format(value)
  const meter = (
    id: ServerMeter['id'], icon: ServerMeter['icon'], name: string, share: { used: number; total: number } | undefined, detail: string,
  ): ServerMeter => ({ id, icon, name, detail, used: share && Math.min(100, share.used / share.total * 100) })
  const memory = usage && { used: usage.memory.usedBytes / MEMORY_GB, total: usage.memory.totalBytes / MEMORY_GB }
  // The disk is a little larger than the plan. Counting on the contracted size warns before it is full.
  const disk = usage && { used: usage.disk.usedBytes / DISK_GB, total: server.plan?.diskGb ?? usage.disk.totalBytes / DISK_GB }
  const of = (share: { used: number; total: number } | undefined) => share === undefined ? ''
    : t('serverUsed', { used: gb(Math.min(share.used, share.total)), total: gb(share.total) })
  return {
    meters: [
      meter('memory', 'memory-stick', t('serverMemory'), memory, of(memory)),
      meter('cpu', 'cpu', t('serverCpu'), usage && { used: usage.cpu.percent, total: 100 }, usage === undefined ? '' : `${String(usage.cpu.cores)} vCPU`),
      meter('disk', 'hard-drive', t('serverDisk'), disk,
        disk === undefined ? '' : `${of(disk)}, ${t('serverFree', { free: gb(Math.max(0, disk.total - disk.used)) })}`),
    ],
    notice: off ? t('serverStopped')
      : resource.status !== 'failed' ? undefined : t(usage === undefined ? 'serverUsageFailed' : 'serverUsageStale'),
    stale: resource.status === 'failed',
  }
}
