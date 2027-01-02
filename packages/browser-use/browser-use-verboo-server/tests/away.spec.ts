/** The base system hears how turns ended and who waits for the user, and nothing of what was said. */
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { reportConversations } from '../src/away.ts'
import { base } from './base.ts'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  onTestFinished(() => { vi.useRealTimers() })
})

async function fixture() {
  let status = 204
  const { ctx, received, server } = await base(() => [status])
  const warn = vi.spyOn(ctx.logger, 'warn').mockReturnValue(undefined)
  const headers = new Map<string, { origin?: 'subagent'; parentSession?: string }>([
    ['child', { origin: 'subagent', parentSession: 'talk' }], ['orphan', { origin: 'subagent' }], ['talk', {}],
  ])
  const pending: { event: string; agentId: string }[] = []
  ctx.provide('typertGateway', { getPendingRemoteEvents: () => pending } as never)
  ctx.provide('sessions', { get: (id: string) => headers.has(id) ? { header: headers.get(id) } : undefined } as never)
  reportConversations(ctx, server)
  const end = (id: string, kind: string, origin?: 'subagent'): void => {
    const event = { type: 'turn/end', data: { reason: { kind } } } as SessionEvent
    ctx.emit('session/event', { id: id as SessionId, header: { origin } } as Session, event)
  }
  const look = async (reports: number) => {
    vi.advanceTimersByTime(5_000)
    await vi.waitFor(() => { expect(received).toHaveLength(reports) })
    // The answer settles after the request arrived.
    await new Promise(resolve => setTimeout(resolve, 20))
    return received.slice(-1).map(({ method, path, body }) => ({ method, path, ...JSON.parse(body) as object }))[0]
  }
  const report = (conversations: Record<string, string>) => ({ method: 'POST', path: '/v1/conversations', conversations })
  return { ctx, received, pending, end, look, report, warn, fail: (code: number) => { status = code } }
}

it('reports how each turn of the user ended', async () => {
  const f = await fixture()
  f.end('one', 'completed')
  f.end('two', 'error')
  f.end('three', 'max-tokens')
  f.end('four', 'aborted')
  f.end('talk', 'completed', 'subagent')
  f.ctx.emit('session/event', { id: 'five', header: {} } as Session, { type: 'turn/start', data: { turn: 1 } } as SessionEvent)
  expect(await f.look(1)).toEqual(f.report({ one: 'finished', two: 'failed', three: 'finished' }))
  await f.look(1)
})

it('reports who waits for the user, and that it is over', async () => {
  const f = await fixture()
  f.pending.push({ event: 'approval/request', agentId: 'child' }, { event: 'user-questions/request', agentId: 'orphan' }, { event: 'x', agentId: 'new' })
  expect(await f.look(1)).toEqual(f.report({ talk: 'waiting', orphan: 'waiting', new: 'waiting' }))
  await f.look(1)
  f.pending.splice(0)
  f.end('new', 'completed')
  expect(await f.look(2)).toEqual(f.report({ talk: 'working', orphan: 'working', new: 'finished' }))
})

it('sends again what the base system did not take, with what changed since', async () => {
  const f = await fixture()
  f.fail(503)
  f.pending.push({ event: 'x', agentId: 'talk' })
  await f.look(1)
  expect(f.warn).toHaveBeenCalledWith(expect.stringContaining('could not be reported yet: Error: The base system answered 503.'))
  f.pending.splice(0)
  f.end('one', 'completed')
  f.fail(204)
  expect(await f.look(2)).toEqual(f.report({ talk: 'working', one: 'finished' }))
})

it('sends one report at a time and keeps what changes meanwhile', async () => {
  const f = await fixture()
  f.end('one', 'completed')
  f.end('two', 'completed')
  vi.advanceTimersByTime(5_000)
  f.end('one', 'error')
  vi.advanceTimersByTime(5_000)
  await vi.waitFor(() => { expect(f.received).toHaveLength(1) })
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(await f.look(2)).toEqual(f.report({ one: 'failed' }))
})

it('stops with the engine, without a warning', async () => {
  const f = await fixture()
  f.end('one', 'completed')
  vi.advanceTimersByTime(5_000)
  await f.ctx.fiber.dispose()
  vi.advanceTimersByTime(60_000)
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(f.received.length).toBeLessThan(2)
  expect(f.warn).not.toHaveBeenCalled()
})
