/** What this computer lends to the servers where its projects work, and takes back once nothing of it is there anymore. */
import type { CloudHost } from './cloud-host.ts'
import { pause } from './cloud-streams.ts'
import { Turns } from './cloud-turns.ts'

/** Longest wait of a project that is about to work on a server. */
const ARRIVAL_MS = 3_000

/** What a loan needs from the servers around it. */
export interface CloudLoansOwner {
  /** Servers that this computer knows. */
  hosts(): readonly CloudHost[]
  /** Whether something of this computer works on a server, or is about to. */
  needs(place: string): boolean
  /** Report a failure, unless a server that does not answer explains it. */
  excuse(error: unknown): void
}

/** Keeps one kind of loan equal on every server that needs it. */
export abstract class CloudLoans {
  private readonly passes = new Turns<string>()
  private readonly waiting = new Set<string>()
  /** Identifies what each connected server has. */
  protected readonly given = new Map<string, string>()

  /** @param owner - servers of this computer. */
  constructor(protected readonly owner: CloudLoansOwner) {}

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
        if (host.connected !== undefined) await this.settle(host)
      }).catch((error: unknown) => { this.owner.excuse(error) })
    }
  }

  /**
   * Wait a moment for a server to have what it needs, before a conversation continues there.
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

  /** Give a connected server what it needs, or take it back. */
  protected abstract settle(host: CloudHost): Promise<void>
}
