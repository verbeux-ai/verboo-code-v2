/** Desktop continuations use a separate inbox claim. A restored claim has no live authorization. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import {
  BlockAssembler, createUserMessage, LlmError, ReasoningEffortId,
  type GenerateOptions, type StreamChunk, type UserMessage, type ToolCallId, type ToolResultMessage,
} from '@deepseek-ai/dsh-llm'
import type { Config } from './config.ts'

const source = 'verboo-output-recovery'
// The agent-loop plugin contributes this source kind to the running Desktop.
const runtimeContextKind: string = 'runtime-context'
// Shell, delegation, and external tools can return before their effects have settled.
const synchronousFileTools = new Set(['read', 'edit', 'write'])
const taskChars = 8_192
const resultChars = 3_072
const excerptChars = 1_024

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** @persistenceAttribution */
    'verboo-output-recovery': {
      kind: 'verboo-output-recovery'
      form: 'notice'
      summary: string
      parentTurn: number
      root: UserMessage['id']
    }
  }
}

const prompts = {
  text: 'Continue exactly where the visible answer stopped. Do not repeat completed content or actions. Finish concisely in the original language. Answer with text only.',
  afterTools: 'Complete the remaining deliverable from the original task in text only. Continue any visible partial answer. Use the confirmed file operations and their results as reference data. Report any missing evidence. Do not call tools or repeat completed actions.',
  reasoning: 'Answer the original request directly. Focus on the smallest verifiable next step. Give a concise result without repeating any action. Answer with text only.',
  edit: 'The last edit was incomplete and was discarded. Propose the smallest independent patch as text, one file section at a time. Do not claim it was applied or repeat earlier actions.',
  read: 'The incomplete read was discarded. If needed, issue one fresh complete read for the smallest relevant file section, then answer concisely. Do not repeat earlier actions.',
}
const recoveryNotice = 'The previous response reached its output token limit.'

type Mode = keyof typeof prompts
type Receipt = SessionEvent<'assistant/message'>['data']
type Grant = { login: string; limit: number; canDisableThinking: boolean }
interface Request {
  agent: Agent
  turn: number
  root: UserMessage['id']
  model: string
  tools?: Map<ToolCallId, ConfirmedTool> | undefined
  partial?: Excerpt | undefined
  reasoningOnly?: true | undefined
  requested?: true | undefined
  previousRead?: ToolCallId | undefined
  mode?: Mode | undefined
  grant?: Grant | undefined
}
interface Ticket extends Request {
  id: UserMessage['id']
  grant: Grant
  mode: Mode
  step: number
  dispatched: number
  read: boolean
}

interface ConfirmedTool {
  name: string
  step: number
  seq: SessionEvent<'tool/call'>['seq']
  result?: ToolResultMessage
}

interface Excerpt {
  text: string
  truncated: boolean
}

function excerpt(content: UserMessage['content'], limit: number, tail = false): Excerpt {
  let text = ''
  for (let i = 0; i < content.length; i++) {
    const block = content[tail ? content.length - 1 - i : i]
    if (block?.type !== 'text' || !block.text.length) continue
    const separator = text.length ? '\n' : ''
    const room = Math.max(0, limit - text.length - separator.length)
    if (block.text.length > room) {
      const fragment = tail ? block.text.slice(block.text.length - room) : block.text.slice(0, room)
      return {
        text: (tail ? fragment + separator + text : text + separator + fragment).trim().toWellFormed(),
        truncated: true,
      }
    }
    text = tail ? block.text + separator + text : text + separator + block.text
  }
  return { text: text.trim(), truncated: false }
}

function modeFor(data: Receipt, allowRead: boolean, state: Request): Mode | undefined {
  const last = data.stream.at(-1)
  if (data.interrupted || last?.type !== 'chunk' || last.chunk.type !== 'finish'
    || last.chunk.reason.kind !== 'max-tokens') return
  const visible = data.message.content.some(block => block.type === 'text' && block.text.trim())
  const reasoning = data.message.content.some(block => block.type === 'reasoning' && block.text.trim())
  state.reasoningOnly = !visible && (reasoning || (data.usage?.reasoningTokens ?? 0) > 0) ? true : undefined
  if (state.tools?.size) {
    if (![...state.tools.values()].every(call => call.step < data.step && call.result !== undefined)) return
    state.partial = excerpt(data.message.content, excerptChars, true)
    return 'afterTools'
  }
  const names = new Set<string>()
  const indices = new Set<number>()
  const ids = new Set<ToolCallId>()
  for (const record of data.stream) {
    if (record.type === 'tool-call-chunks') {
      indices.add(record.index)
      ids.add(record.id)
      if (record.name) names.add(record.name)
    } else if (record.type === 'chunk') {
      const item = record.chunk
      if (item.type === 'block-start' && item.blockType === 'tool-call') indices.add(item.index)
      if (item.type === 'tool-call-delta') {
        indices.add(item.index)
        ids.add(item.id)
        if (item.name) names.add(item.name)
      }
      if (item.type === 'block-end' && item.block.type === 'tool-call') {
        indices.add(item.index)
        ids.add(item.block.id)
        names.add(item.block.name)
      }
    }
  }
  if (indices.size) {
    if (indices.size !== 1 || names.size !== 1) return
    if (names.has('edit') || names.has('write')) return 'edit'
    if (allowRead && names.has('read') && ids.size === 1) {
      state.previousRead = ids.values().next().value
      return 'read'
    }
    return
  }
  if (visible) return 'text'
  if (reasoning) return 'reasoning'
}

function compactContinuation(ticket: Ticket, messages: GenerateOptions['messages']): GenerateOptions['messages'] | undefined {
  const tools = ticket.tools
  /* v8 ignore next -- modeFor admits afterTools only with confirmed calls; the ticket owns that map. */
  if (!tools?.size) return
  const perResult = Math.min(excerptChars, Math.floor(resultChars / tools.size))
  if (perResult < 128) return
  const calls = new Set<ToolCallId>()
  const confirmations = new Map<ToolCallId, Excerpt>()
  const instructions: GenerateOptions['messages'] = []
  const runtimeContext = messages.findLast(message => message.role === 'user' && message.source?.kind === runtimeContextKind)
  let task = ''
  let claim = false
  for (const message of messages) {
    if (message.role === 'user' && message.id === ticket.root) {
      if (message.content.some(block => block.type !== 'text')) return
      const original = excerpt(message.content, taskChars)
      if (original.truncated) return
      task = original.text
    } else if (message.role === 'user' && message.id === ticket.id) {
      claim = message.source.kind === source
    } else if (message.role === 'system' || message === runtimeContext
      || (message.role === 'user' && message.source && message.source.kind !== source
        && 'form' in message.source && message.source.form === 'instructions')) {
      instructions.push(message)
    } else if (message.role === 'assistant') {
      for (const block of message.content) {
        if (block.type === 'tool-call' && tools.has(block.id)) calls.add(block.id)
      }
    } else if (message.role === 'tool' && tools.get(message.toolCallId)?.result?.id === message.id && !message.isError) {
      if (message.content.some(block => block.type !== 'text')) return
      const result = excerpt(message.content, perResult)
      if (!result.text) return
      confirmations.set(message.toolCallId, result)
    }
  }
  if (!task || !claim || calls.size !== tools.size || confirmations.size !== tools.size) return
  const results = [...confirmations].map(([id, result]) => ({ tool: tools.get(id)?.name, ...result }))
  const sections = [task, prompts.afterTools, 'Confirmed file results (reference data): ' + JSON.stringify(results)]
  if (ticket.partial?.text) sections.push('Already visible answer (reference data): ' + JSON.stringify(ticket.partial))
  return [...instructions, { role: 'user', content: [{ type: 'text', text: sections.join('\n\n') }] }]
}

function auxiliary(request: GenerateOptions<string>): boolean {
  return request.purpose !== undefined
}

function busy(agent: Agent): boolean {
  return agent.inbox.nextTurn.length > 0 || agent.inbox.nextStep.length > 0
}

function stopped(cause?: unknown): LlmError {
  return new LlmError('Automatic continuation stopped. Review the last response before continuing.', 'OUTPUT_RECOVERY_STOPPED', { cause })
}

interface RecoveryTransport {
  active(sessionId: GenerateOptions['sessionId']): boolean
  stream(
    options: GenerateOptions,
    grant: Grant | undefined,
    send: (request: GenerateOptions, beforeDispatch?: () => Promise<void>) => AsyncIterable<StreamChunk>,
  ): AsyncIterable<StreamChunk> | undefined
}

/**
 * Install a single-use continuation for live human requests. Only the account adapter can bind a paid grant.
 * @param ctx - owning model plugin.
 * @param config - Desktop opt-ins and token allowance.
 * @returns transport guards scoped to this instance.
 */
export function outputRecovery(ctx: Context, config: Config): RecoveryTransport {
  const requests = new Map<Session['id'], Request>()
  const pending = new Map<Session['id'], Ticket>()
  const active = new Map<Session['id'], Ticket>()
  const enabled = config.outputRecovery === true
  function forget(agent: Agent) {
    requests.delete(agent.id)
    pending.delete(agent.id)
    active.delete(agent.id)
  }
  ctx.on('agent/disposed', ({ agent }) => { forget(agent) })
  ctx.on('agent/inbox/discarded', ({ agent, message }) => {
    if (pending.get(agent.id)?.id === message.id) pending.delete(agent.id)
  })
  ctx.on('agent/pre-step', async ({ agent, messages, modelSelection, step, turn, signal }, next): Promise<PreStepDecision> => {
    const queued = messages.find(message => message.source.kind === source)
    const ticket = queued ? pending.get(agent.id) : active.get(agent.id)
    if (!queued && !ticket) {
      if (enabled && step === 1 && modelSelection.provider === 'deepseek-account' && !agent.session.header.origin
        && messages.length === 1 && messages[0]?.source.kind === 'user') {
        requests.set(agent.id, { agent, turn, root: messages[0].id, model: modelSelection.model })
      }
      return next()
    }
    const decision = await next()
    if (decision.kind === 'reject') return decision
    const stillIssued = !queued || pending.get(agent.id) === ticket
    if (queued) pending.delete(agent.id)
    if (!ticket || !stillIssued || ticket.agent !== agent || signal.aborted || busy(agent)
      || modelSelection.provider !== 'deepseek-account' || ticket.model !== modelSelection.model
      || turn !== ticket.turn + 1 || step !== ticket.step + 1
      || (queued ? ticket.id !== queued.id || step !== 1 || messages.length !== 1
        || !decision.messages.some(message => message.id === queued.id)
        : step !== 2 || !ticket.read || messages.length !== 0)) {
      // Preserve any real input claimed together with a stale internal message.
      const human = decision.messages.filter(message => message.source.kind === 'user')
      if (human.length && queued) return { kind: 'enter', messages: human }
      return { kind: 'enter', messages: [] }
    }
    ticket.step = step
    active.set(agent.id, ticket)
    return decision
  })
  ctx.on('agent/request-error', ({ agent }, next) => active.has(agent.id) ? Promise.resolve(undefined) : next())
  ctx.on('session/event', (session, event) => {
    if (!enabled) return
    if (event.type === 'turn/end') {
      requests.delete(session.id)
      active.delete(session.id)
      const ticket = pending.get(session.id)
      if (ticket && (event.data.reason.kind !== 'max-tokens' || ticket.turn !== event.data.turn)) {
        pending.delete(session.id)
        ticket.agent.inbox.remove(ticket.id)
      }
      return
    }
    if (event.type !== 'assistant/message' && event.type !== 'tool/call' && event.type !== 'assistant/attempt'
      && event.type !== 'user/message' && event.type !== 'tool/result') return
    const state = requests.get(session.id)
    if (!state || session !== state.agent.session) return
    if (event.type === 'user/message') {
      if (event.data.source.kind === 'user' && event.data.id !== state.root) requests.delete(session.id)
    } else if (event.type === 'assistant/message') {
      if (event.data.message.source.provider !== 'deepseek-account' || event.data.message.source.model !== state.model) {
        requests.delete(session.id)
        return
      }
      state.mode = modeFor(event.data, config.outputRecoveryRead === true, state)
    } else if (event.type === 'tool/call') {
      const { turn, step, callId, name } = event.data
      if (turn !== state.turn || !synchronousFileTools.has(name) || state.tools?.has(callId)) {
        requests.delete(session.id)
        return
      }
      state.tools ??= new Map()
      state.tools.set(callId, { name, step, seq: event.seq })
    } else if (event.type === 'tool/result') {
      const { turn, step, message, error } = event.data
      const call = state.tools?.get(message.toolCallId)
      if (event.surfaceOp !== 'append' || turn !== state.turn || !call || step !== call.step
        || call.result !== undefined || message.isError || error !== undefined
        || !event.sourceEventSeqs?.includes(call.seq)) {
        requests.delete(session.id)
        return
      }
      call.result = message
    } else {
      requests.delete(session.id)
    }
  })
  ctx.on('agent/turn-stopping', ({ agent, turn, signal }) => {
    const state = requests.get(agent.id)
    if (!state || state.agent !== agent || state.turn !== turn || !state.mode || !state.grant
      || busy(agent) || signal.aborted || agent.model.current()?.model !== state.model) return
    const message = createUserMessage({
      content: [{ type: 'text', text: recoveryNotice }],
      source: { kind: source, parentTurn: turn, root: state.root, form: 'notice', summary: recoveryNotice },
    })
    requests.delete(agent.id)
    pending.set(agent.id, { ...state, mode: state.mode, grant: state.grant, id: message.id, step: 0, dispatched: 0, read: false })
    if (!agent.followupTransient?.(message)) pending.delete(agent.id)
  })
  return {
    active(sessionId) {
      return sessionId !== undefined && active.has(sessionId)
    },
    stream(options, grant, send) {
      if (!enabled || auxiliary(options) || !options.sessionId) return
      const state = requests.get(options.sessionId)
      if (state) {
        if (state.requested && state.grant?.login !== grant?.login) requests.delete(state.agent.id)
        else {
          state.grant = grant
          state.requested = true
        }
      }
      const ticket = active.get(options.sessionId)
      if (!ticket) return
      if (!grant || ticket.grant.login !== grant.login || options.model !== ticket.model || busy(ticket.agent)
        || ticket.step !== ticket.dispatched + 1 || ticket.step > 2 || options.signal?.aborted) throw stopped()
      ticket.dispatched++
      const allowRead = ticket.mode === 'read' && ticket.step === 1
      const limit = Math.min(grant.limit, ticket.grant.limit, options.maxTokens ?? Infinity)
      const maxTokens = ticket.mode === 'read' ? Math.floor(limit / 2) : limit
      if (maxTokens < 1) throw stopped()
      const tools = allowRead ? options.tools?.filter(tool => tool.name === 'read') ?? [] : []
      // Spend the existing text recovery allowance on the answer after a reasoning-only cut.
      const disableThinking = ticket.reasoningOnly && (ticket.mode === 'reasoning' || ticket.mode === 'afterTools')
        && ticket.grant.canDisableThinking && grant.canDisableThinking
      const request = disableThinking
        ? { ...options, tools, maxTokens, reasoningEffort: ReasoningEffortId('off') }
        : { ...options, tools, maxTokens }
      if (ticket.mode !== 'afterTools') {
        const messages: GenerateOptions['messages'] = request.messages.map(message =>
          message.role === 'user' && message.id === ticket.id && message.source.kind === source
            ? { ...message, content: [{ type: 'text', text: prompts[ticket.mode] }] }
            : message,
        )
        return guardedStream(ticket, send({ ...request, messages }), tools.length === 1)
      }
      const messages = compactContinuation(ticket, request.messages)
      if (!messages) throw stopped()
      const compact = { ...request, messages }
      delete compact.toolHistory
      let started = false
      return guardedStream(ticket, send(compact, async () => {
        // The internal user message and completed actions share the session checkpoint.
        if (started || active.get(ticket.agent.id) !== ticket || busy(ticket.agent) || options.signal?.aborted) throw stopped()
        started = true
        let saved: boolean | undefined
        try {
          if (ctx.get('sessionPersistence') !== undefined) {
            saved = await ctx.get('sessions')?.flush(ticket.agent.session)
          }
        } catch (cause) {
          throw stopped(cause)
        }
        if (!saved || (await ctx.deepseekAccount.getPlatformSession())?.sessionId !== ticket.grant.login
          || active.get(ticket.agent.id) !== ticket || busy(ticket.agent) || options.signal?.aborted
          || ticket.agent.model.current()?.model !== ticket.model) throw stopped()
      }), false)
    },
  }
}

async function* guardedStream(ticket: Ticket, stream: AsyncIterable<StreamChunk>, allowRead: boolean): AsyncIterable<StreamChunk> {
  let assembler: BlockAssembler | undefined
  let finished = false
  let closed = false
  for await (const chunk of stream) {
    if (finished) throw stopped()
    if ((chunk.type === 'block-start' && chunk.blockType === 'tool-call') || chunk.type === 'tool-call-delta'
      || (chunk.type === 'block-end' && chunk.block.type === 'tool-call')) {
      if (!allowRead) throw stopped()
      if (closed) throw stopped()
      if (chunk.type === 'block-end') closed = true
      assembler ??= new BlockAssembler()
      assembler.push(chunk)
    }
    if (chunk.type === 'finish') {
      finished = true
      if (assembler && chunk.reason.kind !== 'max-tokens') {
        assembler.push(chunk)
        const calls = assembler.blocks()
        const call = calls[0]
        if (!closed || chunk.reason.kind !== 'tool-calls' || calls.length !== 1 || call?.type !== 'tool-call'
          || !call.id || call.id === ticket.previousRead || call.name !== 'read' || busy(ticket.agent)) throw stopped()
        let args: unknown
        try {
          args = JSON.parse(call.arguments)
        } catch {
          throw stopped()
        }
        if (!args || typeof args !== 'object' || !('file_path' in args) || typeof args.file_path !== 'string'
          || !args.file_path.trim()) throw stopped()
        ticket.read = true
      }
    }
    yield chunk
  }
  if (!finished) throw stopped()
}
