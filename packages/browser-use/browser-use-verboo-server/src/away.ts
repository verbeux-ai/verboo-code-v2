/** Tells the base system what conversations did, so that it can tell the user while no application is open. @module */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-gateway'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { BaseSystem, ConversationState } from './server.ts'

/** Nothing announces a request that waits for the user, so the pending ones are read this often. */
const LOOK_MS = 5_000
const ANSWER_MS = 10_000

/**
 * Report the end of each turn, and each conversation that starts or stops waiting for the user. What is said in a
 * conversation is never reported. What the base system did not take is sent again.
 * @param ctx - Engine context.
 * @param server - Connection to the base system.
 */
export function reportConversations(ctx: Context, server: BaseSystem): void {
  ctx.inject(['typertGateway', 'sessions'], (scoped) => {
    const unsent = new Map<SessionId, ConversationState>()
    let waiting: ReadonlySet<SessionId> = new Set()
    let sending = false
    const stopped = new AbortController()

    /** The conversation that the user sees, also for a request of one of its subagents. */
    const shown = (id: SessionId): SessionId => {
      const header = scoped.sessions.get(id)?.header
      return header?.origin !== 'subagent' || header.parentSession === undefined ? id : shown(header.parentSession)
    }

    const send = async (): Promise<void> => {
      const states = new Map(unsent)
      await server.conversations(Object.fromEntries(states), AbortSignal.any([stopped.signal, AbortSignal.timeout(ANSWER_MS)]))
      const unchanged = [...states].filter(([id, state]) => unsent.get(id) === state)
      for (const [id] of unchanged) unsent.delete(id)
    }

    const look = (): void => {
      const now = new Set(scoped.typertGateway.getPendingRemoteEvents().map(({ agentId }) => shown(SessionId(agentId))))
      for (const id of now) if (!waiting.has(id)) unsent.set(id, 'waiting')
      for (const id of waiting) {
        const state = unsent.get(id)
        // The end of its turn says more than that it no longer waits.
        if (!now.has(id) && (state === undefined || state === 'waiting')) unsent.set(id, 'working')
      }
      waiting = now
      if (sending || unsent.size === 0) return
      sending = true
      void send().catch((error: unknown) => {
        if (!stopped.signal.aborted) ctx.logger.warn(`verboo server: conversations could not be reported yet: ${String(error)}`)
      }).finally(() => { sending = false })
    }

    scoped.on('session/event', (session, event) => {
      if (event.type !== 'turn/end' || session.header.origin === 'subagent') return
      const { kind } = event.data.reason
      if (kind === 'completed' || kind === 'max-tokens') unsent.set(session.id, 'finished')
      else if (kind === 'error') unsent.set(session.id, 'failed')
    })
    scoped.effect(() => {
      const timer = setInterval(look, LOOK_MS)
      return () => {
        clearInterval(timer)
        stopped.abort()
      }
    })
  })
}
