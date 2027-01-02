/** Starts automations with the requests that their web addresses received. @module */
import type { Context } from '@deepseek-ai/cordis'
import type { ScheduleId, WebRequest } from '@deepseek-ai/dsh-schedule/client'
import type {} from '@deepseek-ai/dsh-schedule'
import { AGAIN_MS, pause } from './pause.ts'
import type { AddressedRequest, BaseSystem } from './server.ts'

/** How long requests are kept for an automation whose delivery fails. */
const GIVE_UP_MS = 3_600_000
/** Requests that the base system may offer again after it restarts. */
const MAX_SETTLED = 1_000

interface Held extends AddressedRequest {
  readonly since: number
}

/**
 * Listen for requests and deliver them, oldest first and apart for each automation. One that runs, or that ran a moment
 * ago, gets those that arrived meanwhile together. The base system keeps each request until it hears what became of it.
 * @param ctx - Engine context.
 * @param server - Connection to the base system.
 */
export function startByAddress(ctx: Context, server: BaseSystem): void {
  ctx.inject(['schedule'], (scoped) => {
    const stopped = new AbortController()
    const { signal } = stopped
    const held = new Map<string, Held>()
    /** Requests that need nothing more, and whether the base system knows. */
    const settled = new Map<string, boolean>()
    const busy = new Set<ScheduleId>()

    const tell = async (id: string): Promise<void> => {
      try {
        await server.requestSettled(id, signal)
        if (settled.has(id)) settled.set(id, true)
      } catch {
        // The base system restarts, and hears it with the next ones.
      }
    }

    const settle = (requests: readonly Held[]): void => {
      for (const { id } of requests) {
        held.delete(id)
        settled.set(id, false)
        void tell(id)
      }
      for (const id of settled.keys()) {
        if (settled.size <= MAX_SETTLED) break
        settled.delete(id)
      }
    }

    const deliver = async (task: ScheduleId): Promise<void> => {
      const requests = [...held.values()].filter(one => one.task === task)
      const [first, ...rest] = requests
      if (first === undefined || busy.has(task)) return
      busy.add(task)
      try {
        const outcome = await scoped.schedule.receive(task, [first.request, ...rest.map(({ request }): WebRequest => request)])
        if (outcome.kind === 'started') settle(requests.slice(0, outcome.count))
        else if (outcome.kind === 'discarded') settle(requests)
      } catch (error) {
        if (signal.aborted) return
        ctx.logger.warn(`verboo server: automation ${JSON.stringify(task)} could not be started: ${String(error)}`)
        settle(requests.filter(({ since }) => Date.now() - since >= GIVE_UP_MS))
      } finally {
        busy.delete(task)
      }
    }

    const deliverAll = (): void => {
      for (const task of new Set([...held.values()].map(one => one.task))) void deliver(task)
    }

    const listen = async (): Promise<void> => {
      let after = 0
      for (;;) {
        try {
          for (const one of await server.requests(after, signal)) {
            after = Math.max(after, one.order)
            if (settled.has(one.id)) void tell(one.id)
            else if (!held.has(one.id)) held.set(one.id, { ...one, since: Date.now() })
          }
          deliverAll()
        } catch {
          if (signal.aborted) return
          // The base system restarts.
          await pause(signal)
        }
      }
    }

    scoped.on('schedule/deleted', (ids) => {
      for (const id of ids) {
        void server.closeAddress(id, signal).catch((error: unknown) => {
          ctx.logger.warn(`verboo server: the address of a deleted automation stays open: ${String(error)}`)
        })
      }
    })
    scoped.effect(() => {
      const timer = setInterval(() => {
        for (const [id, told] of settled) if (!told) void tell(id)
        deliverAll()
      }, AGAIN_MS)
      const listening = listen()
      return async () => {
        clearInterval(timer)
        stopped.abort()
        await listening
      }
    })
  })
}
