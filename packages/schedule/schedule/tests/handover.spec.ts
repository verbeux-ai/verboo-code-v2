/** Tasks that another Host delivers: what this Host then leaves alone, and how a task goes from one Host to the other. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { createAfterScheduleRecord, createEveryScheduleRecord, ScheduleId } from '../src/domain.ts'
import type { ScheduleTask } from '../src/storage.ts'
import type { ScheduleStoredTask } from '../src/types.ts'
import { agentFor, boundTask, harness, seededTask, seedTasks, taskTable, type HarnessAgent } from './harness.ts'

const original = SessionId('original')
const id = ScheduleId('task')
const active: Awaited<ReturnType<typeof harness>>[] = []
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime('2026-09-16T00:00:00Z') })
afterEach(async () => {
  await Promise.all(active.splice(0).map(test => test.ctx.fiber.dispose()))
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const every = (task = id) => createEveryScheduleRecord(task, 'Do work', 60, Date.now(), 'Task')

/** A Host with these tasks, whose Sessions exist once they are created. */
async function host(...tasks: ScheduleTask[]) {
  const test = await harness({ beforeService: (_ctx, facility) => seedTasks(facility, tasks) })
  active.push(test)
  const agents = new Map<string, HarnessAgent>()
  const agent = (session: string) => {
    const found = agents.get(session) ?? agentFor(test.ctx, session)
    agents.set(session, found)
    return found
  }
  test.resolve.mockImplementation(async session => ({ agent: agent(session) }))
  return { ...test, agent }
}

/** Send a value as the connection between two Hosts does. */
const sent = (task: ScheduleStoredTask) => JSON.parse(JSON.stringify(task)) as ScheduleStoredTask

describe('a task that another Host delivers', () => {
  it('is neither timed nor run here, and is delivered here again afterwards', async () => {
    const test = await host(boundTask(original, every()))
    const timers = vi.spyOn(globalThis, 'setTimeout')
    let away = true
    const forget = test.service.registerElsewhere(task => away && task.record.id === id)
    await vi.advanceTimersByTimeAsync(180_000)
    expect(await test.service.run({ id })).toEqual({ id, code: 'schedule_execution_pending' })
    expect(test.agent('original').followup).not.toHaveBeenCalled()
    expect(timers.mock.calls.filter(([, delay]) => delay === 0)).toEqual([])
    expect(await test.service.catalog()).toEqual([expect.objectContaining({ id, status: 'active' })])

    away = false
    test.service.recheck()
    await vi.advanceTimersByTimeAsync(0)
    expect(test.agent('original').followup).toHaveBeenCalledOnce()
    away = true
    await vi.advanceTimersByTimeAsync(120_000)
    expect(test.agent('original').followup).toHaveBeenCalledOnce()
    forget()
    await vi.advanceTimersByTimeAsync(0)
    expect(test.agent('original').followup).toHaveBeenCalledTimes(2)
  })

  it('leaves a reserved exit in place when nothing is stored', async () => {
    const test = await host()
    await vi.advanceTimersByTimeAsync(0)
    const gate = test.ctx.agents.exitAdmission
    gate.registerRequired('jobs', () => 'idle')
    const reservation = gate.tryReserve()
    if (reservation.kind !== 'reserved') throw new Error(`expected idle: ${reservation.kind}`)
    test.service.recheck()
    await vi.advanceTimersByTimeAsync(0)
    expect(gate.commit(reservation.id)).toBe(true)
  })

  it('can be forgotten or checked again after the service stopped', async () => {
    const test = await host(boundTask(original, every()))
    const forget = test.service.registerElsewhere(() => true)
    await test.ctx.fiber.dispose()
    expect(() => { test.service.recheck() }).not.toThrow()
    expect(forget).not.toThrow()
  })
})

describe('a task that goes to another Host', () => {
  it('keeps its identity, its next occurrence and its deliveries, and nobody is told that it changed', async () => {
    const [here, there] = [await host(boundTask(original, every())), await host()]
    await vi.advanceTimersByTimeAsync(60_000)
    here.agent('original').inject.mockClear()
    const [task] = await here.service.stored()
    expect(task?.deliveryHistory.records).toHaveLength(1)
    const changed = [vi.fn(), vi.fn()]
    here.ctx.on('schedule/changed', changed[0]!)
    there.ctx.on('schedule/changed', changed[1]!)

    expect(await here.service.drop(sent(task!))).toBe('dropped')
    expect(await here.service.drop(sent(task!))).toBe('missing')
    await there.service.adopt(sent(task!))
    expect(await here.service.stored()).toEqual([])
    expect(await there.service.stored()).toEqual([task])
    expect(changed.map(listener => listener.mock.calls.length)).toEqual([1, 1])

    await vi.advanceTimersByTimeAsync(60_000)
    expect(here.agent('original').followup).toHaveBeenCalledOnce()
    expect(there.agent('original').followup).toHaveBeenCalledOnce()
    expect([here, there].flatMap(({ agent }) => agent('original').inject.mock.calls)).toEqual([])
  })

  it('stays when anything about it changed since it was read', async () => {
    const test = await host(boundTask(original, every()))
    const [task] = await test.service.stored()
    await test.service.edit({ id, action: 'update', patch: { title: 'Renamed' } })
    expect(await test.service.drop(sent(task!))).toBe('changed')
    const reserved = { ...taskTable(test.ctx).get(id)!, pendingDelivery: { targetSessionId: SessionId('reserved') } }
    const [renamed] = await test.service.stored()
    await taskTable(test.ctx).put(id, reserved)
    expect(await test.service.drop(sent(renamed!))).toBe('changed')
    expect(taskTable(test.ctx).get(id)).toEqual(reserved)
  })

  it('is stored once, and only when it is a task', async () => {
    const test = await host(boundTask(original, every()))
    const [task] = await test.service.stored()
    await test.service.adopt({ ...task!, record: { ...task!.record, title: 'Older' } })
    expect(await test.service.stored()).toEqual([task])
    await expect(test.service.adopt({ ...task!, record: { ...task!.record, id: ScheduleId('other'), title: ' ' } }))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
    expect(await test.service.stored()).toEqual([task])
  })
})

describe('defaults kept with a task of another computer', () => {
  const zone = { timeZone: 'America/Sao_Paulo' }
  const source = (agent: HarnessAgent) => agent.followup.mock.calls.map(([message]) => message.source)

  it('decide what a created Session may do and the zone of its messages', async () => {
    const record = createAfterScheduleRecord(id, 'Do work', 1, Date.now(), 'Task')
    const test = await host(seededTask(record, { kind: 'new_once', sessionId: original, create: {} }, {
      defaults: { permissionPreset: 'danger-full-access', ...zone },
    }))
    const set = vi.fn()
    test.ctx.provide('permissionPresets', { set } as never)
    let created = false
    test.createSession.mockImplementation(async () => { created = true; return { sessionId: original } })
    test.resolve.mockImplementation(async sessionId => created ? { agent: test.agent(sessionId) }
      : { error: new RemoteError('session/not-found', 'missing', { sessionId }) })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(source(test.agent('original'))).toEqual([{ kind: 'schedule', clientTimeZone: 'America/Sao_Paulo' }])
    expect(set).toHaveBeenCalledExactlyOnceWith(test.agent('original').session, 'danger-full-access')
    expect((await test.service.stored())[0]?.defaults).toEqual({ permissionPreset: 'danger-full-access', ...zone })
  })

  it('do not keep a created Session from its message when they cannot be applied', async () => {
    const record = createAfterScheduleRecord(id, 'Do work', 1, Date.now(), 'Task')
    const test = await host(seededTask(record, { kind: 'new', create: {} }, { defaults: { permissionPreset: 'gone' } }))
    test.ctx.provide('permissionPresets', { set: () => { throw new Error('unknown preset') } } as never)
    const warn = vi.spyOn(test.ctx.logger, 'warn').mockImplementation(() => undefined)
    const created = new Set<string>()
    test.createSession.mockImplementation(async ({ sessionId }) => { created.add(sessionId!); return { sessionId: sessionId! } })
    test.resolve.mockImplementation(async sessionId => created.has(sessionId) ? { agent: test.agent(sessionId) }
      : { error: new RemoteError('session/not-found', 'missing', { sessionId }) })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(source(test.agent([...created][0]!))).toEqual([{ kind: 'schedule' }])
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('unknown preset'))
  })

  it('leave the message without a zone when its tasks do not agree on one', async () => {
    const other = ScheduleId('other')
    const test = await host(
      boundTask(original, every(), { defaults: zone }), boundTask(original, every(other), { defaults: { timeZone: 'UTC' } }),
    )
    await vi.advanceTimersByTimeAsync(60_000)
    expect(source(test.agent('original'))).toEqual([{ kind: 'schedule' }])
  })
})
