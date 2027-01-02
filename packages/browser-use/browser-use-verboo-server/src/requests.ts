/** Requests that wait for the user in every window of the conversation and in the base system at once. @module */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { scopeTarget } from '@deepseek-ai/dsh-scope'
import type { Answer } from './server.ts'
import type { ServerRequest, ServerRequestOutcome } from './types.ts'

/** How long a request that every window refused waits before they see it again. */
const AGAIN_MS = 5_000

/** Show a request until a window answers it. One that starts, updates or is too old passes it on, and another may come. */
async function shownTo(ctx: Context, agent: Agent, request: ServerRequest, signal: AbortSignal): Promise<ServerRequestOutcome> {
  for (;;) {
    const outcome = await ctx.waterfall(scopeTarget(agent, agent), 'verboo-server/request', { request, agent, signal }, () => Promise.resolve(null))
    if (outcome !== null) return outcome
    signal.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const stop = (): void => {
        clearTimeout(timer)
        reject(new Error('The request ended before a window could show it again.'))
      }
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', stop)
        resolve()
      }, AGAIN_MS)
      signal.addEventListener('abort', stop, { once: true })
    })
  }
}

/**
 * Ask the user for something, and wait for the first answer.
 * @param ctx - Engine context that dispatches the request.
 * @param agent - Conversation that waits.
 * @param request - What the user is asked for.
 * @param signal - Cancels the request.
 * @param wait - Waits in the base system, where the secret arrives and where the page has its own button.
 * @returns The answer of the base system, or a status alone when the user answered in the conversation.
 */
export async function askUser(
  ctx: Context, agent: Agent, request: ServerRequest, signal: AbortSignal, wait: (signal: AbortSignal) => Promise<Answer>,
): Promise<Answer> {
  if (agent.session.header.origin === 'subagent') {
    return { status: 'not-available', note: 'Only the main conversation reaches the user. End with what you need from them in your result.' }
  }
  const settled = new AbortController()
  const open = AbortSignal.any([signal, settled.signal])
  const waiting = wait(open)
  try {
    return await Promise.race([waiting, shownTo(ctx, agent, request, open).then(
      // A saved secret reaches the assistant through the base system, which knows its reference.
      outcome => outcome === 'done' && request.kind !== 'page' ? waiting : { status: outcome },
      // No window could show it. The base system still waits.
      () => waiting,
    )])
  } finally {
    settled.abort()
    // The one that lost ends with this cancellation.
    await Promise.allSettled([waiting])
  }
}
