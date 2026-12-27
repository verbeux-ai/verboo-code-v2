/**
 * Moves a stored Session between two Hosts without ever letting both write it.
 *
 * A Host that gives a Session away keeps its write ownership, so nothing here
 * can resume it, and appends what the other Host commits. Taking it back only
 * releases that ownership.
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access, mkdir, mkdtemp, open, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type { FileAttachmentRef, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SESSION_FORMAT_VERSION, SessionLogOffset, SessionSeq, type Session, type SessionEvent, type SessionHeader, type SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-api-terminal-controller'
import type { SessionHandle } from '@deepseek-ai/dsh-session-persistence'
import type { SessionProjectionCache } from '@deepseek-ai/dsh-session-projection-cache'
import type {} from '@deepseek-ai/dsh-session-query'
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-workspace'
import { z } from 'zod'
import { entryFor } from './history.ts'
import type {
  SessionTransferAttachment, SessionTransferBatch, SessionTransferBytes, SessionTransferChanges, SessionTransferLog, SessionTransferPage,
  SessionWireEvent,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Sessions of this Host that another Host runs. */
    sessionTransfer: SessionTransfer
  }
}

const awayRecord = z.object({
  /** Host that runs the Session, named by whoever gave it away. */
  place: z.string(),
  /** Project directory the Session works in there, when this Host chose it. */
  directory: z.string().optional(),
  /**
   * Unfinished move: `out` while the log is being sent, `opening` once the
   * other Host may run it, and `back` while it returns.
   */
  moving: z.enum(['out', 'opening', 'back']).optional(),
})
/** One Session that another Host runs. */
export type SessionAway = z.infer<typeof awayRecord>

/** Events that decide what a Session may do on the Host that runs it. */
const ACCESS: readonly string[] = ['permission/preset', 'sandbox/mode', 'approval/policy']
const limitsRecord = z.array(z.object({ type: z.string(), data: z.json() }))

const awaySpec = defineDomain({
  name: 'session_transfer',
  version: 1,
  tables: {
    away: domainTable<SessionId, SessionAway>(awayRecord),
    /** What a Session may do here, kept from before another Host wrote its log. */
    limits: domainTable<SessionId, z.infer<typeof limitsRecord>>(limitsRecord),
    /** Sessions with events of another Host, which may name what was only allowed there. */
    returned: domainTable<SessionId, true>(z.literal(true)),
  },
})

/** Serialized size after which a page of events ends. */
const PAGE_BYTES = 4 * 1024 * 1024
/** Changes of a running Session are announced together. */
const CHANGES_MS = 500
/** A schedule only waits for its time, so it is not work in progress. */
const WAITING: string = 'schedule'
/** Longest wait for cancelled work to end. */
const INTERRUPT_MS = 15_000

/** Property order may differ after a round trip, and means nothing. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => typeof inner === 'object' && inner !== null && !Array.isArray(inner)
    ? Object.fromEntries(Object.entries(inner).sort(([left], [right]) => left < right ? -1 : 1))
    : inner)
}

function digestOf(events: readonly SessionEvent[]): string {
  const hash = createHash('sha256')
  for (const event of events) hash.update(canonical(event)).update('\n')
  return hash.digest('hex')
}

/**
 * Find every attachment that events name, wherever they carry it.
 * @param events - events of one Session.
 * @returns distinct references.
 */
export function attachmentsIn(events: readonly unknown[]): SessionTransferAttachment[] {
  const found = new Map<string, SessionTransferAttachment>()
  const visit = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return
    const ref = value as Partial<ImageAttachmentRef & FileAttachmentRef>
    if (typeof ref.attachmentId === 'string' && typeof ref.bytes === 'number') {
      found.set(`${ref.attachmentId} ${ref.mediaType ?? ref.name ?? ''}`, value as SessionTransferAttachment)
      return
    }
    for (const inner of Object.values(value)) visit(inner)
  }
  visit(events)
  return [...found.values()]
}

type Stored = readonly { readonly header: Pick<Session['header'], 'id' | 'origin' | 'parentSession'> }[]

function descendants(id: SessionId, stored: Stored): SessionId[] {
  const found = new Set([id])
  for (const parent of found) {
    for (const { header } of stored) {
      if (header.origin === 'subagent' && header.parentSession === parent) found.add(header.id)
    }
  }
  return [...found].slice(1)
}

interface Held {
  readonly handle: SessionHandle
  count: number
}

/** Host owner of Sessions that run elsewhere, and of the `sessionTransfer` Remote namespace. */
export class SessionTransfer extends TypertRemoteService {
  static inject = [
    'agents', 'attachments', 'sessionController', 'sessionPersistence', 'sessionQuery', 'sessions', 'storageDomain', 'typert', 'workspaceRegistry',
  ]

  private domain!: Domain<typeof awaySpec>
  /** Write ownership of every Session in the `away` table. */
  private readonly held = new Map<SessionId, Held>()
  /** The Session given away that started each stored subagent Session. */
  private readonly leaders = new Map<SessionId, SessionId>()
  /** Returned Sessions whose listed values were compared with their logs since this Host started. */
  private readonly compared = new Set<SessionId>()
  /** Where attachments wait for their last bytes. */
  private staging: Promise<string> | undefined

  /** @param ctx - Host context carrying Session storage and Workspaces. */
  constructor(ctx: Context) {
    super(ctx, 'sessionTransfer')
  }

  protected async [Service.init](): Promise<void> {
    this.domain = await this.ctx.storageDomain.open(awaySpec)
    this.ctx.effect(() => async () => {
      await Promise.allSettled([...this.held.values()].map(({ handle }) => handle.close()))
      await this.domain.close()
      if (this.staging !== undefined) await rm(await this.staging, { recursive: true, force: true })
    }, 'session-transfer: held Sessions')
    this.ctx.effect(() => this.ctx.sessionQuery.registerRunningElsewhere(id => this.elsewhere(id)), 'session-transfer: open turns')
    const away = this.away()
    const stored = away.length === 0 ? [] : await this.ctx.sessionPersistence.list()
    for (const [id] of away) {
      this.lead(id, stored)
      await this.own(id).catch((error: unknown) => {
        this.ctx.logger.warn(`session-transfer: cannot hold "${id}": ${String(error)}`)
      })
    }
  }

  /**
   * Read every Session that runs elsewhere.
   * @returns the Session identities with where they run.
   */
  away(): readonly (readonly [SessionId, SessionAway])[] {
    return [...this.domain.table('away').entries()]
  }

  /**
   * Read where one Session runs.
   * @param id - Session identity.
   * @returns its record, or undefined while it belongs to this Host.
   */
  placeOf(id: SessionId): SessionAway | undefined {
    return this.domain.table('away').get(id)
  }

  /**
   * Find the Session given away that started a subagent Session, which goes where that one goes.
   * @param id - Session identity.
   * @returns the Session with a record of its own, or undefined for any other Session.
   */
  leaderOf(id: SessionId): SessionId | undefined {
    return this.leaders.get(id)
  }

  /**
   * Tell whether lists may show less of a Session than its log has, because the log grew without running here.
   * @param header - stored header.
   * @returns true until `refresh()` brings what lists show up to date.
   */
  outdated(header: SessionHeader): boolean {
    const { id } = header
    const elsewhere = this.elsewhere(id)
    if (!elsewhere && (this.compared.has(id) || !this.returned(id))) return false
    const shown = this.ctx.get('sessionProjectionCache')?.cachedSnapshot(header)
    // Without stored values nothing hides the Session.
    if (shown === undefined) return false
    if (!elsewhere) return shown.values.sessionListMetadata?.blank === true
    const count = this.held.get(id)?.count
    return count === undefined || shown.asOfSeq < count - 1
  }

  /**
   * Bring what lists show of a Session up to its log.
   * @param id - Session that `outdated()` named, which only happens where values for lists are stored.
   * @returns whether it is up to date.
   */
  async refresh(id: SessionId): Promise<boolean> {
    const cache = this.ctx.get('sessionProjectionCache') as SessionProjectionCache
    try {
      await this.reading(id, async (handle) => {
        await cache.refresh(handle.header, handle.inheritedEventCount, (await handle.read()).events)
      })
      this.compared.add(id)
      return true
    } catch (error) {
      this.ctx.logger.warn(`session-transfer: what lists show of "${id}" is out of date: ${String(error)}`)
      return false
    }
  }

  /**
   * Find the Session that a person started, from which a stored subagent Session descends.
   * @param id - Session identity.
   * @returns that Session, which is the given one unless a subagent works in it.
   */
  async starterOf(id: SessionId): Promise<SessionId> {
    const stored = new Map((await this.ctx.sessionPersistence.list()).map(({ header }) => [header.id, header]))
    const seen = new Set<SessionId>()
    for (let one = id; ;) {
      const header = stored.get(one)
      if (header?.origin !== 'subagent' || header.parentSession === undefined || seen.has(one)) return one
      seen.add(one)
      one = header.parentSession
    }
  }

  /**
   * Record progress of a move.
   * @param id - Session held here.
   * @param away - replacement record.
   */
  async mark(id: SessionId, away: SessionAway): Promise<void> {
    await this.domain.table('away').put(id, away)
  }

  /**
   * Stop running an idle Session here and keep everything else from resuming it.
   * @param id - Session identity.
   * @param away - where it goes.
   */
  async hold(id: SessionId, away: SessionAway): Promise<void> {
    if (!this.held.has(id)) {
      if ((await this.turning([id])).length > 0) {
        throw new RemoteError('session/agent-busy', `session "${id}" is still working`, { reason: 'running' })
      }
      await this.settle(id)
      if (await this.ctx.sessionPersistence.stat(id) === undefined) {
        throw new RemoteError('gateway/bad-request', `session "${id}" is not stored`, {})
      }
      await this.ctx.sessionController.releaseAgent(id)
      await this.own(id)
      this.lead(id, await this.ctx.sessionPersistence.list())
    }
    await this.mark(id, away)
  }

  /**
   * Count the events stored here.
   * @param id - Session identity.
   * @returns the count, or undefined for a Session that is not stored.
   */
  async count(id: SessionId): Promise<number | undefined> {
    const held = this.held.get(id)
    if (held !== undefined) return held.count
    if (await this.ctx.sessionPersistence.stat(id) === undefined) return undefined
    return this.reading(id, async handle => (await handle.read()).events.length)
  }

  /**
   * Keep what a Session may do here, before another Host writes its log. Releasing it restores that.
   * @param id - Session identity. What was kept for it before stays.
   * @param from - Session that decides: itself, or the one it is copied from. Null gives it what a new Session gets here.
   */
  async limit(id: SessionId, from: SessionId | null): Promise<void> {
    const limits = this.domain.table('limits')
    if (limits.get(id) !== undefined) return
    if (from === null) return limits.put(id, this.initialAccess())
    if (await this.count(from) === undefined) throw new Error(`session "${from}" is not stored`)
    await limits.put(id, limits.get(from) ?? await this.accessOf(from))
  }

  /**
   * Tell whether part of the log was written by another Host. A copy of that part would do what was allowed there.
   * @param id - Session identity.
   * @returns true once such a Session was released.
   */
  returned(id: SessionId): boolean {
    return this.domain.table('returned').get(id) === true
  }

  /**
   * Let this Host run a Session again, with what `limit()` kept for it and nothing that was chosen elsewhere.
   * @param sessionId - Session held here.
   */
  @Remote
  async release(sessionId: SessionId): Promise<void> {
    const away = this.placeOf(sessionId)
    if (away !== undefined) await this.restrict(sessionId, away)
    const last = this.held.get(sessionId)
    if (last !== undefined && this.outdated(last.handle.header)) await this.refresh(sessionId)
    await this.domain.table('limits').delete(sessionId)
    await this.domain.table('away').delete(sessionId)
    const held = this.held.get(sessionId)
    this.held.delete(sessionId)
    for (const [id, leader] of this.leaders) if (leader === sessionId) this.leaders.delete(id)
    await held?.handle.close()
  }

  /**
   * Find the Sessions that a Session created for its subagents, at any depth.
   * @param id - Session identity.
   * @returns their identities, parents first.
   */
  async children(id: SessionId): Promise<SessionId[]> {
    return descendants(id, await this.ctx.sessionPersistence.list())
  }

  /**
   * Find the Sessions that work here now, themselves or through their subagents.
   * @param sessionIds - Session identities to ask about.
   * @returns those with a running turn, background job or terminal command.
   */
  @Remote
  async working(sessionIds: readonly SessionId[]): Promise<SessionId[]> {
    const busy = await this.turning(sessionIds)
    const terminals = this.ctx.get('terminalController')
    for (const id of sessionIds) {
      if (!busy.includes(id) && await terminals?.busy(id) === true) busy.push(id)
    }
    return busy
  }

  /** Sessions whose log can still grow here, which a command typed in a terminal does not do. */
  private async turning(sessionIds: readonly SessionId[]): Promise<SessionId[]> {
    const busy = new Set<SessionId>()
    for (const { session } of this.ctx.agents.list()) {
      const ids = sessionIds.filter(one => !busy.has(one) && this.startedBy(session, one))
      if (ids.length === 0) continue
      const activity = await this.ctx.waterfall('workspace/session-activity', { sessionId: session.id }, () => Promise.resolve([]))
      if (activity.some(({ kind }) => kind !== WAITING)) for (const id of ids) busy.add(id)
    }
    return [...busy]
  }

  /**
   * Stop what a Session and its subagents are doing here.
   * @param sessionId - Session identity.
   */
  @Remote
  async interrupt(sessionId: SessionId): Promise<void> {
    const deadline = Date.now() + INTERRUPT_MS
    while ((await this.turning([sessionId])).length > 0) {
      if (Date.now() > deadline) throw new RemoteError('session/agent-busy', `session "${sessionId}" did not stop`, { reason: 'running' })
      for (const agent of this.ctx.agents.list()) {
        if (!this.startedBy(agent.session, sessionId)) continue
        if (agent.status === 'running') agent.cancel({ kind: 'user' }, { keepInbox: true })
        const jobs = this.ctx.get('jobs')
        for (const { id, owner, status } of jobs?.list(agent.id) ?? []) {
          if (owner === agent.id && status === 'running') jobs?.kill(id, agent.id, 'the project moved')
        }
      }
      await new Promise((resolve) => { setTimeout(resolve, 100) })
    }
    await this.ctx.get('terminalController')?.release(sessionId)
  }

  /**
   * Compare stored logs without sending them.
   * @param sessionId - Session identity.
   * @param count - events the caller has.
   * @returns how many events are stored here, and the digest of those both have; null when none is.
   */
  @Remote
  async describe(sessionId: SessionId, count: number): Promise<SessionTransferLog | null> {
    if (await this.ctx.sessionPersistence.stat(sessionId) === undefined) return null
    return this.reading(sessionId, async (handle) => {
      const { events } = await handle.read()
      return { count: events.length, digest: digestOf(events.slice(0, count)) }
    })
  }

  /**
   * Read one page of a stored log.
   * @param sessionId - Session identity.
   * @param offset - first event wanted.
   * @returns the header and the events that fit in one page.
   */
  @Remote
  async read(sessionId: SessionId, offset: number): Promise<SessionTransferPage> {
    return this.reading(sessionId, async (handle) => {
      const { events } = await handle.read(offset)
      let bytes = 0
      const page = events.filter((event, index) => {
        bytes += Buffer.byteLength(JSON.stringify(event))
        return index === 0 || bytes <= PAGE_BYTES
      })
      return {
        header: handle.header,
        inheritedEventCount: handle.inheritedEventCount,
        events: page.map(event => entryFor(event).event),
        more: page.length < events.length,
      }
    })
  }

  /**
   * Continue a log that another Host wrote.
   * @param sessionId - Session identity.
   * @param batch - header and events that follow what is stored here.
   */
  @Remote
  async write(sessionId: SessionId, batch: SessionTransferBatch): Promise<void> {
    const { header, offset } = batch
    if (header.id !== sessionId) throw new RemoteError('gateway/bad-request', 'the header names another Session', {})
    // Hosts of different releases can meet here, and neither may store what it cannot read.
    if (header.version !== SESSION_FORMAT_VERSION) {
      throw new RemoteError('gateway/bad-request', `Session format ${String(header.version)} is not supported`, {})
    }
    const count = await this.count(sessionId) ?? 0
    if (offset !== count) throw new RemoteError('gateway/bad-request', `the log has ${String(count)} events, not ${String(offset)}`, {})
    const held = this.held.get(sessionId) ?? await this.begin(sessionId, batch)
    await this.append(held, batch.events as readonly (SessionWireEvent & SessionEvent)[])
  }

  /**
   * Tell which attachments are not stored here.
   * @param refs - references that events name.
   * @returns those whose bytes this Host needs.
   */
  @Remote
  async missing(refs: readonly SessionTransferAttachment[]): Promise<SessionTransferAttachment[]> {
    const stored = await Promise.all(refs.map(ref => access(this.pathOf(ref)).then(() => true, () => false)))
    return refs.filter((_ref, index) => !stored[index])
  }

  /**
   * Read part of a stored attachment.
   * @param ref - reference named by an event.
   * @param offset - first byte wanted.
   * @returns the bytes that fit in one page.
   */
  @Remote
  async bytes(ref: SessionTransferAttachment, offset: number): Promise<SessionTransferBytes> {
    await using file = await open(this.pathOf(ref), 'r')
    const { buffer, bytesRead } = await file.read(Buffer.alloc(PAGE_BYTES), 0, PAGE_BYTES, offset)
    return { offset, data: buffer.subarray(0, bytesRead).toString('base64'), more: bytesRead > 0 && offset + bytesRead < ref.bytes }
  }

  /**
   * Store part of an attachment. The last part commits it once its bytes match the reference.
   * @param ref - reference named by an event.
   * @param part - bytes that follow the previous part.
   */
  @Remote
  async store(ref: SessionTransferAttachment, part: SessionTransferBytes): Promise<void> {
    const staged = join(await (this.staging ??= mkdtemp(join(tmpdir(), 'dsh-transfer-'))), ref.attachmentId.replace(/\W/g, '_'))
    {
      await using file = await open(staged, part.offset === 0 ? 'w' : 'r+')
      await file.write(Buffer.from(part.data, 'base64'), 0, undefined, part.offset)
    }
    if (part.more) return
    try {
      if ('mediaType' in ref) await this.ctx.attachments.importImage(ref, await readFile(staged))
      else {
        const saved = await this.ctx.attachments.saveFileStream({ data: createReadStream(staged), name: ref.name })
        if (saved.attachmentId !== ref.attachmentId) throw new RemoteError('gateway/bad-request', 'attachment bytes do not match', {})
      }
    } finally {
      await rm(staged, { force: true })
    }
  }

  /**
   * Run here a Session whose log is complete. A Session that already runs here is left alone.
   * @param sessionId - Session identity.
   * @param directory - project directory it works in on this Host.
   */
  @Remote
  async open(sessionId: SessionId, directory: string): Promise<void> {
    const workspaces = this.ctx.workspaceRegistry
    if (this.placeOf(sessionId) === undefined && workspaces.projectPathOf(sessionId) === directory) return
    await mkdir(directory, { recursive: true })
    const workspace = await workspaces.resolveByPath(directory) ?? await workspaces.create(directory)
    await workspaces.moveSession(sessionId, workspace.id, { stopActivity: true })
    for (const member of [...await this.children(sessionId), sessionId]) await this.release(member)
  }

  /**
   * Stop running a Session here so that the caller can.
   * @param sessionId - Session identity.
   * @param place - who runs it next.
   * @returns the Sessions whose logs the caller needs, starting with this one.
   */
  @Remote
  async take(sessionId: SessionId, place: string): Promise<SessionId[]> {
    await this.hold(sessionId, { place })
    return [sessionId, ...await this.children(sessionId)]
  }

  /**
   * Announce which logs grew.
   * @param signal - stream cancellation.
   * @returns changed Sessions, grouped over a short time.
   */
  @Remote({ mode: 'stream' })
  async *changes(signal: AbortSignal): AsyncIterable<SessionTransferChanges> {
    let changed = new Set<string>()
    let wake: () => void = () => undefined
    const stop = this.ctx.on('session/event', (session) => {
      changed.add(session.id)
      wake()
    }, { global: true })
    const abort = () => { wake() }
    signal.addEventListener('abort', abort, { once: true })
    try {
      yield { sessionIds: [] }
      while (!signal.aborted) {
        if (changed.size === 0) {
          await new Promise<void>((resolve) => { wake = resolve })
          continue
        }
        await new Promise((resolve) => { setTimeout(resolve, CHANGES_MS) })
        const sessionIds = [...changed].map(id => brandString<SessionId>(id))
        changed = new Set()
        yield { sessionIds }
      }
    } finally {
      signal.removeEventListener('abort', abort)
      stop()
    }
  }

  private elsewhere(id: SessionId): boolean {
    return this.placeOf(id) !== undefined || this.leaders.has(id)
  }

  private pathOf(ref: SessionTransferAttachment): string {
    const path = 'mediaType' in ref ? this.ctx.attachments.imageHostPath(ref) : this.ctx.attachments.fileHostPath(ref)
    if (path === undefined) throw new Error('session-transfer: attachments are not stored in files')
    return path
  }

  private startedBy(session: Session, id: SessionId): boolean {
    const seen = new Set<Session>()
    for (let one: Session | undefined = session; one !== undefined && !seen.has(one);) {
      if (one.id === id) return true
      seen.add(one)
      const parent: SessionId | undefined = one.header.origin === 'subagent' ? one.header.parentSession : undefined
      one = parent === undefined ? undefined : this.ctx.sessions.get(parent)
    }
    return false
  }

  /** Take the write ownership of a log that the first batch creates or continues. */
  private async begin(id: SessionId, { header, inheritedEventCount, place }: SessionTransferBatch): Promise<Held> {
    // Its record may say more than the place, and a restart that could not take the ownership left it as it was.
    const known = this.placeOf(id)
    const away = known?.place === place ? known : { place }
    if (await this.ctx.sessionPersistence.stat(id) === undefined) {
      const handle = await this.ctx.sessionPersistence.create({ ...header, version: SESSION_FORMAT_VERSION }, header.isSeeded
        ? { inheritedEventCount: SessionLogOffset(inheritedEventCount) }
        : {})
      this.held.set(id, { handle, count: 0 })
      const parent = header.origin === 'subagent' ? header.parentSession : undefined
      const leader = parent === undefined || this.placeOf(parent) !== undefined ? parent : this.leaderOf(parent)
      if (leader !== undefined) this.leaders.set(id, leader)
      await this.mark(id, away)
    } else await this.hold(id, away)
    return this.held.get(id) as Held
  }

  private initialAccess(): z.infer<typeof limitsRecord> {
    const presets = this.ctx.get('permissionPresets')
    if (presets === undefined) throw new Error('session-transfer: nothing decides what a new Session may do')
    const preset = presets.defaultPreset
    const { sandbox, approval } = presets.resolve(preset)
    return [
      { type: 'permission/preset', data: { preset } }, { type: 'sandbox/mode', data: { mode: sandbox } },
      { type: 'approval/policy', data: { policy: approval } },
    ]
  }

  private async accessOf(id: SessionId): Promise<z.infer<typeof limitsRecord>> {
    const { events } = await this.reading(id, handle => handle.read())
    return ACCESS.flatMap((type) => {
      const event = events.findLast(one => one.type === type)
      return event === undefined ? [] : [{ type, data: entryFor(event).event.data }]
    })
  }

  private async restrict(id: SessionId, away: SessionAway): Promise<void> {
    const limits = this.domain.table('limits').get(id)
    // A stop right before the first event leaves records without a log.
    if (limits === undefined || await this.count(id) === undefined) return
    await this.domain.table('returned').put(id, true)
    // A restart may have failed to take the ownership.
    await this.hold(id, away)
    const held = this.held.get(id) as Held
    const now = new Map((await this.accessOf(id)).map(({ type, data }) => [type, canonical(data)]))
    const events: SessionWireEvent[] = limits.filter(({ type, data }) => now.get(type) !== canonical(data))
      .map(({ type, data }, index) => ({ type, data, seq: SessionSeq(held.count + index), time: Date.now() }))
    await this.append(held, events as (SessionWireEvent & SessionEvent)[])
  }

  private lead(id: SessionId, stored: Stored): void {
    for (const child of descendants(id, stored)) this.leaders.set(child, id)
  }

  private async own(id: SessionId): Promise<void> {
    const handle = await this.ctx.sessionPersistence.open(id, 'write')
    try {
      this.held.set(id, { handle, count: (await handle.read()).events.length })
    } catch (error) {
      await handle.close()
      throw error
    }
  }

  /** Write what a Session that runs here announced but did not store yet. Without it, its log would seem shorter than it is. */
  private async settle(id: SessionId): Promise<void> {
    const live = this.ctx.sessions.get(id)
    if (live !== undefined) await this.ctx.sessions.flush(live)
  }

  private async append(held: Held, events: readonly SessionEvent[]): Promise<void> {
    if (events.length > 0) await held.handle.append(events)
    held.count += events.length
    await held.handle.flush()
  }

  private async reading<Value>(id: SessionId, use: (handle: SessionHandle) => Promise<Value>): Promise<Value> {
    await this.settle(id)
    const handle = await this.ctx.sessionPersistence.open(id, 'read')
    try {
      return await use(handle)
    } finally {
      await handle.close()
    }
  }
}

export default SessionTransfer
