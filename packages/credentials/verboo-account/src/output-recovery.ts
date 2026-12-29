/** Desktop continuations use a separate inbox claim. A restored claim has no live authorization. */
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import {
  BlockAssembler, createUserMessage, EMPTY_RESPONSE_CODE, LlmError, ReasoningEffortId,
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
  regenerateFile: 'Regenerate the discarded file operation with complete arguments and the exact original target. Put the file_path first. Use any confirmed reads as evidence. If the full change cannot fit, leave the file untouched.',
  read: 'The incomplete read was discarded. If needed, issue one fresh complete read for the smallest relevant file section, then answer concisely. Do not repeat earlier actions.',
}
const recoveryNotice = 'The previous response reached its output token limit.'
const compactClosing = 'Finish only the essential outstanding deliverable. Continue from the answer excerpt. Use confirmed results as evidence. Identify any action still outstanding. Do not call tools.'
const continueAfterWrite = 'Continue the outstanding work in the original request. The recorded file operation has already succeeded. Do not repeat it. Use available tools for the remaining work, verify the deliverable, and report only what was completed.'
const repairAfterWrite = 'Take the smallest outstanding step now. Use one tool only if work is still required. Otherwise give the final answer using the verified results. Do not repeat the confirmed file operation.'
// The generic retry policy must leave these failures to the recovery ticket.
const emptyAfterFile = 'OUTPUT_RECOVERY_EMPTY_AFTER_FILE_OPERATION'
const repeatedFileOperation = 'OUTPUT_RECOVERY_REPEATED_FILE_OPERATION'

type Mode = keyof typeof prompts
type Receipt = SessionEvent<'assistant/message'>['data']
type FileMutation = { name: 'edit' | 'write'; path: string; discardedId: ToolCallId }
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
  mutation?: FileMutation | undefined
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
  replayedMutation?: { id: ToolCallId; name: FileMutation['name']; args: unknown }
  mutationCallSeq?: SessionEvent<'tool/call'>['seq']
  mutationConfirmed?: true
  repairStage: 'initial' | 'lower-reasoning' | 'one-step'
  repairStep?: number
  finalPass: boolean
  cut: boolean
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

function filePathInPrefix(prefix: string): string | undefined {
  // The native file schemas ask for file_path first. Recover only a complete
  // quoted value. An incomplete string cannot authorize a different file.
  const encoded = /^\s*\{\s*"file_path"\s*:\s*("(?:[^"\\]|\\.)*")\s*(?=[,}]|$)/.exec(prefix)?.[1]
  if (!encoded) return
  try {
    const path: unknown = JSON.parse(encoded)
    return typeof path === 'string' && path.trim() ? path : undefined
  } catch {
    return
  }
}

function modeFor(data: Receipt, allowRead: boolean, state: Request): Mode | undefined {
  const last = data.stream.at(-1)
  if (data.interrupted || last?.type !== 'chunk' || last.chunk.type !== 'finish'
    || last.chunk.reason.kind !== 'max-tokens') return
  const visible = data.message.content.some(block => block.type === 'text' && block.text.trim())
  const reasoning = data.message.content.some(block => block.type === 'reasoning' && block.text.trim())
  state.reasoningOnly = !visible && (reasoning || (data.usage?.reasoningTokens ?? 0) > 0) ? true : undefined
  const confirmedTools = [...state.tools?.values() ?? []]
  if (!confirmedTools.every(call => call.step < data.step && call.result !== undefined)) return
  if (confirmedTools.length) state.partial = excerpt(data.message.content, excerptChars, true)
  const names = new Set<string>()
  const indices = new Set<number>()
  const ids = new Set<ToolCallId>()
  let prefix = ''
  const appendPrefix = (delta: string) => { prefix += delta.slice(0, Math.max(0, taskChars - prefix.length)) }
  for (const record of data.stream) {
    if (record.type === 'tool-call-chunks') {
      indices.add(record.index)
      ids.add(record.id)
      if (record.name) names.add(record.name)
      for (const delta of record.args) {
        appendPrefix(delta)
        if (prefix.length === taskChars) break
      }
    } else if (record.type === 'chunk') {
      const item = record.chunk
      if (item.type === 'block-start' && item.blockType === 'tool-call') indices.add(item.index)
      if (item.type === 'tool-call-delta') {
        indices.add(item.index)
        ids.add(item.id)
        if (item.name) names.add(item.name)
        appendPrefix(item.argumentsDelta)
      }
      if (item.type === 'block-end' && item.block.type === 'tool-call') {
        indices.add(item.index)
        ids.add(item.block.id)
        names.add(item.block.name)
      }
    }
  }
  if (indices.size) {
    if (indices.size !== 1 || names.size !== 1) return confirmedTools.length ? 'afterTools' : undefined
    const name = names.values().next().value
    if (name === 'edit' || name === 'write') {
      const path = filePathInPrefix(prefix)
      const discardedId = ids.size === 1 ? ids.values().next().value : undefined
      if (path && discardedId && confirmedTools.every(call => call.name === 'read')) {
        state.partial = excerpt(data.message.content, excerptChars, true)
        state.mutation = { name, path, discardedId }
        return 'regenerateFile'
      }
      return confirmedTools.length ? 'afterTools' : 'edit'
    }
    if (confirmedTools.length) return 'afterTools'
    if (allowRead && names.has('read') && ids.size === 1) {
      state.previousRead = ids.values().next().value
      return 'read'
    }
    return
  }
  if (confirmedTools.length) return 'afterTools'
  if (visible) {
    state.partial = excerpt(data.message.content, excerptChars, true)
    return 'text'
  }
  if (state.reasoningOnly) return 'reasoning'
}

function compactContinuation(ticket: Ticket, messages: GenerateOptions['messages'], oneStep = false): GenerateOptions['messages'] | undefined {
  const tools = ticket.tools
  /* v8 ignore next -- modeFor admits afterTools only with confirmed calls; the ticket owns that map. */
  if (!tools?.size) return
  const minToolExcerptChars = 128
  const maximum = Math.floor(resultChars / minToolExcerptChars)
  const included = new Set([...tools.keys()].slice(-maximum))
  const perResult = Math.min(excerptChars, Math.floor(resultChars / included.size))
  const calls = new Set<ToolCallId>()
  const confirmations = new Set<ToolCallId>()
  const results: Array<{ tool: string; text: string; truncated: boolean }> = []
  const instructions: GenerateOptions['messages'] = []
  const runtimeContext = messages.findLast(message => message.role === 'user' && message.source?.kind === runtimeContextKind)
  let task = ''
  let claim = false
  let mutationResultIndex = -1
  for (const [index, message] of messages.entries()) {
    if (message.role === 'user' && message.id === ticket.root) {
      if (message.content.some(block => block.type !== 'text')) return
      const original = excerpt(message.content, taskChars)
      if (original.truncated) return
      task = original.text
    } else if (message.role === 'user' && message.id === ticket.id) {
      claim = message.source.kind === source
    } else if (message.role === 'system' || message.role === 'developer' || message === runtimeContext
      || (message.role === 'user' && message.source && message.source.kind !== source
        && 'form' in message.source && message.source.form === 'instructions')) {
      instructions.push(message)
    } else if (message.role === 'assistant') {
      for (const block of message.content) {
        if (block.type === 'tool-call' && tools.has(block.id)) calls.add(block.id)
      }
    } else if (message.role === 'tool' && tools.get(message.toolCallId)?.result?.id === message.id && !message.isError) {
      const tool = tools.get(message.toolCallId)
      /* v8 ignore next -- the result identity check above establishes the tool receipt. */
      if (!tool) return
      confirmations.add(message.toolCallId)
      if (ticket.mutationConfirmed && ticket.replayedMutation?.id === message.toolCallId) mutationResultIndex = index
      if (included.has(message.toolCallId)) {
        if (message.content.some(block => block.type !== 'text')) return
        const result = excerpt(message.content, perResult)
        if (!result.text) return
        results.push({ tool: tool.name, ...result })
      }
    }
  }
  if (!task || !claim || calls.size !== tools.size || confirmations.size !== tools.size) return
  const mutation = ticket.mutationConfirmed ? ticket.mutation : undefined
  const sections = [task, mutation ? continueAfterWrite : prompts.afterTools]
  if (oneStep) sections.push(repairAfterWrite)
  if (mutation) {
    const taskIndex = messages.findIndex(message => message.role === 'user' && message.id === ticket.root)
    const reference = priorContext(messages.slice(0, taskIndex))
    if (reference.length) sections.push('Prior context (reference data): ' + JSON.stringify(reference))
    sections.push('Confirmed file operation: ' + JSON.stringify({ tool: mutation.name, file_path: mutation.path }))
  }
  sections.push('Confirmed file results (reference data): ' + JSON.stringify(results))
  if (tools.size > results.length) sections.push('Earlier confirmed results omitted from this request: ' + String(tools.size - results.length))
  if (ticket.finalPass) sections.push(compactClosing)
  if (ticket.partial?.text) sections.push('Already visible answer (reference data): ' + JSON.stringify(ticket.partial))
  const subsequent = mutationResultIndex < 0 ? [] : messages.slice(mutationResultIndex + 1)
    .filter(message => !instructions.includes(message))
  return [...instructions, { role: 'user', content: [{ type: 'text', text: sections.join('\n\n') }] }, ...subsequent]
}

function priorContext(messages: GenerateOptions['messages']): Excerpt[] {
  const previousTask = messages.findLast(message => message.role === 'user' && message.source?.kind === 'user')
  const previousAnswer = messages.findLast(message => message.role === 'assistant' && message.content.some(block => block.type === 'text'))
  return [previousTask, previousAnswer].flatMap((message) => {
    if (message?.role !== 'user' && message?.role !== 'assistant') return []
    const reference = excerpt(message.content, excerptChars, true)
    return reference.text ? [reference] : []
  })
}

function compactClosingMessages(ticket: Ticket, messages: GenerateOptions['messages']): GenerateOptions['messages'] | undefined {
  const task = messages.find(message => message.role === 'user' && message.id === ticket.root)
  if (task?.role !== 'user' || task.content.some(block => block.type !== 'text')) return
  const original = excerpt(task.content, taskChars)
  if (!original.text || original.truncated || !messages.some(message =>
    message.role === 'user' && message.id === ticket.id && message.source.kind === source)) return
  const runtime = messages.findLast(message => message.role === 'user' && message.source?.kind === runtimeContextKind)
  // Earlier user requests often supply context for a short follow-up. Preserve
  // the closest one and the answer to it within a fixed input bound.
  const instructions = messages.filter(message => message.role === 'system' || message.role === 'developer' || message === runtime
    || (message.role === 'user' && message.source && 'form' in message.source && message.source.form === 'instructions'))
  const reference = priorContext(messages.slice(0, messages.indexOf(task)))
  const sections = [original.text, compactClosing]
  if (reference.length) sections.push('Prior context (reference data): ' + JSON.stringify(reference))
  sections.push('Already visible answer (reference data): ' + JSON.stringify({ ...ticket.partial }))
  return [...instructions, { role: 'user', content: [{ type: 'text', text: sections.join('\n\n') }] }]
}

function extendExcerpt(previous: Excerpt | undefined, recent: Excerpt): Excerpt {
  if (!previous?.text) return recent
  const oldest = previous.text.slice(-excerptChars / 2).toWellFormed()
  const newest = recent.text.slice(-excerptChars / 2).toWellFormed()
  return {
    text: oldest + '\n' + newest,
    truncated: previous.truncated || recent.truncated || previous.text !== oldest || recent.text !== newest,
  }
}

function auxiliary(request: GenerateOptions<string>): boolean {
  return request.purpose !== undefined
}

function busy(agent: Agent): boolean {
  return agent.inbox.nextTurn.length > 0 || agent.inbox.nextStep.length > 0
}

function stopped(cause?: unknown): LlmError {
  return new LlmError('Automatic continuation stopped before the response was finished.', 'OUTPUT_RECOVERY_STOPPED', { cause })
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
    if (!queued && ticket?.mutationConfirmed && decision.messages.some(message => message.source.kind === 'user')) {
      active.delete(agent.id)
      return decision
    }
    if (!queued && ticket?.mutation && step === 2 && messages.length === 0
      && !ticket.mutationConfirmed && !signal.aborted) throw stopped()
    const stillIssued = !queued || pending.get(agent.id) === ticket
    if (queued) pending.delete(agent.id)
    if (!ticket || !stillIssued || ticket.agent !== agent || signal.aborted || busy(agent)
      || modelSelection.provider !== 'deepseek-account' || ticket.model !== modelSelection.model
      || turn !== ticket.turn + 1 || step !== ticket.step + 1
      || (queued ? ticket.id !== queued.id || step !== 1 || messages.length !== 1
        || !decision.messages.some(message => message.id === queued.id)
        : ticket.mutationConfirmed
          ? messages.some(message => message.source.kind === 'user')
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
  ctx.on('agent/request-error', async ({ agent, failure, turn, step, signal }, next) => {
    const ticket = active.get(agent.id)
    if (!ticket) return next()
    if (ticket.mutationConfirmed && turn === ticket.turn + 1 && step === ticket.step && ticket.step === ticket.dispatched
      && ticket.repairStage !== 'one-step' && ticket.repairStep === undefined && !signal.aborted && !busy(agent)
      && (failure.code === emptyAfterFile || failure.code === repeatedFileOperation)) {
      ticket.repairStage = ticket.repairStage === 'initial' ? 'lower-reasoning' : 'one-step'
      ticket.repairStep = step
      return { kind: 'retry' }
    }
  })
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
    const ticket = active.get(session.id)
    if (ticket?.replayedMutation && session === ticket.agent.session) {
      if (event.type === 'tool/call' && event.data.turn === ticket.turn + 1 && event.data.step === 1
        && event.data.callId === ticket.replayedMutation.id && ticket.mutationCallSeq === undefined) {
        ticket.mutationCallSeq = event.seq
      } else if (event.type === 'tool/result' && event.data.turn === ticket.turn + 1 && event.data.step === 1
        && event.surfaceOp === 'append' && event.data.message.toolCallId === ticket.replayedMutation.id
        && ticket.mutationCallSeq !== undefined && event.sourceEventSeqs?.includes(ticket.mutationCallSeq)
        && !event.data.message.isError && event.data.error === undefined) {
        if (ticket.mutationConfirmed) return
        ticket.tools = new Map(ticket.tools)
        ticket.tools.set(ticket.replayedMutation.id, { name: ticket.replayedMutation.name, step: 1,
          seq: ticket.mutationCallSeq, result: event.data.message })
        ticket.mutationConfirmed = true
      }
    }
    if (event.type === 'assistant/message' && ticket && !ticket.finalPass
      && ticket.mode !== 'read' && ticket.mode !== 'edit' && ticket.mode !== 'regenerateFile'
      && session === ticket.agent.session && event.data.turn === ticket.turn + 1 && event.data.step === 1
      && event.data.message.source.provider === 'deepseek-account' && event.data.message.source.model === ticket.model
      && !event.data.interrupted) {
      const final = event.data.stream.at(-1)
      const recent = excerpt(event.data.message.content, excerptChars, true)
      const previous = ticket.partial
      const productive = recent.text.length > 0 && !previous?.text.endsWith(recent.text)
      const reasoningConsumedOutput = !recent.text && !ticket.reasoningOnly && ticket.grant.canDisableThinking
        && ((event.data.usage?.reasoningTokens ?? 0) > 0
          || event.data.message.content.some(block => block.type === 'reasoning' && block.text.trim().length > 0))
      ticket.cut = final?.type === 'chunk' && final.chunk.type === 'finish' && final.chunk.reason.kind === 'max-tokens'
        && (productive || reasoningConsumedOutput)
      if (ticket.cut && productive) ticket.partial = extendExcerpt(previous, recent)
    }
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
    const ticket = active.get(agent.id)
    const finalPass = ticket?.cut === true && ticket.turn + 1 === turn
    const state = finalPass ? ticket : requests.get(agent.id)
    if (!state || state.agent !== agent || (!finalPass && state.turn !== turn) || !state.mode || !state.grant
      || busy(agent) || signal.aborted || agent.model.current()?.model !== state.model) return
    const message = createUserMessage({
      content: [{ type: 'text', text: recoveryNotice }],
      source: { kind: source, parentTurn: turn, root: state.root, form: 'notice', summary: recoveryNotice },
    })
    requests.delete(agent.id)
    pending.set(agent.id, { ...state, turn, mode: state.mode, grant: state.grant, id: message.id,
      step: 0, dispatched: 0, read: false, repairStage: 'initial', finalPass, cut: false })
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
      const firstDispatch = ticket.step === ticket.dispatched + 1
      const retry = ticket.repairStep === ticket.step && ticket.step === ticket.dispatched
      if (!grant || ticket.grant.login !== grant.login || options.model !== ticket.model || busy(ticket.agent)
        || (!firstDispatch && !retry) || (ticket.step > 2 && !ticket.mutationConfirmed) || options.signal?.aborted) throw stopped()
      if (firstDispatch) ticket.dispatched = ticket.step
      if (retry) delete ticket.repairStep
      const mutation = ticket.mode === 'regenerateFile' ? ticket.mutation : undefined
      const allowedTool = ticket.step === 1 ? mutation?.name ?? (ticket.mode === 'read' ? 'read' : undefined) : undefined
      const limit = Math.min(grant.limit, ticket.grant.limit, options.maxTokens ?? Infinity)
      const maxTokens = ticket.mode === 'read' ? Math.floor(limit / 2) : limit
      if (maxTokens < 1) throw stopped()
      const tools = ticket.mutationConfirmed ? options.tools ?? []
        : allowedTool ? options.tools?.filter(tool => tool.name === allowedTool) ?? [] : []
      if (mutation && ticket.step === 1 && tools.length !== 1) throw stopped()
      // Spend the existing text recovery allowance on the answer after a reasoning-only cut.
      const disableThinking = (retry || ticket.finalPass || (ticket.reasoningOnly && (ticket.mode === 'reasoning' || ticket.mode === 'afterTools')))
        && ticket.grant.canDisableThinking && grant.canDisableThinking
      const request = disableThinking
        ? { ...options, tools, maxTokens, reasoningEffort: ReasoningEffortId('off') }
        : { ...options, tools, maxTokens }
      const afterTools = ticket.mode === 'afterTools'
      const requiresCheckpoint = afterTools || retry || (mutation !== undefined && (ticket.tools?.size ?? 0) > 0 && ticket.step <= 2)
      let started = false
      const beforeDispatch = async () => {
        const stillCurrent = () => active.get(ticket.agent.id) === ticket && !busy(ticket.agent)
          && !options.signal?.aborted && ticket.agent.model.current()?.model === ticket.model
        if (started || !stillCurrent()) throw stopped()
        started = true
        if (requiresCheckpoint) {
          let saved: boolean | undefined
          try {
            if (ctx.get('sessionPersistence') !== undefined) saved = await ctx.get('sessions')?.flush(ticket.agent.session)
          } catch (cause) {
            throw stopped(cause)
          }
          if (!saved) throw stopped()
        }
        if ((await ctx.deepseekAccount.getPlatformSession())?.sessionId !== ticket.grant.login || !stillCurrent()) throw stopped()
      }
      if (mutation && ticket.mutationConfirmed && ticket.replayedMutation) {
        const oneStep = retry && ticket.repairStage === 'one-step'
        const compact = compactContinuation(ticket, request.messages, oneStep)
        const instruction = oneStep ? continueAfterWrite + ' ' + repairAfterWrite : continueAfterWrite
        const messages = compact ?? request.messages.map(message =>
          message.role === 'user' && message.id === ticket.id && message.source.kind === source
            ? { ...message, content: [{ type: 'text' as const, text: instruction }] }
            : message)
        const prepared = { ...request, messages }
        if (compact) delete prepared.toolHistory
        return continueAfterConfirmedWrite(mutation, ticket.replayedMutation, send(prepared, beforeDispatch))
      }
      if (!afterTools && !ticket.finalPass) {
        const instruction = mutation
          ? prompts.regenerateFile + ' Target: ' + JSON.stringify(mutation.path)
          : prompts[ticket.mode]
        const messages: GenerateOptions['messages'] = request.messages.map(message =>
          message.role === 'user' && message.id === ticket.id && message.source.kind === source
            ? { ...message, content: [{ type: 'text', text: instruction }] }
            : message,
        )
        const prepared = { ...request, messages }
        const response = mutation ? send(prepared, beforeDispatch) : send(prepared)
        return guardedStream(ticket, response, tools.length === 1 ? allowedTool : undefined)
      }
      const messages = afterTools ? compactContinuation(ticket, request.messages) : compactClosingMessages(ticket, request.messages)
      if (!messages) throw stopped()
      const compact = { ...request, messages }
      delete compact.toolHistory
      return guardedStream(ticket, send(compact, beforeDispatch))
    },
  }
}

async function* guardedStream(ticket: Ticket, stream: AsyncIterable<StreamChunk>, allowedTool?: string): AsyncIterable<StreamChunk> {
  let assembler: BlockAssembler | undefined
  let finished = false
  let closed = false
  let visible = false
  for await (const chunk of stream) {
    if (finished) throw stopped()
    if ((chunk.type === 'block-start' && chunk.blockType === 'tool-call') || chunk.type === 'tool-call-delta'
      || (chunk.type === 'block-end' && chunk.block.type === 'tool-call')) {
      if (!allowedTool) throw stopped()
      if (closed) throw stopped()
      if (chunk.type === 'block-end') closed = true
      assembler ??= new BlockAssembler()
      assembler.push(chunk)
    }
    if (ticket.finalPass && !visible) {
      visible = (chunk.type === 'text-delta' && chunk.text.trim().length > 0)
        || (chunk.type === 'block-end' && chunk.block.type === 'text' && chunk.block.text.trim().length > 0)
    }
    if (chunk.type === 'finish') {
      finished = true
      if (ticket.finalPass && chunk.reason.kind === 'stop' && !visible) throw stopped()
      if (ticket.mutation && ticket.step === 1 && chunk.reason.kind === 'stop') throw stopped()
      if (assembler && chunk.reason.kind !== 'max-tokens') {
        assembler.push(chunk)
        const calls = assembler.blocks()
        const call = calls[0]
        if (!closed || chunk.reason.kind !== 'tool-calls' || calls.length !== 1 || call?.type !== 'tool-call'
          || !call.id || call.id === ticket.previousRead || call.id === ticket.mutation?.discardedId
          || ticket.tools?.has(call.id) || call.name !== allowedTool || busy(ticket.agent)) throw stopped()
        let args: unknown
        try {
          args = JSON.parse(call.arguments)
        } catch {
          throw stopped()
        }
        if (!args || typeof args !== 'object' || !('file_path' in args) || typeof args.file_path !== 'string'
          || !args.file_path.trim()) throw stopped()
        if (ticket.mutation) {
          if (args.file_path !== ticket.mutation.path
            || (allowedTool === 'write' && (!('content' in args) || typeof args.content !== 'string'))
            || (allowedTool === 'edit' && (!('old_string' in args) || typeof args.old_string !== 'string' || !args.old_string
              || !('new_string' in args) || typeof args.new_string !== 'string'))) throw stopped()
          ticket.replayedMutation = { id: call.id, name: ticket.mutation.name, args }
        } else {
          ticket.read = true
        }
      }
    }
    yield chunk
  }
  if (!finished) throw stopped()
}

async function* continueAfterConfirmedWrite(
  mutation: FileMutation,
  confirmed: NonNullable<Ticket['replayedMutation']>,
  stream: AsyncIterable<StreamChunk>,
): AsyncIterable<StreamChunk> {
  let calls: BlockAssembler | undefined
  let visible = false
  let finished = false
  for await (const chunk of stream) {
    if (finished) throw stopped()
    if (chunk.type === 'text-delta' && chunk.text.trim()) visible = true
    if (chunk.type === 'block-end' && chunk.block.type === 'text' && chunk.block.text.trim()) visible = true
    if ((chunk.type === 'block-start' && chunk.blockType === 'tool-call') || chunk.type === 'tool-call-delta'
      || (chunk.type === 'block-end' && chunk.block.type === 'tool-call')) {
      calls ??= new BlockAssembler()
      calls.push(chunk)
    }
    if (chunk.type === 'finish') {
      finished = true
      if (chunk.reason.kind === 'tool-calls' || chunk.reason.kind === 'stop') {
        calls?.push(chunk)
        const ready = calls?.blocks().filter(block => block.type === 'tool-call') ?? []
        for (const call of ready) {
          let repeated = call.id === confirmed.id || call.id === mutation.discardedId
          if (call.name === mutation.name && !repeated) {
            try {
              repeated = isDeepStrictEqual(JSON.parse(call.arguments), confirmed.args)
            } catch (cause) {
              throw stopped(cause)
            }
          }
          if (repeated) {
            if (visible) throw stopped()
            throw new LlmError('The confirmed file operation was already applied.', repeatedFileOperation)
          }
        }
        if (!visible && !ready.length) throw new LlmError('No answer was generated after the confirmed file operation.', emptyAfterFile)
      }
      if (!visible && chunk.reason.kind === 'max-tokens') throw new LlmError('No answer was generated after the confirmed file operation.', emptyAfterFile)
      if (chunk.reason.kind === 'error' && chunk.reason.failure.code === EMPTY_RESPONSE_CODE) {
        if (visible) throw stopped(chunk.reason.failure)
        throw new LlmError(chunk.reason.failure.message, emptyAfterFile, { cause: chunk.reason.failure })
      }
    }
    yield chunk
  }
  if (!finished) {
    if (visible) throw stopped()
    throw new LlmError('The response ended before producing an answer after the confirmed file operation.', emptyAfterFile)
  }
}
