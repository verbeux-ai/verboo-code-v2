/** Tells the model that a message was written in the bar over the applications. */
import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage, type ContextFormed, type UserMessage } from '@deepseek-ai/dsh-llm'
import { barGuidance } from './guidance.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /**
     * Guidance for a message of the bar; readers preserve the text without this plugin.
     * @persistenceAttribution
     */
    'verboo-computer-bar': { kind: 'verboo-computer-bar' } & ContextFormed
  }
}

function fromBar({ source }: UserMessage): boolean {
  return source.kind === 'user' && 'surface' in source && source.surface === 'computer-bar'
}

/**
 * Add the guidance of the bar after each message that came from it, also during a turn.
 * @param ctx - context whose agents receive the messages.
 */
export function explainBar(ctx: Context): void {
  ctx.on('agent/pre-step', async ({ messages, signal }, next): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted || !messages.some(fromBar)) return decision
    return {
      ...decision,
      messages: [...decision.messages, createUserMessage({
        content: [{ type: 'text', text: barGuidance }],
        source: { kind: 'verboo-computer-bar', form: 'instructions' },
      })],
    }
  })
}
