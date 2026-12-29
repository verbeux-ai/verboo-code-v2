import { Context } from '@deepseek-ai/cordis'
import { agentEvents, type Agent, type PreStepDecision } from '@deepseek-ai/dsh-agent'
import { Session, SessionId, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import {
  ToolCallId, createAssistantMessage, createSystemMessage, createToolResultMessage, createUserMessage,
  type GenerateOptions, type ImageBlock, type StreamChunk, type UserMessage,
} from '@deepseek-ai/dsh-llm'
import { expect, it, onTestFinished, vi } from 'vitest'
import { outputRecovery } from '../src/output-recovery.ts'

const route = { provider: 'deepseek-account', model: 'max/fixture' }
const grant = { login: 'current-login', limit: 8192, canDisableThinking: false }
const cut = { type: 'finish', reason: { kind: 'max-tokens' } } as const
const image: ImageBlock = { type: 'image', attachment: {
  attachmentId: 'fixture-image' as ImageBlock['attachment']['attachmentId'],
  mediaType: 'image/png', bytes: 32, width: 1, height: 1,
} }

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap { 'recovery-test-instructions': { kind: 'recovery-test-instructions'; form: 'instructions' } }
}

function fixture(root: UserMessage = prompt(), capability = grant) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const session = Session.create(SessionId('resume-boundary'))
  let current = route
  let queued: UserMessage | undefined
  const enqueue = vi.fn((message: UserMessage) => { queued = message; return true })
  const remove = vi.fn((_id: UserMessage['id']) => { queued = undefined; return true })
  const unexpected = (): never => { throw new Error('Unexpected recovery fixture operation') }
  const agent: Agent = {
    ctx, id: session.id, session, status: 'running', options: route,
    model: { current: () => current, select: unexpected },
    inbox: {
      nextTurn: [], nextStep: [], remove,
      clear: unexpected, append: unexpected, prepend: unexpected, replace: unexpected, splice: unexpected,
    },
    followupTransient: enqueue,
    send: unexpected, followup: unexpected, steer: unexpected, inject: unexpected,
    cancel: unexpected, whenIdle: unexpected, runMaintenance: unexpected,
  }
  const dispatch = agentEvents(ctx, agent)
  const transport = outputRecovery(ctx, { outputRecovery: true, outputRecoveryRead: true })
  const signal = new AbortController().signal
  const request = (messages: GenerateOptions['messages']): GenerateOptions => ({ ...route, sessionId: session.id, messages, signal })
  async function* complete(): AsyncIterable<StreamChunk> { yield { type: 'finish', reason: { kind: 'stop' } } }
  const send = vi.fn((_request: GenerateOptions, _beforeDispatch?: () => Promise<void>): AsyncIterable<StreamChunk> => complete())
  const emit = (event: SessionEvent) => { ctx.emit('session/event', session, event) }
  const start = async () => {
    await dispatch.waterfall('agent/pre-step', { messages: [root], modelSelection: route, signal, turn: 1, step: 1 },
      async () => ({ kind: 'enter', messages: [root] }))
    expect(transport.stream(request([root]), capability, send)).toBeUndefined()
  }
  const stage = (turn = 1) => dispatch.serial('agent/turn-stopping', { turn, signal })
  const claim = (
    messages: UserMessage[] = queued ? [queued] : [], decision: PreStepDecision = { kind: 'enter', messages }, turn = 2, step = 1,
  ) =>
    dispatch.waterfall('agent/pre-step', { messages, modelSelection: current, signal, turn, step },
      async () => decision)
  const streamed = (messages: GenerateOptions['messages'], options?: Partial<GenerateOptions>) =>
    transport.stream({ ...request(messages), ...options }, capability, send)
  const end = (kind: 'completed' | 'max-tokens', turn = 1) => {
    emit({ type: 'turn/end', time: 0, seq: SessionSeq(5), data: { turn, reason: { kind } } })
  }
  const receipt = (
    message: ReturnType<typeof createAssistantMessage> = partial(),
    records: SessionEvent<'assistant/message'>['data']['stream'] = [],
    turn = 1, reasoningTokens?: number,
  ) => {
    emit({ type: 'assistant/message', time: 0, seq: SessionSeq(4), surfaceOp: 'append', data: {
      turn, step: turn === 1 ? 2 : 1, message, stream: [...records, { type: 'chunk', time: 0, chunk: cut }],
      ...reasoningTokens === undefined ? {} : { usage: { inputTokens: 10, outputTokens: reasoningTokens, reasoningTokens } },
    } })
  }
  const retry = () => dispatch.waterfall('agent/request-error', {
    turn: 1, step: 1, provider: route.provider, failure: { code: 'TIMEOUT', message: 'Fixture timeout' }, retryPolicy: undefined, signal,
  }, async () => ({ kind: 'retry' }))
  return {
    dispatch, start, stage, claim, send, enqueue, remove, emit, receipt, end, streamed, retry,
    active: () => transport.active(session.id), grantChanged: () => transport.stream(request([root]), { ...grant, login: 'new-login' }, send),
    switchModel: () => { current = { ...route, model: 'another-model' } },
    queued: () => { if (!queued) throw new Error('expected a queued continuation'); return queued },
  }
}

function prompt(text = 'Finish the task.') {
  return createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
}

function partial(source = route) {
  return createAssistantMessage({ source, content: [{ type: 'text', text: 'Existing answer' }] })
}

const write = { type: 'tool-call', name: 'write', id: ToolCallId('write-once'), arguments: '{}' } as const
const writeRequest = createAssistantMessage({ source: route, content: [write] })
const writeResult = createToolResultMessage({
  callId: write.id, isError: false, content: [
    { type: 'text', text: 'Wrote the file' }, { type: 'text', text: '' }, { type: 'text', text: 'Changes saved' },
  ],
})

function wrote(f: ReturnType<typeof fixture>, result?: ReturnType<typeof createToolResultMessage>, index = 0) {
  const call = SessionSeq(index * 2 + 1)
  f.emit({ type: 'tool/call', time: 0, seq: call, data: {
    turn: 1, step: 1, name: write.name, callId: result?.toolCallId ?? write.id, arguments: write.arguments,
  } })
  if (result) f.emit({ type: 'tool/result', time: 0, seq: SessionSeq(call + 1), surfaceOp: 'append', sourceEventSeqs: [call],
    data: { turn: 1, step: 1, message: result } })
}

async function confirmedWrite(original = prompt()) {
  const f = fixture(original)
  await f.start()
  const discardedId = ToolCallId('discarded-write')
  f.receipt(partial(), [{ type: 'chunk', time: 0, chunk: {
    type: 'tool-call-delta', index: 0, id: discardedId, name: 'write', argumentsDelta: '{"file_path":"result.txt","content":"',
  } }])
  await f.stage()
  f.end('max-tokens')
  const queued = f.queued()
  await f.claim()
  const args = '{"file_path":"result.txt","content":"verified"}'
  const rebuilt = { type: 'tool-call', name: 'write', id: ToolCallId('rebuilt-write'), arguments: args } as const
  f.send.mockImplementationOnce(async function* () {
    yield { type: 'block-end', index: 0, block: rebuilt }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  })
  for await (const _ of f.streamed([original, queued], {
    tools: [{ name: 'write', description: 'Write the file', parameters: {} }],
  })!) { /* Settle the regenerated operation. */ }
  const callSeq = SessionSeq(10)
  f.emit({ type: 'tool/call', time: 0, seq: callSeq,
    data: { turn: 2, step: 1, name: rebuilt.name, callId: rebuilt.id, arguments: args } })
  const result = createToolResultMessage({
    callId: rebuilt.id, isError: false, content: [{ type: 'text', text: 'Confirmed write receipt' }],
  })
  const event: SessionEvent<'tool/result'> = {
    type: 'tool/result', time: 0, seq: SessionSeq(11), surfaceOp: 'append', sourceEventSeqs: [callSeq],
    data: { turn: 2, step: 1, message: result },
  }
  f.emit(event)
  f.emit({ ...event, seq: SessionSeq(12) })
  const answer = createAssistantMessage({ source: route, content: [rebuilt] })
  return { f, original, queued, rebuilt, discardedId, result, answer }
}

it.each([
  ['empty-stop', [{ type: 'finish', reason: { kind: 'stop' } }], 'OUTPUT_RECOVERY_EMPTY_AFTER_FILE_OPERATION'],
  ['empty-limit', [cut], 'OUTPUT_RECOVERY_EMPTY_AFTER_FILE_OPERATION'],
  ['empty-eof', [], 'OUTPUT_RECOVERY_EMPTY_AFTER_FILE_OPERATION'],
  ['visible-eof', [{ type: 'text-delta', index: 0, text: 'Some verified progress' }], 'OUTPUT_RECOVERY_STOPPED'],
  ['visible-error', [{ type: 'text-delta', index: 0, text: 'Some verified progress' },
    { type: 'finish', reason: { kind: 'error', failure: { code: 'EMPTY_RESPONSE', message: 'Empty provider response' } } }],
  'OUTPUT_RECOVERY_STOPPED'],
  ['trailing-event', [{ type: 'text-delta', index: 0, text: 'Complete response' },
    { type: 'finish', reason: { kind: 'stop' } }, { type: 'usage', usage: { inputTokens: 2, outputTokens: 3 } }],
  'OUTPUT_RECOVERY_STOPPED'],
] satisfies ReadonlyArray<readonly [string, StreamChunk[], string]>)(
  'settles a confirmed file operation with %s without losing its receipt', async (_label, chunks, code) => {
    const { f, original, queued, answer, result } = await confirmedWrite()
    await f.claim([], { kind: 'enter', messages: [] }, 2, 2)
    f.send.mockImplementationOnce(async function* () { yield* chunks })
    const stream = f.streamed([original, queued, answer, result])
    await expect((async () => { for await (const _ of stream!) { /* Observe terminal state. */ } })()).rejects.toMatchObject({ code })
    const [sent] = f.send.mock.calls.at(-1)!
    expect(JSON.stringify(sent.messages)).toContain('Confirmed write receipt')
  },
)

it.each(['malformed', 'visible duplicate'] as const)('blocks a %s write before it can execute', async (scenario) => {
  const { f, original, queued, rebuilt, answer, result } = await confirmedWrite()
  await f.claim([], { kind: 'enter', messages: [] }, 2, 2)
  f.send.mockImplementationOnce(async function* () {
    if (scenario === 'visible duplicate') yield { type: 'text-delta', index: 0, text: 'Some verified progress' }
    yield { type: 'block-end', index: 1, block: {
      ...rebuilt, id: ToolCallId('fresh-id'),
      arguments: scenario === 'malformed' ? '{"file_path":' : rebuilt.arguments,
    } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  })
  const stream = f.streamed([original, queued, answer, result])
  await expect((async () => { for await (const _ of stream!) { /* Observe terminal state. */ } })())
    .rejects.toMatchObject({ code: 'OUTPUT_RECOVERY_STOPPED' })
})

it.each([true, false])('limits repairs of an empty response after a confirmed write, then completes=%s', async (succeeds) => {
  const { f, original, queued, answer, result } = await confirmedWrite()
  await f.claim([], { kind: 'enter', messages: [] }, 2, 2)
  const history = [original, queued, answer, result]
  const retry = () => f.dispatch.waterfall('agent/request-error', {
    turn: 2, step: 2, provider: route.provider, retryPolicy: undefined, signal: new AbortController().signal,
    failure: { code: 'OUTPUT_RECOVERY_EMPTY_AFTER_FILE_OPERATION', message: 'HTTP 200 with no answer' },
  }, async () => undefined)
  const consume = async () => {
    const chunks: StreamChunk[] = []
    for await (const chunk of f.streamed(history)!) chunks.push(chunk)
    return chunks
  }
  for (let i = 0; i < 2; i++) {
    await expect(consume()).rejects.toMatchObject({ code: 'OUTPUT_RECOVERY_EMPTY_AFTER_FILE_OPERATION' })
    await expect(retry()).resolves.toEqual({ kind: 'retry' })
  }
  const final = { type: 'block-end', index: 0, block: { type: 'text', text: 'The deliverable has been verified.' } } as const
  if (succeeds) {
    f.send.mockImplementationOnce(async function* () { yield final; yield { type: 'finish', reason: { kind: 'stop' } } })
    await expect(consume()).resolves.toEqual([final, { type: 'finish', reason: { kind: 'stop' } }])
  } else {
    await expect(consume()).rejects.toMatchObject({ code: 'OUTPUT_RECOVERY_EMPTY_AFTER_FILE_OPERATION' })
  }
  await expect(retry()).resolves.toBeUndefined()
  expect(f.send).toHaveBeenCalledTimes(4)
  expect(JSON.stringify(f.send.mock.calls.at(-2)?.[0].messages)).not.toContain('smallest outstanding step')
  const last = JSON.stringify(f.send.mock.calls.at(-1)?.[0].messages)
  expect(last).toContain('smallest outstanding step')
  expect(last).toContain('Confirmed write receipt')
  expect(last).not.toContain('rebuilt-write')
})

it('passes human input arriving after the confirmed write back to the ordinary agent loop', async () => {
  const { f } = await confirmedWrite()
  const next = prompt('Change direction')
  expect(await f.claim([next], { kind: 'enter', messages: [next] }, 2, 2))
    .toEqual({ kind: 'enter', messages: [next] })
  expect(f.active()).toBe(false)
  expect(f.streamed([next])).toBeUndefined()
})

it.each(['Generate the workbook', ' '])('retains prior context and later tool results for %j', async (previousTask) => {
  const { f, original, queued, answer, result } = await confirmedWrite()
  const instructions = createUserMessage({
    source: { kind: 'recovery-test-instructions', form: 'instructions' },
    content: [{ type: 'text', text: 'Verify generated files' }],
  })
  await f.claim([instructions], { kind: 'enter', messages: [instructions] }, 2, 2)
  const nextResult = createToolResultMessage({
    callId: ToolCallId('execute-generator'), isError: false, content: [{ type: 'text', text: 'The workbook now exists.' }],
  })
  f.streamed([prompt(previousTask), partial(), original, queued, answer, result, instructions, nextResult])
  const [sent] = f.send.mock.calls.at(-1)!
  const wire = JSON.stringify(sent.messages)
  expect(wire).toContain('Existing answer')
  if (previousTask.trim()) expect(wire).toContain(previousTask)
  expect(wire).toContain('The workbook now exists.')
  expect(wire.match(/Verify generated files/g)).toHaveLength(1)
})

it('keeps full history after a confirmed write when the original task cannot be compacted', async () => {
  const original = prompt('a'.repeat(8_500))
  const { f, queued, answer, result } = await confirmedWrite(original)
  await f.claim([], { kind: 'enter', messages: [] }, 2, 2)
  f.streamed([original, queued, answer, result])
  const [sent] = f.send.mock.calls.at(-1)!
  expect(sent.messages).toContain(original)
  expect(JSON.stringify(sent.messages)).toContain('Continue the outstanding work in the original request.')
  expect(sent.messages).toContain(result)
})

it.each(['unconfirmed tool', 'wrong model', 'failed attempt', 'new user input', 'grant changed', 'queue refused'] as const)(
  'holds recovery at the original turn boundary after %s', async (cause) => {
    const f = fixture()
    await f.start()
    if (cause === 'unconfirmed tool') wrote(f)
    if (cause === 'wrong model') f.receipt(partial({ ...route, model: 'fallback' }))
    else f.receipt()
    if (cause === 'failed attempt') f.emit({ type: 'assistant/attempt', time: 0, seq: SessionSeq(5),
      data: { turn: 1, step: 3, stream: [] } })
    if (cause === 'new user input') f.emit({ type: 'user/message', time: 0, seq: SessionSeq(5), surfaceOp: 'append', data: prompt('Override') })
    if (cause === 'grant changed') f.grantChanged()
    if (cause === 'queue refused') f.enqueue.mockReturnValueOnce(false)
    await f.stage()
    if (cause === 'queue refused') {
      expect(await f.claim()).toEqual({ kind: 'enter', messages: [] })
      expect(f.active()).toBe(false)
    } else {
      expect(f.enqueue).not.toHaveBeenCalled()
    }
    expect(f.send).not.toHaveBeenCalled()
  },
)

it.each(['discarded', 'disposed', 'completed', 'changed model', 'real input', 'rejected'] as const)(
  'keeps a claim from dispatching when it was %s', async (cause) => {
    const f = fixture()
    await f.start()
    f.receipt()
    await f.stage()
    const queued = f.queued()
    if (cause === 'completed') {
      f.end('completed')
      expect(f.remove).toHaveBeenCalledExactlyOnceWith(queued.id)
    } else {
      f.end('max-tokens')
    }
    if (cause === 'discarded') {
      f.dispatch.emit('agent/inbox/discarded', { message: prompt('Unrelated item') })
      expect(f.queued()).toBe(queued)
      f.dispatch.emit('agent/inbox/discarded', { message: queued })
    }
    if (cause === 'disposed') f.dispatch.emit('agent/disposed', {})
    if (cause === 'changed model') f.switchModel()
    const human = prompt('Keep this input')
    const messages = cause === 'real input' ? [queued, human] : [queued]
    const result = await f.claim(messages, cause === 'rejected' ? { kind: 'reject' } : { kind: 'enter', messages })
    expect(result).toEqual(cause === 'rejected' ? { kind: 'reject' } : { kind: 'enter', messages: cause === 'real input' ? [human] : [] })
    expect(f.active()).toBe(false)
    expect(f.streamed(messages)).toBeUndefined()
    expect(f.send).not.toHaveBeenCalled()
  },
)

it.each(['missing call', 'missing result', 'attachment', 'result attachment', 'too many tools', 'zero tokens'] as const)(
  'does not dispatch a post-tool continuation with %s', async (cause) => {
    const original = cause === 'attachment'
      ? createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Task' },
        image] })
      : prompt()
    const f = fixture(original)
    await f.start()
    const result = cause === 'result attachment'
      ? createToolResultMessage({ callId: write.id, isError: false, content: [image] })
      : writeResult
    wrote(f, result)
    if (cause === 'too many tools') {
      for (let index = 1; index < 25; index++) {
        wrote(f, createToolResultMessage({ callId: ToolCallId('write-' + String(index)), isError: false,
          content: [{ type: 'text', text: 'Written' }] }), index)
      }
    }
    f.receipt()
    await f.stage()
    f.end('max-tokens')
    const claim = f.queued()
    expect(await f.claim()).toEqual({ kind: 'enter', messages: [claim] })
    const messages = [original, ...(cause === 'missing call' ? [] : [writeRequest]),
      ...(cause === 'missing result' ? [] : [result]), claim]
    expect(() => f.streamed(messages, cause === 'zero tokens' ? { maxTokens: 0 } : undefined))
      .toThrow(expect.objectContaining({ code: 'OUTPUT_RECOVERY_STOPPED' }))
    expect(f.send).not.toHaveBeenCalled()
  },
)


it.each(['raw', 'compact'] as const)('handles a %s partial read receipt without executing it', async (format) => {
  const f = fixture()
  await f.start()
  const id = ToolCallId('capped-read')
  const records: SessionEvent<'assistant/message'>['data']['stream'] = format === 'raw' ? [
    { type: 'chunk', time: 0, chunk: { type: 'tool-call-delta', index: 0, id, argumentsDelta: '{' } },
    { type: 'chunk', time: 0, chunk: { type: 'tool-call-delta', index: 0, id, name: 'read', argumentsDelta: '"file"' } },
  ] : [
    { type: 'tool-call-chunks', time0: 0, index: 0, id, dt: [0], args: ['{'] },
    { type: 'tool-call-chunks', time0: 1, index: 0, id, name: 'read', dt: [0], args: ['"file"'] },
  ]
  f.receipt(partial(), records)
  await f.stage()
  f.end('max-tokens')
  const queued = f.queued()
  await f.claim()
  await expect(f.retry()).resolves.toBeUndefined()
  for await (const _chunk of f.streamed([queued])!) { /* Collect the bounded request. */ }
  expect(f.send).toHaveBeenCalledWith(expect.objectContaining({ maxTokens: 4096, tools: [] }))
})

it('keeps instructions and confirmed results while dropping prior prompts and action calls from a text continuation', async () => {
  const original = prompt()
  const f = fixture(original)
  await f.start()
  await expect(f.retry()).resolves.toEqual({ kind: 'retry' })
  wrote(f, writeResult)
  f.receipt()
  await f.stage()
  f.end('max-tokens')
  const queued = f.queued()
  await f.claim()

  const instructions = createUserMessage({
    source: { kind: 'recovery-test-instructions', form: 'instructions' },
    content: [{ type: 'text', text: 'Keep workspace rules' }],
  })
  const system = createSystemMessage('Keep system instructions')
  const history = [system, prompt('Obsolete previous task'), instructions, original, writeRequest, writeResult, queued]
  for await (const _chunk of f.streamed(history)!) { /* Collect the bounded request. */ }
  const [sent, checkpoint] = f.send.mock.calls[0]!
  expect(sent.tools).toEqual([])
  expect(sent.messages.slice(0, 2)).toEqual([system, instructions])
  const compact = JSON.stringify(sent.messages.slice(2))
  expect(compact).toContain('Finish the task.')
  expect(compact).toContain('Wrote the file')
  expect(compact).toContain('Changes saved')
  expect(compact).not.toMatch(/Obsolete previous task|toolCallId/)
  await expect(checkpoint?.()).rejects.toMatchObject({ code: 'OUTPUT_RECOVERY_STOPPED' })
  await expect(checkpoint?.()).rejects.toMatchObject({ code: 'OUTPUT_RECOVERY_STOPPED' })
})

it('stops accepting chunks after the continuation has completed', async () => {
  const f = fixture()
  await f.start()
  f.receipt()
  await f.stage()
  f.end('max-tokens')
  const queued = f.queued()
  await f.claim()
  f.send.mockImplementationOnce(async function* () {
    yield { type: 'finish', reason: { kind: 'stop' } }
    yield { type: 'text-delta', index: 0, text: 'Unexpected frame after finish' }
  })
  await expect((async () => {
    for await (const _chunk of f.streamed([queued])!) { /* Read until the protocol guard rejects. */ }
  })()).rejects.toMatchObject({ code: 'OUTPUT_RECOVERY_STOPPED' })
})

it('summarizes the most recent confirmed results after a long file-tool turn', async () => {
  const original = prompt()
  const f = fixture(original)
  await f.start()
  const history: GenerateOptions['messages'] = [original]
  for (let index = 0; index < 40; index++) {
    const id = ToolCallId('call-' + String(index))
    const call = createAssistantMessage({ source: route, content: [{ ...write, id }] })
    const result = createToolResultMessage({
      callId: id, isError: false, content: [{ type: 'text', text: 'Confirmed result ' + String(index) }],
    })
    wrote(f, result, index)
    history.push(call, result)
  }
  f.receipt()
  await f.stage()
  f.end('max-tokens')
  const queued = f.queued()
  await f.claim()
  for await (const _chunk of f.streamed([...history, queued])!) { /* Settle the compact request. */ }
  const request = f.send.mock.calls[0]?.[0]
  expect(request?.tools).toEqual([])
  const message = request?.messages.at(-1)
  expect(message).toMatchObject({ role: 'user' })
  const serialized = JSON.stringify(message)
  expect(serialized).toContain('Earlier confirmed results omitted from this request: 16')
  expect(serialized).toContain('Confirmed result 39')
  expect(serialized).not.toContain('Confirmed result 0')
  expect(serialized).not.toContain('toolCallId')
})

const reasoningMessage = () => createAssistantMessage({
  source: route, content: [{ type: 'reasoning', text: 'Reasoning occupied the response.' }],
})
const visibleMessage = (text: string) => createAssistantMessage({ source: route, content: [{ type: 'text', text }] })

it.each([
  'prior context', 'new text after reasoning', 'reasoning receipt', 'reasoning block',
  'missing original', 'attachment', 'empty task', 'long task', 'missing claim',
] as const)('rechecks the compact text retry after %s', async (scenario) => {
  const original = scenario === 'attachment'
    ? createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Analyze this' }, image] })
    : prompt(scenario === 'empty task' ? ' ' : scenario === 'long task' ? 'a'.repeat(9000) : 'Finish the requested report')
  const caseWithNoProgress = scenario === 'reasoning receipt' || scenario === 'reasoning block'
  const f = fixture(original, { ...grant, canDisableThinking: caseWithNoProgress })
  await f.start()
  f.receipt(scenario === 'new text after reasoning' ? reasoningMessage() : partial())
  await f.stage()
  f.end('max-tokens')
  await f.claim()

  f.receipt(scenario === 'reasoning receipt' ? createAssistantMessage({ source: route, content: [] })
    : scenario === 'reasoning block' ? reasoningMessage() : visibleMessage('New text'), [], 2,
  scenario === 'reasoning receipt' ? 8192 : undefined)
  await f.stage(2)
  f.end('max-tokens', 2)
  const finalClaim = f.queued()
  await f.claim([finalClaim], { kind: 'enter', messages: [finalClaim] }, 3)
  const history: GenerateOptions['messages'] = [
    createSystemMessage('Keep accurate answers'),
    ...(scenario === 'prior context' ? [prompt('Prior task'), partial()] : []),
    ...(scenario === 'missing original' ? [] : [original]),
    ...(scenario === 'missing claim' ? [] : [finalClaim]),
  ]

  if (scenario === 'missing original' || scenario === 'attachment' || scenario === 'empty task'
    || scenario === 'long task' || scenario === 'missing claim') {
    expect(() => f.streamed(history)).toThrow(expect.objectContaining({ code: 'OUTPUT_RECOVERY_STOPPED' }))
    expect(f.send).not.toHaveBeenCalled()
    return
  }
  f.send.mockImplementationOnce(async function* () {
    yield { type: 'text-delta', index: 0, text: 'Verified conclusion' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const response = f.streamed(history)
  for await (const _chunk of response!) { /* Settle the compact request. */ }
  const request = f.send.mock.calls[0]?.[0]
  const wire = JSON.stringify(request)
  expect(wire).toContain('Keep accurate answers')
  expect(wire).toContain('Finish the requested report')
  if (!caseWithNoProgress) expect(wire).toContain('New text')
  if (scenario === 'prior context') expect(wire).toContain('Prior task')
  if (caseWithNoProgress) expect(request?.reasoningEffort).toBe('off')
})

it.each(['blank path', 'invalid escape', 'ambiguous id', 'not the registered tool', 'empty retry', 'lost result',
  'edit succeeds', 'edit without original', 'edit without replacement',
] as const)('guards regeneration of a cut file operation with %s', async (scenario) => {
  const original = prompt()
  const f = fixture(original)
  const id = ToolCallId('discarded')
  await f.start()
  const argsPrefix = scenario === 'blank path' ? '{"file_path":" ",' : scenario === 'invalid escape'
    ? '{"file_path":"\\q",' : '{"file_path":"a.txt","old_string":"' + 'x'.repeat(8300)
  f.receipt(partial(), [
    { type: 'tool-call-chunks', time0: 0, index: 0, id, name: 'edit', dt: [0], args: [argsPrefix] },
    ...(scenario === 'ambiguous id' ? [{
      type: 'tool-call-chunks' as const, time0: 1, index: 0, id: ToolCallId('unbound'), dt: [0], args: ['x'],
    }] : []),
  ])
  await f.stage()
  f.end('max-tokens')
  const queued = f.queued()
  await f.claim()
  const tools = [{ name: 'edit', description: 'Fixture edit', parameters: {} }]
  if (scenario === 'not the registered tool') {
    expect(() => f.streamed([original, queued], { tools: [] })).toThrow(expect.objectContaining({ code: 'OUTPUT_RECOVERY_STOPPED' }))
    return
  }
  const canEdit = scenario !== 'blank path' && scenario !== 'invalid escape' && scenario !== 'ambiguous id'
  if (!canEdit) {
    for await (const _chunk of f.streamed([original, queued], { tools })!) { /* Check the text-only fallback. */ }
    expect(f.send.mock.calls[0]?.[0].tools).toEqual([])
    return
  }
  f.send.mockImplementationOnce(async function* () {
    if (scenario === 'empty retry') {
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    const valid = {
      file_path: 'a.txt',
      ...scenario === 'edit without original' ? {} : { old_string: 'match' },
      ...scenario === 'edit without replacement' ? {} : { new_string: 'replacement' },
    }
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'block-end', index: 0, block: {
      type: 'tool-call', name: 'edit', id: ToolCallId('replacement'), arguments: JSON.stringify(valid),
    } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  })
  const streaming = async () => {
    for await (const _chunk of f.streamed([original, queued], { tools })!) { /* Settle the guarded tool call. */ }
  }
  if (scenario === 'edit succeeds' || scenario === 'lost result') {
    await streaming()
    if (scenario === 'lost result') {
      await expect(f.claim([], { kind: 'enter', messages: [] }, 2, 2)).rejects.toMatchObject({ code: 'OUTPUT_RECOVERY_STOPPED' })
    }
  } else {
    await expect(streaming()).rejects.toMatchObject({ code: 'OUTPUT_RECOVERY_STOPPED' })
  }
})

it.each(['parallel', 'unknown'] as const)('keeps a text-only continuation after a confirmed file result and a %s tool cutoff', async (scenario) => {
  const original = prompt()
  const f = fixture(original)
  await f.start()
  wrote(f, writeResult)
  f.receipt(partial(), [
    { type: 'tool-call-chunks', time0: 0, index: 0, id: ToolCallId('cut-tool'), name: 'subagent', dt: [0], args: ['{'] },
    ...(scenario === 'parallel' ? [
      { type: 'chunk' as const, time: 1, chunk: { type: 'block-start' as const, index: 1, blockType: 'tool-call' as const } },
    ] : []),
  ])
  await f.stage()
  f.end('max-tokens')
  const queued = f.queued()
  await f.claim()
  for await (const _chunk of f.streamed([original, writeRequest, writeResult, queued])!) { /* Use confirmed results only. */ }
  expect(f.send.mock.calls[0]?.[0].tools).toEqual([])
})
