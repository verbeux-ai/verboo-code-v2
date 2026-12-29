import {
  createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId,
  type ImageBlock, type StreamChunk, type ToolCallBlock,
} from '@deepseek-ai/dsh-llm'
import { expect, it, vi } from 'vitest'
import { checkedContinuation, recoverTrialOutput, trialRecoveryRequest, trialRecoveryToolMode } from '../src/trial-output-recovery.ts'

const route = { provider: 'deepseek-account', model: 'trial/deepseek-v4.1-flash' }
const root = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Prepare report' }] })
const image: ImageBlock = { type: 'image', attachment: {
  attachmentId: 'fixture-image' as ImageBlock['attachment']['attachmentId'],
  mediaType: 'image/png', bytes: 32, width: 1, height: 1,
} }
const call: ToolCallBlock = { type: 'tool-call', id: ToolCallId('write'), name: 'write', arguments: '{}' }
const called = createAssistantMessage({ source: route, content: [call] })
const result = createToolResultMessage({ callId: call.id, isError: false, content: [{ type: 'text', text: 'Written' }] })
const failedResult = createToolResultMessage({ callId: call.id, isError: true, content: [] })
const reasoning: StreamChunk = { type: 'reasoning-delta', index: 0, text: 'Analysis' }
const usage: StreamChunk = { type: 'usage', usage: { inputTokens: 4096, outputTokens: 8192, reasoningTokens: 8192 } }
const unclassifiedUsage: StreamChunk = { type: 'usage', usage: { inputTokens: 4096, outputTokens: 8192 } }
const cut: StreamChunk = { type: 'finish', reason: { kind: 'max-tokens' } }
const stop: StreamChunk = { type: 'finish', reason: { kind: 'stop' } }
const tools: StreamChunk = { type: 'finish', reason: { kind: 'tool-calls' } }
const toolBlock: StreamChunk = { type: 'block-end', index: 0, block: call }
const text: StreamChunk = { type: 'block-end', index: 0, block: { type: 'text', text: 'Report finished' } }
const outputUsage: StreamChunk = { type: 'usage', usage: { inputTokens: 0, outputTokens: 10 } }
const emptyUsage: StreamChunk = { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } }

async function* chunks(items: StreamChunk[]): AsyncIterable<StreamChunk> {
  yield* items
}

async function replay(
  original: StreamChunk[],
  retry: () => { stream: AsyncIterable<StreamChunk>; textOnly: boolean } | undefined,
): Promise<StreamChunk[]> {
  const observed: StreamChunk[] = []
  for await (const chunk of recoverTrialOutput(chunks(original), retry)) observed.push(chunk)
  return observed
}

it('requires the original request and matching successful tool results', () => {
  expect(trialRecoveryToolMode([root], 'different user message')).toBeUndefined()
  expect(trialRecoveryToolMode([root], root.id)).toBe(false)
  expect(trialRecoveryToolMode([root, called], root.id)).toBeUndefined()
  expect(trialRecoveryToolMode([root, called, failedResult], root.id)).toBeUndefined()
  expect(trialRecoveryToolMode([root, called, result], root.id)).toBe(true)
  expect(trialRecoveryToolMode([root, result], root.id)).toBe(true)
  expect(trialRecoveryToolMode([root, createToolResultMessage({ callId: call.id, isError: false, content: [image] })],
    root.id)).toBeUndefined()
  const offloaded = createToolResultMessage({ callId: call.id, isError: false, content: [{ ...image, offloaded: true }] })
  expect(trialRecoveryToolMode([root, offloaded], root.id)).toBe(true)
  expect(trialRecoveryRequest({ ...route, messages: [root] }, false).maxTokens).toBe(8192)
  expect(trialRecoveryRequest({ ...route, messages: [root], maxTokens: 5000 }, false).maxTokens).toBe(5000)
})

it.each([
  { description: 'a normal finish', original: [reasoning, usage, stop] },
  { description: 'no usage', original: [reasoning, cut] },
  { description: 'a zero usage receipt', original: [{ type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } }, cut] },
  { description: 'unclassified output', original: [unclassifiedUsage, cut] },
  { description: 'text in the original stream', original: [reasoning, text, usage, cut] },
  { description: 'a post-terminal event', original: [reasoning, usage, cut, reasoning] },
  { description: 'too many buffered events', original: [...Array.from({ length: 16_384 }, () => reasoning), usage, cut] },
  { description: 'too much buffered text', original: [{ ...reasoning, text: 'x'.repeat(131_073) }, usage, cut] },
] satisfies { description: string; original: StreamChunk[] }[])('keeps the original stream for $description', async ({ original }) => {
  const retry = vi.fn(() => undefined)
  expect(await replay(original, retry)).toEqual(original)
  expect(retry).not.toHaveBeenCalled()
})

it('lets the live turn refuse an otherwise eligible recovery and preserves the actual cutoff', async () => {
  const retry = vi.fn(() => undefined)
  const original = [reasoning, usage, cut]
  expect(await replay(original, retry)).toEqual(original)
  expect(retry).toHaveBeenCalledOnce()
})

it('accepts reasoning proof without a reasoning usage counter. A verified tool can finish the step', async () => {
  const closingReasoning: StreamChunk = { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'Analysis' } }
  const original = [closingReasoning, unclassifiedUsage, cut]
  const response = [toolBlock, tools]
  expect(await replay(original, () => ({ stream: chunks(response), textOnly: false })))
    .toEqual([toolBlock, unclassifiedUsage, tools])
})

it.each([
  { response: [text], code: 'VERBOO_CONNECTION_INTERRUPTED' },
  { response: [text, outputUsage], code: 'VERBOO_CONNECTION_INTERRUPTED' },
  { response: [tools], code: 'EMPTY_RESPONSE' },
])('requires a usable terminal result ($code)', async ({ response, code }) => {
  const observed = await replay([reasoning, usage, cut], () => ({ stream: chunks(response), textOnly: false }))
  expect(observed.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code } } })
})

it('keeps the original usage when the recovery stream reports no usage', async () => {
  const response = [emptyUsage, text, stop]
  expect(await replay([reasoning, usage, cut], () => ({ stream: chunks(response), textOnly: true })))
    .toEqual([text, usage, stop])
})

it.each([
  { type: 'tool-call-delta', index: 0, id: call.id, argumentsDelta: '{}' },
  { type: 'block-start', index: 0, blockType: 'tool-call' },
  toolBlock,
] satisfies StreamChunk[])('refuses $type during a text-only recovery', async (chunk) => {
  await expect(replay([reasoning, usage, cut], () => ({ stream: chunks([chunk]), textOnly: true })))
    .rejects.toMatchObject({ code: 'TRIAL_OUTPUT_RECOVERY_TOOL' })
})

it('allows new tools and blocks repeated or unverifiable operations before committing a replay', async () => {
  async function retry(next: ToolCallBlock, textOnly = false) {
    const stream = chunks([{ type: 'block-end', index: 0, block: next }, tools])
    const observed: StreamChunk[] = []
    for await (const chunk of checkedContinuation({ stream, textOnly, completed: [call] })) observed.push(chunk)
    return observed
  }
  const next = { ...call, id: ToolCallId('new') }
  await expect(retry({ ...next, name: 'read' })).resolves.toContainEqual(tools)
  await expect(retry({ ...next, arguments: '{"file":"next.md"}' })).resolves.toContainEqual(tools)
  const blocked = { code: 'VERBOO_STREAM_RECOVERY_TOOL' }
  await expect(retry(call)).rejects.toMatchObject(blocked)
  await expect(retry({ ...next, arguments: '{ }' })).rejects.toMatchObject(blocked)
  await expect(retry({ ...next, arguments: '{' })).rejects.toMatchObject(blocked)
  await expect(retry(next, true)).rejects.toMatchObject(blocked)
})

it('does not invent usage or a successful finish when a stream replay disappears', async () => {
  const observed: StreamChunk[] = []
  for await (const chunk of checkedContinuation({ stream: chunks([text]), textOnly: true })) observed.push(chunk)
  expect(observed).toMatchObject([text, {
    type: 'finish', reason: { kind: 'error', failure: { code: 'VERBOO_CONNECTION_INTERRUPTED' } },
  }])
})
