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

function fixture(root: UserMessage = prompt()) {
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
    expect(transport.stream(request([root]), grant, send)).toBeUndefined()
  }
  const stage = () => dispatch.serial('agent/turn-stopping', { turn: 1, signal })
  const claim = (messages: UserMessage[] = queued ? [queued] : [], decision: PreStepDecision = { kind: 'enter', messages }) =>
    dispatch.waterfall('agent/pre-step', { messages, modelSelection: current, signal, turn: 2, step: 1 },
      async () => decision)
  const streamed = (messages: GenerateOptions['messages'], options?: Partial<GenerateOptions>) =>
    transport.stream({ ...request(messages), ...options }, grant, send)
  const end = (kind: 'completed' | 'max-tokens') => {
    emit({ type: 'turn/end', time: 0, seq: SessionSeq(5), data: { turn: 1, reason: { kind } } })
  }
  const receipt = (
    message: ReturnType<typeof createAssistantMessage> = partial(),
    records: SessionEvent<'assistant/message'>['data']['stream'] = [],
  ) => {
    emit({ type: 'assistant/message', time: 0, seq: SessionSeq(4), surfaceOp: 'append', data: {
      turn: 1, step: 2, message, stream: [...records, { type: 'chunk', time: 0, chunk: cut }],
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
    const id = ToolCallId('call-' + index)
    const call = createAssistantMessage({ source: route, content: [{ ...write, id }] })
    const result = createToolResultMessage({
      callId: id, isError: false, content: [{ type: 'text', text: 'Confirmed result ' + index }],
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
