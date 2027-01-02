/** Keeps the secrets of the vault out of the model and of the session. @module */
import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-schedule'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import type { BaseSystem } from './server.ts'

/** Give a copy with other texts, in the order in which the texts were collected. */
function rewrite<Value>(value: Value, next: (text: string) => string): Value
function rewrite(value: unknown, next: (text: string) => string): unknown {
  if (typeof value === 'string') return next(value)
  if (Array.isArray(value)) return value.map((one: unknown) => rewrite(one, next))
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(Object.entries(value).map(([key, one]: [string, unknown]) => [key, rewrite(one, next)]))
}

/** Hide the secrets in every text of a JSON value. The same value comes back when it has none. */
async function hidden<Value>(server: BaseSystem, value: Value, signal: AbortSignal): Promise<Value> {
  const texts: string[] = []
  rewrite(value, (text) => {
    texts.push(text)
    return text
  })
  const clean = await server.hide(texts, signal)
  if (clean === texts) return value
  let at = 0
  return rewrite(value, () => clean[at++] as string)
}

/** How long an automation waits for the base system before it counts as failed. */
const CHECK_MS = 10_000

/**
 * Hide the secrets of the vault in what the user writes, in what automations print and send, and in what tools return,
 * before the model or the session has them.
 * @param ctx - Engine context.
 * @param server - Connection to the base system.
 */
export function hideSecrets(ctx: Context, server: BaseSystem): void {
  ctx.on('agent/pre-step', async ({ signal }, next): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    const content = decision.messages.map(message => message.content)
    const clean = await hidden(server, content, signal)
    return clean === content ? decision
      : {
        ...decision,
        messages: decision.messages.map((message, index) => ({ ...message, content: clean[index] as typeof message.content })),
      }
  }, { prepend: true })
  ctx.on('schedule/text', async (_text, next) => await hidden(server, await next(), AbortSignal.timeout(CHECK_MS)), { prepend: true })
  ctx.on('tools/execute', async (exec, next): Promise<ToolExecutionResult> => {
    const result = await next()
    try {
      return await hidden(server, result, exec.signal)
    } catch (error) {
      if (exec.signal.aborted) throw error
      // An unchecked result could carry a password into the session, where it would stay.
      const message = 'The tool ran, but its result was withheld because the server could not check it for saved passwords. Inspect the outcome in another way.'
      return { isError: true, error: { message }, content: [{ type: 'text', text: `Error: ${message}` }] }
    }
  }, { prepend: true })
}
