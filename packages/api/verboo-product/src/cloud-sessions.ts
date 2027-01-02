/**
 * Conversations that run on a customer server while this computer shows them.
 *
 * The page keeps talking to this Host only. Calls that name a conversation of a
 * server are answered by the engine there, and what that engine announces joins
 * what this Host announces. The log of such a conversation is copied back while
 * it grows, so it can be read without the server and continued here at any time.
 *
 * A project works on one side at a time, so two sides never write its files
 * together. Its open conversation moves with it, and each other one follows
 * before its next message.
 */
import { randomUUID } from 'node:crypto'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteRelay, RemoteRelayCall } from '@deepseek-ai/dsh-api-gateway'
import type {
  SessionControlFrame, SessionFollowFrame, SessionSummary, SessionTransferAttachment, SessionTransferBytes, SessionTransferLog,
  SessionTransferPage,
} from '@deepseek-ai/dsh-api-session-controller/types'
import { attachmentsIn, type SessionAway, type SessionTransfer } from '@deepseek-ai/dsh-api-session-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
import { RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { ConnectionFetchRelay, ConnectionRpcHandlerResult } from '@deepseek-ai/dsh-client-connection'
import type { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-query'
import type { ScheduleId } from '@deepseek-ai/dsh-schedule/client'
import { z } from 'zod'
import { PAGE_FILE_PATH } from './cloud-browser-files.ts'
import { CloudAccounts } from './cloud-accounts.ts'
import { taskAddress } from './cloud-address.ts'
import { CloudAway } from './cloud-away.ts'
import { FOLLOWING, SCHEDULES, SHARED } from './cloud-endpoints.ts'
import { changesOf, CloudHost, type CloudHostOwner, type EventFrame } from './cloud-host.ts'
import { CloudUnreachable, type CloudLink, type CloudStreams } from './cloud-link.ts'
import { CloudFiles, CloudFilesError } from './cloud-files.ts'
import type { CloudLoans, CloudLoansOwner } from './cloud-loans.ts'
import { CloudMcp } from './cloud-mcp.ts'
import type { CloudProject, CloudProjects } from './cloud-projects.ts'
import { CloudSchedules, type CloudSchedulesOwner } from './cloud-schedules.ts'
import { CloudSkills, type LocalSkill } from './cloud-skills.ts'
import { Outlet, until } from './cloud-streams.ts'
import { Turns } from './cloud-turns.ts'
import type { CloudConflictChoice, CloudPlaces, CloudServerId, CloudSwitch, CloudSwitchOptions, TaskAddress } from './types.ts'

type Next = Parameters<RemoteRelay['invoke']>[1]
type NextStream = Parameters<RemoteRelay['open']>[2]

/** How this computer names itself to a server that keeps the log of a conversation running here. */
const HERE = 'computer'

/** Longest wait of something the user sends for a server that may answer again. */
const START_MS = 30_000

/** Calls that make a conversation work, so it first goes where its project works. */
const STARTING = new Set([
  'session/prompt', 'commands/execute', 'fileUploads/upload', 'goals/create', 'goals/edit', 'goals/resume', 'subagents/prompt', 'terminal/create',
])
/** Calls that hand a file to the applications of this computer. */
const OPENING = new Set(['session/openWorkspacePath', 'session/workspacePathApplications'])
/** Reads that the copy kept here answers while the server is away. */
const COPIED = new Set(['session/page', 'session/projections', 'session/events', 'session/attachment', 'session/state'])

function argsOf(payload: unknown): Record<string, unknown> {
  return (payload as { args: Record<string, unknown> }).args
}

/** Change the files that the arguments of a call name. */
function withFiles(value: unknown, named: (file: string) => string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [
    key, typeof inner === 'string' && (key === 'path' || key === 'baseFile') ? named(inner) : withFiles(inner, named),
  ]))
}

/** Read a conversation without letting it work on this computer. */
function passive(payload: unknown): unknown {
  const args = argsOf(payload)
  const { activate: _activate, ...request } = args.request as Record<string, unknown>
  return { args: { ...args, request } }
}

/** Files that a result shown in a conversation lists. */
const listed = z.object({ files: z.array(z.object({ path: z.string() })) })

function inside(file: string, folder: string): boolean {
  const way = relative(folder, file)
  return way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way)
}

function unreachable(): ConnectionRpcHandlerResult {
  return { ok: false, error: { code: 'session/host-unreachable', message: 'the server does not answer', details: {} } }
}

function givenUp(signal: AbortSignal): Promise<CloudSwitch> {
  return new Promise((resolve) => {
    const end = () => { resolve({ outcome: 'failed' }) }
    if (signal.aborted) end()
    else signal.addEventListener('abort', end, { once: true })
  })
}

/** Whether a change of side ended by itself, instead of waiting for work, for the user or for a server that may answer again. */
function stopping(result: CloudSwitch): boolean {
  if (result.outcome === 'unreachable') return ['server_suspended', 'server_unverified', 'unavailable'].includes(result.state)
  return result.outcome === 'files' || result.outcome === 'failed'
}

/** What the cloud mode needs from the account and from this computer. */
export interface CloudSessionsOptions {
  /** Makes the way to one server. */
  connect(this: void, place: string): CloudLink
  /** Name the user gave to a server. */
  nameOf(this: void, place: string): string | undefined
  /** Program of this computer that copies files. */
  readonly filesProgram: string
  /** Folder that only that program uses. */
  readonly filesData: string
  /** Lists the skills that this computer has for every project or for one of them. */
  localSkills(this: void): Promise<readonly LocalSkill[]>
}

/** Decides where each conversation of this computer runs, and answers for those that run on a server. */
export class CloudSessions implements RemoteRelay, CloudHostOwner, CloudSchedulesOwner, CloudLoansOwner {
  private readonly transfer: SessionTransfer
  private readonly files: CloudFiles
  /** Schedules of the projects. */
  readonly schedules: CloudSchedules
  /** ChatGPT account on each server. */
  readonly accounts: CloudAccounts
  /** MCP servers of this computer on each server. */
  readonly mcp: CloudMcp
  /** Skills of this computer on each server. */
  readonly skills: CloudSkills
  private readonly away: CloudAway
  private readonly connections = new Map<string, CloudHost>()
  private readonly events = new Set<Outlet<EventFrame>>()
  private readonly controls = new Set<Outlet<SessionControlFrame>>()
  private readonly watchers = new Set<Outlet<CloudPlaces>>()
  /** Requests to change the side of each project, with the first copy of its files. */
  private readonly switches = new Turns<string>()
  /** Ends the requests of each project that the user gives up. Their pages may only have been reloaded. */
  private readonly given = new Map<string, AbortController>()
  /** Changes of side of each project, short enough for a new message to wait for them. */
  private readonly projectTurns = new Turns<string>()
  /** Moves of each conversation, short enough for reads to wait for them. */
  private readonly moves = new Turns<SessionId>()
  private readonly copies = new Turns<SessionId>()
  /** Ends what is being shown of a conversation, so that the page follows it where it runs now. */
  private readonly shown = new Map<SessionId, AbortController>()

  /**
   * @param ctx - Host context with the gateway and the stored conversations.
   * @param projects - durable choice of each project.
   * @param options - account access.
   */
  constructor(private readonly ctx: Context, private readonly projects: CloudProjects, private readonly options: CloudSessionsOptions) {
    this.transfer = ctx.sessionTransfer
    this.files = new CloudFiles({
      program: options.filesProgram,
      data: options.filesData,
      access: async (server, rejected) => {
        const host = this.host(server)
        await host.reachable()
        const { address, fingerprint, token } = await host.link.access(rejected)
        return { address, fingerprint, session: token }
      },
      changed: () => { this.changed() },
      warn: (error) => { this.warn(error) },
    })
    this.schedules = new CloudSchedules(ctx, projects, this)
    this.accounts = new CloudAccounts(ctx, projects, this)
    this.mcp = new CloudMcp(ctx, projects, this, options.nameOf)
    this.skills = new CloudSkills(ctx, projects, this, options.localSkills)
    this.away = new CloudAway(() => { this.changed() })
    ctx.effect(() => async () => {
      await Promise.all([this.files.close(), ...[...this.connections.values()].map(host => host.close())])
      await this.schedules.idle()
      await Promise.all(this.loans.map(one => one.idle()))
      await projects.close()
    }, 'Verboo cloud conversations')
    ctx.effect(() => ctx.typertGateway.relay(this), 'Verboo cloud relay')
    ctx.connection.fetch.relay((request, next) => this.fetch(request, next))
    const partial = projects.left().map(left => left.partial && left.kept)
    for (const [id, { place, moving, directory }] of this.transfer.away()) {
      // Something copied outside a move, of which nothing waits for the rest.
      const alone = directory === undefined && this.transfer.leaderOf(id) === undefined && !partial.includes(id)
      // The server was not asked to run it yet, so the interrupted move is as if it never began.
      if (moving === 'out' || alone) this.attempt(this.moves.take(id, () => this.transfer.release(id)))
      else this.host(place)
    }
    for (const [, { server }] of projects.all()) this.host(server)
    for (const [kind, server, { until }] of projects.loans()) {
      // One that ended needs nothing from a server that may be gone.
      if (until > Date.now()) this.host(server)
      else this.attempt(projects.endLoan(kind, server))
    }
    for (const { id, server, kept, partial } of projects.left()) {
      if (kept !== undefined && partial) this.attempt(this.moves.take(id, () => this.resume(id, server, kept)))
      this.host(server)
    }
  }

  /**
   * Make a project work on a server, or on this computer again.
   * @param path - local path of the project.
   * @param id - open conversation of the project, which moves now, or null. The others move when they are used.
   * @param server - owned server, or null for this computer.
   * @param how - what the user already decided.
   * @param signal - leaves while files are still being copied. The copy goes on, and `watch` tells which conversation it is for.
   * @returns what happened. Anything but `done` leaves the project where it was, or on this computer once it left another server.
   */
  async switch(
    path: string, id: SessionId | null, server: CloudServerId | null, how: CloudSwitchOptions, signal: AbortSignal,
  ): Promise<CloudSwitch> {
    if (!this.listed(path)) return { outcome: 'failed' }
    const root = this.companion(path, id)
    let given = this.given.get(path)
    if (given === undefined) this.given.set(path, given = new AbortController())
    const either = AbortSignal.any([signal, given.signal])
    const result = await this.switches.take(path, async () => {
      const outcome = await this.change(root, path, server, how, either)
      if (!either.aborted && stopping(outcome) && this.projects.get(path)?.going !== undefined) {
        await this.projects.update(path, { going: undefined })
        this.changed()
        this.lend()
      }
      return outcome
    })
    void this.gatherAll(path, how.copied === true)
    return result
  }

  /**
   * Give up taking a project to a server. A first copy stops where it is, and goes on from there with the next request.
   * @param path - local path of the project.
   */
  async abandon(path: string): Promise<void> {
    this.given.get(path)?.abort()
    this.given.delete(path)
    await this.switches.take(path, async () => {
      const project = this.projects.get(path)
      if (project === undefined) return
      const stopped = !project.away && project.whole !== true
      await this.projects.update(path, { going: undefined, stopped })
      this.changed()
      this.lend()
      if (stopped) await this.files.pause(project.identity).catch((error: unknown) => { this.excuse(error) })
    })
  }

  private async change(
    root: SessionId | undefined, path: string, server: CloudServerId | null, how: CloudSwitchOptions, signal: AbortSignal,
  ): Promise<CloudSwitch> {
    if (signal.aborted) return { outcome: 'failed' }
    try {
      const from = this.placeOf(path)
      if (server !== null && from !== null && from !== server) {
        await this.host(server).reachable()
        const returned = await this.change(root, path, null, how, signal)
        if (returned.outcome !== 'done') return returned
      }
      // The first copy can take long, and the project keeps working here meanwhile.
      if (server !== null && this.placeOf(path) !== server) {
        const asked = await Promise.race([givenUp(signal), this.prepare(root, path, server, how.secrets, signal)])
        if (asked !== undefined) return asked
      }
      return await this.projectTurns.take(path, () => this.turn(root, path, server, how))
    } catch (error) {
      if (error instanceof CloudUnreachable) return { outcome: 'unreachable', server: error.place as CloudServerId, state: error.state }
      if (error instanceof CloudFilesError) {
        const { reason } = error
        if (reason === 'unreachable') {
          const { place, state } = this.host((this.projects.get(path) as CloudProject).server)
          return {
            outcome: 'unreachable', server: place as CloudServerId, state: state === 'connecting' || state === 'ready' ? 'server_unreachable' : state,
          }
        }
        return { outcome: 'files', reason: reason === 'folder' || reason === 'full' || reason === 'emptied' || reason === 'missing' ? reason : 'failed' }
      }
      this.warn(error)
      return { outcome: 'failed' }
    }
  }

  /**
   * Decide one conflict between the files of the two sides.
   * @param path - local path of the project.
   * @param file - conflict as the state names it.
   * @param keep - side whose version stays, or both.
   * @returns the names given to the versions of the server when both stay, or null when nothing was decided.
   */
  resolve(path: string, file: string, keep: CloudConflictChoice): Promise<readonly string[] | null> {
    return this.onFiles(path, ({ identity }) => this.files.resolve(identity, file, keep))
  }

  /**
   * Fill again the side of a project that lost its files.
   * @param path - local path of the project.
   * @returns whether the copy started.
   */
  async restore(path: string): Promise<boolean> {
    return await this.onFiles(path, ({ identity }) => this.files.restore(identity)) !== null
  }

  /**
   * Decide whether files with keys and passwords of a project go too.
   * @param path - local path of the project.
   * @param secrets - the decision, which applies from now on.
   * @returns whether it applies.
   */
  async allowSecrets(path: string, secrets: boolean): Promise<boolean> {
    const project = this.projects.get(path)
    if (project === undefined) return false
    await this.projects.update(path, { secrets })
    this.changed()
    // A server that does not answer now receives the decision when it does, and a stopped copy with the next request.
    if (project.stopped !== true) this.attempt(this.keep(path))
    return true
  }

  /**
   * Follow where projects work and what their servers are doing.
   * @param signal - ends the stream.
   * @returns the current places, then every change.
   */
  async *watch(signal: AbortSignal): AsyncGenerator<CloudPlaces> {
    const outlet = new Outlet<CloudPlaces>()
    outlet.push(this.places())
    this.watchers.add(outlet)
    try {
      yield* until(outlet.read(), signal) as AsyncGenerator<CloudPlaces>
    } finally {
      this.watchers.delete(outlet)
    }
  }

  /**
   * Forget what the user saw of the absence.
   * @param id - the conversation that was opened, or null for all of them.
   */
  seen(id: SessionId | null): void {
    this.away.seen(id)
  }

  /**
   * Read or change the web address of an automation.
   * @param task - the automation.
   * @param action - what to do. An address that is renewed stops working.
   * @param signal - caller cancellation.
   * @returns the address, or why there is none.
   */
  async address(task: ScheduleId, action: 'read' | 'open' | 'renew' | 'close', signal: AbortSignal): Promise<TaskAddress> {
    return await taskAddress(await this.schedules.serverOf(task), task, action, signal)
  }

  /** The login changed: every server is entered again with the new one. */
  reset(): void {
    for (const host of this.connections.values()) {
      this.files.cut(host.place, true)
      host.reset()
    }
  }

  // ── What servers announce ────────────────────────────────────────────────

  gave(id: SessionId, place: string): boolean {
    return this.transfer.placeOf(id)?.place === place
  }

  connected(host: CloudHost): void {
    for (const [id, away] of this.transfer.away()) {
      if (away.place === host.place) this.attempt(this.moves.take(id, () => this.recover(host, id)))
    }
    for (const { id, server } of this.projects.left()) if (server === host.place) this.reclaim(host, id)
    for (const id of host.rows.keys()) this.appeared(host, id)
    // The first copy starts with the switch that asked for it.
    for (const [path, { server, directory, stopped }] of this.projects.all()) {
      if (server === host.place && directory !== undefined && stopped !== true) this.attempt(this.keep(path))
      // A lost connection may have left some there.
      void this.gatherAll(path, false)
    }
    this.schedules.sync()
    for (const one of this.loans) one.connected(host)
    this.attempt(this.away.connected(host))
  }

  scheduled(): void {
    this.schedules.sync()
  }

  appeared(host: CloudHost, id: SessionId): void {
    if (host.rows.get(id)?.parentSessionId === undefined && this.projectOf(id) === undefined) this.attempt(this.welcome(host, id))
  }

  lost(host: CloudHost): void {
    this.files.cut(host.place)
  }

  changed(): void {
    const places = this.places()
    for (const outlet of this.watchers) outlet.push(places)
  }

  announce(frame: EventFrame): void {
    for (const outlet of this.events) outlet.push(frame)
  }

  control(frame: SessionControlFrame): void {
    for (const outlet of this.controls) outlet.push(frame)
  }

  grew(host: CloudHost, ids: readonly SessionId[]): void {
    for (const id of ids) this.keepCopying(host, id, id)
  }

  idle(host: CloudHost, id: SessionId): void {
    const path = this.projectOf(id)
    const project = path === undefined ? undefined : this.projects.get(path)
    // What it just made is shown here without waiting for the next look at the server.
    if (project?.directory !== undefined) this.attempt(this.files.flush(project.identity))
    if (this.projects.left().some(left => left.id === id && left.server === host.place)) this.reclaim(host, id)
  }

  warn(error: unknown): void {
    this.ctx.logger.warn(`cloud conversations: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  }

  // ── What the page asks ───────────────────────────────────────────────────

  async invoke(call: RemoteRelayCall, next: Next): Promise<ConnectionRpcHandlerResult> {
    try {
      return await this.route(call, next)
    } catch (error) {
      if (error instanceof CloudUnreachable) return unreachable()
      throw error
    }
  }

  private async route(call: RemoteRelayCall, next: Next): Promise<ConnectionRpcHandlerResult> {
    if (call.endpoint === '$events/result') {
      const args = argsOf(call.payload)
      for (const host of this.connections.values()) if (host.asked.has(String(args.eventId))) return host.answer(args, call.signal)
      return next()
    }
    if (call.endpoint === 'session/list') return this.list(await next())
    if (call.endpoint === 'session/fork') return this.fork(call, next)
    if (SHARED.has(call.endpoint)) return this.share(call, next)
    if (SCHEDULES.has(call.endpoint)) return this.schedules.invoke(call, next)
    if (OPENING.has(call.endpoint)) return next(withFiles(call.payload, file => this.projects.named(file, null)))
    const id = this.subject(call)
    if (id === undefined) return next()
    return STARTING.has(call.endpoint) ? this.start(id, call, next) : this.hand(id, call, next)
  }

  /** Pass a call to the side where its conversation is. */
  private async hand(id: SessionId, call: RemoteRelayCall, next: Next): Promise<ConnectionRpcHandlerResult> {
    await this.moves.settled(this.rootOf(id))
    const host = this.hostOf(id)
    const payload = this.located(id, host, call)
    if (host === undefined || host.connected === undefined && COPIED.has(call.endpoint)) return next(payload)
    return host.call(call.endpoint, payload, call.signal)
  }

  /**
   * Pass a call that makes a conversation work, once it is where its project works. A server that may answer again is
   * waited for. A message lost with its connection is sent again, because an engine accepts each message only once. The
   * server may have done any other call already, so that one fails.
   */
  private async start(id: SessionId, call: RemoteRelayCall, next: Next): Promise<ConnectionRpcHandlerResult> {
    const over = new AbortController()
    const timer = setTimeout(() => { over.abort() }, START_MS)
    const signal = AbortSignal.any([call.signal, over.signal])
    const used = new Set<CloudStreams>()
    try {
      for (;;) {
        const path = this.projectOf(id)
        const place = path === undefined ? this.hostOf(id)?.place : this.placeOf(path)
        const host = place == null ? undefined : this.host(place)
        const leave = host?.attend()
        let received: CloudHost | undefined
        try {
          await host?.returned(signal)
          received = await this.bring(id)
          return await this.hand(id, call, next)
        } catch (error) {
          if (!(error instanceof CloudUnreachable) || call.endpoint !== 'session/prompt') throw error
          // One more attempt for each connection, because a single request can fail without the others.
          const connection = await host?.returned(signal)
          if (connection === undefined || used.has(connection)) throw error
          used.add(connection)
        } finally {
          leave?.()
          this.reread(received)
        }
      }
    } finally {
      clearTimeout(timer)
    }
  }

  async open(call: RemoteRelayCall, uplink: AsyncIterable<unknown>, next: NextStream): Promise<AsyncIterable<unknown>> {
    if (call.endpoint === '$events') return this.joinEvents(await next())
    if (call.endpoint === 'session/control') return this.joinControl(await next())
    const id = this.subject(call)
    return id === undefined ? next() : this.show(id, call, uplink, next)
  }

  /** Uploads, changed files and media of a conversation have routes of their own. */
  private async fetch(request: Request, next: Parameters<ConnectionFetchRelay>[1]): Promise<Response> {
    const url = new URL(request.url)
    // The engine has no part in it: the base system of the server takes the file.
    if (url.pathname === PAGE_FILE_PATH) return await next()
    const query = url.searchParams
    const id = query.get('sessionId') as SessionId | null
    const path = query.get('path') ?? ''
    // Opening a file on this computer is not work for the server.
    const opening = id !== null && (url.pathname === '/api/changes.open' || url.pathname === '/api/present.open')
    try {
      if (id !== null && request.method === 'POST' && !opening) await this.admit(id)
      if (id !== null) await this.moves.settled(this.rootOf(id))
      const place = this.transfer.away().find(([, { directory }]) => directory !== undefined && path.startsWith(`${directory}/`))?.[1].place
      const host = id !== null ? this.hostOf(id) : place === undefined ? undefined : this.host(place)
      if (opening) {
        if (host !== undefined) return await this.openHere(request, url, id, host) ?? await next()
        const own = await next()
        // A conversation that came back may show a file as the server named it. Without that file, the first answer says why.
        return own.ok ? own : await this.openHere(request, url, id, host).catch(() => undefined) ?? own
      }
      if (host !== undefined && (host.connected !== undefined || request.method !== 'GET')) return await host.fetch(request)
      const here = this.projects.named(path, null, id === null ? undefined : this.projectOf(id))
      if (here === path) return await next()
      // A conversation that came back still shows files as the server named them.
      query.set('path', here)
      return await next(new Request(url, request))
    } catch (error) {
      if (error instanceof CloudUnreachable) return new Response('the server does not answer', { status: 503 })
      throw error
    }
  }

  /**
   * Open a file that a conversation shows with the applications of this
   * computer, which has the same file.
   * @returns the answer, or undefined when the conversation and the file are of this computer.
   */
  private async openHere(request: Request, url: URL, id: SessionId, host: CloudHost | undefined): Promise<Response | undefined> {
    const query = url.searchParams
    const { signal } = request
    let shown: unknown
    if (url.pathname === '/api/present.open') {
      const read = await this.ctx.sessionQuery.readEvent({ sessionId: id, seq: Number(query.get('seq')) as SessionSeq, before: 0, after: 0 }, signal)
      shown = read.target.data
    } else {
      if (host === undefined) return undefined
      const summary = new URL(`/api/changes.summary${url.search}`, url)
      shown = await (await host.fetch(new Request(summary, { signal }))).json()
    }
    const file = listed.parse(shown).files[Number(query.get('index'))]?.path
    const project = this.projectOf(id)
    if (file === undefined || project === undefined) return undefined
    const own = isAbsolute(file) ? file : join(project, file)
    const path = this.projects.named(own, null, project)
    // Only a name that the server gave needs this, and a server may only name files of the project.
    if (host === undefined && path === own || !inside(path, project)) return undefined
    if (request.method === 'GET') return Response.json(await this.ctx.sessionController.workspacePathApplications({ path }, signal))
    const application = query.get('application')
    await this.ctx.sessionController.openWorkspacePath({
      path, ...query.get('action') === 'reveal' ? { action: 'reveal' } : application === null ? {} : { application },
    }, signal)
    return new Response(null, { status: 204 })
  }

  private async *show(id: SessionId, call: RemoteRelayCall, uplink: AsyncIterable<unknown>, next: NextStream): AsyncGenerator {
    if (call.endpoint !== 'session/follow') {
      yield* this.side(id, call, uplink, next)
      return
    }
    const args = argsOf(call.payload)
    // A server of another version refuses fields that it does not know.
    const { copy, ...request } = args.request as Record<string, unknown>
    const following = { ...call, payload: { args: { ...args, request } } }
    if (copy === true && (this.hostOf(id) !== undefined || this.moves.busy(this.rootOf(id)))) {
      const kept = await this.kept(following, next)
      if (kept !== undefined) {
        yield kept
        return
      }
    }
    // The page takes an end before the opening for a failure, so a lost server or a change of side starts over.
    for (let again = true; again && !call.signal.aborted;) again = yield* this.side(id, following, uplink, next)
  }

  /** The opening of the copy kept here, unless it has no work to show. */
  private async kept(call: RemoteRelayCall, next: NextStream): Promise<SessionFollowFrame | undefined> {
    try {
      for await (const item of await next({ payload: passive(call.payload), signal: call.signal })) {
        const opening = item as Extract<SessionFollowFrame, { type: 'snapshot' }>
        // A turn can be longer than the window.
        return opening.hasMore || opening.records.some(({ event }) => event.type === 'turn/start') ? { ...opening, copy: true } : undefined
      }
    } catch (error) {
      // Only the server has a subagent that started there and was not copied yet.
      if (remoteErrorOf(error)?.code !== 'session/not-found') this.warn(error)
    }
    return undefined
  }

  /**
   * Follow the side where a conversation is, until it changes.
   * @returns whether nothing came, and the other side or the same server may still have it.
   */
  private async *side(
    id: SessionId, call: RemoteRelayCall, uplink: AsyncIterable<unknown>, next: NextStream,
  ): AsyncGenerator<unknown, boolean> {
    const root = this.rootOf(id)
    await this.moves.settled(root)
    let shown = this.shown.get(root)
    if (shown === undefined) this.shown.set(root, shown = new AbortController())
    const signal = AbortSignal.any([call.signal, shown.signal])
    const host = this.hostOf(id)
    const payload = this.located(id, host, call)
    const progress = { given: false }
    const giving = async function* (source: AsyncIterable<unknown>) {
      for await (const item of source) {
        progress.given = true
        yield item
      }
    }
    if (host === undefined) {
      yield* giving(until(await next({ payload, signal }), signal))
      return !progress.given && shown.signal.aborted
    }
    const log = call.endpoint === 'session/follow'
    if (log) {
      await host.attempted(signal)
      if (!signal.aborted && host.connected === undefined) {
        // The copy kept here gives way to the server when it answers.
        const back = new AbortController()
        const copy = AbortSignal.any([signal, back.signal])
        void host.ready(copy).then(() => { back.abort() })
        yield* giving(until(await next({ payload: passive(call.payload), signal: copy }), copy))
        return !progress.given && copy.aborted
      }
    }
    await host.ready(signal)
    if (signal.aborted || host.connected === undefined) return true
    try {
      yield* giving(until(host.connected.open(call.endpoint, payload, signal, uplink), signal))
      return !progress.given && shown.signal.aborted
    } catch (error) {
      if (!(error instanceof CloudUnreachable)) throw error
      // The page keeps what it shows, which the copy may not have yet. Ending makes it ask for the rest.
      if (progress.given || !log) await host.ready(signal)
      return !progress.given
    }
  }

  private async *joinEvents(local: AsyncIterable<unknown>): AsyncGenerator {
    const outlet = new Outlet<EventFrame>()
    let joined = false
    void outlet.follow(local, (frame) => {
      outlet.push(frame)
      if (joined) return
      joined = true
      this.events.add(outlet)
      for (const host of this.connections.values()) for (const asked of host.asked.values()) outlet.push(asked)
    })
    try {
      yield* outlet.read()
    } finally {
      joined = true
      this.events.delete(outlet)
    }
  }

  private async *joinControl(local: AsyncIterable<unknown>): AsyncGenerator {
    const outlet = new Outlet<SessionControlFrame>()
    let gone = false
    void outlet.follow(local, (frame) => {
      outlet.push(frame)
      if (frame.type !== 'baseline' || gone) return
      this.controls.add(outlet)
      for (const host of this.connections.values()) {
        for (const [id, held] of host.projections) if (host.follows(id)) outlet.push(changesOf(id, held))
      }
    })
    try {
      yield* outlet.read()
    } finally {
      gone = true
      this.controls.delete(outlet)
    }
  }

  private list(answer: ConnectionRpcHandlerResult): ConnectionRpcHandlerResult {
    if (!answer.ok) return answer
    const items = new Map((answer.value as { items: SessionSummary[] }).items.map(row => [row.sessionId, row]))
    for (const host of this.connections.values()) {
      for (const [id, row] of host.rows) {
        if (host.follows(id)) items.set(id, host.connected === undefined ? { ...row, running: false } : row)
      }
    }
    return { ok: true, value: { items: [...items.values()].sort((left, right) => right.updatedAt - left.updatedAt) } }
  }

  /** A fork starts from the copy kept here, and follows its project like any other conversation. */
  private async fork(call: RemoteRelayCall, next: Next): Promise<ConnectionRpcHandlerResult> {
    const { sessionId } = argsOf(call.payload).request as { sessionId: SessionId }
    const root = this.rootOf(sessionId)
    const place = await this.moves.take(root, async () => {
      const host = this.hostOf(sessionId)
      if (host?.connected !== undefined) await this.copy(host, sessionId, sessionId, root)
      return host?.place
    })
    const answer = await next()
    if (answer.ok && (place !== undefined || this.transfer.returned(sessionId))) {
      const { sessionId: forked } = answer.value as { sessionId: SessionId }
      await this.moves.take(forked, async () => {
        // It may start with what was chosen on a server, which does not count here.
        await this.transfer.limit(forked, sessionId)
        await this.transfer.hold(forked, { place: place ?? HERE, moving: 'out' })
        await this.transfer.release(forked)
      })
    }
    return answer
  }

  private async share(call: RemoteRelayCall, next: Next): Promise<ConnectionRpcHandlerResult> {
    const { sessionId } = argsOf(call.payload).request as { sessionId: SessionId }
    await this.moves.settled(sessionId)
    const place = this.transfer.placeOf(sessionId)?.place
    if (place === undefined) return next()
    const answer = await this.host(place).call(call.endpoint, call.payload, call.signal)
    if (!answer.ok) return answer
    if (call.endpoint === 'workspace/deleteSession') await this.transfer.release(sessionId)
    return next()
  }

  private subject(call: RemoteRelayCall): SessionId | undefined {
    if (!FOLLOWING.has(call.endpoint)) return undefined
    return call.resources.find(resource => resource.kind === 'session')?.id
  }

  // ── Where things run ─────────────────────────────────────────────────────

  /** The page may name a file as the other side does, because a conversation shows what both did. */
  private located(id: SessionId, host: CloudHost | undefined, { endpoint, payload }: RemoteRelayCall): unknown {
    if (!endpoint.startsWith('workspaceFiles/')) return payload
    const project = this.projectOf(id)
    return withFiles(payload, file => this.projects.named(file, host?.place ?? null, project))
  }

  hosts(): readonly CloudHost[] {
    return [...this.connections.values()]
  }

  placeOf(path: string): string | null {
    const project = this.projects.get(path)
    return project?.away === true ? project.server : null
  }

  projectOf(id: SessionId): string | undefined {
    return this.ctx.workspaceRegistry.projectPathOf(this.rootOf(id))
  }

  host(place: string): CloudHost {
    let host = this.connections.get(place)
    if (host === undefined) this.connections.set(place, host = new CloudHost(place, this.options.connect(place), this))
    return host
  }

  /** Everything that this computer lends to a server. */
  private get loans(): readonly CloudLoans[] {
    return [this.accounts, this.mcp, this.skills]
  }

  /** Bring every server to what it needs after something moved. */
  private lend(): void {
    for (const one of this.loans) one.sync()
  }

  needs(place: string): boolean {
    return this.projects.all().some(([, { server, away, going }]) => server === place && (away || going !== undefined))
      || this.transfer.away().some(([, away]) => away.place === place)
  }

  /**
   * Find the server whose browser a conversation uses.
   * @param id - conversation.
   * @returns the way to that server, or undefined while the conversation runs on this computer.
   */
  browserOf(id: SessionId): { readonly link: CloudLink } | undefined {
    return this.hostOf(id)
  }

  private hostOf(id: SessionId): CloudHost | undefined {
    const away = this.transfer.placeOf(id) ?? this.transfer.placeOf(this.rootOf(id))
    return away === undefined ? undefined : this.host(away.place)
  }

  /** The conversation that a person started, whose subagents go where it goes. */
  private rootOf(id: SessionId): SessionId {
    for (let root = id; ;) {
      const leader = this.transfer.leaderOf(root)
      if (leader !== undefined) return leader
      if (this.transfer.placeOf(root) !== undefined || this.ctx.workspaceRegistry.projectPathOf(root) !== undefined) return root
      const parent = this.ctx.sessions.get(root)?.header.parentSession
        ?? [...this.connections.values()].map(host => host.rows.get(root)?.parentSessionId).find(Boolean)
      if (parent === undefined) return root
      root = parent
    }
  }

  private listed(path: string): boolean {
    return this.ctx.workspaceRegistry.list().some(workspace => workspace.path === path)
  }

  /** The conversation that moves with a project: the one that is open, or the one that was when the change began. */
  private companion(path: string, id: SessionId | null): SessionId | undefined {
    const going = this.projects.get(path)?.going
    const root = id !== null ? this.rootOf(id) : going === true ? undefined : going
    // It may have been deleted or moved to another project meanwhile.
    return root !== undefined && this.ctx.workspaceRegistry.projectPathOf(root) === path ? root : undefined
  }

  private membersOf(path: string): readonly SessionId[] {
    const listed = this.ctx.workspaceRegistry.list().filter(workspace => workspace.path === path).flatMap(workspace => workspace.sessionIds)
    // Only its folder ties a conversation to the project when it was created without one. It went there all the same.
    const tied = this.transfer.away().map(([id]) => id).filter(id => this.ctx.workspaceRegistry.projectPathOf(id) === path)
    return [...new Set([...listed, ...tied])]
  }

  private async turn(root: SessionId | undefined, path: string, server: string | null, how: CloudSwitchOptions): Promise<CloudSwitch> {
    const from = this.placeOf(path)
    const project = this.projects.get(path)
    if (from !== server) {
      const working = await this.working(path)
      if (working.length > 0 && how.take !== true) return { outcome: 'working' }
      await Promise.all(working.map(([member, host]) => host === undefined
        ? this.transfer.interrupt(member) : host.ask('sessionTransfer/interrupt', { sessionId: member })))
      try {
        await this.level(path, from === null ? 'computer' : 'server')
      } catch (error) {
        if (server !== null || how.copied !== true || !(error instanceof CloudFilesError && error.reason === 'unreachable')) throw error
      }
    }
    if (server !== null) await Promise.all(this.loans.map(one => one.arrived(server)))
    if (root !== undefined) {
      this.reread(await this.align(root, server, server === null ? undefined : project?.directory, how.copied === true))
    }
    if (project !== undefined) await this.projects.update(path, { away: server !== null, going: undefined })
    this.changed()
    this.schedules.sync()
    this.lend()
    return { outcome: 'done' }
  }

  /**
   * Bring back every conversation that is still at a server its project left. They would come when they are used, but by then
   * that server may be off or gone. They come one at a time, so that one the user needs now does not wait for the others.
   */
  private async gatherAll(path: string, copied: boolean): Promise<void> {
    for (const id of this.membersOf(path)) {
      if (!this.strays(id, path)) continue
      await this.moves.take(id, async () => {
        // It may have followed its project meanwhile, or the project may be on its way back there.
        const away = this.transfer.placeOf(id)
        if (away === undefined || this.switches.busy(path) || !this.strays(id, path)) return
        await this.back(id, away, copied)
        this.showAgain(id)
      }).catch((error: unknown) => { this.excuse(error) })
    }
    this.lend()
  }

  /** Whether a conversation is at a server where its project does not work. */
  private strays(id: SessionId, path: string): boolean {
    const away = this.transfer.placeOf(id)
    // Without a directory it is a subagent, which comes with the conversation that started it.
    return away?.directory !== undefined && away.place !== this.placeOf(path)
  }

  /** Copy the files of a project to a server that it is about to use. */
  private async prepare(
    root: SessionId | undefined, path: string, server: string, secrets: boolean | undefined, signal: AbortSignal,
  ): Promise<CloudSwitch | undefined> {
    const last = this.projects.get(path)?.server
    const { identity, secrets: decided } = await this.projects.claim(path, server)
    // A copy that waits for the last server would hold this one.
    if (last !== undefined && last !== server) await this.files.pause(identity)
    this.host(server)
    if (secrets === undefined && decided === undefined) {
      const files = await this.files.secrets(identity, path)
      if (files.length > 0) return { outcome: 'secrets', files }
    }
    // The next request may already prepare another server.
    if (signal.aborted) return { outcome: 'failed' }
    await this.projects.update(path, { stopped: undefined, secrets: secrets ?? decided })
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- aborted while the choices were stored.
    if (signal.aborted) return { outcome: 'failed' }
    const given = this.given.get(path)
    await this.keep(path)
    if (this.given.get(path) !== given || this.projects.get(path)?.server !== server) return { outcome: 'failed' }
    // The server answered, so from here on only the user ends this, whatever happens to the page, the connection or this Host.
    await this.projects.update(path, { going: root ?? true })
    this.changed()
    this.lend()
    await this.level(path, 'computer', signal)
    return undefined
  }

  /** Keep the files of a project the same from now on. */
  private async keep(path: string): Promise<void> {
    const { identity, server, secrets = false } = this.projects.get(path) as CloudProject
    const name = basename(path).replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[.-]+/, '') || 'project'
    const directory = await this.files.keep({ identity, root: path, server, name, secrets })
    // Meanwhile, the project may have chosen another server, where this directory means nothing.
    if (this.projects.get(path)?.server === server) await this.projects.update(path, { directory })
  }

  /** Make both sides equal now, or tell why they are not. */
  private async level(path: string, from: 'computer' | 'server', signal?: AbortSignal): Promise<void> {
    const { identity } = this.projects.get(path) as CloudProject
    // A change of side holds new messages, so only what comes before it waits for the server.
    await this.files.flush(identity, signal !== undefined)
    // By now the project may already work on the server, whose commits must stay.
    if (signal?.aborted === true) return
    await this.projects.update(path, { whole: true })
    try {
      await this.files.commits(identity, from)
    } catch (error) {
      if (!(error instanceof CloudFilesError) || error.reason === 'unreachable') throw error
      // The files are there. The commits stay where they were made and go with the next change of side.
      this.warn(error)
    }
  }

  private async onFiles<Value>(path: string, task: (project: CloudProject) => Promise<Value>): Promise<Value | null> {
    const project = this.projects.get(path)
    if (project === undefined) return null
    try {
      return await task(project)
    } catch (error) {
      if (!(error instanceof CloudFilesError)) this.warn(error)
      return null
    }
  }

  private places(): CloudPlaces {
    return {
      available: true,
      projects: this.projects.all().map(([path, { identity, server, directory = null, away, secrets = false, going }]) => ({
        path, server: server as CloudServerId, directory, away, secrets, files: this.files.stateOf(identity) ?? null,
        going: going !== undefined && this.listed(path),
      })),
      servers: [...this.connections.values()].map(({ place, state }) => ({ id: place as CloudServerId, state })),
      absence: this.away.absence(),
    }
  }

  /** Conversations of a project that are working now, with the server where they do. */
  private async working(path: string): Promise<(readonly [SessionId, CloudHost | undefined])[]> {
    const members = new Map<CloudHost | undefined, SessionId[]>()
    for (const id of this.membersOf(path)) {
      const place = this.transfer.placeOf(id)?.place
      const host = place === undefined ? undefined : this.host(place)
      members.set(host, [...members.get(host) ?? [], id])
    }
    const busy = await Promise.all([...members].map(async ([host, sessionIds]) => {
      if (host === undefined) return (await this.transfer.working(sessionIds)).map(id => [id, undefined] as const)
      if (host.connected === undefined) return []
      return (await host.ask<SessionId[]>('sessionTransfer/working', { sessionIds })).map(id => [id, host] as const)
    }))
    return busy.flat()
  }

  /** Bring a conversation to the side of its project before it works. */
  async admit(id: SessionId): Promise<void> {
    this.reread(await this.bring(id))
  }

  /**
   * Do what {@link admit} does for a caller that has yet to send what the user waits for.
   * @returns the server that just received the conversation, whose list is read again once that was sent.
   */
  private async bring(id: SessionId): Promise<CloudHost | undefined> {
    const root = this.rootOf(id)
    const path = this.ctx.workspaceRegistry.projectPathOf(root)
    if (path === undefined) return undefined
    await this.projectTurns.settled(path)
    const away = this.transfer.placeOf(root)
    if ((away?.place ?? null) === this.placeOf(path) && away?.moving === undefined
      && (away === undefined || away.directory === this.projects.get(path)?.directory)) return undefined
    // A subagent that is not running looks like any other conversation, and must not move alone.
    const starter = await this.transfer.starterOf(root)
    if (starter !== root) return this.bring(starter)
    // Another change of side may come first, so the side is read in this turn.
    return this.projectTurns.take(path, () => {
      // A server that the project left is not waited for. What it still has comes when it answers again.
      return this.align(root, this.placeOf(path), this.projects.get(path)?.directory, this.strays(root, path))
    })
  }

  private align(id: SessionId, to: string | null, directory: string | undefined, copied: boolean): Promise<CloudHost | undefined> {
    return this.moves.take(id, async () => {
      const away = this.transfer.placeOf(id)
      if (to !== null && away?.place === to && away.moving === undefined) {
        // It is there already, in the directory of another project when it was dragged to this one.
        if (away.directory !== directory) await this.settleIn(this.host(to), id, { ...away, directory })
        return undefined
      }
      if (away !== undefined) await this.back(id, away, copied)
      const host = to === null ? undefined : await this.out(id, to, directory as string)
      this.showAgain(id)
      return host
    })
  }

  /** Show a conversation that started on a server, for a schedule, like one that started here and went there. */
  async welcome(host: CloudHost, id: SessionId): Promise<void> {
    const cwd = host.rows.get(id)?.cwd
    const path = cwd === undefined ? undefined : this.projects.across(host.place, cwd)
    if (path === undefined) return
    await this.moves.take(id, async () => {
      // One that is not here any more was deleted here, or waits for what the server did without this computer.
      if (this.transfer.placeOf(id) !== undefined || this.projects.welcomed(id) || this.projects.left().some(left => left.id === id)
        || await this.transfer.count(id) !== undefined || !await this.stored(host, id)) return
      // From here on, what an interruption leaves is finished as for any conversation that is there.
      await this.transfer.mark(id, { place: host.place, directory: cwd })
      await this.recover(host, id)
    })
    // Its project may be back already.
    if (this.placeOf(path) !== host.place) await this.gatherAll(path, false)
  }

  /** Put in its project a conversation that started on a server. */
  private async place(host: CloudHost, id: SessionId, directory: string): Promise<void> {
    const path = this.projects.across(host.place, directory)
    const workspace = this.ctx.workspaceRegistry.list().find(one => one.path === path)
    if (workspace === undefined) return
    await this.projects.welcome(id, host.place)
    await this.ctx.workspaceRegistry.moveSession(id, workspace.id)
    const [row, held] = [host.rows.get(id), host.projections.get(id)]
    if (row !== undefined) this.announce({ type: 'emit', event: 'api-session/added', args: [row] })
    if (held !== undefined) this.control(changesOf(id, held))
    host.askEarly()
  }

  /** Read again the list of a server that received a conversation. One that fails is read with the next connection. */
  private reread(host: CloudHost | undefined): void {
    if (host !== undefined) this.attempt(host.refresh())
  }

  /** End what the page follows of a conversation that moved, so that it asks the new side. */
  private showAgain(id: SessionId): void {
    this.shown.get(id)?.abort()
    this.shown.delete(id)
  }

  private async out(id: SessionId, place: string, directory: string): Promise<CloudHost> {
    const host = this.host(place)
    const away: SessionAway = { place, directory }
    await this.transfer.hold(id, { ...away, moving: 'out' })
    try {
      if (!await this.introduce(host, id)) {
        await this.preserve(host, id)
        for (const member of [id, ...await this.transfer.children(id)]) await this.send(host, member)
      }
      await this.transfer.mark(id, { ...away, moving: 'opening' })
    } catch (error) {
      await this.transfer.release(id)
      throw error
    }
    await this.settleIn(host, id, away)
    return host
  }

  /**
   * Give a server a conversation that never left this computer, without asking first what the server has of it.
   * @returns false when that has to be asked, which includes a server that refused it because it has part of it.
   */
  private async introduce(host: CloudHost, id: SessionId): Promise<boolean> {
    if (this.transfer.returned(id) || this.projects.left().some(left => left.id === id)
      || (await this.transfer.children(id)).length > 0) return false
    try {
      await this.send(host, id, true)
      return true
    } catch (error) {
      if (error instanceof RemoteError) return false
      throw error
    }
  }

  /** Let the server run a conversation whose log it has. Repeating this changes nothing. */
  private async settleIn(host: CloudHost, id: SessionId, away: SessionAway): Promise<void> {
    await host.ask('sessionTransfer/open', { sessionId: id, directory: away.directory })
    await this.transfer.mark(id, { place: away.place, directory: away.directory })
  }

  private async back(id: SessionId, away: SessionAway, copied: boolean): Promise<void> {
    const host = this.host(away.place)
    let taken = false
    try {
      await this.transfer.mark(id, { ...away, moving: 'back' })
      const family = await host.ask<SessionId[]>('sessionTransfer/take', { sessionId: id, place: HERE })
      taken = true
      for (const member of family) await this.copy(host, member, member, id)
    } catch (error) {
      if (!(error instanceof CloudUnreachable && copied)) {
        await this.transfer.mark(id, { ...away, moving: away.moving })
        if (taken) this.attempt(host.ask('sessionTransfer/open', { sessionId: id, directory: away.directory }))
        throw error
      }
      await this.projects.leave({ id, server: host.place })
    }
    // The conversation goes last, because its subagents follow it until then.
    for (const member of [id, ...await this.transfer.children(id)].reverse()) await this.transfer.release(member)
  }

  /** Finish what a lost connection interrupted, and copy what was missed. */
  private async recover(host: CloudHost, id: SessionId): Promise<void> {
    const away = this.transfer.placeOf(id)
    if (away?.place !== host.place) return
    if (away.moving !== undefined) {
      await this.back(id, away, false)
      this.showAgain(id)
      return
    }
    // Without a directory it never ran there: it is a subagent, or a copy that is still being written.
    if (away.directory === undefined) return
    // It started there, and was deleted there before any of it arrived.
    if (await this.transfer.count(id) === undefined && !await this.stored(host, id)) return this.transfer.release(id)
    // The server may still hold a conversation whose return was given up.
    await this.settleIn(host, id, away)
    // What it did meanwhile can be long, and a new message does not wait for it. Any later copy does.
    if (this.projectOf(id) !== undefined) {
      this.keepCopying(host, id, null)
      return
    }
    await this.copy(host, id, id, null)
    await this.place(host, id, away.directory)
  }

  /** Ask a server for what it did with a conversation that continued here without it. */
  private reclaim(host: CloudHost, id: SessionId): void {
    this.attempt(this.moves.take(id, async () => {
      // It may have gone back there, or to another server, which knows nothing about this one.
      if (this.transfer.placeOf(id)?.place !== host.place) await this.preserve(host, id)
    }))
  }

  /**
   * Keep what a server wrote after both sides continued from the same point, as a conversation of its own.
   * Nothing is kept when this computer has it all.
   */
  private async preserve(host: CloudHost, id: SessionId): Promise<void> {
    const asked = this.projects.left().find(left => left.id === id && left.server === host.place)
    const family = [id, ...await this.transfer.children(id)]
    // Without a record, everything came back with the conversation, except what someone did there since.
    const missed = asked !== undefined || (await Promise.all(family.map(member => this.has(host, member)))).includes(false)
    if (missed && await this.stored(host, id)) {
      const known = await this.known(host, id)
      const [, ...subagents] = await host.ask<SessionId[]>('sessionTransfer/take', { sessionId: id, place: HERE })
      let kept: SessionId | undefined
      // Nothing is kept of a conversation that was deleted here meanwhile.
      const wanted = await this.transfer.count(id) !== undefined
      if (wanted && !await this.has(host, id) && !(known !== undefined && await this.idleSince(host, id, known))) {
        if (asked?.kept !== undefined && asked.partial) await this.resume(id, host.place, asked.kept)
        kept = this.projects.keptOf(id, host.place)
        // A kept conversation that is gone was deleted on purpose.
        if (kept === undefined || await this.transfer.count(kept) !== undefined && !await this.has(host, id, kept)) {
          kept = await this.duplicate(host, id)
        }
      }
      if (wanted) for (const member of subagents) await this.gather(host, id, member)
      await host.ask('sessionTransfer/release', { sessionId: id })
      // The conversation goes last, because it is what leads the next attempt to its subagents.
      for (const sessionId of [id, ...subagents].reverse()) {
        await host.ask('workspace/deleteSession', { request: { sessionId, stopActivity: true } })
      }
      const { items } = await this.ctx.sessionController.list({}, AbortSignal.timeout(10_000))
      const row = items.find(({ sessionId }) => sessionId === kept)
      if (row !== undefined) this.announce({ type: 'emit', event: 'api-session/added', args: [row] })
    }
    await this.projects.settle(id, host.place)
  }

  /** Bring what a subagent did on a server, next to what it did here when both sides continued. */
  private async gather(host: CloudHost, id: SessionId, member: SessionId): Promise<void> {
    const own = await this.transfer.count(member)
    const there = await host.ask<SessionTransferLog>('sessionTransfer/describe', { sessionId: member, count: own ?? 0 })
    const same = own === undefined || (await this.transfer.describe(member, there.count))?.digest === there.digest
    if (same && there.count <= (own ?? 0)) return
    // While another server runs the conversation, what is here follows that one.
    const follows = (this.transfer.placeOf(id)?.place ?? host.place) === host.place
    const as = own === undefined || same && follows ? member : brandString<SessionId>(`session-${randomUUID()}`)
    try {
      await this.copy(host, member, as, own === undefined ? id : member)
    } finally {
      await this.transfer.release(as)
    }
  }

  /** Copy a conversation of a server into a new one. The server keeps its own until this is done. */
  private async duplicate(host: CloudHost, id: SessionId): Promise<SessionId> {
    const kept = brandString<SessionId>(`session-${randomUUID()}`)
    // Only a copy recorded here before it began may ever be discarded.
    await this.projects.leave({ id, server: host.place, kept, partial: true })
    try {
      await this.copy(host, id, kept, id)
    } catch (error) {
      await this.discard(id, host.place, kept)
      throw error
    }
    await this.transfer.release(kept)
    await this.adopt(id, host.place, kept)
    const name = this.options.nameOf(host.place)
    const title: unknown = Reflect.get(host.rows.get(id)?.projections?.values ?? {}, 'title')
    if (typeof title === 'string' && name !== undefined) {
      await this.ctx.sessionController.rename({ sessionId: kept, title: `${title} · ${name}` }).catch((error: unknown) => { this.warn(error) })
    }
    return kept
  }

  /** Put a complete copy in its project. From here on it is a conversation like any other. */
  private async adopt(id: SessionId, server: string, kept: SessionId): Promise<void> {
    const workspace = this.ctx.workspaceRegistry.list().find(one => one.sessionIds.includes(id))
    if (workspace !== undefined) await this.ctx.workspaceRegistry.moveSession(kept, workspace.id, { stopActivity: true })
    // The server may be lost before it forgets its own, and the next attempt only does that.
    await this.projects.leave({ id, server, kept })
  }

  /** Decide about a copy that was being kept when an attempt or the application ended. */
  private async resume(id: SessionId, server: string, kept: SessionId): Promise<void> {
    // Only a finished copy was released. The server still compares it with its own before it forgets anything.
    const released = this.transfer.placeOf(kept) === undefined && await this.transfer.count(kept) !== undefined
    await (released ? this.adopt(id, server, kept) : this.discard(id, server, kept))
  }

  /** Remove a copy that did not finish. The server still has all of it, so the next attempt starts over. */
  private async discard(id: SessionId, server: string, kept: SessionId): Promise<void> {
    await this.transfer.release(kept)
    await this.ctx.workspaceRegistry.deleteSession(kept, { stopActivity: true })
    await this.projects.leave({ id, server })
  }

  private async stored(host: CloudHost, id: SessionId): Promise<boolean> {
    return await host.ask<SessionTransferLog | null>('sessionTransfer/describe', { sessionId: id, count: 0 }) !== null
  }

  /** How much a server wrote in a conversation, when this computer has all of it. */
  private async known(host: CloudHost, id: SessionId): Promise<number | undefined> {
    const own = await this.transfer.count(id)
    const there = await host.ask<SessionTransferLog>('sessionTransfer/describe', { sessionId: id, count: own ?? 0 })
    return own === undefined || await this.differs(id, own, there) ? undefined : there.count
  }

  /** Whether a server wrote nothing to keep since then: letting go of a conversation makes it drop what waited for a turn. */
  private async idleSince(host: CloudHost, id: SessionId, offset: number): Promise<boolean> {
    const { events, more } = await host.ask<SessionTransferPage>('sessionTransfer/read', { sessionId: id, offset })
    return !more && events.every(({ type, data }) => type === 'agent/inbox/spliced' && (data as { inserted: unknown[] }).inserted.length === 0)
  }

  /** Whether a conversation of this computer has all that a server wrote in one. */
  private async has(host: CloudHost, id: SessionId, as: SessionId = id): Promise<boolean> {
    const own = await this.transfer.count(as)
    const there = await host.ask<SessionTransferLog | null>('sessionTransfer/describe', { sessionId: id, count: own ?? 0 })
    return there === null || own !== undefined && !await this.differs(as, own, there)
  }

  /** Whether a log of the other side holds anything that the one of this computer does not. */
  private async differs(id: SessionId, own: number, there: SessionTransferLog): Promise<boolean> {
    return there.count > own || (await this.transfer.describe(id, there.count))?.digest !== there.digest
  }

  private async send(host: CloudHost, id: SessionId, unknown = false): Promise<void> {
    const own = await this.transfer.count(id)
    if (own === undefined) throw new Error(`conversation "${id}" is no longer stored here`)
    const there = unknown ? null : await host.ask<SessionTransferLog | null>('sessionTransfer/describe', { sessionId: id, count: own })
    if (there !== null && await this.differs(id, own, there)) {
      throw new Error(`conversation "${id}" continued on both sides`)
    }
    for (let offset = there?.count ?? 0, more = there === null || offset < own; more;) {
      const page = await this.transfer.read(id, offset)
      const refs = attachmentsIn(page.events)
      const missing = refs.length === 0 ? [] : await host.ask<SessionTransferAttachment[]>('sessionTransfer/missing', { refs })
      for (const ref of missing) {
        await carry(from => this.transfer.bytes(ref, from), part => host.ask('sessionTransfer/store', { ref, part }))
      }
      await host.ask('sessionTransfer/write', {
        sessionId: id,
        batch: { header: page.header, inheritedEventCount: page.inheritedEventCount, offset, events: page.events, place: HERE },
      })
      offset += page.events.length
      more = page.more
    }
  }

  /** Copy what a conversation gained on its server while nothing waits for it, and nothing once it left that server. */
  private keepCopying(host: CloudHost, id: SessionId, like: SessionId | null): void {
    const there = () => this.gave(id, host.place)
    if (there()) this.attempt(this.copy(host, id, id, like, there))
  }

  /**
   * Copy what a conversation gained on its server. One that is new here may do what `like` may, or without it, what any
   * new conversation may. What was read is stored only while `wanted`.
   */
  private copy(
    host: CloudHost, id: SessionId, as: SessionId = id, like: SessionId | null = as, wanted: () => boolean = () => true,
  ): Promise<void> {
    return this.copies.take(as, async () => {
      const own = await this.transfer.count(as)
      for (let offset = own ?? 0, more = true; more;) {
        const page = await host.ask<SessionTransferPage>('sessionTransfer/read', { sessionId: id, offset })
        if (page.events.length === 0 && own !== undefined) return
        for (const ref of await this.transfer.missing(attachmentsIn(page.events))) {
          await carry(
            from => host.ask<SessionTransferBytes>('sessionTransfer/bytes', { ref, offset: from }),
            part => this.transfer.store(ref, part),
          )
        }
        if (!wanted()) return
        await this.transfer.limit(as, own === undefined ? like : as)
        await this.transfer.write(as, {
          header: { ...page.header, id: as }, inheritedEventCount: page.inheritedEventCount, offset, events: page.events, place: host.place,
        })
        offset += page.events.length
        more = page.more
      }
    })
  }

  private attempt(task: Promise<unknown>): void {
    task.catch((error: unknown) => { this.excuse(error) })
  }

  /** What a server that does not answer leaves undone is done when it answers again. */
  excuse(error: unknown): void {
    if (!(error instanceof CloudUnreachable || error instanceof CloudFilesError)) this.warn(error)
  }
}

async function carry(
  read: (from: number) => Promise<SessionTransferBytes>, write: (part: SessionTransferBytes) => Promise<unknown>,
): Promise<void> {
  for (let from = 0, more = true; more;) {
    const part = await read(from)
    await write(part)
    from += Buffer.byteLength(part.data, 'base64')
    more = part.more
  }
}
