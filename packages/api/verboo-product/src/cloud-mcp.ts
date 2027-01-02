/**
 * The MCP servers of this computer on the servers where its projects work.
 *
 * The base system of a server runs them with their secrets, and its engine only sees their tools.
 */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-verboo-mcp'
import { z } from 'zod'
import type { CloudHost } from './cloud-host.ts'
import { CloudLoans, type CloudLoansOwner } from './cloud-loans.ts'
import type { CloudProjects } from './cloud-projects.ts'
import type { CloudServerId, ServerMcp } from './types.ts'

const states = z.object({ servers: z.array(z.object({
  name: z.string(),
  state: z.enum(['waiting', 'starting', 'ready', 'failed']),
  // A later server may know other reasons.
  reason: z.enum(['command_missing', 'stopped', 'refused', 'unreachable']).optional().catch(undefined),
  detail: z.string().optional(),
})) })

/** Lends the MCP servers that are switched on. */
export class CloudMcp extends CloudLoans {
  /**
   * @param ctx - Host context. Without MCP servers of the user, nothing here is given or taken back.
   * @param projects - durable record of what each server has.
   * @param owner - servers of this computer.
   * @param nameOf - name that the user gave to a server.
   */
  constructor(
    private readonly ctx: Context, private readonly projects: CloudProjects, owner: CloudLoansOwner,
    private readonly nameOf: (place: string) => string | undefined,
  ) {
    super(owner)
    ctx.inject(['verbooMcp'], () => { this.sync() })
    ctx.on('verboo-mcp/changed', () => { this.sync() })
  }

  /**
   * Read how the servers in use run them.
   * @param signal - caller cancellation.
   * @returns each server that answers, with the definitions that are switched on here.
   */
  async states(signal: AbortSignal): Promise<ServerMcp[]> {
    const service = this.ctx.get('verbooMcp')
    const hosts = this.owner.hosts().filter(({ connected, place }) => connected !== undefined && this.owner.needs(place))
    if (service === undefined || hosts.length === 0) return []
    const { servers, local } = await service.lend()
    const lent = new Set(servers.map(({ name }) => name))
    const read = await Promise.all(hosts.map(async ({ link, place }): Promise<ServerMcp | undefined> => {
      // A change of a moment ago is about to arrive there.
      await this.arrived(place)
      const answer = await link.ask('GET', '/v1/cloud/mcp', undefined, signal).catch((error: unknown) => { this.owner.excuse(error) })
      if (answer?.status !== 200) return undefined
      const there = states.parse(JSON.parse(answer.text)).servers.filter(({ name }) => lent.has(name))
      return {
        server: place as CloudServerId, name: this.nameOf(place) ?? null,
        states: [...there, ...local.map(name => ({ name, state: 'local' as const }))],
      }
    }))
    return read.filter(one => one !== undefined)
  }

  protected override async settle({ link, place }: CloudHost): Promise<void> {
    const service = this.ctx.get('verbooMcp')
    const needed = this.owner.needs(place)
    // While the definitions are not read yet, the server keeps what it has.
    if (needed && service === undefined) return
    const servers = service === undefined || !needed ? [] : (await service.lend()).servers
    if (servers.length === 0) {
      const loan = this.projects.loan('mcp', place)
      if (loan === undefined) return
      await link.mcp(loan.id, servers)
      await this.projects.endLoan('mcp', place)
      this.given.delete(place)
      return
    }
    const content = createHash('sha256').update(JSON.stringify(servers)).digest('hex')
    if (this.given.get(place) === content) return
    await link.mcp(await this.projects.lend('mcp', place), servers)
    this.given.set(place, content)
  }
}
