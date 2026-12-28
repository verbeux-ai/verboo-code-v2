/**
 * The ChatGPT account of this computer on the servers where its projects work.
 *
 * A server receives an access that ends after some days, and never what renews it. It goes on with that access while this
 * computer is off, and loses it when nothing of this computer is there anymore or when the user signs out.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { OpenAiAccount } from '@deepseek-ai/dsh-openai-account'
import type { CloudHost } from './cloud-host.ts'
import type { CloudProjects } from './cloud-projects.ts'
import { pause } from './cloud-streams.ts'
import { Turns } from './cloud-turns.ts'

/** Time between two looks at the access, which lasts for days. */
const LOOK_MS = 60 * 60 * 1_000
/** Longest wait of a project that is about to work on a server. */
const ARRIVAL_MS = 3_000

/** What the account needs from the servers around it. */
export interface CloudAccountsOwner {
  /** Servers that this computer knows. */
  hosts(): readonly CloudHost[]
  /** Whether something of this computer works on a server, or is about to. */
  needs(place: string): boolean
  /** Report a failure, unless a server that does not answer explains it. */
  excuse(error: unknown): void
}

/** Lends the account to each server that needs it, and takes it back. */
export class CloudAccounts {
  private readonly passes = new Turns<string>()
  private readonly waiting = new Set<string>()
  /** Access that each connected server has. */
  private readonly given = new Map<string, string>()
  /** When an access was last stored here, in epoch milliseconds. */
  private stored = 0

  /**
   * @param ctx - Host context. Without an account service, nothing here is given or taken back.
   * @param projects - durable record of what each server has.
   * @param owner - servers of this computer.
   */
  constructor(private readonly ctx: Context, private readonly projects: CloudProjects, private readonly owner: CloudAccountsOwner) {
    ctx.inject(['openaiAccount'], () => { this.sync() })
    ctx.on('openai-account/signed-out', () => { this.sync() })
    ctx.on('openai-account/stored', () => {
      this.stored = Date.now()
      this.sync()
    })
    ctx.effect(() => {
      const looking = setInterval(() => { this.sync() }, LOOK_MS)
      looking.unref()
      return () => { clearInterval(looking) }
    }, 'Verboo cloud accounts')
  }

  /**
   * Take a server that answers again as one that may have lost what it had.
   * @param host - the server.
   */
  connected(host: CloudHost): void {
    this.given.delete(host.place)
    this.sync()
  }

  /** Bring every server to what it needs now, after what is already being done. One that does not answer waits for its connection. */
  sync(): void {
    for (const host of this.owner.hosts()) {
      if (this.waiting.has(host.place)) continue
      this.waiting.add(host.place)
      this.passes.take(host.place, async () => {
        this.waiting.delete(host.place)
        await this.settle(host)
      }).catch((error: unknown) => { this.owner.excuse(error) })
    }
  }

  /**
   * Wait a moment for a server to have the account, before a conversation continues there.
   * @param place - the server.
   */
  async arrived(place: string): Promise<void> {
    const over = new AbortController()
    await Promise.race([this.passes.settled(place), pause(ARRIVAL_MS, over.signal)])
    over.abort()
  }

  /** Wait until nothing is being given or taken back. */
  async idle(): Promise<void> {
    await Promise.all(this.owner.hosts().map(({ place }) => this.passes.settled(place)))
  }

  private async settle({ connected, link, place }: CloudHost): Promise<void> {
    if (connected === undefined) return
    const account = this.ctx.get('openaiAccount')
    const access = this.owner.needs(place) ? await account?.lend() : null
    if (access === null) {
      const loan = this.projects.loan(place)
      if (loan === undefined) return
      await link.account(loan.id, null)
      await this.projects.endLoan(place)
      this.given.delete(place)
      return
    }
    // While this computer cannot tell, the server keeps what it has, which a task there may be using.
    if (access !== undefined && this.given.get(place) !== access.accessToken) {
      await link.account(await this.projects.lend(place, access.expiresAt), access)
      this.given.set(place, access.accessToken)
    }
    this.renew(account)
  }

  /** Renew an access in the middle of its life, so that a server can go on for days without this computer. */
  private renew(account: OpenAiAccount | undefined): void {
    // One that looks old as soon as it is stored must not be renewed again and again.
    if (Date.now() - this.stored < LOOK_MS) return
    account?.renewEarly().catch((error: unknown) => { this.owner.excuse(error) })
  }
}
