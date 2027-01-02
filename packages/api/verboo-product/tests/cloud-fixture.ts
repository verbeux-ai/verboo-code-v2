/** Two Hosts kept in memory: this computer and the engine of a customer server. */
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import { Context } from '@deepseek-ai/cordis'
import type { SessionAway, SessionTransfer } from '@deepseek-ai/dsh-api-session-controller'
import type {
  SessionSummary, SessionTransferAttachment, SessionTransferBatch, SessionTransferBytes, SessionTransferPage, SessionWireEvent,
} from '@deepseek-ai/dsh-api-session-controller/types'
import type { RemoteRelay } from '@deepseek-ai/dsh-api-gateway'
import type { ConnectionFetchRelay, ConnectionRpcHandlerResult } from '@deepseek-ai/dsh-client-connection'
import type { LentOpenAiAccess } from '@deepseek-ai/dsh-openai-account'
import type { ScheduleService } from '@deepseek-ai/dsh-schedule'
import type { SessionId } from '@deepseek-ai/dsh-session'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import { RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { Workspace, WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { onTestFinished, vi } from 'vitest'
import { WebSocket } from 'ws'
import type { CloudFiles, CloudFilesOptions } from '../src/cloud-files.ts'
import { CloudLink, CloudStreams, CloudUnreachable } from '../src/cloud-link.ts'
import type { CloudFilesState } from '../src/types.ts'

/** @returns a Host context with real storage in a folder of its own, until the test finishes. */
export async function storage(): Promise<Context> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-verboo-cloud-'))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  return ctx
}

/**
 * Describe one conversation as a list shows it.
 * @param sessionId - its identity.
 * @param change - what differs from an idle conversation.
 * @returns the row.
 */
export function row(sessionId: SessionId, change: Partial<SessionSummary> = {}): SessionSummary {
  return { agentAvailable: true, sessionId, updatedAt: 1, running: false, blank: false, ...change }
}

/**
 * Write events that differ by their text.
 * @param texts - one for each event.
 * @returns the events of a log that starts with them.
 */
export function events(...texts: string[]): SessionWireEvent[] {
  return texts.map((text, seq) => ({ type: 'message', seq, time: 0, data: { text } }))
}

type Transfer = Pick<SessionTransfer,
  | 'away' | 'bytes' | 'children' | 'count' | 'describe' | 'hold' | 'interrupt' | 'leaderOf' | 'limit' | 'mark' | 'missing' | 'open'
  | 'placeOf' | 'read' | 'release' | 'returned' | 'starterOf' | 'store' | 'take' | 'working' | 'write'>
type Log = Pick<SessionTransferPage, 'header'> & { events: SessionWireEvent[] }

/** Stored conversations of one Host, with the rules of the real transfer service. */
export class MemoryTransfer implements Transfer {
  readonly logs = new Map<SessionId, Log>()
  readonly places = new Map<SessionId, SessionAway>()
  /** The last `sandbox/mode` of each conversation before another Host wrote it. */
  readonly limits = new Map<SessionId, SessionWireEvent | undefined>()
  /** Conversations that another Host wrote. */
  readonly foreign = new Set<SessionId>()
  readonly directories = new Map<SessionId, string>()
  readonly busy = new Set<SessionId>()
  readonly attachments = new Map<string, Buffer>()
  /** Events in one page, and bytes in one part. */
  page = 2

  /**
   * Store one conversation.
   * @param id - its identity.
   * @param texts - one event for each.
   * @param parentSession - conversation whose subagent it is.
   */
  add(id: SessionId, texts: readonly string[], parentSession?: SessionId): void {
    this.logs.set(id, {
      header: { version: 1, id, createdAt: 0, isSeeded: false, ...parentSession === undefined ? {} : { parentSession, origin: 'subagent' } },
      events: events(...texts),
    })
  }

  /**
   * Read what one conversation says.
   * @param id - its identity.
   * @returns the text of each event, or undefined when it is not stored.
   */
  texts(id: SessionId): unknown[] | undefined {
    return this.logs.get(id)?.events.map(({ data }) => (data as { text: string }).text)
  }

  /**
   * Continue one conversation.
   * @param id - its identity.
   * @param data - content of the event.
   * @param type - kind of event; `sandbox/mode` decides what the conversation may do.
   */
  append(id: SessionId, data: SessionWireEvent['data'], type = 'message'): void {
    const { events: own } = this.logs.get(id) as Log
    own.push({ type, seq: own.length, time: 0, data })
  }

  away(): [SessionId, SessionAway][] { return [...this.places] }
  placeOf(id: SessionId): SessionAway | undefined { return this.places.get(id) }
  leaderOf(id: SessionId): SessionId | undefined {
    for (let one = this.logs.get(id)?.header.parentSession; one !== undefined; one = this.logs.get(one)?.header.parentSession) {
      if (this.places.has(one)) return one
    }
    return undefined
  }

  async starterOf(id: SessionId): Promise<SessionId> {
    const parent = this.logs.get(id)?.header.parentSession
    return parent === undefined ? id : this.starterOf(parent)
  }

  async mark(id: SessionId, away: SessionAway): Promise<void> {
    this.places.set(id, JSON.parse(JSON.stringify(away)) as SessionAway)
  }

  async hold(id: SessionId, away: SessionAway): Promise<void> {
    if (!this.logs.has(id)) throw new Error(`session "${id}" is not stored`)
    if (this.busy.has(id)) throw new RemoteError('session/agent-busy', `session "${id}" is still working`, { reason: 'running' })
    await this.mark(id, away)
  }

  async count(id: SessionId): Promise<number | undefined> { return this.logs.get(id)?.events.length }

  private allowed(id: SessionId): SessionWireEvent | undefined {
    return this.logs.get(id)?.events.findLast(({ type }) => type === 'sandbox/mode')
  }

  async limit(id: SessionId, from: SessionId | null): Promise<void> {
    if (this.limits.has(id)) return
    if (from === null) {
      this.limits.set(id, { type: 'sandbox/mode', seq: 0, time: 0, data: { mode: 'of a new conversation' } })
      return
    }
    if (!this.logs.has(from)) throw new Error(`session "${from}" is not stored`)
    this.limits.set(id, this.limits.has(from) ? this.limits.get(from) : this.allowed(from))
  }

  returned(id: SessionId): boolean { return this.foreign.has(id) }

  async release(id: SessionId): Promise<void> {
    const before = this.limits.get(id)
    if (this.limits.has(id)) this.foreign.add(id)
    if (this.places.has(id) && before !== undefined && JSON.stringify(this.allowed(id)?.data) !== JSON.stringify(before.data)) {
      this.append(id, before.data, before.type)
    }
    this.limits.delete(id)
    this.places.delete(id)
  }

  async children(id: SessionId): Promise<SessionId[]> {
    const own = [...this.logs].filter(([, { header }]) => header.parentSession === id).map(([child]) => child)
    return [...own, ...(await Promise.all(own.map(child => this.children(child)))).flat()]
  }

  async working(ids: readonly SessionId[]): Promise<SessionId[]> { return ids.filter(id => this.busy.has(id)) }
  async interrupt(id: SessionId): Promise<void> { this.busy.delete(id) }

  async describe(id: SessionId, count: number): ReturnType<Transfer['describe']> {
    const log = this.logs.get(id)
    return log === undefined ? null : { count: log.events.length, digest: JSON.stringify(log.events.slice(0, count)) }
  }

  async read(id: SessionId, offset: number): Promise<SessionTransferPage> {
    const { header, events: all } = this.logs.get(id) as Log
    return { header, inheritedEventCount: 0, events: all.slice(offset, offset + this.page), more: offset + this.page < all.length }
  }

  async write(id: SessionId, { header, offset, events: added, place }: SessionTransferBatch): Promise<void> {
    const log = this.logs.get(id) ?? { header, events: [] }
    this.logs.set(id, log)
    if (!this.places.has(id)) await this.hold(id, { place })
    if (offset !== log.events.length) throw new RemoteError('gateway/bad-request', 'the log has another length', {})
    this.logs.set(id, { ...log, events: [...log.events, ...added] })
  }

  async missing(refs: readonly SessionTransferAttachment[]): Promise<SessionTransferAttachment[]> {
    return refs.filter(({ attachmentId, bytes }) => this.attachments.get(attachmentId)?.length !== bytes)
  }

  async bytes(ref: SessionTransferAttachment, offset: number): Promise<SessionTransferBytes> {
    const data = this.attachments.get(ref.attachmentId) as Buffer
    return { offset, data: data.subarray(offset, offset + this.page).toString('base64'), more: offset + this.page < data.length }
  }

  async store({ attachmentId }: SessionTransferAttachment, { offset, data }: SessionTransferBytes): Promise<void> {
    this.attachments.set(attachmentId, Buffer.concat([(this.attachments.get(attachmentId) ?? Buffer.of()).subarray(0, offset), Buffer.from(data, 'base64')]))
  }

  async open(id: SessionId, directory: string): Promise<void> {
    if (!this.logs.has(id)) throw new RemoteError('gateway/bad-request', `session "${id}" is not stored`, {})
    this.directories.set(id, directory)
    for (const member of [id, ...await this.children(id)]) await this.release(member)
  }

  async take(id: SessionId, place: string): Promise<SessionId[]> {
    await this.hold(id, { place })
    return [id, ...await this.children(id)]
  }
}

/** The engine's end of one connection, below the real client of its streams. */
export class EngineSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN
  /** Messages of this computer. */
  readonly received: { type: string; streamId: string; endpoint?: string; payload?: unknown; value?: unknown }[] = []

  send(text: string): void { this.received.push(JSON.parse(text) as EngineSocket['received'][number]) }

  terminate(): void {
    if (this.readyState === WebSocket.CLOSED) return
    this.readyState = WebSocket.CLOSED
    queueMicrotask(() => { this.emit('close') })
  }

  /**
   * Say something in the latest stream of an endpoint.
   * @param endpoint - Remote stream method.
   * @param values - its next items.
   */
  say(endpoint: string, ...values: unknown[]): void {
    for (const value of values) this.message({ type: 'item', streamId: this.idOf(endpoint), value })
  }

  /**
   * End the latest stream of an endpoint.
   * @param endpoint - Remote stream method.
   * @param message - why it failed, when it did.
   */
  finish(endpoint: string, message?: string): void {
    this.message(message === undefined ? { type: 'end', streamId: this.idOf(endpoint) }
      : { type: 'error', streamId: this.idOf(endpoint), error: { code: 'gateway/internal', message, details: {} } })
  }

  /**
   * Find what opened the latest stream of an endpoint.
   * @param endpoint - Remote stream method.
   * @returns the payload, or undefined before it was opened.
   */
  opened(endpoint: string): unknown { return this.received.findLast(message => message.endpoint === endpoint)?.payload }

  private idOf(endpoint: string): string {
    const found = this.received.findLast(message => message.endpoint === endpoint)
    if (found === undefined) throw new Error(`nobody opened ${endpoint}`)
    return found.streamId
  }

  private message(value: object): void { this.emit('message', Buffer.from(JSON.stringify(value))) }
}

type Arguments = Record<string, unknown> & {
  sessionId: SessionId
  sessionIds: SessionId[]
  count: number
  offset: number
  place: string
  directory: string
  ref: SessionTransferAttachment
  refs: SessionTransferAttachment[]
  part: SessionTransferBytes
  batch: SessionTransferBatch
  request: { sessionId: SessionId }
}

/** The engine of one server. It answers the calls of the transfer itself, and the others as each test says. */
export class Engine {
  /** Conversations as the server lists them; a stored one that is not here is idle. */
  rows: SessionSummary[] = []
  /** Holds back the next connections. */
  opening: Promise<unknown> | undefined
  /** Why the server does not answer, while it does not. */
  down: CloudUnreachable['state'] | undefined
  readonly calls: [endpoint: string, args: Record<string, unknown>][] = []
  /** Answers of the other methods, which otherwise return nothing. */
  readonly answers: Partial<Record<string, (args: Record<string, unknown>) => unknown>> = {}
  readonly sockets: EngineSocket[] = []
  /** Schedules of the server. Without them it is an engine from before they could go there. */
  schedule: ScheduleService | undefined

  /** @param transfer - conversations that the server stores. */
  constructor(readonly transfer = new MemoryTransfer()) {}

  /** The latest connection. */
  get socket(): EngineSocket {
    const socket = this.sockets.at(-1)
    if (socket === undefined) throw new Error('nobody connected')
    return socket
  }

  /** Files that its base system received. */
  readonly received: [path: string, content: Buffer][] = []
  /** Requests to its base system. */
  readonly asked: [method: string, path: string, body: string | undefined][] = []
  base: (method: string, path: string, body: string | undefined) => { status: number; text: string } = () => ({ status: 404, text: '' })

  /** Accesses to ChatGPT that it received, or null for one taken back, with the name of the computer. */
  readonly accounts: [string, LentOpenAiAccess | null][] = []
  /** Decides about each of them. */
  accept: () => unknown = () => undefined

  /**
   * Stop answering.
   * @param state - why.
   */
  leave(state: CloudUnreachable['state'] = 'server_unreachable'): void {
    this.down = state
    for (const socket of this.sockets) socket.terminate()
  }

  /**
   * Answer one call.
   * @param endpoint - Remote method.
   * @param payload - its named arguments as sent.
   * @returns the result, or the failure that a method reported.
   */
  async call(endpoint: string, payload: unknown): Promise<ConnectionRpcHandlerResult> {
    if (this.down !== undefined) throw new CloudUnreachable(this.down)
    const { args } = JSON.parse(JSON.stringify(payload)) as { args: Arguments }
    this.calls.push([endpoint, args])
    try {
      return { ok: true, value: JSON.parse(JSON.stringify(await this.result(endpoint, args) ?? null)) }
    } catch (error) {
      const failure = remoteErrorOf(error)
      if (failure === undefined) throw error
      return { ok: false, error: { code: failure.code, message: failure.message, details: failure.details } }
    }
  }

  private result(endpoint: string, args: Arguments): unknown {
    const { transfer } = this
    const answer = this.answers[endpoint]
    if (answer !== undefined) return answer(args)
    if (endpoint.startsWith('schedule/')) {
      if (this.schedule === undefined) throw new CloudUnreachable('server_unreachable')
      const { task, request } = args as { task?: unknown; request?: unknown }
      return (this.schedule[endpoint.slice('schedule/'.length) as 'catalog'] as (value?: unknown) => unknown)(task ?? request)
    }
    switch (endpoint) {
      case 'session/list': return { items: [
        ...this.rows,
        ...[...transfer.logs].filter(([id]) => this.rows.every(({ sessionId }) => sessionId !== id))
          .map(([id, { header: { parentSession } }]) => row(id, parentSession === undefined ? {} : { parentSessionId: parentSession })),
      ] }
      case 'sessionTransfer/bytes': return transfer.bytes(args.ref, args.offset)
      case 'sessionTransfer/describe': return transfer.describe(args.sessionId, args.count)
      case 'sessionTransfer/interrupt': return transfer.interrupt(args.sessionId)
      case 'sessionTransfer/missing': return transfer.missing(args.refs)
      case 'sessionTransfer/open': return transfer.open(args.sessionId, args.directory)
      case 'sessionTransfer/read': return transfer.read(args.sessionId, args.offset)
      case 'sessionTransfer/release': return transfer.release(args.sessionId)
      case 'sessionTransfer/store': return transfer.store(args.ref, args.part)
      case 'sessionTransfer/take': return transfer.take(args.sessionId, args.place)
      case 'sessionTransfer/working': return transfer.working(args.sessionIds)
      case 'sessionTransfer/write': return transfer.write(args.sessionId, args.batch)
      case 'workspace/deleteSession': return transfer.logs.delete(args.request.sessionId)
      default: return undefined
    }
  }
}

/** The way to an engine of this process, below which nothing is real. */
export class EngineLink extends CloudLink {
  resets = 0
  readonly requests: Request[] = []
  /** Answers requests of exact routes. */
  respond: (request: Request) => Response = () => new Response('from the server')

  /** @param engine - the server at the other end. */
  constructor(readonly engine: Engine) {
    super(() => Promise.reject(new Error('this link asks nobody for a ticket')))
  }

  override async call(endpoint: string, payload: unknown, signal: AbortSignal): Promise<ConnectionRpcHandlerResult> {
    signal.throwIfAborted()
    return this.engine.call(endpoint, payload)
  }

  override async streams(): Promise<CloudStreams> {
    await this.engine.opening
    if (this.engine.down !== undefined) throw new CloudUnreachable(this.engine.down)
    const socket = new EngineSocket()
    this.engine.sockets.push(socket)
    return new CloudStreams(socket as never)
  }

  override async account(...given: [string, LentOpenAiAccess | null]): Promise<void> {
    if (this.engine.down !== undefined) throw new CloudUnreachable(this.engine.down)
    this.engine.accounts.push(given)
    await this.engine.accept()
  }

  override async ask(...[method, path, body]: Parameters<CloudLink['ask']>): ReturnType<CloudLink['ask']> {
    if (this.engine.down !== undefined) throw new CloudUnreachable(this.engine.down)
    this.engine.asked.push([method, path, body])
    // A server from before these routes does not know them.
    return this.engine.base(method, path, body)
  }

  override async transfer(...[path, body]: Parameters<CloudLink['transfer']>): ReturnType<CloudLink['transfer']> {
    if (this.engine.down !== undefined) throw new CloudUnreachable(this.engine.down)
    const received = body === undefined ? Buffer.alloc(0) : await buffer(body)
    this.engine.received.push([path, received])
    return Object.assign(Readable.from([]), { statusCode: this.engine.base('PUT', path, undefined).status }) as never
  }

  override async state(): ReturnType<CloudLink['state']> { return this.engine.down ?? 'ready' }

  override async fetch(request: Request): Promise<Response> {
    this.requests.push(request)
    return this.respond(request)
  }

  override async access(rejected: boolean): ReturnType<CloudLink['access']> {
    return { address: '127.0.0.1:9', fingerprint: 'a'.repeat(64), token: rejected ? 'new-session' : 'session' }
  }

  override reset(): void { this.resets++ }
  override close(): void { this.engine.down = 'server_unreachable' }
}

/** The program that keeps files the same, which answers at once and as each test says. */
export class MemoryFiles implements Pick<CloudFiles, keyof CloudFiles> {
  /** Every controller of this test file, the latest one last. */
  static readonly created: MemoryFiles[] = []
  readonly states = new Map<string, CloudFilesState>()
  readonly keep = vi.fn<CloudFiles['keep']>(async ({ name }) => `/root/${name}`)
  readonly flush = vi.fn<CloudFiles['flush']>(async () => undefined)
  readonly pause = vi.fn<CloudFiles['pause']>(async () => undefined)
  readonly commits = vi.fn<CloudFiles['commits']>(async () => undefined)
  readonly restore = vi.fn<CloudFiles['restore']>(async () => undefined)
  readonly resolve = vi.fn<CloudFiles['resolve']>(async () => [])
  readonly secrets = vi.fn<CloudFiles['secrets']>(async () => [])
  readonly cut = vi.fn<CloudFiles['cut']>()
  readonly close = vi.fn<CloudFiles['close']>(async () => undefined)

  /** @param options - what the real program would ask for. */
  constructor(readonly options: CloudFilesOptions) { MemoryFiles.created.push(this) }

  stateOf(identity: string): CloudFilesState | undefined { return this.states.get(identity) }
}

/** @returns the services of this computer that the cloud mode uses, with projects that each test fills. */
export async function computer() {
  const ctx = await storage()
  const transfer = new MemoryTransfer()
  const workspaces: (Pick<Workspace, 'id' | 'path'> & { sessionIds: SessionId[] })[] = []
  const relays: { calls?: RemoteRelay; requests?: ConnectionFetchRelay } = {}
  const sessionController = {
    rename: vi.fn(async () => undefined),
    list: vi.fn(async (): Promise<{ items: SessionSummary[] }> => ({ items: [...transfer.logs.keys()].map(id => row(id)) })),
    openWorkspacePath: vi.fn(async (_request: unknown) => ({ opened: true })),
    workspacePathApplications: vi.fn(async (_request: unknown) => [{ id: 'editor' }]),
  }
  const sessionQuery = { readEvent: vi.fn(async (): Promise<{ target: { data: unknown } }> => ({ target: { data: null } })) }
  ctx.provide('sessionTransfer', transfer as never)
  ctx.provide('sessionController', sessionController as never)
  ctx.provide('sessionQuery', sessionQuery as never)
  // What was given away does not run here, and neither do its subagents.
  ctx.provide('sessions', {
    get: (id: SessionId) => transfer.placeOf(transfer.leaderOf(id) ?? id) === undefined ? transfer.logs.get(id) : undefined,
  } as never)
  /** Conversations that only the folder in their header ties to a project. */
  const tied = new Map<SessionId, string>()
  // Without a project of its own, a stored subagent is known by the folder in its header, which is that of its parent.
  const projectPathOf = (id: SessionId): string | undefined => {
    const parent = transfer.logs.get(id)?.header.parentSession
    return workspaces.find(({ sessionIds }) => sessionIds.includes(id))?.path ?? tied.get(id) ?? (parent && projectPathOf(parent))
  }
  ctx.provide('workspaceRegistry', {
    list: () => workspaces,
    archivedSessionIds: [],
    projectPathOf,
    moveSession: async (id: SessionId, to: WorkspaceId, { stopActivity = false } = {}) => {
      if (!stopActivity && (await ctx.waterfall('workspace/session-activity', { sessionId: id }, async () => [])).length > 0) {
        throw new Error(`session "${id}" is active`)
      }
      workspaces.find(workspace => workspace.id === to)?.sessionIds.push(id)
      if (stopActivity) await ctx.parallel('workspace/session-stop', { sessionId: id })
    },
    deleteSession: async (id: SessionId) => {
      if (transfer.places.has(id)) throw new Error(`session "${id}" has another writer`)
      transfer.logs.delete(id)
      for (const workspace of workspaces) workspace.sessionIds = workspace.sessionIds.filter(one => one !== id)
    },
  } as never)
  ctx.provide('typertGateway', { relay: (relay: RemoteRelay) => {
    relays.calls = relay
    return () => { delete relays.calls }
  } } as never)
  /** Routes that the product offers to the window, by path. */
  const routes = new Map<string, (request: Request) => Promise<Response>>()
  ctx.provide('connection', { fetch: {
    relay: (relay: ConnectionFetchRelay) => { relays.requests = relay },
    register: ({ path, fetch }: { path: string; fetch: (request: Request) => Promise<Response> }) => {
      routes.set(path, fetch)
      return () => { routes.delete(path) }
    },
  } } as never)
  /**
   * Add a project with conversations stored here, each with three events.
   * @param path - its folder.
   * @param ids - its conversations.
   */
  const project = (path: string, ...ids: SessionId[]) => {
    workspaces.push({ id: path as WorkspaceId, path, sessionIds: ids })
    for (const id of ids) transfer.add(id, ['one', 'two', 'three'])
  }
  return { ctx, transfer, workspaces, tied, project, relays, routes, sessionController, sessionQuery }
}
