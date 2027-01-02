/**
 * Schedules of the projects that work on a server.
 *
 * A task is delivered by the side where its project works. It leaves one side before the other one has it, so both never
 * deliver the same occurrence, and this computer keeps a copy from before it leaves until it is stored here again. The
 * page keeps one list, where the tasks of a server appear with the folders of this computer.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteRelay, RemoteRelayCall } from '@deepseek-ai/dsh-api-gateway'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ConnectionRpcHandlerResult } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-permission-presets'
import { compareScheduleEntries, scheduleEntry, type ScheduleService } from '@deepseek-ai/dsh-schedule'
import type {
  ScheduleCatalogEntry, ScheduleDefaults, ScheduleDeleteInactiveResult, ScheduleDropResult, ScheduleEditRequest, ScheduleEditResult,
  ScheduleId, ScheduleRunResult, ScheduleStoredTask,
} from '@deepseek-ai/dsh-schedule/client'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { canonicalizeTimeZone } from '@deepseek-ai/dsh-util-time'
import type { SessionActivity } from '@deepseek-ai/dsh-workspace'
import type { CloudHost, EventFrame } from './cloud-host.ts'
import { taskAddress } from './cloud-address.ts'
import { CloudUnreachable } from './cloud-link.ts'
import { moved, type CloudProject, type CloudProjects, type CloudSchedule } from './cloud-projects.ts'
import { Turns } from './cloud-turns.ts'

const CLOSE_MS = 10_000

type Next = Parameters<RemoteRelay['invoke']>[1]

/** What the tasks need from the conversations and projects around them. */
export interface CloudSchedulesOwner {
  /** Connection to one server. */
  host(place: string): CloudHost
  /** Servers that this computer knows. */
  hosts(): readonly CloudHost[]
  /** Server where a project works now, or null for this computer. */
  placeOf(path: string): string | null
  /** Project of a conversation. */
  projectOf(id: SessionId): string | undefined
  /** Take a conversation to the side of its project. */
  admit(id: SessionId): Promise<void>
  /** Show here a conversation that started on a server. */
  welcome(host: CloudHost, id: SessionId): Promise<void>
  announce(frame: EventFrame): void
  /** Report a failure, unless a server that does not answer explains it. */
  excuse(error: unknown): void
}

/** The conversation that a task writes to, also before its first delivery creates it. */
function writesTo({ target }: ScheduleStoredTask): SessionId | undefined {
  return target.kind === 'new' ? undefined : target.sessionId
}

/** Reserve another conversation for a task that creates one at its first delivery. */
function reservedAgain(task: ScheduleStoredTask): ScheduleStoredTask {
  const { sessionId } = task.target as Extract<ScheduleStoredTask['target'], { kind: 'new_once' }>
  const next = brandString<SessionId>(`session-${randomUUID()}`)
  return {
    ...task, target: { ...task.target, sessionId: next } as ScheduleStoredTask['target'],
    involvedSessionIds: task.involvedSessionIds.map(id => id === sessionId ? next : id),
  }
}

/** Name the folder of the conversations that a task creates as the other side does. */
function placed<Task extends Pick<ScheduleStoredTask, 'target'>>(task: Task, from: string, to: string): Task {
  const { target } = task
  if (target.kind === 'session' || target.create.cwd === undefined) return task
  const cwd = moved(target.create.cwd, from, to) ?? target.create.cwd
  return { ...task, target: { ...target, create: { ...target.create, cwd } } }
}

/** Keeps each task on the side of its project, and answers for those that are on a server. */
export class CloudSchedules {
  private readonly turns = new Turns<ScheduleId>()
  private readonly passes = new Turns<CloudSchedules>()
  private waiting = false
  /** Tasks of servers as they last listed them, with what only the side that delivers them knows. */
  private readonly listed = new Map<string, ScheduleCatalogEntry>()
  private service: ScheduleService | undefined

  /**
   * @param ctx - Host context. Without a schedule service, nothing here does anything.
   * @param projects - durable copies of the tasks that left.
   * @param owner - conversations and projects of this computer.
   */
  constructor(private readonly ctx: Context, private readonly projects: CloudProjects, private readonly owner: CloudSchedulesOwner) {
    ctx.inject(['schedule'], (scope) => {
      scope.effect(() => {
        const { schedule } = scope
        this.service = schedule
        const forget = schedule.registerElsewhere(task => this.away(task))
        this.sync()
        return () => {
          this.service = undefined
          forget()
        }
      }, 'Verboo cloud schedules')
      scope.on('schedule/changed', () => { this.sync() })
      // Its address stays at the server where its project worked before.
      scope.on('schedule/deleted', (ids) => { for (const id of ids) for (const host of this.owner.hosts()) this.closeAddress(host, id) })
      // Its project came back, and the conversation may still be on its way.
      scope.on('schedule/resolve-agent', async (id, next) => {
        await this.owner.admit(id)
        return next()
      })
      scope.on('workspace/session-activity', async ({ sessionId }, next) => {
        const items = this.activeIn(sessionId).map(({ task: { record } }) => ({ id: record.id, label: record.title }))
        const rest = await next()
        return items.length === 0 ? rest : [{ kind: 'schedule', items } satisfies SessionActivity, ...rest]
      })
      scope.on('workspace/session-stop', async ({ sessionId }) => {
        for (const one of this.activeIn(sessionId)) {
          await this.latest(one, held => this.projects.keepSchedule({ ...held, phase: 'left' }))
        }
        this.sync()
      })
    })
  }

  /** Take every task to the side of its project, after what is already being done. What a server does not answer waits for it. */
  sync(): void {
    if (this.waiting) return
    this.waiting = true
    void this.passes.take(this, async () => {
      this.waiting = false
      if (this.service !== undefined) await this.settle(this.service)
    })
  }

  /** Wait until nothing is being moved. */
  async idle(): Promise<void> {
    await this.passes.settled(this)
  }

  /**
   * Answer one call about schedules.
   * @param call - call of the page.
   * @param next - the schedules of this computer.
   * @returns the answer for the page.
   * @throws CloudUnreachable when the task is on a server that does not answer.
   */
  async invoke(call: RemoteRelayCall, next: Next): Promise<ConnectionRpcHandlerResult> {
    const { service } = this
    if (service === undefined) return next()
    if (call.endpoint === 'schedule/catalog') return this.catalog(await next())
    if (call.endpoint === 'schedule/deleteInactive') return this.clear(await next())
    const { request } = (call.payload as { args: { request: ScheduleEditRequest } }).args
    const { id } = request
    await this.turns.settled(id)
    const held = this.held(id)
    if (held === undefined) {
      // Its server was not updated yet, so the task waits here for its project to come back.
      const waits = call.endpoint === 'schedule/run' && (await service.stored()).some(task => task.record.id === id && this.away(task))
      if (waits) throw new CloudUnreachable('server_unreachable')
      return next()
    }
    const host = this.owner.host(held.server)
    if (call.endpoint === 'schedule/edit' && request.action === 'update' && request.patch.target !== undefined) {
      // The new destination may be of the other side, so it is chosen here, and the task goes where it belongs.
      await host.reachable()
      await this.latest(held, now => this.home(service, host, now))
      return next()
    }
    if (held.phase !== 'there') throw new CloudUnreachable('server_unreachable')
    const answer = await host.call(call.endpoint, call.payload, call.signal)
    if (!answer.ok || call.endpoint === 'schedule/history') return answer
    const value = answer.value as ScheduleEditResult | ScheduleRunResult
    this.sync()
    if ('deleted' in value || 'code' in value && value.code === 'schedule_not_found') {
      await this.latest(held, now => this.projects.forgetSchedule(now))
    }
    if (!('target' in value)) return answer
    const entry = placed(value, held.directory, held.path)
    this.listed.set(`${host.place} ${id}`, entry)
    return { ok: true, value: entry }
  }

  /**
   * Find the server that delivers a task now.
   * @param id - the task.
   * @returns the server, `waiting` while the task is not there yet, or `here` for one of this computer.
   */
  async serverOf(id: ScheduleId): Promise<CloudHost | 'here' | 'waiting'> {
    await this.turns.settled(id)
    const held = this.held(id)
    if (held !== undefined) return held.phase === 'there' && this.owner.placeOf(held.path) === held.server ? this.owner.host(held.server) : 'waiting'
    return (await this.service?.stored())?.some(task => task.record.id === id && this.away(task)) === true ? 'waiting' : 'here'
  }

  // ── Where each task is ───────────────────────────────────────────────────

  private held(id: ScheduleId): CloudSchedule | undefined {
    return this.projects.schedules().find(({ task, phase }) => task.record.id === id && phase !== 'left')
  }

  /** Act on what is kept about a task, once nothing else does. By then it may be gone. */
  private latest({ server, task: { record: { id } } }: CloudSchedule, act: (held: CloudSchedule) => Promise<unknown>): Promise<void> {
    return this.turns.take(id, async () => {
      const held = this.projects.schedule(server, id)
      if (held !== undefined) await act(held)
    })
  }

  /** Active tasks of servers that write to a conversation. One that is still arriving stops nothing. */
  private activeIn(id: SessionId): readonly CloudSchedule[] {
    if (this.owner.projectOf(id) === undefined) return []
    return this.projects.schedules().filter(({ task, phase }) => phase !== 'left' && task.status === 'active' && writesTo(task) === id)
  }

  private pathOf(task: ScheduleStoredTask): string | undefined {
    const id = writesTo(task)
    const path = id === undefined ? undefined : this.owner.projectOf(id)
    if (path !== undefined || task.target.kind === 'session') return path
    const { cwd } = task.target.create
    return cwd === undefined ? undefined : this.projects.around(cwd)
  }

  /** Whether the project of a stored task works on a server, which then delivers it. */
  private away(task: ScheduleStoredTask): boolean {
    const path = this.pathOf(task)
    return path !== undefined && this.owner.placeOf(path) !== null
  }

  // ── Moves ────────────────────────────────────────────────────────────────

  private async settle(service: ScheduleService): Promise<void> {
    // A project may be back without its tasks ever having left.
    service.recheck()
    const before = this.projects.schedules()
    // Only a server that tells what it has can be given more.
    const ready = new Set<string>()
    for (const host of this.owner.hosts()) {
      await this.attempt(async () => {
        await this.refresh(host)
        ready.add(host.place)
      })
    }
    for (const one of this.projects.schedules()) await this.attempt(() => this.latest(one, held => this.follow(service, held)))
    for (const task of await service.stored()) {
      const path = this.pathOf(task)
      const server = path === undefined ? null : this.owner.placeOf(path)
      if (path !== undefined && server !== null && ready.has(server)) await this.attempt(() => this.send(service, task, path, server))
    }
    if (before.length > 0 || this.projects.schedules().length > 0) this.owner.announce({ type: 'emit', event: 'schedule/changed', args: [] })
  }

  /** Go on with a task that is not where its project works, or that did not arrive. */
  private async follow(service: ScheduleService, held: CloudSchedule): Promise<void> {
    const host = this.owner.host(held.server)
    if (held.phase === 'left') {
      await this.take(host, held)
      await this.projects.forgetSchedule(held)
    } else if (this.owner.placeOf(held.path) !== held.server) await this.home(service, host, held)
    else if (held.phase !== 'there') await this.give(service, host, held, true)
  }

  /** Give a task of this computer to the server where its project works. */
  private async send(service: ScheduleService, task: ScheduleStoredTask, path: string, server: string): Promise<void> {
    const { id } = task.record
    const { directory } = this.projects.get(path) as CloudProject
    const writes = writesTo(task)
    // The server cannot write to a conversation that it does not have.
    if (writes !== undefined) await this.owner.admit(writes)
    await this.turns.take(id, async () => {
      // The project may have changed side again, and the server may still have to forget an older version.
      if (this.owner.placeOf(path) !== server || this.projects.schedule(server, id) !== undefined) return
      const held: CloudSchedule = { server, path, directory: directory as string, phase: 'going', task }
      await this.projects.keepSchedule(held)
      await this.give(service, this.owner.host(server), held, false)
    })
  }

  private async give(service: ScheduleService, host: CloudHost, held: CloudSchedule, interrupted: boolean): Promise<void> {
    const left = await service.drop(held.task)
    if (left === 'changed' || left === 'missing' && !interrupted) {
      // It was delivered, edited or deleted here meanwhile, so what is stored here decides.
      await this.projects.forgetSchedule(held)
      this.sync()
      return
    }
    await this.hand(host, held)
  }

  private async hand(host: CloudHost, held: CloudSchedule): Promise<void> {
    await host.ask('schedule/adopt', { task: { ...placed(held.task, held.path, held.directory), defaults: this.defaults() } })
    await this.projects.keepSchedule({ ...held, phase: 'there' })
  }

  /** Store a task here again. Without its server, the copy kept here goes on, and the server forgets its own when it answers. */
  private async home(service: ScheduleService, host: CloudHost, held: CloudSchedule): Promise<void> {
    try {
      const taken = await this.take(host, { ...held, phase: 'returning' })
      // Before it was asked to let go of it, a server without the task means that it was deleted there.
      if (taken !== undefined || held.phase !== 'there') await service.adopt((taken ?? held).task)
      await this.projects.forgetSchedule(held)
    } catch (error) {
      const last = this.projects.schedule(host.place, held.task.record.id) as CloudSchedule
      const { target } = last.task
      const known = target.kind === 'new' || this.owner.projectOf(target.sessionId) !== undefined
      // Only the server has the conversation that the task writes to, so it waits there too.
      if (!(error instanceof CloudUnreachable) || !known && target.kind === 'session') throw error
      // The server may have created the reserved conversation meanwhile, so the next delivery here creates another one.
      await service.adopt(known ? last.task : reservedAgain(last.task))
      await this.projects.keepSchedule({ ...last, phase: 'left' })
    }
  }

  /**
   * Make a server let go of a task.
   * @param host - the server.
   * @param held - copy kept here, with the phase that it has from now on.
   * @returns the copy with the latest state of the task, or undefined when the server did not have it.
   */
  private async take(host: CloudHost, held: CloudSchedule): Promise<CloudSchedule | undefined> {
    for (;;) {
      const row = (await host.ask<ScheduleStoredTask[]>('schedule/stored', {})).find(({ record }) => record.id === held.task.record.id)
      if (row === undefined) return undefined
      const last = await this.receive(host, held, row)
      if (await host.ask<ScheduleDropResult>('schedule/drop', { task: row }) === 'dropped') return last
    }
  }

  /** Copy what a server has: tasks that changed, that were deleted, and that conversations created there. */
  private async refresh(host: CloudHost): Promise<void> {
    const [rows, entries] = await Promise.all([
      host.ask<ScheduleStoredTask[]>('schedule/stored', {}), host.ask<ScheduleCatalogEntry[]>('schedule/catalog', {}),
    ])
    for (const one of this.projects.schedules()) {
      if (one.server !== host.place || rows.some(({ record }) => record.id === one.task.record.id)) continue
      await this.latest(one, async (held) => { if (held.phase === 'there') await this.projects.forgetSchedule(held) })
    }
    for (const row of rows) {
      await this.turns.take(row.record.id, async () => {
        const held = this.projects.schedule(host.place, row.record.id)
        if (held?.phase === 'there') await this.receive(host, held, row)
        else if (held === undefined) await this.meet(host, row)
      })
    }
    for (const key of this.listed.keys()) if (key.startsWith(`${host.place} `)) this.listed.delete(key)
    for (const entry of entries) this.listed.set(`${host.place} ${entry.id}`, entry)
  }

  /** Keep the latest state of a task, which may write to a conversation that it created. */
  private async receive(host: CloudHost, held: CloudSchedule, row: ScheduleStoredTask): Promise<CloudSchedule> {
    const { defaults: _defaults, ...task } = placed(row, held.directory, held.path)
    const last: CloudSchedule = { ...held, task }
    await this.projects.keepSchedule(last)
    const writes = writesTo(task)
    if (writes !== undefined && this.owner.projectOf(writes) === undefined) await this.owner.welcome(host, writes)
    return last
  }

  /** Recognize a task that a conversation created on a server. One of another computer names nothing of this one. */
  private async meet(host: CloudHost, row: ScheduleStoredTask): Promise<void> {
    const writes = writesTo(row)
    if (writes !== undefined && this.owner.projectOf(writes) === undefined) await this.owner.welcome(host, writes)
    for (const [path, { server, directory }] of this.projects.all()) {
      if (server !== host.place || directory === undefined) continue
      const task = placed(row, directory, path)
      if (this.pathOf(task) !== path) continue
      const held: CloudSchedule = { server, path, directory, phase: 'going', task }
      await this.projects.keepSchedule(held)
      // It does not have the defaults of this computer yet. One that is not there as it was listed is looked at again later.
      const dropped = await host.ask<ScheduleDropResult>('schedule/drop', { task: row }) === 'dropped'
      return dropped ? this.hand(host, held) : this.projects.forgetSchedule(held)
    }
  }

  /** What a conversation created by a task gets on this computer, and the zone that its person means. */
  private defaults(): ScheduleDefaults {
    const zone = canonicalizeTimeZone(new Intl.DateTimeFormat().resolvedOptions().timeZone)
    const permissionPreset = this.ctx.get('permissionPresets')?.defaultPreset
    return { ...permissionPreset === undefined ? {} : { permissionPreset }, ...zone.kind === 'accepted' ? { timeZone: zone.timeZone } : {} }
  }

  // ── What the page sees ───────────────────────────────────────────────────

  private catalog(answer: ConnectionRpcHandlerResult): ConnectionRpcHandlerResult {
    if (!answer.ok) return answer
    const entries = new Map((answer.value as ScheduleCatalogEntry[]).map(entry => [entry.id, entry]))
    for (const { server, phase, task, path, directory } of this.projects.schedules()) {
      if (phase === 'left') continue
      const host = this.owner.host(server)
      const live = host.connected === undefined ? undefined : this.listed.get(`${server} ${task.record.id}`)
      entries.set(task.record.id, live === undefined ? scheduleEntry(task) : placed(live, directory, path))
    }
    return { ok: true, value: [...entries.values()].sort(compareScheduleEntries) }
  }

  private async clear(answer: ConnectionRpcHandlerResult): Promise<ConnectionRpcHandlerResult> {
    if (!answer.ok) return answer
    let { deleted } = answer.value as ScheduleDeleteInactiveResult
    for (const one of this.projects.schedules()) {
      await this.attempt(() => this.latest(one, async (held) => {
        if (held.phase !== 'there' || held.task.status !== 'ended') return
        const host = this.owner.host(held.server)
        await this.take(host, held)
        await this.projects.forgetSchedule(held)
        this.closeAddress(host, held.task.record.id)
        deleted++
      }))
    }
    return { ok: true, value: { deleted } satisfies ScheduleDeleteInactiveResult }
  }

  /** An address without its automation does nothing, so a server that does not answer keeps it. */
  private closeAddress(host: CloudHost, id: ScheduleId): void {
    if (host.connected !== undefined) void this.attempt(() => taskAddress(host, id, 'close', AbortSignal.timeout(CLOSE_MS)))
  }

  private async attempt(task: () => Promise<unknown>): Promise<void> {
    try {
      await task()
    } catch (error) {
      this.owner.excuse(error)
    }
  }
}
