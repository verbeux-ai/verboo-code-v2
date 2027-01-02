/** What this computer follows on one customer server. */
import type {
  SessionControlFrame, SessionProjectionBaseline, SessionSummary, SessionTransferChanges,
} from '@deepseek-ai/dsh-api-session-controller/types'
import type { ConnectionRpcHandlerResult } from '@deepseek-ai/dsh-client-connection'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { OwnEndpoint } from './cloud-endpoints.ts'
import { CloudUnreachable, type CloudLink, type CloudStreams } from './cloud-link.ts'
import { aborted, pause } from './cloud-streams.ts'
import type { CloudEngineState } from './types.ts'

/** One announcement for the pages of this computer. */
export interface EventFrame { type: string; event?: string; args?: unknown[]; eventId?: string; agentId?: string; clientId?: string }

/** Wait before a lost server is tried again, doubled up to the second value. */
const RETRY_MS = [1_000, 15_000] as const
/**
 * While the user waits, a connection this long without the pings of every two seconds is replaced. A congested network
 * can hold one ping for some seconds, and opening another connection there takes longer than waiting.
 */
const SILENCE_MS = 6_000
const CHECK_MS = 500
/** States after which a server answers again by itself. */
const RETURNING: ReadonlySet<string> = new Set(['ready', 'connecting', 'starting', 'server_unreachable'])

/** Receives what a server announces about conversations of this computer. */
export interface CloudHostOwner {
  /** Whether this computer gave a conversation to a server. */
  gave(id: SessionId, place: string): boolean
  /** The server answers again. */
  connected(host: CloudHost): void
  /** The server stopped answering. */
  lost(host: CloudHost): void
  /** The reason why a server does not answer changed. */
  changed(): void
  announce(frame: EventFrame): void
  control(frame: SessionControlFrame): void
  /** Logs grew there. */
  grew(host: CloudHost, ids: readonly SessionId[]): void
  /** A conversation finished working there. */
  idle(host: CloudHost, id: SessionId): void
  /** The schedules of a server changed. */
  scheduled(): void
  /** A server works in a conversation that was not given to it. */
  appeared(host: CloudHost, id: SessionId): void
  warn(error: unknown): void
}

/** Keeps one server connected and its conversations known. */
export class CloudHost {
  private readonly lifetime = new AbortController()
  private streams: CloudStreams | undefined
  private readonly waiting = new Set<() => void>()
  /** Requests that the user waits for. */
  private attended = 0
  /** Ends the wait before the next attempt to connect. */
  private hurry: () => void = () => undefined
  /** Settles when the first attempt to connect ends, however it ends. */
  private readonly tried = Promise.withResolvers<void>()
  /** Conversations of the server, also those that belong to another computer. */
  readonly rows = new Map<SessionId, SessionSummary>()
  /** Observable values of each conversation. */
  readonly projections = new Map<SessionId, SessionProjectionBaseline>()
  /** Questions that wait for an answer of the user. */
  readonly asked = new Map<string, EventFrame>()
  /** Questions of conversations that are not in a project of this computer yet, as one that an automation started. */
  private readonly early = new Map<string, EventFrame>()
  /** Why the server does not answer, or `ready`. */
  state: CloudEngineState | 'connecting' = 'connecting'
  private clientId = ''
  private readonly running: Promise<void>
  /** What the server announced during each list still on its way. */
  private readonly reading = new Set<EventFrame[]>()

  /**
   * @param place - server identity.
   * @param link - way to the server.
   * @param owner - receives what the server announces.
   */
  constructor(readonly place: string, readonly link: CloudLink, private readonly owner: CloudHostOwner) {
    this.running = this.run()
  }

  /** Streams of the current connection. */
  get connected(): CloudStreams | undefined {
    return this.streams?.alive === true ? this.streams : undefined
  }

  /**
   * Wait until the first attempt to connect ends, however it ends.
   * @param signal - ends the wait.
   */
  async attempted(signal: AbortSignal): Promise<void> {
    await Promise.race([this.tried.promise, aborted(signal)])
  }

  /**
   * Wait for the server.
   * @param signal - ends the wait.
   */
  ready(signal: AbortSignal): Promise<void> {
    return this.until(() => this.connected !== undefined, signal)
  }

  /**
   * Wait for the server unless it is off or refuses this computer.
   * @param signal - ends the wait.
   * @returns the connection, or undefined without one.
   */
  async returned(signal: AbortSignal): Promise<CloudStreams | undefined> {
    await this.attempted(signal)
    await this.until(() => this.connected !== undefined || !RETURNING.has(this.state), signal)
    return this.connected
  }

  /**
   * Keep the connection fit for something that the user waits for: a silent one is replaced sooner, and a lost one is
   * opened again at once, without longer and longer waits.
   * @returns ends this.
   */
  attend(): () => void {
    const check = () => { if (this.streams !== undefined && this.streams.silence > SILENCE_MS) this.streams.close() }
    const timer = setInterval(check, CHECK_MS)
    this.attended += 1
    check()
    this.hurry()
    return () => {
      clearInterval(timer)
      this.attended -= 1
    }
  }

  private async until(done: () => boolean, signal: AbortSignal): Promise<void> {
    while (!done() && !signal.aborted) {
      await new Promise<void>((resolve) => {
        const end = () => {
          signal.removeEventListener('abort', end)
          this.waiting.delete(end)
          resolve()
        }
        signal.addEventListener('abort', end)
        this.waiting.add(end)
      })
    }
  }

  /**
   * Tell whether a conversation, or the one that started it, was given to this server.
   * @param id - conversation identity.
   * @returns whether this computer follows it here.
   */
  follows(id: SessionId): boolean {
    if (this.owner.gave(id, this.place)) return true
    const parent = this.rows.get(id)?.parentSessionId
    return parent !== undefined && this.follows(parent)
  }

  /**
   * Call the engine, or refuse at once while it is known not to answer.
   * @param endpoint - Remote method.
   * @param payload - its named arguments.
   * @param signal - caller cancellation.
   * @returns the engine's own answer.
   * @throws CloudUnreachable while there is no connection.
   */
  async call(endpoint: string, payload: unknown, signal: AbortSignal): Promise<ConnectionRpcHandlerResult> {
    await this.reachable()
    return this.named(this.link.call(endpoint, payload, signal))
  }

  /**
   * Send one request of an exact route, or refuse at once like `call`.
   * @param request - admitted request of this computer's page.
   * @returns the answer.
   */
  async fetch(request: Request): Promise<Response> {
    await this.reachable()
    return this.named(this.link.fetch(request))
  }

  /**
   * Call the engine and unwrap its value.
   * @param endpoint - Remote method.
   * @param args - named arguments.
   * @returns the value.
   */
  async ask<Value>(endpoint: OwnEndpoint, args: Record<string, unknown>): Promise<Value> {
    await this.reachable()
    return this.value(endpoint, args)
  }

  /**
   * Answer a question asked there.
   * @param args - result as this page sent it.
   * @param signal - caller cancellation.
   * @returns the engine's receipt.
   */
  async answer(args: Record<string, unknown>, signal: AbortSignal): Promise<ConnectionRpcHandlerResult> {
    const eventId = String(args.eventId)
    const receipt = await this.call('$events/result' satisfies OwnEndpoint, { args: { ...args, clientId: this.clientId } }, signal)
    // Until the engine has the answer, the question stays open for another attempt. Other windows still show it.
    if (this.asked.delete(eventId)) this.owner.announce({ type: 'cancel', eventId })
    return receipt
  }

  /** Read every row again: what changed while disconnected was not announced. */
  async refresh(): Promise<void> {
    const announced: EventFrame[] = []
    this.reading.add(announced)
    try {
      const { items } = await this.value<{ items: SessionSummary[] }>('session/list', { _request: {} })
      this.rows.clear()
      for (const row of items) this.rows.set(row.sessionId, row)
      // The list may be older than what the server announced while it was on its way.
      for (const frame of announced) this.note(frame)
      for (const row of this.rows.values()) {
        if (this.follows(row.sessionId)) this.owner.announce({ type: 'emit', event: 'api-session/added', args: [row] })
      }
      this.askEarly()
    } finally {
      this.reading.delete(announced)
    }
  }

  /** Start over with the login that this computer has now. */
  reset(): void {
    this.link.reset()
    this.streams?.close()
  }

  /** Stop following. The server keeps working. */
  async close(): Promise<void> {
    this.lifetime.abort()
    this.link.close()
    this.streams?.close()
    await this.running
  }

  /**
   * Wait for the first attempt to connect.
   * @throws CloudUnreachable while there is no connection.
   */
  async reachable(): Promise<void> {
    await this.tried.promise
    if (this.connected !== undefined) return
    throw new CloudUnreachable(this.state === 'ready' ? 'server_unreachable' : this.state as CloudUnreachable['state'], this.place)
  }

  /** Tell which server did not answer. */
  private async named<Value>(task: Promise<Value>): Promise<Value> {
    try {
      return await task
    } catch (error) {
      throw error instanceof CloudUnreachable ? new CloudUnreachable(error.state, this.place) : error
    }
  }

  private async value<Value>(endpoint: OwnEndpoint, args: Record<string, unknown>): Promise<Value> {
    const answer = await this.named(this.link.call(endpoint, { args }, this.lifetime.signal))
    if (!answer.ok) throw new RemoteError(answer.error.code as never, answer.error.message, answer.error.details as never)
    return answer.value as Value
  }

  private async run(): Promise<void> {
    const { signal } = this.lifetime
    for (let wait: number = RETRY_MS[0]; ; wait = Math.min(wait * 2, RETRY_MS[1])) {
      const over = new AbortController()
      // Only the rows tell which subagents belong to a conversation of this computer.
      const listed = Promise.withResolvers<void>()
      let streams: CloudStreams | undefined
      let listening: Promise<unknown> | undefined
      try {
        streams = await this.link.streams()
        listening = Promise.all([
          this.during(streams, '$events', over, listed.promise, (value) => { this.heard(value as EventFrame) }),
          this.during(streams, 'session/control', over, listed.promise, (value) => { this.observed(value as SessionControlFrame) }),
          this.during(streams, 'sessionTransfer/changes', over, listed.promise, (value) => {
            this.owner.grew(this, (value as SessionTransferChanges).sessionIds)
          }),
        ])
        await this.refresh()
        if (!signal.aborted) {
          listed.resolve()
          this.streams = streams
          this.tell('ready')
          wait = RETRY_MS[0]
          this.tried.resolve()
          this.owner.connected(this)
          this.wake()
          await Promise.race([streams.closed, aborted(over.signal)])
        }
      } catch (error) {
        if (!(error instanceof CloudUnreachable)) this.owner.warn(error)
        this.tell(await this.reason(error))
      }
      streams?.close()
      over.abort()
      listed.resolve()
      await listening
      const lost = this.streams !== undefined
      if (lost) this.owner.lost(this)
      this.streams = undefined
      if (this.state === 'ready') this.tell('server_unreachable')
      this.tried.resolve()
      // A question asked there is asked again once the server is back.
      for (const eventId of this.asked.keys()) this.owner.announce({ type: 'cancel', eventId })
      this.asked.clear()
      this.early.clear()
      const hurried = new AbortController()
      this.hurry = () => { hurried.abort() }
      await pause(this.attended === 0 ? wait : lost ? 0 : RETRY_MS[0], AbortSignal.any([signal, hurried.signal]))
      if (signal.aborted) return
    }
  }

  /** A refused connection does not say why, but the server does. */
  private async reason(error: unknown): Promise<CloudEngineState> {
    if (error instanceof CloudUnreachable && error.state !== 'server_unreachable') return error.state
    try {
      const state = await this.link.state(this.lifetime.signal)
      return state === 'ready' ? 'server_unreachable' : state
    } catch (failure) {
      this.owner.warn(failure)
      return 'server_unreachable'
    }
  }

  private tell(state: CloudEngineState): void {
    if (this.state === state) return
    this.state = state
    this.owner.changed()
    this.wake()
  }

  /** Let everything that waits for the server look again. */
  private wake(): void {
    for (const look of this.waiting) look()
  }

  private heard(frame: EventFrame): void {
    if (frame.type === 'ready') this.clientId = String(frame.clientId)
    else if (frame.type === 'emit') this.emitted(frame)
    else if (frame.type === 'waterfall') {
      if (!this.follows(frame.agentId as SessionId)) {
        this.early.set(String(frame.eventId), frame)
        return
      }
      this.asked.set(String(frame.eventId), frame)
      this.owner.announce(frame)
    } else {
      this.early.delete(String(frame.eventId))
      if (this.asked.delete(String(frame.eventId))) this.owner.announce(frame)
    }
  }

  /** Ask what conversations waited for before this computer followed them. */
  askEarly(): void {
    for (const [eventId, frame] of [...this.early]) {
      if (!this.follows(frame.agentId as SessionId)) continue
      this.early.delete(eventId)
      this.heard(frame)
    }
  }

  private emitted(frame: EventFrame): void {
    if (frame.event === 'schedule/changed') this.owner.scheduled()
    if (!String(frame.event).startsWith('api-session/')) return
    for (const announced of this.reading) announced.push(frame)
    const { id, value } = this.note(frame)
    // A conversation leaves the memory of the engine without leaving the server.
    if (frame.event !== 'api-session/removed') {
      if (this.follows(id)) this.owner.announce(frame)
      else this.owner.appeared(this, id)
    }
    if (frame.event === 'api-session/status' && value === false) this.owner.idle(this, id)
  }

  /** Bring one row up to what the server announced about it. */
  private note(frame: EventFrame): { readonly id: SessionId; readonly value: unknown } {
    const [subject, value] = frame.args as [SessionId | SessionSummary, unknown]
    const id = typeof subject === 'string' ? subject : subject.sessionId
    const row = this.rows.get(id)
    if (typeof subject !== 'string') this.rows.set(id, subject)
    else if (row !== undefined && frame.event === 'api-session/status') this.rows.set(id, { ...row, running: value === true })
    else if (row !== undefined && frame.event === 'api-session/activity') this.rows.set(id, { ...row, updatedAt: Number(value) })
    return { id, value }
  }

  private observed(frame: SessionControlFrame): void {
    if (frame.type === 'baseline') {
      for (const [id, held] of Object.entries(frame.value.projections) as [SessionId, SessionProjectionBaseline][]) {
        this.projections.set(id, held)
        if (this.follows(id)) this.owner.control(changesOf(id, held))
      }
      return
    }
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- an engine newer than this application may announce more.
    if (frame.type !== 'projection') return
    const values = { ...this.projections.get(frame.sessionId)?.values } as Record<string, unknown>
    for (const { key, val } of frame.changes) values[key] = val
    this.projections.set(frame.sessionId, { asOfSeq: frame.seq, values } as SessionProjectionBaseline)
    if (this.follows(frame.sessionId)) this.owner.control(frame)
  }

  private async during(
    streams: CloudStreams, endpoint: OwnEndpoint, over: AbortController, listed: Promise<void>, each: (value: unknown) => void,
  ): Promise<void> {
    try {
      for await (const value of streams.open(endpoint, { args: {} }, over.signal)) {
        await listed
        if (over.signal.aborted) return
        each(value)
      }
    } catch (error) {
      if (!(error instanceof CloudUnreachable)) this.owner.warn(error)
    } finally {
      over.abort()
    }
  }
}

/**
 * Turn the observable values of a conversation into the frame that replaces them.
 * @param id - conversation identity.
 * @param held - values with the event they are from.
 * @returns one projection frame.
 */
export function changesOf(id: SessionId, held: SessionProjectionBaseline): SessionControlFrame {
  return {
    type: 'projection', sessionId: id, seq: held.asOfSeq, changes: Object.entries(held.values).map(([key, val]) => ({ key, val })),
  } as SessionControlFrame
}
