import { LlmError } from '@deepseek-ai/dsh-llm'

/** Deterministic transport boundary; cancellation belongs to the shipped account provider. */
export const inject = ['llm', 'agents']
export function apply(ctx) {
  ctx.on('agent/request', ({ turn }, next) => {
    if (turn === 2) {
      throw new LlmError('Account renewal unavailable', 'ACCOUNT_REFRESH_FAILED', { retainUnsentInput: true })
    }
    return next()
  })
  ctx.on('llm/stream', async function* (request, next) {
    if (request.provider !== 'deepseek-account') { yield* next(); return }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'Before sign-out' }
    ctx.emit('deepseek-account/signed-out')
    request.signal.throwIfAborted()
  })
}
