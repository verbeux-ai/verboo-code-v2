/**
 * What conversations on servers did while no application of the user was connected.
 *
 * A server tells it once, to the first application that connects, so it stays here until the user has seen it.
 */
import type { SessionId } from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import type { CloudHost } from './cloud-host.ts'
import type { CloudAbsence, CloudMissed } from './types.ts'

/** A shorter absence after the first connection is a lost connection or a computer that slept for a moment. */
const ABSENCE_MS = 5 * 60_000

const answer = z.object({
  since: z.iso.datetime({ offset: true }).optional(),
  conversations: z.array(z.object({
    id: z.string().transform(id => id as SessionId), state: z.enum(['finished', 'failed', 'waiting']), at: z.iso.datetime({ offset: true }),
  })),
})

/** Keeps what the user missed until it was seen. */
export class CloudAway {
  private since: string | undefined
  private readonly missed = new Map<SessionId, CloudMissed>()
  private readonly met = new Set<string>()

  /**
   * @param changed - called when there is something else to show.
   */
  constructor(private readonly changed: () => void) {}

  /**
   * Ask a server that connected what happened meanwhile.
   * @param host - the server.
   */
  async connected(host: CloudHost): Promise<void> {
    const first = !this.met.has(host.place)
    this.met.add(host.place)
    const told = await host.link.away()
    if (told === undefined) return
    const { since, conversations } = answer.parse(JSON.parse(told))
    if (since === undefined || conversations.length === 0) return
    if (!first && Date.now() - Date.parse(since) < ABSENCE_MS) return
    if (this.since === undefined || Date.parse(since) < Date.parse(this.since)) this.since = since
    for (const one of conversations) this.missed.set(one.id, one)
    this.changed()
  }

  /**
   * Forget what the user saw.
   * @param id - the conversation that was opened, or null for all of them.
   */
  seen(id: SessionId | null): void {
    if (id === null) this.missed.clear()
    else this.missed.delete(id)
    if (this.missed.size === 0) this.since = undefined
    this.changed()
  }

  /**
   * Tell what the user has not seen yet.
   * @returns newest first, or null when there is nothing.
   */
  absence(): CloudAbsence | null {
    return this.since === undefined ? null
      : { since: this.since, conversations: [...this.missed.values()].sort((left, right) => Date.parse(right.at) - Date.parse(left.at)) }
  }
}
