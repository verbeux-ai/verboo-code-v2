/** Customer servers of the signed-in account. The provider behind them never crosses this module. */
import { z } from 'zod'
import type { AccountSessionId } from '@deepseek-ai/dsh-deepseek-account/types'
import { AccountRequestError } from '@deepseek-ai/dsh-verboo-account'
import { serverConnection, type ServerConnection } from './vps-connection.ts'
import type { CloudServer, CloudServerAction, CloudServerId, CloudServers } from './types.ts'

/** How long one observation answers whether this account has servers. */
const AVAILABILITY_MS = 60_000

const serverId = z.uuid().transform(value => value as CloudServerId)
const overview = z.object({
  data: z.object({
    enabled: z.boolean(),
    canBuy: z.boolean(),
    plans: z.array(z.object({
      code: z.string(), name: z.string(), vcpu: z.number(), memoryMb: z.number(), diskGb: z.number(),
    })),
    entitlements: z.array(z.object({ id: z.string(), renewable: z.boolean(), available: z.number() })),
    machines: z.array(z.object({
      id: serverId, entitlementId: z.string(), name: z.string(), planCode: z.string(),
      state: z.string(), guestState: z.string(), ipv4: z.string().optional(),
      expiresAt: z.iso.datetime({ offset: true }), emailNotices: z.boolean().optional(),
    })),
  }),
})
type Machine = z.infer<typeof overview>['data']['machines'][number]

const statuses: Partial<Record<string, CloudServer['status']>> = {
  creating: 'creating', suspended: 'suspended', terminating: 'terminating', terminated: 'terminated',
}

function statusOf(machine: Machine): CloudServer['status'] {
  if (machine.state !== 'ready') return statuses[machine.state] ?? 'unknown'
  if (machine.guestState === 'stopped') return 'stopped'
  return machine.guestState === 'installing' ? 'reinstalling' : 'running'
}

/**
 * Project the account overview for display and tools.
 * @param value - raw backend response.
 * @returns servers with their plan resources and a single status.
 */
export function cloudServers(value: unknown): CloudServers {
  const { data } = overview.parse(value)
  return {
    enabled: data.enabled,
    canBuy: data.canBuy,
    waiting: data.entitlements.reduce((total, period) => total + period.available, 0),
    servers: data.machines.map((machine) => {
      const plan = data.plans.find(row => row.code === machine.planCode)
      return {
        id: machine.id,
        name: machine.name,
        plan: plan === undefined ? null
          : { name: plan.name, vcpu: plan.vcpu, memoryGb: plan.memoryMb / 1024, diskGb: plan.diskGb },
        status: statusOf(machine),
        address: machine.ipv4 ?? null,
        expiresAt: machine.expiresAt,
        renewable: data.entitlements.some(period => period.id === machine.entitlementId && period.renewable),
        emailNotices: machine.emailNotices ?? null,
      }
    }),
  }
}

/** Reads and commands fenced to the login that issued them. */
export class CloudServerAccess {
  private seen: { session: AccountSessionId; available: boolean; at: number } | undefined
  private refresh: Promise<unknown> | undefined
  private readonly names = new Map<CloudServerId, string>()
  constructor(
    private readonly request: (
      path: string, session: AccountSessionId, method: 'GET' | 'PATCH' | 'POST', body?: unknown, signal?: AbortSignal,
    ) => Promise<unknown>,
    private readonly session: () => Promise<AccountSessionId | undefined>,
  ) {}

  /**
   * Read the account's servers and remember whether it has any.
   * @param signal - caller cancellation.
   * @returns the current projection.
   */
  async list(signal?: AbortSignal): Promise<CloudServers> {
    const session = await this.session()
    if (session === undefined) throw new AccountRequestError('authentication_invalid')
    const value = cloudServers(await this.request('/api/me/vps', session, 'GET', undefined, signal))
    this.seen = { session, available: value.enabled && value.servers.length > 0, at: Date.now() }
    for (const { id, name } of value.servers) this.names.set(id, name)
    return value
  }

  /**
   * Name a server without asking the network.
   * @param id - server identity.
   * @returns its latest known name, or undefined before the first list.
   */
  nameOf(id: CloudServerId): string | undefined {
    return this.names.get(id)
  }

  /**
   * Queue one power or reinstall command on an owned server.
   * @param id - server from the latest list.
   * @param action - requested command.
   * @param confirmName - exact server name, which the backend requires to erase it.
   * @param signal - caller cancellation.
   */
  async control(id: CloudServerId, action: CloudServerAction, confirmName?: string, signal?: AbortSignal): Promise<void> {
    const session = await this.session()
    if (session === undefined) throw new AccountRequestError('authentication_invalid')
    await this.request(`/api/me/vps/${serverId.parse(id)}/commands`, session, 'POST', {
      kind: z.enum(['start', 'stop', 'restart', 'reinstall']).parse(action),
      ...(confirmName === undefined ? {} : { confirmName }),
    }, signal)
  }

  /**
   * Change how the account calls an owned server, or whether it sends e-mail about it.
   * @param id - server from the latest list.
   * @param change - what changes. The backend checks the name.
   * @param signal - caller cancellation.
   */
  async edit(
    id: CloudServerId, change: { readonly name: string } | { readonly emailNotices: boolean }, signal?: AbortSignal,
  ): Promise<void> {
    const session = await this.session()
    if (session === undefined) throw new AccountRequestError('authentication_invalid')
    await this.request(`/api/me/vps/${serverId.parse(id)}`, session, 'PATCH', change, signal)
  }

  /**
   * Authorize one direct request to an owned server.
   * @param id - server from the latest list.
   * @param signal - caller cancellation.
   * @returns address, certificate hash and a ticket valid once, for about a minute.
   */
  async connection(id: CloudServerId, signal?: AbortSignal): Promise<ServerConnection> {
    const session = await this.session()
    if (session === undefined) throw new AccountRequestError('authentication_invalid')
    return serverConnection.parse(await this.request(`/api/me/vps/${serverId.parse(id)}/connection`, session, 'POST', {}, signal))
  }

  /**
   * Answer from memory whether this login has servers, so preparing a model
   * step never waits for the network. A stale answer refreshes in the background.
   * @returns whether the last observation of this login found a server.
   */
  async available(): Promise<boolean> {
    const session = await this.session()
    if (session === undefined) return false
    const known = this.seen?.session === session ? this.seen : undefined
    if (known === undefined || Date.now() - known.at >= AVAILABILITY_MS) {
      this.refresh ??= this.list().catch(() => {
        this.seen = { session, available: known?.available ?? false, at: Date.now() }
      }).finally(() => { this.refresh = undefined })
    }
    return known?.available ?? false
  }
}
