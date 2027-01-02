/** Requests to the address of an automation start it once, also when one of the two sides restarts. */
import type { ScheduleId, WebRequest, WebRequestOutcome } from '@deepseek-ai/dsh-schedule/client'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { startByAddress } from '../src/hooks.ts'
import { base } from './base.ts'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  onTestFinished(() => { vi.useRealTimers() })
})

const event = (order: number, task = 'orders', body: string | null = Buffer.from(String(order)).toString('base64')) => ({
  id: `e${order}`, task, order, receivedAt: '2027-01-01T12:00:00Z', contentType: 'text/plain', headers: { 'x-event': 'paid' }, body,
})

async function fixture() {
  const offers: (number | JsonValue[])[] = []
  let waiting: ((offer: number | JsonValue[]) => void) | undefined
  let told = 204
  const { ctx, received, server } = await base(async ({ method }) => {
    if (method !== 'GET') return [told]
    const offer = offers.shift() ?? await new Promise<number | JsonValue[]>((resolve) => { waiting = resolve })
    return typeof offer === 'number' ? [offer] : [200, { events: offer }]
  })
  const warn = vi.spyOn(ctx.logger, 'warn').mockReturnValue(undefined)
  const receive = vi.fn<(id: ScheduleId, requests: readonly WebRequest[]) => Promise<WebRequestOutcome>>(
    async (_id, requests) => ({ kind: 'started', count: requests.length }))
  ctx.provide('schedule', { receive } as never)
  const offer = (value: number | JsonValue[]): void => {
    if (waiting === undefined) offers.push(value)
    else waiting(value)
    waiting = undefined
  }
  const settled = () => received.filter(({ method, path }) => method === 'DELETE' && path.includes('/events/')).map(({ path }) => path.split('/').at(-1))
  const calls = () => receive.mock.calls.map(([id, requests]) => [id, requests.map(({ body }) => Buffer.from(body).toString())])
  const asked = () => received.filter(({ method }) => method === 'GET').map(({ path }) => path)
  return {
    ctx, server, received, receive, offer, settled, calls, asked, warn,
    tellWith: (code: number) => { told = code }, start: () => { startByAddress(ctx, server) },
  }
}

const soon = (check: () => void): Promise<void> => vi.waitFor(check)

it('starts each automation with its own requests, oldest first', async () => {
  const f = await fixture()
  f.offer([event(1), event(2, 'other'), event(3), event(4, 'other', null)])
  f.start()
  await soon(() => { expect(f.settled()).toHaveLength(4) })
  expect(f.calls()).toEqual([['orders', ['1', '3']], ['other', ['2', '']]])
  expect(f.receive.mock.calls[0]?.[1][0]).toMatchObject({ receivedAt: '2027-01-01T12:00:00.000Z', contentType: 'text/plain', headers: { 'x-event': 'paid' } })
  expect(f.settled()).toEqual(expect.arrayContaining(['e1', 'e2', 'e3', 'e4']))
  await soon(() => { expect(f.asked()).toEqual(['/v1/hooks/events?after=0', '/v1/hooks/events?after=4']) })
})

it('keeps the requests of a busy automation and gives them together', async () => {
  const f = await fixture()
  f.receive.mockResolvedValueOnce({ kind: 'later' })
  f.offer([event(1)])
  f.start()
  await soon(() => { expect(f.receive).toHaveBeenCalledOnce() })
  f.receive.mockResolvedValueOnce({ kind: 'started', count: 1 })
  f.offer([event(2)])
  await soon(() => { expect(f.settled()).toEqual(['e1']) })
  vi.advanceTimersByTime(5_000)
  await soon(() => { expect(f.settled()).toEqual(['e1', 'e2']) })
  expect(f.calls()).toEqual([['orders', ['1']], ['orders', ['1', '2']], ['orders', ['2']]])
})

it('never delivers the same automation twice at once', async () => {
  const f = await fixture()
  const outcome = Promise.withResolvers<WebRequestOutcome>()
  f.receive.mockReturnValueOnce(outcome.promise)
  f.offer([event(1)])
  f.start()
  await soon(() => { expect(f.receive).toHaveBeenCalledOnce() })
  vi.advanceTimersByTime(20_000)
  outcome.resolve({ kind: 'discarded' })
  await soon(() => { expect(f.settled()).toEqual(['e1']) })
  expect(f.receive).toHaveBeenCalledOnce()
})

it('tries a failed delivery again for an hour', async () => {
  const f = await fixture()
  f.receive.mockRejectedValue(new Error('archived'))
  f.offer([event(1)])
  f.start()
  await soon(() => { expect(f.warn).toHaveBeenCalledWith('verboo server: automation "orders" could not be started: Error: archived') })
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(f.settled()).toEqual([])
  vi.setSystemTime(Date.now() + 3_600_000)
  vi.advanceTimersByTime(5_000)
  await soon(() => { expect(f.settled()).toEqual(['e1']) })
})

it('delivers nothing twice when the base system restarts', async () => {
  const f = await fixture()
  f.tellWith(503)
  f.offer([event(1)])
  f.start()
  await soon(() => { expect(f.settled()).toEqual(['e1']) })
  f.offer(503)
  f.tellWith(204)
  f.offer([{ ...event(1), order: 900 }, { ...event(1), order: 901 }])
  vi.advanceTimersByTime(5_000)
  // It hears the outcome with the next look, and asks for more a while after it restarted.
  await vi.waitFor(() => { expect(f.settled().length).toBeGreaterThan(3) }, { timeout: 8_000 })
  expect(f.receive).toHaveBeenCalledOnce()
}, 15_000)

it('remembers only the last thousand requests', async () => {
  const f = await fixture()
  // A thousand connections say nothing more here, and they slow down the specs that run beside this one.
  const told = vi.spyOn(f.server, 'requestSettled').mockResolvedValue(undefined)
  f.receive.mockResolvedValueOnce({ kind: 'later' })
  f.offer(Array.from({ length: 1_002 }, (_, index) => event(index + 1)))
  f.start()
  await soon(() => { expect(f.receive).toHaveBeenCalledOnce() })
  f.offer([event(1, 'orders'), event(1_003)])
  await soon(() => { expect(told).toHaveBeenCalledTimes(1_003) })
  f.offer([{ ...event(1), order: 2_000 }, { ...event(1_003), order: 2_001 }])
  await soon(() => { expect(f.receive).toHaveBeenCalledTimes(3) })
  expect(f.calls()[2]).toEqual(['orders', ['1']])
})

it('closes the address of a deleted automation', async () => {
  const f = await fixture()
  f.start()
  await soon(() => { expect(f.asked()).toHaveLength(1) })
  f.ctx.emit('schedule/deleted', ['orders' as ScheduleId])
  await soon(() => { expect(f.received.at(-1)).toEqual({ method: 'DELETE', path: '/v1/hooks/orders', body: '' }) })
  f.tellWith(502)
  f.ctx.emit('schedule/deleted', ['orders' as ScheduleId])
  await soon(() => { expect(f.warn).toHaveBeenCalledWith(expect.stringContaining('stays open')) })
})

it('stops while it waits and while it delivers', async () => {
  const f = await fixture()
  f.receive.mockImplementation(() => new Promise((_resolve, reject) => { setTimeout(() => { reject(new Error('stopping')) }, 50) }))
  f.offer([event(1)])
  f.start()
  await soon(() => { expect(f.receive).toHaveBeenCalledOnce() })
  await f.ctx.fiber.dispose()
  await new Promise(resolve => setTimeout(resolve, 80))
  expect(f.warn).not.toHaveBeenCalled()
  expect(f.settled()).toEqual([])
})
