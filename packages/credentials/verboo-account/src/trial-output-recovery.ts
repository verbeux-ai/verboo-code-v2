/** Validate trial continuations and retries of interrupted model steps. */
import { isDeepStrictEqual } from 'node:util'
import { BlockAssembler, createSystemMessage, LlmError, type GenerateOptions, type StreamChunk, type TokenUsage, type ToolCallBlock } from '@deepseek-ai/dsh-llm'

/** Request purpose reserved for the single authorized trial continuation. */
export const trialOutputRecoveryPurpose = 'verboo-trial-output-recovery' as const
const continuationLimit = 8_192
const maxBufferedChunks = 16_384
const maxBufferedCharacters = 131_072

declare module '@deepseek-ai/dsh-llm' {
  interface LlmRequestPurposeMap {
    [trialOutputRecoveryPurpose]: true
  }
}

/**
 * Check the original user request and all tool work in the current turn.
 * @param messages - messages assembled for the original model call.
 * @param root - the user request that opened the turn.
 * @returns true for text-only recovery, false if tools can be offered, or undefined for an unsafe retry.
 */
export function trialRecoveryToolMode(messages: GenerateOptions['messages'], root: string): boolean | undefined {
  return recoveryTools(messages, root, true)?.textOnly
}

/**
 * Identify calls whose results are already in the current turn.
 * @param messages - history of the interrupted request.
 * @param root - user message that opened the turn.
 * @param trial - apply the trial's image and tool restrictions.
 * @returns prior calls and tool permissions, or undefined if replay is unsafe.
 */
export function recoveryTools(
  messages: GenerateOptions['messages'],
  root: string,
  trial: boolean,
): { completed: ToolCallBlock[]; textOnly: boolean } | undefined {
  if (trial && messages.some(message => message.content.some(block => block.type === 'image' && !block.offloaded))) return
  const start = messages.findIndex(message => message.role === 'user' && message.id === root)
  if (start < 0) return
  const currentTurn = messages.slice(start + 1)
  if (currentTurn.some(message => message.role === 'tool' && message.isError)) return
  const completed = new Set(currentTurn.flatMap(message => message.role === 'tool' ? [message.toolCallId] : []))
  const calls = currentTurn.flatMap(message =>
    message.role === 'assistant' ? message.content.filter(block => block.type === 'tool-call') : [])
  if (calls.some(call => !completed.has(call.id))) return
  // A result without the original call cannot be checked for a repeated operation.
  return { completed: calls, textOnly: completed.size > 0 && (trial || completed.size !== calls.length) }
}

function rejectRepeatedCalls(assembler: BlockAssembler, completed: readonly ToolCallBlock[]): void {
  for (const call of assembler.blocks().filter(block => block.type === 'tool-call')) {
    const repeated = completed.some((previous) => {
      if (call.id === previous.id) return true
      if (call.name !== previous.name) return false
      try {
        return isDeepStrictEqual(JSON.parse(call.arguments), JSON.parse(previous.arguments))
      } catch {
        return true
      }
    })
    if (repeated) throw new LlmError('A retomada tentou repetir uma ferramenta já executada.', 'VERBOO_STREAM_RECOVERY_TOOL')
  }
}

/**
 * Build the one in-turn request permitted after a confirmed reasoning cutoff.
 * @param options - original model request.
 * @param alreadyUsedTools - whether this turn already contains tool results.
 * @returns the bounded request, with tools disabled after confirmed tool work.
 */
export function trialRecoveryRequest(options: GenerateOptions, alreadyUsedTools: boolean): GenerateOptions {
  const retry = {
    ...options,
    purpose: trialOutputRecoveryPurpose,
    maxTokens: Math.min(options.maxTokens ?? continuationLimit, continuationLimit),
  }
  if (!alreadyUsedTools) return retry
  delete retry.toolHistory
  return {
    ...retry,
    tools: [],
    messages: [
      createSystemMessage('Finish the outstanding answer using the confirmed tool results in this conversation. '
        + 'Do not repeat completed actions, call tools, or claim that unfinished work was completed.'),
      ...retry.messages,
    ],
  }
}

function reasoningChunk(chunk: StreamChunk): boolean {
  return chunk.type === 'reasoning-delta'
    || (chunk.type === 'block-start' && chunk.blockType === 'reasoning')
    || (chunk.type === 'block-end' && chunk.block.type === 'reasoning')
}

function assertRecoveryToolBoundary(chunk: StreamChunk, textOnly: boolean, trialCutoff: boolean): void {
  if (textOnly && (chunk.type === 'tool-call-delta'
    || (chunk.type === 'block-start' && chunk.blockType === 'tool-call')
    || (chunk.type === 'block-end' && chunk.block.type === 'tool-call'))) {
    throw new LlmError('A retomada tentou repetir trabalho de ferramenta.',
      trialCutoff ? 'TRIAL_OUTPUT_RECOVERY_TOOL' : 'VERBOO_STREAM_RECOVERY_TOOL')
  }
}

/**
 * Wait for the first attempt's terminal receipt before starting a separately
 * authorized request. Normal text and tools flow as soon as they are observed.
 * @param first - normal trial stream, including its usage and finish.
 * @param retry - claim one recovery and open its stream, or decline it.
 * @returns An async stream of the original result or the bounded continuation.
 */
export async function* recoverTrialOutput(
  first: AsyncIterable<StreamChunk>,
  retry: () => { stream: AsyncIterable<StreamChunk>; textOnly: boolean } | undefined,
): AsyncIterable<StreamChunk> {
  const buffered: StreamChunk[] = []
  let passthrough = false
  let characters = 0
  let sawReasoning = false
  let usage: TokenUsage | undefined
  let finish: Extract<StreamChunk, { type: 'finish' }> | undefined
  for await (const chunk of first) {
    if (!passthrough) {
      const reasoning = reasoningChunk(chunk)
      if (chunk.type === 'reasoning-delta') characters += chunk.text.length
      if (chunk.type === 'block-end' && chunk.block.type === 'reasoning') characters += chunk.block.text.length
      if (finish || (!reasoning && chunk.type !== 'usage' && chunk.type !== 'finish')
        || buffered.length >= maxBufferedChunks || characters > maxBufferedCharacters) {
        passthrough = true
        yield* buffered
        buffered.length = 0
      } else {
        buffered.push(chunk)
        sawReasoning ||= reasoning
        if (chunk.type === 'usage') usage = chunk.usage
        if (chunk.type === 'finish') finish = chunk
        continue
      }
    }
    yield chunk
  }
  if (passthrough) return
  if (finish?.reason.kind !== 'max-tokens' || !usage || usage.outputTokens <= 0 ||
    (usage.reasoningTokens === undefined ? !sawReasoning : usage.reasoningTokens !== usage.outputTokens)) {
    yield* buffered
    return
  }
  const recovery = retry()
  if (recovery === undefined) {
    yield* buffered
    return
  }
  yield* checkedContinuation(recovery, usage)
}

/**
 * Require a usable terminal result and prevent tools after confirmed work.
 * @param recovery - single replay of the unfinished model step.
 * @param usage - original clip receipt when both calls share one stream.
 * @returns chunks that can safely be committed to this step.
 */
export async function* checkedContinuation(
  recovery: { stream: AsyncIterable<StreamChunk>; textOnly: boolean; completed?: readonly ToolCallBlock[] },
  usage?: TokenUsage,
): AsyncIterable<StreamChunk> {
  let recoveryUsage = usage
  const calls = !recovery.textOnly && recovery.completed?.length ? new BlockAssembler() : undefined
  let hasText = false
  let hasToolCall = false
  for await (const chunk of recovery.stream) {
    assertRecoveryToolBoundary(chunk, recovery.textOnly, usage !== undefined)
    if ((chunk.type === 'block-start' && chunk.blockType === 'tool-call') || chunk.type === 'tool-call-delta'
      || (chunk.type === 'block-end' && chunk.block.type === 'tool-call')) calls?.push(chunk)
    if (chunk.type === 'usage') {
      if (chunk.usage.inputTokens || chunk.usage.outputTokens) recoveryUsage = chunk.usage
      continue
    }
    if (chunk.type === 'text-delta') hasText ||= chunk.text.trim().length > 0
    if (chunk.type === 'block-end') {
      if (chunk.block.type === 'text') hasText ||= chunk.block.text.trim().length > 0
      hasToolCall ||= chunk.block.type === 'tool-call'
    }
    if (chunk.type === 'finish') {
      if (calls && recovery.completed && (chunk.reason.kind === 'stop' || chunk.reason.kind === 'tool-calls')) {
        calls.push(chunk)
        rejectRepeatedCalls(calls, recovery.completed)
      }
      // The local context meter measures the last prompt. The Router books each call separately.
      if (recoveryUsage) yield { type: 'usage', usage: recoveryUsage }
      if ((chunk.reason.kind === 'stop' && !hasText)
        || (chunk.reason.kind === 'tool-calls' && !hasToolCall)) {
        yield { type: 'finish', reason: { kind: 'error', failure: {
          code: 'EMPTY_RESPONSE', message: 'A retomada terminou sem entregar uma resposta.',
        } } }
        return
      }
      yield chunk
      return
    }
    yield chunk
  }
  if (recoveryUsage) yield { type: 'usage', usage: recoveryUsage }
  yield { type: 'finish', reason: { kind: 'error', failure: {
    code: 'VERBOO_CONNECTION_INTERRUPTED', message: 'A conexão foi interrompida durante a retomada.',
  } } }
}
