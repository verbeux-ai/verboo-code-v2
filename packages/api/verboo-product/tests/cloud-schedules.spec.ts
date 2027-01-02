/** Schedules that go to a server with their project, with the real schedule service on both sides. */
import { ExitAdmission } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionRpcHandlerResult } from '@deepseek-ai/dsh-client-connection'
import ScheduleService from '@deepseek-ai/dsh-schedule'
import type { ScheduleCatalogEntry, ScheduleStoredTask } from '@deepseek-ai/dsh-schedule/client'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CloudUnreachable } from '../src/cloud-link.ts'
import { CloudProjects, type CloudSchedule } from '../src/cloud-projects.ts'
import { CloudSessions } from '../src/cloud-sessions.ts'
import type { CloudServerId } from '../src/types.ts'
import { computer, Engine, EngineLink, row, storage, type MemoryTransfer } from './cloud-fixture.ts'

vi.mock('../src/cloud-files.ts', async original => ({ ...await original<object>(), CloudFiles: (await import('./cloud-fixture.ts')).MemoryFiles }))

const main = 'session-main' as SessionId
const other = 'session-other' as SessionId
const born = 'session-born-there' as SessionId
const one = 'one' as CloudServerId
const two = 'two' as CloudServerId
const shop = '/work/shop'
const there = '/root/shop'
const signal = new AbortController().signal
const unreachable = { ok: false, error: { code: 'session/host-unreachable', message: 'the server does not answer', details: {} } }

afterEach(() => { vi.useRealTimers() })

/** Schedule service of a Host whose conversations nobody runs. Every task of these tests is due years from now. */
async function scheduling(ctx: Context, transfer: MemoryTransfer): Promise<ScheduleService> {
  ctx.provide('agents', { exitAdmission: new ExitAdmission(), withoutInitiator: (work: () => unknown) => work(), get: () => undefined } as never)
  ctx.provide('sessionPersistence', { stat: async (id: SessionId) => transfer.logs.get(id) } as never)
  if (ctx.get('sessions') === undefined) ctx.provide('sessions', { get: () => undefined } as never)
  if (ctx.get('sessionController') === undefined) ctx.provide('sessionController', {} as never)
  await ctx.plugin(ScheduleService)
  return ctx.schedule
}

const create = (service: ScheduleService, title: string, target: Parameters<ScheduleService['create']>[0]['target'], actor?: SessionId) =>
  service.create({ title, prompt: 'Do work', timing: { kind: 'at', at: '2099-01-01T09:00:00Z' }, target } as never, actor)

/** Add a delivery to a stored task, as the timer of its Host does. */
async function deliver(service: ScheduleService, title: string, targetSessionId: SessionId): Promise<void> {
  const task = (await service.stored()).find(({ record }) => record.title === title) as ScheduleStoredTask
  await service.drop(task)
  const receipt = { scheduledAt: '2026-01-01T09:00:00.000Z', deliveredAt: '2026-01-01T09:00:01.000Z', messageId: `m-${title}` as never, targetSessionId }
  await service.adopt({ ...task, lastDelivery: receipt, deliveryHistory: { ...task.deliveryHistory, records: [receipt] } })
}

const titles = (tasks: readonly { record: { title: string } }[]) => tasks.map(({ record }) => record.title).sort()

/** A project with a conversation, another one outside it, and a server with an engine that knows schedules. */
type Prepared = Awaited<ReturnType<typeof computer>> & { service: ScheduleService; projects: CloudProjects; engine: Engine }

async function fixture(
  prepare: (f: Prepared) => unknown = () => undefined,
) {
  const host = await computer()
  host.project(shop, main)
  host.project('/work/other', other)
  const warn = vi.spyOn(host.ctx.logger, 'warn').mockImplementation(() => undefined)
  const engines = { one: new Engine(), two: new Engine() }
  for (const engine of Object.values(engines)) {
    const ctx = await storage()
    engine.schedule = await scheduling(ctx, engine.transfer)
    ctx.on('schedule/changed', () => {
      if (engine.sockets.at(-1)?.opened('$events') !== undefined) {
        engine.socket.say('$events', { type: 'emit', event: 'schedule/changed', args: [] })
      }
    })
  }
  const service = await scheduling(host.ctx, host.transfer)
  const projects = await CloudProjects.open(host.ctx)
  await prepare({ ...host, service, projects, engine: engines.one })
  const cloud = new CloudSessions(host.ctx, projects, {
    connect: place => new EngineLink(engines[place as 'one']), nameOf: () => undefined, filesProgram: '/program', filesData: '/data', localSkills: async () => [],
  })
  const announced: unknown[] = []
  const events = await host.relays.calls!.open({ endpoint: '$events', payload: { args: {} }, signal, resources: [] },
    (async function* () {})(), async () => (async function* () { yield { type: 'ready' }; await new Promise(() => undefined) })())
  void (async () => { for await (const frame of events) announced.push(frame) })()
  const controlled: unknown[] = []
  const control = await host.relays.calls!.open({ endpoint: 'session/control', payload: { args: {} }, signal, resources: [] },
    (async function* () {})(),
    async () => (async function* () { yield { type: 'baseline', value: { projections: {} } }; await new Promise(() => undefined) })())
  void (async () => { for await (const frame of control) controlled.push(frame) })()
  const call = async (endpoint: string, request?: object): Promise<ConnectionRpcHandlerResult> => host.relays.calls!.invoke(
    { endpoint: `schedule/${endpoint}`, payload: { args: request === undefined ? {} : { request } }, signal, resources: [] },
    async () => ({ ok: true, value: await (service[endpoint as 'catalog'] as (value?: unknown) => Promise<unknown>)(request) }),
  )
  const list = async () => ((await call('catalog')) as { value: ScheduleCatalogEntry[] }).value
  const change = async (server: CloudServerId | null, how = {}) => {
    expect(await cloud.switch(shop, main, server, how, signal)).toEqual({ outcome: 'done' })
    await settled()
  }
  /** Let every move that already began end, with what each side announces about it. */
  const settled = async () => {
    for (let turn = 0; turn < 5; turn++) {
      await new Promise<void>((resolve) => { setImmediate(resolve) })
      await cloud.schedules.idle()
    }
  }
  const remote = engines.one.schedule as ScheduleService
  return {
    ...host, warn, controlled, engines, engine: engines.one, service, remote, projects, cloud, announced, call, list, change, settled,
  }
}

const inProject = { kind: 'new', create: { cwd: shop } }
const writing = { kind: 'session', sessionId: main }

/** The same, with one task of each kind already on the server. */
async function away() {
  const f = await fixture(async ({ service }) => {
    await create(service, 'Report', inProject as never)
    await create(service, 'Reminder', writing as never)
    await create(service, 'Outside', { kind: 'session', sessionId: other })
  })
  const before = await f.service.stored()
  await f.change(one)
  return { ...f, before }
}

const idOf = async (f: { list: () => Promise<ScheduleCatalogEntry[]> }, title: string) =>
  (await f.list()).find(entry => entry.title === title)!.id

describe('schedules of a project that changes side', () => {
  it('are delivered where the project works, and the page keeps one list', async () => {
    const f = await away()
    expect(titles(await f.service.stored())).toEqual(['Outside'])
    const defaults = { timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone }
    const own = (title: string) => f.before.find(({ record }) => record.title === title)
    expect(new Map((await f.remote.stored()).map(task => [task.record.title, task]))).toEqual(new Map([
      ['Report', { ...own('Report'), target: { kind: 'new', create: { cwd: there } }, defaults }],
      ['Reminder', { ...own('Reminder'), defaults }],
    ]))
    // The server writes to the conversation, so it went before the task.
    expect(f.engine.transfer.texts(main)).toEqual(['one', 'two', 'three'])
    expect(await f.list()).toHaveLength(3)
    expect((await f.list()).find(({ title }) => title === 'Report')?.target).toEqual(inProject)
    expect(f.announced).toContainEqual({ type: 'emit', event: 'schedule/changed', args: [] })

    await f.change(null)
    expect(await f.remote.stored()).toEqual([])
    expect(new Set(await f.service.stored())).toEqual(new Set(f.before))
    expect(f.projects.schedules()).toEqual([])
    expect(f.warn).not.toHaveBeenCalled()
  })

  it('bring back what they did there', async () => {
    const f = await away()
    await deliver(f.remote, 'Reminder', main)
    await f.settled()
    expect((await f.list()).find(({ title }) => title === 'Reminder')?.lastDelivery?.targetSessionId).toBe(main)
    await f.change(null)
    const [task] = (await f.service.stored()).filter(({ record }) => record.title === 'Reminder')
    expect(task?.deliveryHistory.records).toHaveLength(1)
    expect(task?.defaults).toBeUndefined()
  })

  it('that conversations create or delete on the server appear and disappear here', async () => {
    const f = await away()
    await f.projects.claim('/work/other', two)
    await create(f.remote, 'Made there', { kind: 'new', create: { cwd: `${there}/api` } })
    await create(f.remote, 'Of another computer', { kind: 'new', create: { cwd: '/root/blog' } })
    await f.settled()
    expect((await f.list()).map(({ title }) => title).sort()).toEqual(['Made there', 'Outside', 'Reminder', 'Report'])
    expect((await f.list()).find(({ title }) => title === 'Made there')?.target).toEqual({ kind: 'new', create: { cwd: `${shop}/api` } })
    const made = (await f.remote.stored()).filter(({ defaults }) => defaults !== undefined)
    expect(titles(made)).toEqual(['Made there', 'Reminder', 'Report'])

    await f.remote.edit({ id: await idOf(f, 'Report'), action: 'delete' })
    await f.settled()
    expect((await f.list()).map(({ title }) => title).sort()).toEqual(['Made there', 'Outside', 'Reminder'])
    await f.change(null)
    expect(titles(await f.service.stored())).toEqual(['Made there', 'Outside', 'Reminder'])
    expect(titles(await f.remote.stored())).toEqual(['Of another computer'])
  })

  it('tell where their web address is, and close it when they are deleted', async () => {
    const f = await away()
    f.engine.base = method => method === 'DELETE' ? { status: 204, text: '' } : { status: 404, text: '' }
    const report = await idOf(f, 'Report')
    expect(await f.cloud.address(report, 'read', signal)).toEqual({ state: 'unavailable' })
    expect(await f.cloud.address(await idOf(f, 'Outside'), 'read', signal)).toEqual({ state: 'here' })
    f.engine.asked.splice(0)
    await f.service.edit({ id: await idOf(f, 'Outside'), action: 'delete' })
    await vi.waitFor(() => { expect(f.engine.asked).toEqual([['DELETE', expect.stringMatching(/^\/v1\/cloud\/hooks\//), undefined]]) })
    await f.change(null)
    expect(await f.cloud.address(report, 'read', signal)).toEqual({ state: 'here' })
  })

  it('leave their web address on a server that does not answer', async () => {
    const f = await away()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    f.engine.leave()
    await f.settled()
    f.engine.asked.splice(0)
    await f.service.edit({ id: await idOf(f, 'Outside'), action: 'delete' })
    await f.settled()
    expect(f.engine.asked).toEqual([])
  })

  it('that were created while the project was away go there too, with what this computer decides about new conversations', async () => {
    const f = await away()
    f.ctx.provide('permissionPresets', { defaultPreset: 'ask' } as never)
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone: 'EST' } as never)
    await create(f.service, 'Later', { kind: 'new_once', create: { cwd: shop } } as never)
    await create(f.service, 'Without a folder', { kind: 'new', create: {} } as never)
    await f.settled()
    vi.restoreAllMocks()
    expect((await f.remote.stored()).find(({ record }) => record.title === 'Later')?.defaults).toEqual({ permissionPreset: 'ask' })
    expect(titles(await f.service.stored())).toEqual(['Outside', 'Without a folder'])
  })

  it('are never on both sides after one is edited while the server tells what it has', async () => {
    const f = await away()
    const id = await idOf(f, 'Report')
    const listed = Promise.withResolvers<undefined>()
    const rows = await f.remote.stored()
    f.engine.answers['schedule/stored'] = async () => {
      delete f.engine.answers['schedule/stored']
      await listed.promise
      return rows
    }
    f.cloud.schedules.sync()
    await vi.waitFor(() => { expect(f.engine.answers['schedule/stored']).toBeUndefined() })
    expect(await f.call('edit', { id, action: 'update', patch: { target: { kind: 'session', sessionId: other } } })).toMatchObject({ ok: true })
    listed.resolve(undefined)
    await f.settled()
    expect([titles(await f.service.stored()), titles(await f.remote.stored())]).toEqual([['Outside', 'Report'], ['Reminder']])
  })

  it('take the conversation that they write to where its project works', async () => {
    const f = await away()
    f.transfer.add(born, ['started here'])
    f.workspaces[0]?.sessionIds.push(born)
    const next = vi.fn(async () => 'agent' as never)
    expect(await f.ctx.waterfall('schedule/resolve-agent', born, next)).toBe('agent')
    expect(f.transfer.placeOf(born)?.place).toBe(one)
  })

  it('go from one server to the other', async () => {
    const f = await away()
    await f.change(two)
    expect(await f.remote.stored()).toEqual([])
    expect(titles(await f.engines.two.schedule!.stored())).toEqual(['Reminder', 'Report'])
    expect(titles(await f.service.stored())).toEqual(['Outside'])
  })

  it('come back as they are when they change while they leave the server', async () => {
    const f = await away()
    const id = await idOf(f, 'Report')
    f.engine.answers['schedule/drop'] = async ({ task }) => {
      if ((task as ScheduleStoredTask).record.id === id) {
        delete f.engine.answers['schedule/drop']
        await f.remote.edit({ id, action: 'update', patch: { title: 'Renamed' } } as never)
      }
      return f.remote.drop(task as ScheduleStoredTask)
    }
    await f.change(null)
    expect([titles(await f.service.stored()), titles(await f.remote.stored())]).toEqual([['Outside', 'Reminder', 'Renamed'], []])
  })

  it('stay on the server that does not let go of them until it does', async () => {
    const f = await away()
    f.engine.answers['schedule/drop'] = () => { throw new RemoteError('gateway/bad-request', 'not now', {}) }
    await f.change(null)
    expect([titles(await f.service.stored()), titles(await f.remote.stored())]).toEqual([['Outside'], ['Reminder', 'Report']])
    expect((await f.list()).map(({ title }) => title).sort()).toEqual(['Outside', 'Reminder', 'Report'])
    expect(f.warn).toHaveBeenCalled()
    delete f.engine.answers['schedule/drop']
    f.cloud.schedules.sync()
    await f.settled()
    expect([titles(await f.service.stored()), titles(await f.remote.stored())]).toEqual([['Outside', 'Reminder', 'Report'], []])
  })

  it('stay here, without being delivered, while an older engine cannot take them', async () => {
    const f = await fixture(async ({ service, engine }) => {
      engine.schedule = undefined
      await create(service, 'Report', inProject as never)
    })
    await f.change(one)
    const id = await idOf(f, 'Report')
    expect(titles(await f.service.stored())).toEqual(['Report'])
    expect(await f.call('run', { id })).toEqual(unreachable)
    expect(await f.call('edit', { id, action: 'update', patch: { title: 'Renamed' } })).toMatchObject({ ok: true, value: { title: 'Renamed' } })
    await f.change(null)
    expect(await f.call('run', { id: 'gone' })).toEqual({ ok: true, value: { id: 'gone', code: 'schedule_not_found' } })
    expect(f.warn).not.toHaveBeenCalled()
  })
})

describe('the page', () => {
  it('changes a schedule of a server there', async () => {
    const f = await away()
    const id = await idOf(f, 'Report')
    expect(await f.call('edit', { id, action: 'update', patch: { title: 'Renamed' } }))
      .toMatchObject({ ok: true, value: { id, title: 'Renamed', target: inProject } })
    expect(await f.list()).toContainEqual(expect.objectContaining({ id, title: 'Renamed', target: inProject }))
    await f.settled()
    expect(titles(await f.remote.stored())).toEqual(['Reminder', 'Renamed'])
    expect(await f.call('history', { id, limit: 10 })).toMatchObject({ ok: true, value: { records: [] } })
    expect(await f.call('edit', { id, action: 'delete' })).toEqual({ ok: true, value: { id, deleted: true } })
    expect((await f.list()).map(({ title }) => title).sort()).toEqual(['Outside', 'Reminder'])
  })

  it('changes nothing of a schedule that is still on its way', async () => {
    const f = await fixture(async ({ service, engine }) => {
      engine.answers['schedule/adopt'] = () => { throw new CloudUnreachable('server_unreachable') }
      await create(service, 'Report', inProject as never)
    })
    await f.change(one)
    const id = await idOf(f, 'Report')
    expect(await f.cloud.address(id, 'read', signal)).toEqual({ state: 'waiting' })
    expect(await f.call('edit', { id, action: 'delete' })).toEqual(unreachable)
    delete f.engine.answers['schedule/adopt']
    f.cloud.schedules.sync()
    await f.settled()
    expect(await f.call('edit', { id, action: 'delete' })).toEqual({ ok: true, value: { id, deleted: true } })
  })

  it('cannot give another destination to a schedule that was just deleted there', async () => {
    const f = await away()
    const id = await idOf(f, 'Report')
    f.engine.answers['schedule/stored'] = () => []
    const target = { kind: 'session', sessionId: other }
    expect(await f.call('edit', { id, action: 'update', patch: { target } })).toMatchObject({ ok: true, value: { id, code: 'schedule_not_found' } })
  })

  it('stops a schedule once, even when it goes meanwhile', async () => {
    const f = await away()
    const id = await idOf(f, 'Reminder')
    const stop = () => f.ctx.parallel('workspace/session-stop', { sessionId: main })
    const listed = Promise.withResolvers<undefined>()
    f.engine.answers['schedule/edit'] = async () => { await listed.promise; return { id, deleted: true } }
    const deleting = f.call('edit', { id, action: 'delete' })
    listed.resolve(undefined)
    await Promise.all([deleting, stop(), stop()])
    await f.settled()
    expect(f.warn).not.toHaveBeenCalled()
  })

  it('forgets a schedule that the server no longer has, and passes on its refusals', async () => {
    const f = await away()
    const id = await idOf(f, 'Report')
    f.engine.answers['schedule/run'] = () => { throw new RemoteError('gateway/bad-request', 'not now', {}) }
    expect(await f.call('run', { id })).toEqual({ ok: false, error: { code: 'gateway/bad-request', message: 'not now', details: {} } })
    f.engine.answers['schedule/run'] = () => ({ id, code: 'schedule_not_found' })
    expect(await f.call('run', { id })).toEqual({ ok: true, value: { id, code: 'schedule_not_found' } })
    expect((await f.list()).map(({ title }) => title).sort()).toEqual(['Outside', 'Reminder'])
  })

  it('gives a schedule another destination here, from where it goes to its side', async () => {
    const f = await away()
    const [report, reminder] = [await idOf(f, 'Report'), await idOf(f, 'Reminder')]
    const to = (target: object) => ({ action: 'update', patch: { target } })
    expect(await f.call('edit', { id: report, ...to({ kind: 'session', sessionId: other }) })).toMatchObject({ ok: true, value: { id: report } })
    expect(await f.call('edit', { id: reminder, ...to({ kind: 'new', create: { cwd: shop } }) })).toMatchObject({ ok: true, value: { id: reminder } })
    await f.settled()
    expect(titles(await f.service.stored())).toEqual(['Outside', 'Report'])
    expect((await f.remote.stored()).map(({ target }) => target)).toEqual([{ kind: 'new', create: { cwd: there } }])
  })

  it('reads the last known list without the server, and changes nothing there', async () => {
    const f = await away()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    f.engine.leave()
    await f.settled()
    expect((await f.list()).map(({ title }) => title).sort()).toEqual(['Outside', 'Reminder', 'Report'])
    const id = await idOf(f, 'Report')
    for (const [endpoint, request] of [
      ['run', { id }], ['history', { id }], ['edit', { id, action: 'delete' }], ['edit', { id, action: 'update', patch: { target: writing } }],
    ] as const) expect(await f.call(endpoint, request)).toEqual(unreachable)
    expect(titles(f.projects.schedules().map(({ task }) => task))).toEqual(['Reminder', 'Report'])
  })

  it('deletes the ended schedules of both sides', async () => {
    const f = await away()
    const end = async (service: ScheduleService, title: string) => {
      const task = (await service.stored()).find(({ record }) => record.title === title)!
      await service.drop(task)
      await service.adopt({ ...task, status: 'ended' })
    }
    await end(f.remote, 'Report')
    await end(f.service, 'Outside')
    await f.settled()
    expect(await f.call('deleteInactive')).toEqual({ ok: true, value: { deleted: 2 } })
    expect((await f.list()).map(({ title }) => title)).toEqual(['Reminder'])
    expect(titles(await f.remote.stored())).toEqual(['Reminder'])
  })

  it('receives a failure of this computer unchanged', async () => {
    const f = await away()
    const failure = { ok: false as const, error: { code: 'gateway/internal', message: 'broken', details: {} } }
    for (const endpoint of ['schedule/catalog', 'schedule/deleteInactive']) {
      expect(await f.relays.calls!.invoke({ endpoint, payload: { args: {} }, signal, resources: [] }, async () => failure)).toEqual(failure)
    }
  })

  it('is told which schedules of a server write to a conversation, and stops them with it', async () => {
    const f = await away()
    const activity = () => f.ctx.waterfall('workspace/session-activity', { sessionId: main }, async () => [{ kind: 'jobs', items: [] } as never])
    expect(await activity()).toEqual([
      { kind: 'schedule', items: [{ id: await idOf(f, 'Reminder'), label: 'Reminder' }] }, { kind: 'jobs', items: [] },
    ])
    await f.ctx.parallel('workspace/session-stop', { sessionId: main })
    expect((await f.list()).map(({ title }) => title).sort()).toEqual(['Outside', 'Report'])
    await f.settled()
    expect(await activity()).toEqual([{ kind: 'jobs', items: [] }])
    expect(titles(await f.remote.stored())).toEqual(['Report'])
    expect(f.projects.schedules()).toHaveLength(1)
  })
})

describe('a conversation that a schedule creates on a server', () => {
  const appears = (f: Awaited<ReturnType<typeof away>>, id: SessionId, cwd = there) => {
    f.engine.transfer.add(id, ['scheduled', 'answer', 'more'])
    f.engine.socket.say('$events', { type: 'emit', event: 'api-session/added', args: [row(id, { cwd, updatedAt: 9 })] })
  }

  it('is shown here in its project, comes back with it, and is not shown again once deleted', async () => {
    const f = await away()
    f.engine.socket.say('session/control', { type: 'projection', sessionId: born, seq: 2, changes: [{ key: 'title', val: 'Report' }] })
    // It waits for an answer since before this computer heard of it.
    const question = { type: 'waterfall', event: 'user-question/request', eventId: 'q1', agentId: born }
    f.engine.socket.say('$events', question)
    appears(f, born)
    appears(f, 'session-of-another-computer' as SessionId, '/root/blog')
    await vi.waitFor(() => { expect(f.workspaces[0]?.sessionIds).toContain(born) })
    expect(f.transfer.texts(born)).toEqual(['scheduled', 'answer', 'more'])
    expect(f.transfer.placeOf(born)).toEqual({ place: one, directory: there })
    expect(f.controlled).toContainEqual(expect.objectContaining({ sessionId: born }))
    expect(f.announced).toContainEqual({ type: 'emit', event: 'api-session/added', args: [row(born, { cwd: there, updatedAt: 9 })] })
    expect(f.announced.at(-1)).toEqual(question)
    expect([...f.transfer.logs.keys()]).not.toContain('session-of-another-computer')

    await f.change(null)
    await vi.waitFor(() => { expect(f.transfer.placeOf(born)).toBeUndefined() })
    // It may do here what any new conversation may, whatever the server allowed.
    expect(f.transfer.logs.get(born)?.events.at(-1)?.data).toEqual({ mode: 'of a new conversation' })
    await f.ctx.workspaceRegistry.deleteSession(born, {})
    f.engine.socket.say('$events', { type: 'emit', event: 'api-session/activity', args: [born, 10] })
    await f.settled()
    expect(f.transfer.logs.has(born)).toBe(false)
  })

  it('stays there while its project is not in the list here', async () => {
    const f = await away()
    const [project] = f.workspaces.splice(0, 1)
    appears(f, born)
    await vi.waitFor(() => { expect(f.transfer.texts(born)).toHaveLength(3) })
    await f.settled()
    expect(f.announced).not.toContainEqual(expect.objectContaining({ args: [expect.objectContaining({ sessionId: born })] }))
    f.workspaces.push(project!)
    f.engine.socket.terminate()
    await vi.waitFor(() => { expect(project?.sessionIds).toContain(born) }, 5_000)
  })

  it('arrives in full after an interruption, unless it was deleted there', async () => {
    const gone = 'session-gone' as SessionId
    const f = await fixture(async ({ transfer, projects, engine }) => {
      await projects.claim(shop, one)
      await projects.update(shop, { directory: there, away: true })
      for (const id of [born, gone]) await transfer.mark(id, { place: one, directory: there })
      engine.transfer.add(born, ['scheduled', 'answer'])
      engine.answers['session/list'] = () => ({ items: [] })
    })
    await vi.waitFor(() => { expect(f.workspaces[0]?.sessionIds).toContain(born) })
    await vi.waitFor(() => { expect(f.transfer.away().map(([id]) => id)).toEqual([born]) })
    expect(f.transfer.texts(born)).toEqual(['scheduled', 'answer'])
    expect(f.warn).not.toHaveBeenCalled()
  })

  it('arrives before the schedule that goes on writing to it', async () => {
    const f = await away()
    f.engine.transfer.add(born, ['scheduled'])
    const copying = Promise.withResolvers<undefined>()
    f.engine.answers['sessionTransfer/read'] = async ({ sessionId, offset }) => {
      await copying.promise
      return f.engine.transfer.read(sessionId as SessionId, offset as number)
    }
    f.engine.socket.say('$events', { type: 'emit', event: 'api-session/added', args: [row(born, { cwd: there })] })
    await create(f.remote, 'Follow up', { kind: 'session', sessionId: born })
    const asked = f.engine.calls.length
    await vi.waitFor(() => { expect(f.engine.calls.slice(asked).map(([endpoint]) => endpoint)).toContain('schedule/catalog') })
    copying.resolve(undefined)
    await f.settled()
    expect((await f.list()).map(({ title }) => title)).toContain('Follow up')
    await f.change(null)
    expect(titles(await f.service.stored())).toEqual(['Follow up', 'Outside', 'Reminder', 'Report'])
    expect(f.workspaces[0]?.sessionIds).toContain(born)
  })
})

describe('an interruption', () => {
  const placedIn = (task: ScheduleStoredTask, phase: CloudSchedule['phase']): CloudSchedule =>
    ({ server: one, path: shop, directory: there, phase, task })
  const project = async (projects: CloudProjects, isAway: boolean) => {
    await projects.claim(shop, one)
    await projects.update(shop, { directory: there, away: isAway })
  }
  const named = (task: ScheduleStoredTask): ScheduleStoredTask => ({ ...task, target: { kind: 'new', create: { cwd: there } } })

  it.each([
    ['before it left this computer', true, false], ['after it left this computer', false, false], ['after the server had it', false, true],
  ])('is finished when a schedule was going %s', async (_when, here, arrived) => {
    const f = await fixture(async ({ service, projects, engine }) => {
      await create(service, 'Report', inProject as never)
      const [task] = await service.stored()
      await project(projects, true)
      await projects.keepSchedule(placedIn(task!, 'going'))
      if (!here) await service.drop(task!)
      if (arrived) await engine.schedule!.adopt(named(task!))
    })
    await vi.waitFor(() => { expect(f.projects.schedules()).toMatchObject([{ phase: 'there' }]) })
    expect([titles(await f.service.stored()), titles(await f.remote.stored())]).toEqual([[], ['Report']])
  })

  it.each([
    ['going', false], ['returning', false], ['returning', true], ['there', true],
  ] as const)('is finished when a schedule was %s and its project is back (%s)', async (phase, arrived) => {
    const f = await fixture(async ({ service, projects, engine }) => {
      await create(service, 'Report', inProject as never)
      const [task] = await service.stored()
      await project(projects, false)
      await projects.keepSchedule(placedIn(task!, phase))
      await service.drop(task!)
      if (arrived) await engine.schedule!.adopt(named(task!))
    })
    await vi.waitFor(() => { expect(f.projects.schedules()).toEqual([]) })
    expect([titles(await f.service.stored()), titles(await f.remote.stored())]).toEqual([['Report'], []])
  })

  it('does not hold a schedule when the project came back without its server, which forgets it later', async () => {
    const f = await away()
    await create(f.service, 'Later', { kind: 'new_once', create: { cwd: shop } } as never, main)
    await f.settled()
    const later = async (service: ScheduleService) => (await service.stored()).find(({ record }) => record.title === 'Later')
    const there = await later(f.remote)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    f.engine.leave()
    await f.settled()
    await f.change(null, { copied: true })
    expect(titles(await f.service.stored())).toEqual(['Later', 'Outside', 'Reminder', 'Report'])
    expect(titles(await f.remote.stored())).toEqual(['Later', 'Reminder', 'Report'])
    // The server may have used the conversation that it reserved.
    const reserved = (await later(f.service))?.target
    expect(reserved).toEqual({ kind: 'new_once', sessionId: expect.stringMatching(/^session-/) as string, create: { cwd: shop } })
    expect(reserved).not.toMatchObject({ sessionId: (there?.target as { sessionId: SessionId }).sessionId })
    expect((await later(f.service))?.involvedSessionIds).toEqual([main, (reserved as { sessionId: SessionId }).sessionId])
    expect((await f.list()).map(({ title }) => title).sort()).toEqual(['Later', 'Outside', 'Reminder', 'Report'])
    f.engine.down = undefined
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(async () => { expect(await f.remote.stored()).toEqual([]) })
    await vi.waitFor(() => { expect(f.projects.schedules()).toEqual([]) })
    expect(titles(await f.service.stored())).toEqual(['Later', 'Outside', 'Reminder', 'Report'])
  })

  it('sends nothing to a server that must still forget what it had', async () => {
    const f = await fixture(async ({ service, projects, engine }) => {
      await create(service, 'Report', inProject as never)
      const [task] = await service.stored()
      await project(projects, true)
      await projects.keepSchedule(placedIn(task!, 'left'))
      await engine.schedule!.adopt(named({ ...task!, record: { ...task!.record, title: 'Older' } }))
      engine.answers['schedule/drop'] = () => { throw new RemoteError('gateway/bad-request', 'not now', {}) }
    })
    await vi.waitFor(() => { expect(f.warn).toHaveBeenCalled() })
    await f.settled()
    expect([titles(await f.service.stored()), titles(await f.remote.stored())]).toEqual([['Report'], ['Older']])
    expect(await f.cloud.address((await f.service.stored())[0]!.record.id, 'read', signal)).toEqual({ state: 'waiting' })
    delete f.engine.answers['schedule/drop']
    f.cloud.schedules.sync()
    await f.settled()
    expect([titles(await f.service.stored()), titles(await f.remote.stored())]).toEqual([[], ['Report']])
  })

  it('sends what is stored here when a schedule changed on its way out', async () => {
    const f = await fixture(async ({ service, projects }) => {
      await create(service, 'Report', inProject as never)
      const [task] = await service.stored()
      await project(projects, true)
      await projects.keepSchedule(placedIn({ ...task!, record: { ...task!.record, title: 'Older' } }, 'going'))
    })
    await vi.waitFor(() => { expect(f.projects.schedules()).toMatchObject([{ phase: 'there' }]) })
    expect(titles(await f.remote.stored())).toEqual(['Report'])
  })
})
