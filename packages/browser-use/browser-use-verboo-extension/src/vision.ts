import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'

/**
 * Resolve the request's model and refuse screen capture when it lacks image input.
 * @param ctx - Host services.
 * @param agent - Agent that owns the browser request.
 * @param signal - Request cancellation.
 */
export async function requireVisionInput(ctx: Context, agent: Agent | undefined, signal: AbortSignal): Promise<void> {
  if (agent === undefined) throw new Error('visual fallback requires an agent-owned browser conversation')
  const routed = agent.session.requestHeader()?.config
  const provider = routed?.provider ?? agent.options.provider
  const model = routed?.model ?? agent.options.model
  if (provider === undefined || model === undefined) {
    throw new Error('visual fallback could not resolve the selected model; select an image-capable model and retry')
  }
  const info = await ctx.llm.resolveModelInfo(provider, model, signal)
  signal.throwIfAborted()
  if (!info.inputModalities?.includes('image')) {
    throw new Error(`visual fallback needs model "${model}" to accept image input; switch to an image-capable model and retry`)
  }
}
