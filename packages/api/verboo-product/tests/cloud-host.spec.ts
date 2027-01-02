/** What this computer follows on one server, with the server kept in memory. */
import type { SessionControlFrame, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/types'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { WebSocket } from 'ws'
import { CloudHost, type CloudHostOwner, type EventFrame } from '../src/cloud-host.ts'
import { CloudUnreachable } from '../src/cloud-link.ts'
import { Engine, EngineLink, row } from './cloud-fixture.ts'

const given = 'session-given' as SessionId
const child = 'session-child' as SessionId
const foreign = 'session-of-another-computer' as SessionId
const signal = new AbortController().signal

afterEach(() => { vi.useRealTimers() })

function fixture(prepare: (engine: Engine, link: EngineLink) => void = () => undefined) {
  const engine = new Engine()
  engine.rows = [row(given), row(child, { parentSessionId: given }), row(foreign)]
  const link = new EngineLink(engine)
  prepare(engine, link)
  const owner = {
    gave: vi.fn<CloudHostOwner['gave']>((id, place) => id === given && place === 'one'),
    connected: vi.fn<CloudHostOwner['connected']>(),
    lost: vi.fn<CloudHostOwner['lost']>(),
    changed: vi.fn<CloudHostOwner['changed']>(),
    announce: vi.fn<CloudHostOwner['announce']>(),
    control: vi.fn<CloudHostOwner['control']>(),
    grew: vi.fn<CloudHostOwner['grew']>(),
    idle: vi.fn<CloudHostOwner['idle']>(),
    scheduled: vi.fn<CloudHostOwner['scheduled']>(),
    appeared: vi.fn<CloudHostOwner['appeared']>(),
    warn: vi.fn<CloudHostOwner['warn']>(),
  }
  const host = new CloudHost('one', link, owner)
  onTestFinished(() => host.close())
  return { engine, link, owner, host }
}

/** Connect, and forget what the connection itself announced. */
async function connected() {
  const f = fixture()
  await f.host.reachable()
  f.owner.announce.mockClear()
  return f
}

const added = (summary: SessionSummary): EventFrame => ({ type: 'emit', event: 'api-session/added', args: [summary] })
const question = (eventId: string, agentId: SessionId): EventFrame => ({ type: 'waterfall', event: 'user-question/request', eventId, agentId })
/** Let everything that was already said be heard. */
const settled = () => new Promise<void>((resolve) => { setImmediate(resolve) })

describe('a server that answers', () => {
  it('shows the conversations it was given and their subagents', async () => {
    const f = fixture()
    expect([f.host.state, f.host.connected]).toEqual(['connecting', undefined])
    await f.host.ready(signal)
    expect(f.host.state).toBe('ready')
    expect(f.owner.changed).toHaveBeenCalledOnce()
    expect(f.owner.connected).toHaveBeenCalledExactlyOnceWith(f.host)
    expect(f.owner.announce.mock.calls).toEqual([[added(row(given))], [added(row(child, { parentSessionId: given }))]])
    expect([...f.host.rows.keys()]).toEqual([given, child, foreign])
    expect([given, child, foreign].map(id => f.host.follows(id))).toEqual([true, true, false])
  })

  it('answers calls and requests, and turns a refusal into an error only for this computer', async () => {
    const f = await connected()
    f.engine.answers['sessionTransfer/describe'] = () => { throw new RemoteError('gateway/bad-request', 'refused', {}) }
    f.engine.answers['sessionTransfer/working'] = ({ id }) => [id]
    const refused = { ok: false, error: { code: 'gateway/bad-request', message: 'refused', details: {} } }
    expect(await f.host.call('sessionTransfer/describe', { args: {} }, signal)).toEqual(refused)
    await expect(f.host.ask('sessionTransfer/describe', {})).rejects.toMatchObject({ code: 'gateway/bad-request', message: 'refused' })
    expect(await f.host.ask('sessionTransfer/working', { id: 'a' })).toEqual(['a'])
    expect(await (await f.host.fetch(new Request('http://localhost/api/file'))).text()).toBe('from the server')
  })

  it('keeps its list as the server announces, and passes on what concerns this computer', async () => {
    const f = await connected()
    const emit = (event: string, ...args: unknown[]): EventFrame => ({ type: 'emit', event, args })
    const mine = [
      emit('api-session/added', row(child, { parentSessionId: given, updatedAt: 2 })), emit('api-session/status', given, true),
      emit('api-session/activity', given, 7), emit('api-session/turn-completed', given),
    ]
    const others = [
      emit('api-session/added', row(foreign, { updatedAt: 3 })), emit('api-session/status', 'session-unknown', true),
      emit('api-session/activity', 'session-unknown', 7), emit('api-session/removed', given), emit('workspace/changed', given), { type: 'a-later-type' },
      emit('schedule/changed'),
    ]
    f.engine.socket.say('$events', ...others, ...mine)
    await vi.waitFor(() => { expect(f.owner.announce.mock.calls).toEqual(mine.map(frame => [frame])) })
    expect([...f.host.rows.values()]).toEqual([
      row(given, { running: true, updatedAt: 7 }), row(child, { parentSessionId: given, updatedAt: 2 }), row(foreign, { updatedAt: 3 }),
    ])
    expect(f.owner.appeared.mock.calls).toEqual([[f.host, foreign], [f.host, 'session-unknown'], [f.host, 'session-unknown']])
    expect(f.owner.scheduled).toHaveBeenCalledOnce()
    expect(f.owner.idle).not.toHaveBeenCalled()
    f.engine.socket.say('$events', emit('api-session/status', foreign, false))
    await vi.waitFor(() => { expect(f.owner.idle).toHaveBeenCalledExactlyOnceWith(f.host, foreign) })
    expect(f.owner.warn).not.toHaveBeenCalled()
  })

  it('keeps what the server announced while a list was on its way', async () => {
    const f = await connected()
    const late = Promise.withResolvers<{ items: SessionSummary[] }>()
    f.engine.answers['session/list'] = () => late.promise
    const reading = f.host.refresh()
    const started: EventFrame = { type: 'emit', event: 'api-session/status', args: [given, true] }
    f.engine.socket.say('$events', started)
    await vi.waitFor(() => { expect(f.owner.announce.mock.calls).toEqual([[started]]) })
    late.resolve({ items: [row(given), row(foreign)] })
    await reading
    expect([...f.host.rows.values()]).toEqual([row(given, { running: true }), row(foreign)])
    expect(f.owner.announce).toHaveBeenLastCalledWith(added(row(given, { running: true })))
  })

  it('passes on questions of its conversations and answers them as itself', async () => {
    const f = await connected()
    f.engine.socket.say('$events', { type: 'ready', clientId: 'client-9' }, question('q1', given), question('q2', foreign), question('q3', child))
    await vi.waitFor(() => { expect([...f.host.asked.keys()]).toEqual(['q1', 'q3']) })
    await f.host.answer({ eventId: 'q1', clientId: 'page', outcome: { kind: 'next' } }, signal)
    expect(f.engine.calls.at(-1)).toEqual(['$events/result', { eventId: 'q1', clientId: 'client-9', outcome: { kind: 'next' } }])
    f.engine.socket.say('$events', { type: 'cancel', eventId: 'q2' }, { type: 'cancel', eventId: 'q3' })
    await vi.waitFor(() => { expect(f.host.asked.size).toBe(0) })
    expect(f.owner.announce.mock.calls).toEqual([
      [question('q1', given)], [question('q3', child)], [{ type: 'cancel', eventId: 'q1' }], [{ type: 'cancel', eventId: 'q3' }],
    ])
  })

  it('asks what a conversation waited for before this computer followed it', async () => {
    const f = await connected()
    f.engine.socket.say('$events', question('q1', foreign), question('q2', foreign), { type: 'cancel', eventId: 'q2' }, question('q3', given))
    await vi.waitFor(() => { expect([...f.host.asked.keys()]).toEqual(['q3']) })
    f.host.askEarly()
    expect(f.owner.announce.mock.calls).toEqual([[question('q3', given)]])
    f.owner.gave.mockReturnValue(true)
    f.host.askEarly()
    f.host.askEarly()
    expect(f.owner.announce.mock.calls).toEqual([[question('q3', given)], [question('q1', foreign)]])
  })

  it('keeps a question open until the server has the answer', async () => {
    const f = await connected()
    f.engine.socket.say('$events', question('q1', given))
    await vi.waitFor(() => { expect(f.host.asked.size).toBe(1) })
    f.engine.answers['$events/result'] = () => { throw new CloudUnreachable('server_unreachable') }
    await expect(f.host.answer({ eventId: 'q1' }, signal)).rejects.toThrow('server_unreachable')
    expect([f.host.asked.size, f.owner.announce.mock.calls]).toEqual([1, [[question('q1', given)]]])
    f.engine.answers['$events/result'] = async () => {
      f.engine.socket.terminate()
      await vi.waitFor(() => { expect(f.owner.lost).toHaveBeenCalledOnce() })
      return 'received'
    }
    expect(await f.host.answer({ eventId: 'q1' }, signal)).toEqual({ ok: true, value: 'received' })
    expect(f.owner.announce.mock.calls.slice(1)).toEqual([[{ type: 'cancel', eventId: 'q1' }]])
  })

  it('hears what was said before the first list, unless that connection failed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const f = fixture((engine) => {
      engine.answers['session/list'] = async () => {
        const attempt = engine.sockets.length
        engine.socket.say('$events', question(`q${String(attempt)}`, child))
        engine.socket.say('session/control', { type: 'projection', sessionId: child, seq: attempt, changes: [] })
        await settled()
        if (attempt === 1) throw new Error('disk error')
        return { items: engine.rows }
      }
    })
    await expect(f.host.reachable()).rejects.toThrow('server_unreachable')
    expect([f.engine.socket.readyState, f.owner.announce.mock.calls]).toEqual([WebSocket.CLOSED, []])
    expect(f.owner.warn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'disk error' }))
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => { expect([...f.host.asked.keys()]).toEqual(['q2']) })
    expect(f.owner.control.mock.calls).toEqual([[{ type: 'projection', sessionId: child, seq: 2, changes: [] }]])
    expect(f.engine.sockets.map(({ readyState }) => readyState)).toEqual([WebSocket.CLOSED, WebSocket.OPEN])
  })

  it('keeps the observable values of every conversation, and ignores frames of a later version', async () => {
    const f = await connected()
    const title = (sessionId: SessionId, seq: number, val: string) => ({ type: 'projection', sessionId, seq, changes: [{ key: 'title', val }] })
    f.engine.socket.say('session/control',
      { type: 'baseline', value: { projections: { [given]: { asOfSeq: 1, values: { title: 'A', model: 'm' } }, [foreign]: { asOfSeq: 2, values: {} } } } },
      { type: 'a-later-type', sessionId: given }, title(given, 3, 'B'), title(foreign, 4, 'C'), title(child, 5, 'D'))
    f.engine.socket.say('sessionTransfer/changes', { sessionIds: [given, foreign] })
    await vi.waitFor(() => { expect(f.owner.grew).toHaveBeenCalledExactlyOnceWith(f.host, [given, foreign]) })
    expect(Object.fromEntries(f.host.projections)).toEqual({
      [given]: { asOfSeq: 3, values: { title: 'B', model: 'm' } }, [foreign]: { asOfSeq: 4, values: { title: 'C' } },
      [child]: { asOfSeq: 5, values: { title: 'D' } },
    })
    expect(f.owner.control.mock.calls).toEqual([
      [{ type: 'projection', sessionId: given, seq: 1, changes: [{ key: 'title', val: 'A' }, { key: 'model', val: 'm' }] }],
      [title(given, 3, 'B')], [title(child, 5, 'D')],
    ] as [SessionControlFrame][])
  })
})

describe('a server that stops answering', () => {
  it('is tried again, and what it asked is asked again by itself', async () => {
    const f = await connected()
    f.engine.socket.say('$events', question('q1', given))
    await vi.waitFor(() => { expect(f.host.asked.size).toBe(1) })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    f.engine.socket.terminate()
    await settled()
    expect(f.owner.lost).toHaveBeenCalledExactlyOnceWith(f.host)
    expect([f.host.state, f.host.connected, f.host.asked.size]).toEqual(['server_unreachable', undefined, 0])
    expect(f.owner.announce).toHaveBeenLastCalledWith({ type: 'cancel', eventId: 'q1' })
    await expect(f.host.call('session/state', { args: {} }, signal)).rejects.toEqual(new CloudUnreachable('server_unreachable', 'one'))
    const back = f.host.ready(signal)
    await vi.advanceTimersByTimeAsync(1_000)
    await back
    expect(f.host.state).toBe('ready')
    expect(f.engine.sockets).toHaveLength(2)
  })

  it('is named by everything that it leaves without an answer', async () => {
    const f = await connected()
    const lost = () => { throw new CloudUnreachable('server_stopped') }
    f.engine.answers['sessionTransfer/describe'] = lost
    f.link.respond = lost
    for (const asked of [
      f.host.call('sessionTransfer/describe', { args: {} }, signal), f.host.ask('sessionTransfer/describe', {}),
      f.host.fetch(new Request('http://localhost/api/file')),
    ]) await expect(asked).rejects.toEqual(new CloudUnreachable('server_stopped', 'one'))
  })

  it('refuses at once while its connection is ending', async () => {
    const f = await connected()
    f.engine.socket.readyState = WebSocket.CLOSING
    await expect(f.host.fetch(new Request('http://localhost/api/file'))).rejects.toEqual(new CloudUnreachable('server_unreachable', 'one'))
  })

  it('is tried less and less often, up to every fifteen seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const f = fixture((engine) => { engine.down = 'starting' })
    const attempts = vi.spyOn(f.link, 'streams')
    await settled()
    for (const wait of [1_000, 2_000, 4_000, 8_000, 15_000, 15_000]) {
      attempts.mockClear()
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(attempts).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(attempts).toHaveBeenCalledOnce()
    }
    expect(f.owner.changed).toHaveBeenCalledOnce()
    expect(f.owner.lost).not.toHaveBeenCalled()
  })

  it('is tried at once and then every second while the user waits', async () => {
    const f = await connected()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    f.engine.leave()
    await settled()
    await vi.advanceTimersByTimeAsync(3_000)
    const attempts = vi.spyOn(f.link, 'streams')
    const leave = f.host.attend()
    await vi.advanceTimersByTimeAsync(0)
    expect(attempts).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(attempts).toHaveBeenCalledTimes(3)
    f.engine.down = undefined
    const back = f.host.returned(signal)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await back).toBe(f.host.connected)
    f.engine.socket.terminate()
    await settled()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.host.connected).toBeDefined()
    leave()
  })

  it('is not waited for when it is off, also when that is learned later', async () => {
    const f = await connected()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    f.engine.leave()
    await settled()
    const back = f.host.returned(signal)
    f.engine.down = 'server_stopped'
    await vi.advanceTimersByTimeAsync(1_000)
    expect([await back, await f.host.returned(signal), f.host.state]).toEqual([undefined, undefined, 'server_stopped'])
  })

  it('is connected again after six silent seconds while the user waits', async () => {
    const f = await connected()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    f.engine.socket.emit('ping')
    f.host.attend()()
    await vi.advanceTimersByTimeAsync(6_000)
    const leave = f.host.attend()
    expect(f.engine.sockets).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(1)
    expect(f.engine.sockets).toHaveLength(2)
    expect(f.host.connected?.silence).toBeLessThan(1_000)
    leave()
    // The clock moves while this computer sleeps, and its timers do not.
    vi.setSystemTime(Date.now() + 60_000)
    f.host.attend()()
    expect(f.host.connected).toBeUndefined()
  })

  it.each<[string, (link: EngineLink) => void, CloudHost['state'], number]>([
    ['a reason it already gave', (link) => { link.engine.down = 'server_suspended' }, 'server_suspended', 0],
    ['no reason, so it is asked for one', (link) => {
      vi.spyOn(link, 'streams').mockRejectedValueOnce(new CloudUnreachable('server_unreachable'))
      vi.spyOn(link, 'state').mockResolvedValueOnce('preparing')
    }, 'preparing', 0],
    ['no reason although it works', (link) => {
      vi.spyOn(link, 'streams').mockRejectedValueOnce(new CloudUnreachable('server_unreachable'))
    }, 'server_unreachable', 0],
    ['an error of this computer', (link) => { vi.spyOn(link, 'streams').mockRejectedValueOnce(new Error('signed out')) }, 'server_unreachable', 1],
    ['errors only', (link) => {
      vi.spyOn(link, 'streams').mockRejectedValueOnce(new Error('signed out'))
      vi.spyOn(link, 'state').mockRejectedValueOnce(new Error('signed out'))
    }, 'server_unreachable', 2],
  ])('tells %s', async (_case, prepare, state, warnings) => {
    const f = fixture((_engine, link) => { prepare(link) })
    await expect(f.host.reachable()).rejects.toEqual(new CloudUnreachable(state as CloudUnreachable['state'], 'one'))
    expect(f.host.state).toBe(state)
    expect(f.owner.changed).toHaveBeenCalledOnce()
    expect(f.owner.warn).toHaveBeenCalledTimes(warnings)
  })

  it('is given up when one of its streams ends or fails', async () => {
    const f = await connected()
    f.engine.socket.finish('sessionTransfer/changes', 'no such method')
    await vi.waitFor(() => { expect(f.host.state).toBe('server_unreachable') })
    expect(f.owner.warn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'no such method' }))
    expect(f.engine.socket.readyState).toBe(WebSocket.CLOSED)

    const other = await connected()
    other.engine.socket.finish('$events')
    await vi.waitFor(() => { expect(other.owner.lost).toHaveBeenCalledOnce() })
    expect(other.owner.warn).not.toHaveBeenCalled()
  })

  it('is given up when it does not know one of the streams', async () => {
    const f = fixture((engine) => {
      engine.answers['session/list'] = () => {
        engine.socket.finish('sessionTransfer/changes', 'no such method')
        return { items: [] }
      }
    })
    await vi.waitFor(() => { expect(f.owner.lost).toHaveBeenCalledOnce() })
    expect(f.owner.warn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'no such method' }))
  })

  it('is entered again with another login', async () => {
    const f = await connected()
    f.host.reset()
    await vi.waitFor(() => { expect(f.owner.lost).toHaveBeenCalledOnce() })
    expect(f.link.resets).toBe(1)
  })
})

describe('a server nobody follows anymore', () => {
  it('ends a connection whose first list comes too late', async () => {
    const closed = Promise.withResolvers<undefined>()
    const f = fixture((engine) => {
      engine.answers['session/list'] = () => {
        void f.host.close().then(() => { closed.resolve(undefined) })
        return { items: engine.rows }
      }
    })
    await closed.promise
    expect(f.engine.sockets.map(({ readyState }) => readyState)).toEqual([WebSocket.CLOSED])
    expect(f.owner.connected).not.toHaveBeenCalled()
  })

  it('ends the connection, or the wait for one', async () => {
    const f = await connected()
    await f.host.close()
    expect(f.engine.socket.readyState).toBe(WebSocket.CLOSED)
    expect(f.engine.sockets).toHaveLength(1)

    const waiting = fixture((engine) => { engine.down = 'server_stopped' })
    await expect(waiting.host.reachable()).rejects.toEqual(new CloudUnreachable('server_stopped', 'one'))
    const given_up = new AbortController()
    const ready = waiting.host.ready(given_up.signal)
    given_up.abort()
    await ready
    await waiting.host.ready(given_up.signal)
    await waiting.host.close()
    expect(waiting.engine.sockets).toHaveLength(0)
  })

  it('gives up a connection that is still opening', async () => {
    const opening = Promise.withResolvers<never>()
    const f = fixture((_engine, link) => {
      vi.spyOn(link, 'streams').mockReturnValueOnce(opening.promise)
      vi.spyOn(link, 'close').mockImplementationOnce(() => { opening.reject(new CloudUnreachable('server_unreachable')) })
    })
    await f.host.close()
    expect(f.owner.connected).not.toHaveBeenCalled()
  })
})
