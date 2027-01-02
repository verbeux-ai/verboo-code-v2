/** Conversations that move between this computer and servers, with both kept in memory and the choices in real storage. */
import { join } from 'node:path'
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/types'
import type { ConnectionRpcHandlerResult } from '@deepseek-ai/dsh-client-connection'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it, onTestFinished, vi, type Mock } from 'vitest'
import { CloudFilesError } from '../src/cloud-files.ts'
import { CloudUnreachable } from '../src/cloud-link.ts'
import { CloudProjects } from '../src/cloud-projects.ts'
import { CloudSessions } from '../src/cloud-sessions.ts'
import { Outlet } from '../src/cloud-streams.ts'
import type { CloudFilesState, CloudPlaces, CloudServerId, CloudSwitch } from '../src/types.ts'
import { computer, Engine, EngineLink, MemoryFiles, row, type MemoryTransfer } from './cloud-fixture.ts'

vi.mock('../src/cloud-files.ts', async original => ({ ...await original<object>(), CloudFiles: (await import('./cloud-fixture.ts')).MemoryFiles }))

const main = 'session-main' as SessionId
const second = 'session-second' as SessionId
const third = 'session-third' as SessionId
const agent = 'session-subagent' as SessionId
const alone = 'session-without-project' as SessionId
const one = 'one' as CloudServerId
const two = 'two' as CloudServerId
const shop = '/work/shop'
const signal = new AbortController().signal
const done: CloudSwitch = { outcome: 'done' }
const silent = { outcome: 'unreachable', server: one, state: 'server_unreachable' } as const
const unreachable = { ok: false, error: { code: 'session/host-unreachable', message: 'the server does not answer', details: {} } }

afterEach(() => { vi.useRealTimers() })

type Prepared = Awaited<ReturnType<typeof computer>> & { projects: CloudProjects; engines: Record<'one' | 'two', Engine> }

/** One project with two conversations, the first of which has a subagent, and two servers without anything. */
async function fixture(prepare: (f: Prepared) => unknown = () => undefined) {
  const host = await computer()
  host.project(shop, main, second)
  host.transfer.add(agent, ['of the subagent'], main)
  host.transfer.add(alone, ['alone'])
  const warn = vi.spyOn(host.ctx.logger, 'warn').mockImplementation(() => undefined)
  const engines = { one: new Engine(), two: new Engine() }
  const projects = await CloudProjects.open(host.ctx)
  await prepare({ ...host, projects, engines })
  const links = { one: new EngineLink(engines.one), two: new EngineLink(engines.two) }
  const cloud = new CloudSessions(host.ctx, projects, {
    connect: place => links[place as 'one'], nameOf: place => place === 'one' ? 'Loja' : undefined, filesProgram: '/program', filesData: '/data', localSkills: async () => [],
  })
  const files = MemoryFiles.created.at(-1) as MemoryFiles
  const here = vi.fn(async (_payload?: unknown): Promise<ConnectionRpcHandlerResult> => ({ ok: true, value: 'here' }))
  const call = (endpoint: string, args: Record<string, unknown> = {}, id?: SessionId) => {
    if (host.relays.calls === undefined) throw new Error('the relay is gone')
    return host.relays.calls.invoke({ endpoint, payload: { args }, signal, resources: id === undefined ? [] : [{ kind: 'session', id }] }, here)
  }
  const open = async (
    endpoint: string, args: Record<string, unknown>, id: SessionId | undefined,
    local: (own?: { payload?: unknown; signal?: AbortSignal }) => AsyncIterable<unknown>, caller = signal,
  ) => {
    if (host.relays.calls === undefined) throw new Error('the relay is gone')
    const source = await host.relays.calls.open(
      { endpoint, payload: { args }, signal: caller, resources: id === undefined ? [] : [{ kind: 'session', id }] },
      (async function* () { yield await Promise.resolve('typed') })(), own => Promise.resolve(local(own)),
    )
    return source[Symbol.asyncIterator]()
  }
  /** Answer a request as the route of this computer, with the address it was given. */
  const route = vi.fn(async (request?: Request) => new Response(`here ${request === undefined ? 'unchanged' : new URL(request.url).search}`))
  const request = (path: string, init?: RequestInit) => {
    if (host.relays.requests === undefined) throw new Error('the relay is gone')
    return host.relays.requests(new Request(`http://localhost/api/${path}`, init), route)
  }
  return { ...host, projects, engines, links, cloud, files, here, call, open, route, request, warn }
}
type Fixture = Awaited<ReturnType<typeof fixture>>

/** The same, with the project and its first conversation already at the first server. */
async function away(prepare?: (f: Prepared) => unknown) {
  const f = await fixture(prepare)
  expect(await f.cloud.switch(shop, main, one, {}, signal)).toEqual(done)
  return { ...f, there: f.engines.one.transfer }
}

/** Let everything that was already said be heard. */
const settled = () => new Promise<void>((resolve) => { setImmediate(resolve) })

/** Let the first server stop answering. From then on time moves only when told. */
async function leaves(f: Fixture) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  f.engines.one.leave()
  await settled()
}

/** Let the first server answer the next attempt to reach it. */
async function returns(f: Fixture) {
  f.engines.one.down = undefined
  await vi.advanceTimersByTimeAsync(1_000)
}

async function places(f: Fixture): Promise<CloudPlaces> {
  for await (const value of f.cloud.watch(signal)) return value
  throw new Error('nothing was told')
}

const state = (change: Partial<CloudFilesState>): CloudFilesState =>
  ({ state: 'same', files: 0, allFiles: 0, size: 0, copied: 0, received: 0, expected: 0, conflicts: [], problems: [], more: 0, ...change })

describe('schedules', () => {
  it('are answered here on a computer without them', async () => {
    const f = await fixture()
    expect(await f.call('schedule/catalog')).toEqual({ ok: true, value: 'here' })
  })
})

describe('a project that changes side', () => {
  it('takes its files, its open conversation and the subagents to a server, and brings them back', async () => {
    const f = await away()
    const project = f.projects.get(shop)
    expect(project).toEqual({ identity: expect.any(String) as string, server: one, directory: '/root/shop', away: true, whole: true })
    const identity = project?.identity
    // Messages wait for the second one, which must not wait for a server.
    expect(f.files.flush.mock.calls).toEqual([[identity, true], [identity, false]])
    expect(f.files.keep.mock.calls).toEqual([[{ identity, root: shop, server: one, name: 'shop', secrets: false }]])
    expect(f.files.commits.mock.calls).toEqual([[identity, 'computer'], [identity, 'computer']])
    expect(f.transfer.away()).toEqual([[main, { place: one, directory: '/root/shop' }]])
    expect([main, agent, second].map(id => f.there.texts(id))).toEqual([['one', 'two', 'three'], ['of the subagent'], undefined])
    expect([f.there.directories.get(main), f.there.away()]).toEqual(['/root/shop', []])

    f.there.append(main, { text: 'four' })
    f.there.add('session-new-subagent' as SessionId, [], main)
    expect(await f.cloud.switch(shop, main, null, {}, signal)).toEqual(done)
    expect([main, agent, 'session-new-subagent' as SessionId].map(id => f.transfer.texts(id)))
      .toEqual([['one', 'two', 'three', 'four'], ['of the subagent'], []])
    expect([f.transfer.away(), f.there.placeOf(main), f.projects.get(shop)?.away]).toEqual([[], { place: 'computer' }, false])
    expect(f.files.commits).toHaveBeenLastCalledWith(identity, 'server')

    f.transfer.append(main, { text: 'five' })
    f.engines.one.calls.length = 0
    expect(await f.cloud.switch(shop, main, one, {}, signal)).toEqual(done)
    expect(f.there.texts(main)).toEqual(['one', 'two', 'three', 'four', 'five'])
    expect(f.engines.one.calls.filter(([endpoint]) => endpoint === 'sessionTransfer/write').map(([, { batch }]) => batch))
      .toEqual([expect.objectContaining({ offset: 4, place: 'computer' })])
    expect(f.warn).not.toHaveBeenCalled()
  })

  it('stays where it is when asked for the side it is on', async () => {
    const f = await away()
    f.engines.one.calls.length = 0
    expect(await f.cloud.switch(shop, main, one, {}, signal)).toEqual(done)
    expect(f.engines.one.calls).toEqual([])
    const other = await fixture()
    expect(await other.cloud.switch(shop, main, null, {}, signal)).toEqual(done)
    expect(other.projects.get(shop)).toBeUndefined()
  })

  it('carries images and files of the conversation in parts, once', async () => {
    const f = await away(({ transfer }) => {
      transfer.attachments.set('sha-a', Buffer.from('image'))
      transfer.append(main, { image: { attachmentId: 'sha-a', bytes: 5, mediaType: 'image/png' } })
    })
    expect(f.there.attachments.get('sha-a')?.toString()).toBe('image')
    f.there.attachments.set('sha-b', Buffer.from('text'))
    f.there.append(main, { file: { attachmentId: 'sha-b', bytes: 4, name: 'a.txt' } })
    f.there.append(main, { again: { attachmentId: 'sha-a', bytes: 5, mediaType: 'image/png' } })
    f.engines.one.calls.length = 0
    expect(await f.cloud.switch(shop, main, null, {}, signal)).toEqual(done)
    expect(f.transfer.attachments.get('sha-b')?.toString()).toBe('text')
    expect(f.engines.one.calls.filter(([endpoint]) => endpoint === 'sessionTransfer/bytes').map(([, { offset }]) => offset)).toEqual([0, 2])
  })

  it('returns with what the user allowed here, whatever was allowed there', async () => {
    const f = await away(({ transfer }) => { transfer.append(main, { text: 'project only' }, 'sandbox/mode') })
    f.there.append(main, { text: 'everything' }, 'sandbox/mode')
    expect(await f.cloud.switch(shop, main, null, {}, signal)).toEqual(done)
    expect(f.transfer.texts(main)?.slice(3)).toEqual(['project only', 'everything', 'project only'])
  })

  it('brings back a conversation that only its folder ties to the project', async () => {
    const f = await fixture(({ tied }) => { tied.set(alone, shop) })
    expect(await f.cloud.switch(shop, alone, one, {}, signal)).toEqual(done)
    f.engines.one.transfer.append(alone, { text: 'there' })
    expect(await f.cloud.switch(shop, null, null, {}, signal)).toEqual(done)
    await vi.waitFor(() => { expect(f.transfer.away()).toEqual([]) })
    expect(f.transfer.texts(alone)).toEqual(['alone', 'there'])
  })

  it('returns a subagent that is no longer stored here with what the user allowed the conversation', async () => {
    const f = await away(({ transfer }) => { transfer.append(main, { text: 'project only' }, 'sandbox/mode') })
    f.there.append(agent, { text: 'everything' }, 'sandbox/mode')
    f.transfer.logs.delete(agent)
    expect(await f.cloud.switch(shop, main, null, {}, signal)).toEqual(done)
    expect(f.transfer.texts(agent)).toEqual(['of the subagent', 'everything', 'project only'])
  })

  it('continues here with what the user allowed each subagent, when the server is lost while they return', async () => {
    const last = 'session-last-subagent' as SessionId
    const f = await away(({ transfer }) => {
      transfer.append(agent, { text: 'project only' }, 'sandbox/mode')
      transfer.add(last, ['last'], main)
    })
    for (const id of [agent, last]) f.there.append(id, { text: 'everything' }, 'sandbox/mode')
    f.engines.one.answers['sessionTransfer/read'] = ({ sessionId, offset }) => {
      if (sessionId === last) throw new CloudUnreachable('server_unreachable')
      return f.there.read(sessionId as SessionId, offset as number)
    }
    expect(await f.cloud.switch(shop, main, null, { copied: true }, signal)).toEqual(done)
    expect(f.transfer.texts(agent)).toEqual(['of the subagent', 'project only', 'everything', 'project only'])
    expect([f.transfer.texts(last), f.transfer.away(), f.projects.left()]).toEqual([['last'], [], [{ id: main, server: one }]])
  })

  it.each(['computer', 'server'] as const)('asks before stopping what works on the %s', async (side) => {
    const f = side === 'server' ? await away() : await fixture()
    const { busy } = side === 'server' ? f.engines.one.transfer : f.transfer
    const to = side === 'server' ? null : one
    busy.add(main)
    expect(await f.cloud.switch(shop, main, to, {}, signal)).toEqual({ outcome: 'working' })
    expect(f.projects.get(shop)?.away).toBe(side === 'server')
    expect(await f.cloud.switch(shop, main, to, { take: true }, signal)).toEqual(done)
    expect(busy.size).toBe(0)
  })

  it('goes from one server to another through this computer', async () => {
    const f = await away()
    f.there.append(main, { text: 'four' })
    f.there.busy.add(main)
    expect(await f.cloud.switch(shop, main, two, {}, signal)).toEqual({ outcome: 'working' })
    expect(f.projects.get(shop)?.server).toBe(one)
    expect(await f.cloud.switch(shop, main, two, { take: true }, signal)).toEqual(done)
    expect(f.engines.two.transfer.texts(main)).toEqual(['one', 'two', 'three', 'four'])
    expect(f.projects.get(shop)).toMatchObject({ server: two, away: true })
  })

  it('asks once about files with keys and passwords', async () => {
    const f = await fixture()
    f.files.secrets.mockResolvedValue(['.env'])
    expect(await f.cloud.switch(shop, main, one, {}, signal)).toEqual({ outcome: 'secrets', files: ['.env'] })
    expect(f.files.keep).not.toHaveBeenCalled()
    expect(await f.cloud.switch(shop, main, one, { secrets: true }, signal)).toEqual(done)
    expect(f.files.keep).toHaveBeenLastCalledWith(expect.objectContaining({ secrets: true }))
    await f.cloud.switch(shop, main, null, {}, signal)
    expect(await f.cloud.switch(shop, main, one, {}, signal)).toEqual(done)
    expect(f.files.secrets).toHaveBeenCalledOnce()
  })

  it.each([['/work/Minha loja (nova)', 'Minha-loja-nova-'], ['/work/.site', 'site'], ['/work/...', 'project']])('names the folder of %s as %s', async (path, name) => {
    const f = await fixture()
    f.project(path, 'session-of-it' as SessionId)
    expect(await f.cloud.switch(path, 'session-of-it' as SessionId, one, {}, signal)).toEqual(done)
    expect(f.files.keep).toHaveBeenLastCalledWith(expect.objectContaining({ root: path, name }))
  })

  it.each<[string, (f: Fixture) => void, CloudSwitch, number]>([
    ['the folder cannot be used', (f) => { f.files.keep.mockRejectedValue(new CloudFilesError('folder')) }, { outcome: 'files', reason: 'folder' }, 0],
    ['the program ended', (f) => { f.files.flush.mockRejectedValue(new CloudFilesError('stopped')) }, { outcome: 'files', reason: 'failed' }, 0],
    ['the folder of the server is missing', (f) => { f.files.flush.mockRejectedValue(new CloudFilesError('missing')) }, { outcome: 'files', reason: 'missing' }, 0],
    ['the folder was emptied', (f) => { f.files.flush.mockRejectedValue(new CloudFilesError('emptied')) }, { outcome: 'files', reason: 'emptied' }, 0],
    ['the disk is full', (f) => { f.files.flush.mockRejectedValue(new CloudFilesError('full')) }, { outcome: 'files', reason: 'full' }, 0],
    ['the files do not arrive', (f) => { f.files.flush.mockRejectedValue(new CloudFilesError('unreachable')) }, silent, 0],
    ['the commits do not arrive', (f) => { f.files.commits.mockRejectedValue(new CloudFilesError('unreachable')) }, silent, 0],
    ['the server stopped', (f) => { f.engines.one.down = 'server_stopped' }, { ...silent, state: 'server_stopped' }, 0],
    ['something else fails', (f) => { f.files.commits.mockRejectedValue(new Error('broken')) }, { outcome: 'failed' }, 1],
    ['the copy of the conversation is refused', (f) => {
      f.engines.one.answers['sessionTransfer/write'] = () => { throw new RemoteError('gateway/bad-request', 'refused', {}) }
    }, { outcome: 'failed' }, 1],
    ['a subagent is deleted meanwhile', (f) => {
      f.engines.one.answers['sessionTransfer/write'] = ({ sessionId, batch }) => {
        f.transfer.logs.delete(agent)
        return f.engines.one.transfer.write(sessionId as SessionId, batch as never)
      }
    }, { outcome: 'failed' }, 1],
    ['a subagent continued on both sides', (f) => { f.engines.one.transfer.add(agent, ['something else'], main) }, { outcome: 'failed' }, 1],
  ])('stays here when %s', async (_case, breaks, outcome, warnings) => {
    const f = await fixture()
    breaks(f)
    expect(await f.cloud.switch(shop, main, one, {}, signal)).toEqual(outcome)
    expect([f.projects.get(shop)?.away, f.transfer.away()]).toEqual([false, []])
    expect(f.warn).toHaveBeenCalledTimes(warnings)
  })

  it('goes although the commits stay behind', async () => {
    const f = await fixture()
    f.files.commits.mockRejectedValue(new CloudFilesError('failed'))
    expect(await f.cloud.switch(shop, main, one, {}, signal)).toEqual(done)
    expect(f.warn).toHaveBeenCalledTimes(2)
  })

  it('tells why its server does not answer when the files cannot reach it', async () => {
    const opening = Promise.withResolvers<undefined>()
    const f = await fixture(({ engines }) => {
      engines.one.down = 'server_suspended'
      engines.two.opening = opening.promise
    })
    f.files.keep.mockRejectedValue(new CloudFilesError('unreachable'))
    await f.cloud.switch(shop, main, one, {}, signal)
    await vi.waitFor(async () => { expect((await places(f)).servers).toEqual([{ id: one, state: 'server_suspended' }]) })
    expect(await f.cloud.switch(shop, main, one, {}, signal)).toEqual({ ...silent, state: 'server_suspended' })
    expect(await f.cloud.switch(shop, main, two, {}, signal)).toEqual({ ...silent, server: two })
    opening.resolve(undefined)
  })

  it('is given up by its caller while files are still being copied', async () => {
    const f = await fixture()
    const copying = Promise.withResolvers<string>()
    f.files.keep.mockReturnValueOnce(copying.promise)
    const caller = new AbortController()
    const switching = f.cloud.switch(shop, main, one, {}, caller.signal)
    await vi.waitFor(() => { expect(f.files.keep).toHaveBeenCalledOnce() })
    caller.abort()
    expect(await switching).toEqual({ outcome: 'failed' })
    expect(await f.cloud.switch(shop, main, one, {}, caller.signal)).toEqual({ outcome: 'failed' })
    expect(f.files.keep).toHaveBeenCalledOnce()
    expect(await f.cloud.switch(shop, main, two, {}, signal)).toEqual(done)
    const [flushes, commits] = [f.files.flush, f.files.commits].map(({ mock }) => mock.calls.length) as [number, number]
    copying.resolve('/root/of-the-first')
    await settled()
    expect(f.files.flush).toHaveBeenCalledTimes(flushes)
    expect(f.files.commits).toHaveBeenCalledTimes(commits)
    expect(f.projects.get(shop)).toMatchObject({ server: two, away: true, directory: '/root/shop' })
  })

  it('does not leave its server when the request was given up before its turn, or when the other server does not answer', async () => {
    const f = await away(({ engines }) => { engines.two.down = 'server_stopped' })
    for (const to of [null, two]) expect(await f.cloud.switch(shop, main, to, {}, AbortSignal.abort())).toEqual({ outcome: 'failed' })
    expect(await f.cloud.switch(shop, main, two, {}, signal)).toEqual({ outcome: 'unreachable', server: two, state: 'server_stopped' })
    expect(f.projects.get(shop)).toMatchObject({ server: one, away: true })
    expect([f.transfer.placeOf(main)?.place, f.there.away()]).toEqual([one, []])
  })

  it.each<[string, (f: Fixture, caller: AbortController) => void, CloudSwitch, number]>([
    ['the request is given up', (f, caller) => {
      f.engines.one.answers['sessionTransfer/take'] = ({ sessionId, place }) => {
        caller.abort()
        return f.engines.one.transfer.take(sessionId as SessionId, place as string)
      }
    }, { outcome: 'failed' }, 1],
    ['the other server cannot use the folder', (f) => { f.files.keep.mockRejectedValueOnce(new CloudFilesError('folder')) },
      { outcome: 'files', reason: 'folder' }, 2],
  ])('is on this computer when %s after it left its server', async (_case, breaks, outcome, copies) => {
    const f = await away()
    const caller = new AbortController()
    breaks(f, caller)
    expect(await f.cloud.switch(shop, main, two, {}, caller.signal)).toEqual(outcome)
    expect([f.projects.get(shop)?.away, f.transfer.away(), f.there.placeOf(main)]).toEqual([false, [], { place: 'computer' }])
    expect(f.files.keep).toHaveBeenCalledTimes(copies)
  })

  it('tells which server does not answer when another conversation is still there', async () => {
    const f = await away()
    await f.call('session/prompt', {}, second)
    f.engines.one.answers['sessionTransfer/take'] = ({ sessionId }) => {
      if (sessionId === second) throw new CloudUnreachable('server_unreachable')
      return f.there.take(sessionId as SessionId, 'computer')
    }
    expect(await f.cloud.switch(shop, main, null, {}, signal)).toEqual(done)
    await vi.waitFor(() => { expect(f.transfer.away()).toEqual([[second, { place: one, directory: '/root/shop' }]]) })
    f.engines.one.answers['sessionTransfer/working'] = () => { throw new CloudUnreachable('server_unreachable') }
    expect(await f.cloud.switch(shop, main, two, {}, signal)).toEqual(silent)
  })

  it('returns whole after a return that stopped between its subagents', async () => {
    const f = await away(({ transfer }) => { transfer.append(agent, { text: 'project only' }, 'sandbox/mode') })
    for (const text of ['a', 'b', 'c']) f.there.append(agent, { text }, 'sandbox/mode')
    f.engines.one.answers['sessionTransfer/read'] = ({ sessionId, offset }) => {
      if (f.transfer.placeOf(agent) !== undefined) throw new CloudUnreachable('server_unreachable')
      return f.there.read(sessionId as SessionId, offset as number)
    }
    expect(await f.cloud.switch(shop, main, null, {}, signal)).toEqual(silent)
    expect(f.transfer.texts(agent)).toEqual(['of the subagent', 'project only', 'a', 'b'])
    expect(f.transfer.away()).toEqual([[main, { place: one, directory: '/root/shop' }], [agent, { place: one }]])
    delete f.engines.one.answers['sessionTransfer/read']
    f.engines.one.socket.say('sessionTransfer/changes', { sessionIds: [agent] })
    await vi.waitFor(() => { expect(f.transfer.texts(agent)?.at(-1)).toBe('c') })
    expect(await f.cloud.switch(shop, main, null, {}, signal)).toEqual(done)
    expect([f.transfer.texts(agent), f.transfer.away()]).toEqual([['of the subagent', 'project only', 'a', 'b', 'c', 'project only'], []])
  })

  it.each(['keep', 'flush'] as const)('goes to the server chosen last when the choice comes during "%s"', async (step) => {
    const f = await fixture()
    f.files.keep.mockImplementation(async ({ server }) => `/root/shop-of-${server}`)
    const gate = Promise.withResolvers<undefined>()
    f.files[step].mockImplementationOnce(async () => {
      await gate.promise
      return '/root/shop-of-one' as never
    })
    const first = f.cloud.switch(shop, main, one, {}, signal)
    await vi.waitFor(() => { expect(f.files[step]).toHaveBeenCalledOnce() })
    const last = f.cloud.switch(shop, main, two, {}, signal)
    // Writes are stored in order, so a choice stored before its turn would be seen here.
    await f.projects.settle(third, one)
    await settled()
    expect([f.projects.get(shop)?.server, f.files.keep.mock.calls.length]).toEqual([one, 1])
    gate.resolve(undefined)
    expect(await Promise.all([first, last])).toEqual([done, done])
    expect(f.projects.get(shop)).toMatchObject({ server: two, away: true, directory: '/root/shop-of-two' })
    expect(f.transfer.placeOf(main)).toEqual({ place: two, directory: '/root/shop-of-two' })
    expect([f.engines.one, f.engines.two].map(({ transfer }) => [transfer.directories.get(main), transfer.placeOf(main)])).toEqual([
      ['/root/shop-of-one', { place: 'computer' }], ['/root/shop-of-two', undefined],
    ])
  })

  it.each([
    ['stops answering', new CloudUnreachable('server_unreachable'), 0], ['fails', new Error('disk error'), 1],
  ])('is at a server that %s right after the move', async (_case, error, warnings) => {
    const f = await fixture()
    let lists = 0
    f.engines.one.answers['session/list'] = () => {
      if (++lists === 2) throw error
      return { items: [] }
    }
    expect(await f.cloud.switch(shop, main, one, {}, signal)).toEqual(done)
    expect([lists, f.projects.get(shop)?.away, f.transfer.placeOf(main)?.place]).toEqual([2, true, one])
    expect(f.warn).toHaveBeenCalledTimes(warnings)
  })

  it('needs a project', async () => {
    const f = await fixture()
    expect(await f.cloud.switch('/work/not-listed', alone, one, {}, signal)).toEqual({ outcome: 'failed' })
    expect(f.projects.all()).toEqual([])
  })

  it('stays at a server that stops answering while the conversation returns, which goes on there', async () => {
    const f = await away()
    let reads = 0
    f.engines.one.answers['sessionTransfer/read'] = () => { throw reads++ === 0 ? new RemoteError('gateway/internal', 'disk error', {}) : new Error('unexpected') }
    expect(await f.cloud.switch(shop, main, null, {}, signal)).toEqual({ outcome: 'failed' })
    await vi.waitFor(() => { expect(f.there.away()).toEqual([]) })
    expect(f.engines.one.calls.at(-1)).toEqual(['sessionTransfer/open', { sessionId: main, directory: '/root/shop' }])
    expect(f.transfer.placeOf(main)).toEqual({ place: one, directory: '/root/shop' })
    await leaves(f)
    for (const to of [null, two]) expect(await f.cloud.switch(shop, main, to, {}, signal)).toEqual(silent)
    f.files.flush.mockRejectedValue(new CloudFilesError('unreachable'))
    expect(await f.cloud.switch(shop, main, two, {}, signal)).toEqual(silent)
    expect(f.transfer.placeOf(main)).toEqual({ place: one, directory: '/root/shop' })
    expect(f.projects.get(shop)).toMatchObject({ server: one, away: true })
  })
})

describe('a first copy that takes long', () => {
  /** Begin one whose files arrive only when told, asked by a page of its own. */
  async function copying(prepare?: (f: Prepared) => unknown) {
    const f = await fixture(prepare)
    const arrived = Promise.withResolvers<undefined>()
    f.files.flush.mockImplementationOnce(() => arrived.promise)
    const page = new AbortController()
    const switching = f.cloud.switch(shop, main, one, {}, page.signal)
    await vi.waitFor(() => { expect(f.files.flush).toHaveBeenCalledOnce() })
    const going = async () => (await places(f)).projects[0]?.going
    expect(await going()).toBe(true)
    const identity = f.projects.get(shop)?.identity as string
    return { ...f, page, switching, going, identity, arrive: () => { arrived.resolve(undefined) } }
  }

  it('goes on without the page that asked for it, and the next page takes the conversation there', async () => {
    const f = await copying()
    f.page.abort()
    expect(await f.switching).toEqual({ outcome: 'failed' })
    expect([await f.going(), f.projects.get(shop)?.away]).toEqual([true, false])
    const next = f.cloud.switch(shop, main, one, {}, signal)
    f.arrive()
    expect(await next).toEqual(done)
    expect([await f.going(), f.projects.get(shop)?.away, f.transfer.placeOf(main)?.place]).toEqual([false, true, one])
    expect(f.files.pause).not.toHaveBeenCalled()
  })

  it('tells its conversation also when the page left before the server answered', async () => {
    const f = await fixture()
    const answered = Promise.withResolvers<string>()
    f.files.keep.mockReturnValueOnce(answered.promise)
    const page = new AbortController()
    const switching = f.cloud.switch(shop, main, one, {}, page.signal)
    await vi.waitFor(() => { expect(f.files.keep).toHaveBeenCalledOnce() })
    page.abort()
    await switching
    answered.resolve('/root/shop')
    await vi.waitFor(async () => { expect((await places(f)).projects[0]?.going).toBe(true) })
  })

  it('stops when the user gives it up, and stays so until the next request', async () => {
    const f = await copying()
    await f.cloud.abandon(shop)
    expect(await f.switching).toEqual({ outcome: 'failed' })
    expect(f.files.pause).toHaveBeenCalledExactlyOnceWith(f.identity)
    f.arrive()
    await settled()
    expect([await f.going(), f.projects.get(shop), f.files.commits.mock.calls])
      .toEqual([false, expect.objectContaining({ away: false, stopped: true }), []])

    // Neither a choice about its files nor a new connection copies anything.
    f.files.keep.mockClear()
    expect(await f.cloud.allowSecrets(shop, true)).toBe(true)
    f.cloud.connected(f.cloud['host'](one))
    await settled()
    expect(f.files.keep).not.toHaveBeenCalled()

    expect(await f.cloud.switch(shop, main, one, {}, signal)).toEqual(done)
    expect(f.files.keep.mock.calls).toEqual([[expect.objectContaining({ identity: f.identity, secrets: true })]])
    expect(f.projects.get(shop)).toMatchObject({ away: true, whole: true })
    expect(f.projects.get(shop)?.stopped).toBeUndefined()
  })

  it.each<[string, number, (f: Fixture, held: Promise<void>) => Mock]>([
    ['its files with keys were being looked for', 0, (f, held) => f.files.secrets.mockImplementationOnce(() => held.then(() => []))],
    ['its choices were being stored', 0, (f, held) => vi.spyOn(f.projects, 'update').mockImplementationOnce(() => held)],
    ['the server was being asked', 1, (f, held) => f.files.keep.mockImplementationOnce(() => held.then(() => '/root/shop'))],
  ])('copies nothing more when it was given up while %s', async (_case, calls, hold) => {
    const f = await fixture()
    const held = Promise.withResolvers<undefined>()
    const step = hold(f, held.promise)
    const switching = f.cloud.switch(shop, main, one, {}, signal)
    await vi.waitFor(() => { expect(step).toHaveBeenCalledOnce() })
    await f.cloud.abandon(shop)
    expect(await switching).toEqual({ outcome: 'failed' })
    held.resolve(undefined)
    await settled()
    expect([f.files.keep, f.files.flush].map(({ mock }) => mock.calls.length)).toEqual([calls, 0])
    expect((await places(f)).projects[0]?.going).toBe(false)
  })

  it('is given up also when the program does not answer, and only once it began', async () => {
    const f = await copying()
    await f.cloud.abandon('/work/never-copied')
    expect(f.files.pause).not.toHaveBeenCalled()
    f.files.pause.mockRejectedValueOnce(new CloudFilesError('stopped'))
    await f.cloud.abandon(shop)
    expect([await f.going(), f.projects.get(shop)?.stopped, f.warn.mock.calls]).toEqual([false, true, []])
  })

  it('keeps files the same after a later change is given up, because both sides already had them', async () => {
    const f = await away()
    expect(await f.cloud.switch(shop, main, null, {}, signal)).toEqual(done)
    f.transfer.busy.add(main)
    expect(await f.cloud.switch(shop, main, one, {}, signal)).toEqual({ outcome: 'working' })
    expect((await places(f)).projects[0]?.going).toBe(true)
    await f.cloud.abandon(shop)
    expect((await places(f)).projects[0]?.going).toBe(false)
    expect(f.files.pause).not.toHaveBeenCalled()
    f.files.keep.mockClear()
    f.cloud.connected(f.cloud['host'](one))
    expect(f.files.keep).toHaveBeenCalledOnce()
  })

  it('leaves the last server alone when another one is chosen', async () => {
    const f = await copying()
    f.page.abort()
    await f.switching
    expect(await f.cloud.switch(shop, main, two, {}, signal)).toEqual(done)
    expect(f.files.pause).toHaveBeenCalledExactlyOnceWith(f.identity)
    const [paused, kept] = [f.files.pause, f.files.keep].map(({ mock }) => mock.invocationCallOrder.at(-1) as number)
    expect(paused).toBeLessThan(kept as number)
    f.arrive()
    await settled()
    expect(f.projects.get(shop)).toMatchObject({ server: two, away: true })
  })

  it.each<[string, (f: Fixture) => void, CloudSwitch, boolean]>([
    ['the disk is full', (f) => { f.files.flush.mockRejectedValue(new CloudFilesError('full')) }, { outcome: 'files', reason: 'full' }, false],
    ['something unexpected fails', (f) => { f.files.flush.mockRejectedValue(new Error('unexpected')) }, { outcome: 'failed' }, false],
    ['the server is suspended', (f) => { f.files.commits.mockRejectedValue(new CloudUnreachable('server_suspended', one)) },
      { ...silent, state: 'server_suspended' }, false],
    ['the server is lost', (f) => { f.files.commits.mockRejectedValue(new CloudFilesError('unreachable')) }, silent, true],
    ['the conversation still works here', (f) => { f.transfer.busy.add(main) }, { outcome: 'working' }, true],
  ])('goes on with the next request only when it may still end: %s', async (_case, breaks, outcome, going) => {
    const f = await fixture()
    breaks(f)
    expect(await f.cloud.switch(shop, main, one, {}, signal)).toEqual(outcome)
    expect((await places(f)).projects[0]?.going).toBe(going)
  })

  it('is continued after a restart with its conversation, while that one is still in the project', async () => {
    const began = async ({ projects }: Prepared, going: SessionId) => {
      await projects.claim(shop, one)
      await projects.update(shop, { directory: '/root/shop', going })
    }
    const f = await fixture(prepared => began(prepared, main))
    await vi.waitFor(() => { expect(f.files.keep).toHaveBeenCalledOnce() })
    expect((await places(f)).projects[0]?.going).toBe(true)
    expect(await f.cloud.switch(shop, null, one, {}, signal)).toEqual(done)
    expect(f.transfer.placeOf(main)?.place).toBe(one)
    const without = await fixture(prepared => began(prepared, 'session-deleted' as SessionId))
    expect(await without.cloud.switch(shop, null, one, {}, signal)).toEqual(done)
    expect([without.projects.get(shop)?.away, without.transfer.away()]).toEqual([true, []])
  })

  it('ends with the project when the user takes it out of the list', async () => {
    const f = await copying()
    f.workspaces.length = 0
    expect(await f.going()).toBe(false)
  })
})

describe('a project without an open conversation', () => {
  it('goes alone, and each conversation follows when it is used', async () => {
    const f = await fixture()
    const arrived = Promise.withResolvers<undefined>()
    f.files.flush.mockImplementationOnce(() => arrived.promise)
    const page = new AbortController()
    const began = f.cloud.switch(shop, null, one, {}, page.signal)
    await vi.waitFor(() => { expect(f.projects.get(shop)?.going).toBe(true) })
    page.abort()
    await began
    const next = f.cloud.switch(shop, null, one, {}, signal)
    arrived.resolve(undefined)
    expect(await next).toEqual(done)
    expect([f.projects.get(shop)?.away, f.transfer.away()]).toEqual([true, []])
    await f.call('session/prompt', { request: { sessionId: second } }, second)
    expect(f.transfer.away().map(([id, { place }]) => [id, place])).toEqual([[second, one]])
  })

  it('takes nothing of another project along', async () => {
    const f = await fixture()
    f.project('/work/blog', third)
    expect(await f.cloud.switch(shop, third, one, {}, signal)).toEqual(done)
    expect([f.projects.get(shop)?.away, f.transfer.away()]).toEqual([true, []])
  })

  it('brings every conversation back while the server still answers', async () => {
    const f = await away()
    await f.call('session/prompt', { request: { sessionId: second } }, second)
    f.there.append(second, { text: 'four, there' })
    expect(await f.cloud.switch(shop, null, null, {}, signal)).toEqual(done)
    await vi.waitFor(() => { expect(f.transfer.away()).toEqual([]) })
    expect(f.transfer.texts(second)?.at(-1)).toBe('four, there')
    expect(f.warn).not.toHaveBeenCalled()
  })

  it('answers in the conversation the user needs before the others are back', async () => {
    const f = await away()
    await f.call('session/prompt', { request: { sessionId: second } }, second)
    const slow = Promise.withResolvers<undefined>()
    const asked: unknown[] = []
    f.engines.one.answers['sessionTransfer/take'] = async ({ sessionId }) => {
      asked.push(sessionId)
      if (sessionId === main) await slow.promise
      return f.there.take(sessionId as SessionId, 'computer')
    }
    expect(await f.cloud.switch(shop, null, null, {}, signal)).toEqual(done)
    await vi.waitFor(() => { expect(asked).toEqual([main]) })
    expect(await f.call('session/prompt', { request: { sessionId: second } }, second)).toEqual({ ok: true, value: 'here' })
    expect(f.transfer.away().map(([id]) => id)).toEqual([main])
    slow.resolve(undefined)
    await vi.waitFor(() => { expect(f.transfer.away()).toEqual([]) })
    expect(asked).toEqual([main, second])
  })

  it('leaves everything at the server when the project goes back there at once', async () => {
    const f = await away()
    await f.call('session/prompt', { request: { sessionId: second } }, second)
    const returned = f.cloud.switch(shop, null, null, {}, signal)
    expect(await Promise.all([returned, f.cloud.switch(shop, second, one, {}, signal)])).toEqual([done, done])
    await settled()
    expect(f.transfer.away().map(([id]) => id)).toEqual([main, second])
    expect(f.engines.one.calls.map(([endpoint]) => endpoint)).not.toContain('sessionTransfer/take')
  })

  it('follows its project to another server when the last one does not answer', async () => {
    const f = await away()
    await f.call('session/prompt', { request: { sessionId: second } }, second)
    await leaves(f)
    f.files.flush.mockRejectedValueOnce(new CloudFilesError('unreachable'))
    expect(await f.cloud.switch(shop, main, two, { copied: true }, signal)).toEqual(done)
    await f.call('session/prompt', { request: { sessionId: second } }, second)
    expect(f.transfer.away().map(([id, { place }]) => [id, place]).sort()).toEqual([[main, two], [second, two]].sort())
  })

  it('answers here when the server goes away before a conversation came back', async () => {
    const f = await away()
    await f.call('session/prompt', { request: { sessionId: second } }, second)
    f.engines.one.answers['sessionTransfer/take'] = () => { throw new CloudUnreachable('server_unreachable') }
    expect(await f.cloud.switch(shop, null, null, {}, signal)).toEqual(done)
    await settled()
    expect(f.transfer.away().map(([id]) => id)).toEqual([main, second])
    expect(await f.call('session/prompt', { request: { sessionId: second } }, second)).toEqual({ ok: true, value: 'here' })
    expect([f.transfer.away().map(([id]) => id), f.projects.left().map(({ id }) => id)]).toEqual([[main], [second]])
  })

  it('stays where a message took it while the others were on their way', async () => {
    const f = await fixture()
    f.project(shop, main, second, third)
    expect(await f.cloud.switch(shop, main, one, {}, signal)).toEqual(done)
    for (const id of [second, third]) await f.call('session/prompt', { request: { sessionId: id } }, id)
    const slow = { [second]: Promise.withResolvers<undefined>(), [third]: Promise.withResolvers<undefined>() }
    f.engines.one.answers['sessionTransfer/take'] = async ({ sessionId }) => {
      await slow[sessionId as SessionId]?.promise
      return f.engines.one.transfer.take(sessionId as SessionId, 'computer')
    }
    expect(await f.cloud.switch(shop, main, two, {}, signal)).toEqual(done)
    const asked = f.call('session/prompt', { request: { sessionId: third } }, third)
    slow[second]?.resolve(undefined)
    await vi.waitFor(() => { expect(f.transfer.placeOf(second)).toBeUndefined() })
    await settled()
    slow[third]?.resolve(undefined)
    await asked
    await settled()
    expect(f.transfer.placeOf(third)?.place).toBe(two)
    expect(f.engines.two.calls.filter(([endpoint]) => endpoint === 'session/prompt')).toHaveLength(1)
  })

  it('leaves nothing at a server that the project left for another one', async () => {
    const f = await away()
    await f.call('session/prompt', { request: { sessionId: second } }, second)
    expect(await f.cloud.switch(shop, main, two, {}, signal)).toEqual(done)
    await vi.waitFor(() => { expect(f.transfer.away().map(([id, { place }]) => [id, place])).toEqual([[main, two]]) })
    await f.call('session/prompt', { request: { sessionId: second } }, second)
    expect(f.transfer.placeOf(second)?.place).toBe(two)
  })

  it('brings back what a lost connection left there once the server answers again', async () => {
    const f = await away()
    f.engines.one.answers['sessionTransfer/take'] = () => { throw new CloudUnreachable('server_unreachable') }
    expect(await f.cloud.switch(shop, null, null, {}, signal)).toEqual(done)
    await settled()
    expect(f.transfer.away().map(([id]) => id)).toEqual([main])
    delete f.engines.one.answers['sessionTransfer/take']
    await leaves(f)
    await returns(f)
    await vi.waitFor(() => { expect(f.transfer.away()).toEqual([]) })
  })

  it('continues every conversation here when its server does not answer', async () => {
    for (const open of [null, main]) {
      const f = await away()
      await f.call('session/prompt', { request: { sessionId: second } }, second)
      await leaves(f)
      f.files.flush.mockRejectedValueOnce(new CloudFilesError('unreachable'))
      expect(await f.cloud.switch(shop, open, null, { copied: true }, signal)).toEqual(done)
      for (const id of [second, main]) {
        expect(await f.call('session/prompt', { request: { sessionId: id } }, id)).toEqual({ ok: true, value: 'here' })
      }
      expect(f.transfer.away()).toEqual([])
      expect(f.projects.left().map(({ id }) => id).sort()).toEqual([main, second].sort())
      await returns(f)
      expect(await f.cloud.switch(shop, open, one, {}, signal)).toEqual(done)
      expect(f.projects.get(shop)?.away).toBe(true)
    }
  })
})

describe('a project continued here without its server', () => {
  const copied = { copied: true }

  /** Continue here from the copy while the first server is away. */
  async function continued(change: (f: Awaited<ReturnType<typeof away>>) => void) {
    const f = await away()
    change(f)
    await leaves(f)
    f.files.flush.mockRejectedValueOnce(new CloudFilesError('unreachable'))
    expect(await f.cloud.switch(shop, main, null, copied, signal)).toEqual(done)
    expect([f.projects.left(), f.transfer.away(), f.projects.get(shop)?.away]).toEqual([[{ id: main, server: one }], [], false])
    return f
  }

  it('keeps nothing when the server only wrote that it let go of the conversation', async () => {
    const f = await continued(({ there, engines }) => {
      engines.one.answers['sessionTransfer/take'] = ({ sessionId, place }) => {
        there.append(sessionId as SessionId, { target: 'next-step', start: 0, removedCount: 1, inserted: [] }, 'agent/inbox/spliced')
        return there.take(sessionId as SessionId, place as string)
      }
    })
    f.transfer.append(main, { text: 'four, here' })
    const before = f.workspaces[0]?.sessionIds.length
    await returns(f)
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([]) })
    expect(f.workspaces[0]?.sessionIds).toHaveLength(before as number)
    expect(f.transfer.texts(main)?.at(-1)).toBe('four, here')
  })

  it('keeps an answer that ended just before the server let go of the conversation', async () => {
    const f = await continued(({ there, engines }) => {
      engines.one.answers['sessionTransfer/take'] = ({ sessionId, place }) => {
        if (sessionId === main) there.append(main, { text: 'late, there' })
        return there.take(sessionId as SessionId, place as string)
      }
    })
    await returns(f)
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([]) })
    expect(f.workspaces[0]?.sessionIds.map(id => f.transfer.texts(id)?.at(-1))).toContain('late, there')
  })

  it('keeps what the server did meanwhile as a conversation of its own', async () => {
    const f = await continued(({ there, engines }) => {
      there.append(main, { text: 'four, there' })
      engines.one.rows = [row(main, { projections: { kind: 'cached', asOfSeq: 1, values: { title: 'Relatório' } } })]
    })
    f.transfer.append(main, { text: 'four, here' })
    const events = await f.open('$events', {}, undefined, async function* () { yield { type: 'ready' }; await new Promise(() => undefined) })
    await events.next()
    await returns(f)
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([]) })
    const kept = f.workspaces[0]?.sessionIds.at(-1) as SessionId
    expect([f.transfer.texts(main)?.at(-1), f.transfer.texts(kept)?.at(-1)]).toEqual(['four, here', 'four, there'])
    expect(f.transfer.away()).toEqual([])
    expect(f.sessionController.rename).toHaveBeenCalledExactlyOnceWith({ sessionId: kept, title: 'Relatório · Loja' })
    expect(f.engines.one.calls.slice(-3)).toEqual([
      ['sessionTransfer/release', { sessionId: main }],
      ...[agent, main].map(sessionId => ['workspace/deleteSession', { request: { sessionId, stopActivity: true } }]),
    ])
    expect(await events.next()).toEqual({ done: false, value: { type: 'emit', event: 'api-session/added', args: [row(kept)] } })
    expect(f.warn).not.toHaveBeenCalled()
  })

  it.each<[string, (f: Awaited<ReturnType<typeof away>>) => void]>([
    ['did nothing more', () => undefined],
    ['has nothing', ({ there }) => { there.logs.delete(main) }],
  ])('keeps nothing of a server that %s', async (_case, change) => {
    const f = await continued(() => undefined)
    const known = [...f.transfer.logs.keys()]
    change(f)
    await returns(f)
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([]) })
    expect([f.workspaces[0]?.sessionIds, [...f.transfer.logs.keys()], f.there.texts(main)]).toEqual([[main, second], known, undefined])
    expect(f.engines.one.calls.map(([endpoint]) => endpoint)).not.toContain('sessionTransfer/read')
  })

  it('brings what each subagent did there, next to what it did here when both sides continued', async () => {
    const [both, idle, fresh] = ['session-both', 'session-idle', 'session-fresh'] as SessionId[] as [SessionId, SessionId, SessionId]
    const allow = (transfer: MemoryTransfer, text: string, ...ids: SessionId[]) => {
      for (const id of ids) transfer.append(id, { text }, 'sandbox/mode')
    }
    const f = await away(({ transfer }) => {
      for (const id of [both, idle]) transfer.add(id, ['known'], main)
      allow(transfer, 'project only', main, agent)
      allow(transfer, 'ask first', both)
    })
    f.there.add(fresh, ['new'], agent)
    allow(f.there, 'everything', main, agent, both, fresh)
    await leaves(f)
    f.files.flush.mockRejectedValueOnce(new CloudFilesError('unreachable'))
    expect(await f.cloud.switch(shop, main, null, copied, signal)).toEqual(done)
    f.transfer.append(both, { text: 'here' })
    const known = new Set(f.transfer.logs.keys())
    f.engines.one.answers['sessionTransfer/release'] = () => {
      expect([main, agent, both, idle, fresh].every(id => f.there.logs.has(id))).toBe(true)
      Reflect.deleteProperty(f.engines.one.answers, 'sessionTransfer/release')
    }
    await returns(f)
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([]) })

    const kept = f.workspaces[0]?.sessionIds.at(-1) as SessionId
    const [beside, ...others] = [...f.transfer.logs.keys()].filter(id => !known.has(id) && ![kept, fresh].includes(id)) as [SessionId]
    expect(others).toEqual([])
    expect([kept, agent, both, beside, idle, fresh].map(id => f.transfer.texts(id))).toEqual([
      ['one', 'two', 'three', 'project only', 'everything', 'project only'],
      ['of the subagent', 'project only', 'everything', 'project only'],
      ['known', 'ask first', 'here'],
      ['known', 'ask first', 'everything', 'ask first'],
      ['known'],
      ['new', 'everything', 'project only'],
    ])
    expect([beside, fresh].map(id => f.transfer.logs.get(id)?.header.parentSession)).toEqual([main, agent])
    expect([f.transfer.away(), f.there.logs.size]).toEqual([[], 0])
    expect(f.engines.one.calls.at(-1)).toEqual(['workspace/deleteSession', { request: { sessionId: main, stopActivity: true } }])
    expect(await f.cloud.switch(shop, main, one, {}, signal)).toEqual(done)
    expect(f.warn).not.toHaveBeenCalled()
  })

  it('brings every subagent although the server is lost between two of them', async () => {
    const fresh = 'session-fresh' as SessionId
    const f = await continued(({ there }) => {
      there.append(main, { text: 'four, there' })
      there.append(agent, { text: 'more' })
      there.add(fresh, ['new'], main)
    })
    f.engines.one.answers['sessionTransfer/read'] = ({ sessionId, offset }) => {
      if (sessionId !== fresh) return f.there.read(sessionId as SessionId, offset as number)
      Reflect.deleteProperty(f.engines.one.answers, 'sessionTransfer/read')
      throw new CloudUnreachable('server_unreachable')
    }
    await returns(f)
    await vi.waitFor(() => { expect(f.engines.one.answers).toEqual({}) })
    await settled()
    expect([f.projects.left().length, f.there.logs.size, f.transfer.texts(fresh), f.transfer.away()]).toEqual([1, 3, undefined, []])
    f.engines.one.socket.say('$events', { type: 'emit', event: 'api-session/status', args: [main, false] })
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([]) })
    expect([agent, fresh].map(id => f.transfer.texts(id))).toEqual([['of the subagent', 'more'], ['new']])
    expect([f.workspaces[0]?.sessionIds.length, f.there.logs.size]).toEqual([3, 0])
  })

  it('keeps it without a project or a name when there is none, and shows it only when it is listed', async () => {
    const f = await continued(({ there }) => { there.append(main, { text: 'four, there' }) })
    const known = [...f.transfer.logs.keys()]
    f.workspaces.length = 0
    f.sessionController.list.mockResolvedValue({ items: [] })
    await returns(f)
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([]) })
    expect([...f.transfer.logs.keys()].filter(id => !known.includes(id)).map(id => f.transfer.texts(id)?.at(-1))).toEqual(['four, there'])
    expect(f.sessionController.rename).not.toHaveBeenCalled()
  })

  it('keeps nothing of a conversation that was deleted here, and removes it from the server', async () => {
    const f = await continued(({ there }) => {
      there.append(main, { text: 'four, there' })
      there.add('session-fresh' as SessionId, ['new'], main)
    })
    f.transfer.logs.delete(main)
    const known = [...f.transfer.logs.keys()]
    f.engines.one.answers['sessionTransfer/release'] = () => {
      // Asked once more meanwhile, which finds nothing left to do.
      f.engines.one.socket.say('$events', { type: 'emit', event: 'api-session/status', args: [main, false] })
      Reflect.deleteProperty(f.engines.one.answers, 'sessionTransfer/release')
    }
    await returns(f)
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([]) })
    await vi.waitFor(() => { expect(f.engines.one.calls.at(-1)).toEqual(['sessionTransfer/describe', { sessionId: agent, count: 1 }]) })
    expect([[...f.transfer.logs.keys()], f.there.logs.size, f.transfer.limits.size]).toEqual([known, 0, 0])
    expect(f.warn).not.toHaveBeenCalled()
  })

  it('brings what only a subagent did there since everything came back, before the conversation goes again', async () => {
    const f = await away()
    const known = [...f.transfer.logs.keys()]
    expect(await f.cloud.switch(shop, main, null, {}, signal)).toEqual(done)
    f.there.append(agent, { text: 'since then' })
    expect(await f.cloud.switch(shop, main, one, {}, signal)).toEqual(done)
    expect([f.transfer.texts(agent), f.there.texts(agent)]).toEqual([['of the subagent', 'since then'], ['of the subagent', 'since then']])
    expect([...f.transfer.logs.keys()]).toEqual(known)
  })

  it('takes back the subagents that an earlier return left there', async () => {
    const f = await continued(({ transfer }) => { transfer.places.set(agent, { place: one }) })
    expect([f.transfer.texts(agent), f.transfer.away()]).toEqual([['of the subagent'], []])
  })

  it('records what it keeps before it begins, and as complete before it has a name', async () => {
    const f = await continued(({ there, engines }) => {
      there.append(main, { text: 'four, there' })
      engines.one.rows = [row(main, { projections: { kind: 'cached', asOfSeq: 1, values: { title: 'Relatório' } } })]
    })
    const steps: unknown[] = []
    const known = new Set(f.transfer.logs.keys())
    const say = (step: string, id: SessionId) => { if (!known.has(id)) steps.push([step, f.projects.left().map(({ partial }) => partial)]) }
    const registry = f.ctx.workspaceRegistry
    const write = f.transfer.write.bind(f.transfer)
    const release = f.transfer.release.bind(f.transfer)
    const move = registry.moveSession.bind(registry)
    vi.spyOn(f.transfer, 'write').mockImplementation((...args) => { say('write', args[0]); return write(...args) })
    vi.spyOn(f.transfer, 'release').mockImplementation((...args) => { say('release', args[0]); return release(...args) })
    vi.spyOn(registry, 'moveSession').mockImplementation((...args) => { say('move', args[0]); return move(...args) })
    f.sessionController.rename.mockImplementation(async (...args: unknown[]) => {
      say('rename', (args[0] as { sessionId: SessionId }).sessionId)
      throw new Error('no titles')
    })
    await returns(f)
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([]) })
    expect(steps).toEqual([['write', [true]], ['write', [true]], ['release', [true]], ['move', [true]], ['rename', [undefined]]])
    expect(f.workspaces[0]?.sessionIds.slice(2).map(id => f.transfer.texts(id)?.at(-1))).toEqual(['four, there'])
    expect(f.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('no titles'))
  })

  it.each([
    ['limit', 0, true],
    ['release', 1, true],
    ['moveSession', 1, false],
  ] as const)('ends with one complete copy after "%s" failed', async (step, stored, again) => {
    const f = await continued(({ there }) => { there.append(main, { text: 'four, there' }) })
    const known = new Set(f.transfer.logs.keys())
    const copies = () => [...f.transfer.logs.keys()].filter(id => !known.has(id))
    const failing = step === 'moveSession' ? vi.spyOn(f.ctx.workspaceRegistry, step) : vi.spyOn(f.transfer, step)
    failing.mockRejectedValueOnce(new Error('disk error'))
    await returns(f)
    await vi.waitFor(() => { expect(f.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('disk error')) })
    const first = copies()
    expect([first.length, f.projects.left().map(({ partial }) => partial)]).toEqual([stored, [stored === 0 ? undefined : true]])
    expect(f.there.texts(main)?.at(-1)).toBe('four, there')
    f.engines.one.socket.say('$events', { type: 'emit', event: 'api-session/status', args: [main, false] })
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([]) })
    expect(copies().map(id => [f.transfer.texts(id)?.at(-1), first.includes(id)])).toEqual([['four, there', !again]])
    expect([f.workspaces[0]?.sessionIds.slice(2), f.transfer.away()]).toEqual([copies(), []])
  })

  it('waits for the server to finish what it was doing', async () => {
    const f = await continued(({ there }) => {
      there.append(main, { text: 'four, there' })
      there.busy.add(main)
    })
    await returns(f)
    await vi.waitFor(() => { expect(f.warn).toHaveBeenCalledOnce() })
    expect(f.projects.left()).toEqual([{ id: main, server: one }])
    f.there.busy.clear()
    f.engines.one.socket.say('$events', { type: 'emit', event: 'api-session/status', args: [main, false] })
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([]) })
    expect(f.workspaces[0]?.sessionIds).toHaveLength(3)
  })

  it('starts over when the server is lost in the middle of the copy', async () => {
    const f = await continued(({ there }) => { there.append(main, { text: 'four, there' }) })
    const known = [...f.transfer.logs.keys()]
    f.engines.one.answers['sessionTransfer/read'] = ({ offset }) => {
      if (offset === 0) return f.there.read(main, 0)
      delete f.engines.one.answers['sessionTransfer/read']
      throw new CloudUnreachable('server_unreachable')
    }
    await returns(f)
    await vi.waitFor(() => { expect(f.engines.one.answers).toEqual({}) })
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([{ id: main, server: one }]) })
    expect([f.transfer.away(), [...f.transfer.logs.keys()]]).toEqual([[], known])
    f.engines.one.socket.say('$events', { type: 'emit', event: 'api-session/status', args: [main, false] })
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([]) })
    const kept = f.workspaces[0]?.sessionIds.slice(2) ?? []
    expect(kept.map(id => f.transfer.texts(id))).toEqual([['one', 'two', 'three', 'four, there']])
    expect([...f.transfer.logs.keys()]).toEqual([...known, ...kept])
  })

  type Meanwhile = (f: Awaited<ReturnType<typeof away>>, kept: SessionId) => unknown
  it.each<[string, string, Meanwhile, string[][]]>([
    ['sessionTransfer/release', 'nothing changed', () => undefined, [['four, there']]],
    ['workspace/deleteSession', 'nothing changed', () => undefined, [['four, there']]],
    ['sessionTransfer/release', 'the server did more', ({ there }) => { there.append(main, { text: 'five, there' }) },
      [['four, there'], ['four, there', 'five, there']]],
    ['sessionTransfer/release', 'what was kept went on here', ({ transfer }, kept) => { transfer.append(kept, { text: 'five, here' }) },
      [['four, there', 'five, here']]],
    ['sessionTransfer/release', 'what was kept was deleted here', ({ ctx }, kept) => ctx.workspaceRegistry.deleteSession(kept), []],
  ])('keeps once what the server had when it is lost at "%s" and meanwhile %s', async (endpoint, _case, meanwhile, copies) => {
    const f = await continued(({ there }) => { there.append(main, { text: 'four, there' }) })
    f.engines.one.answers[endpoint] = () => {
      Reflect.deleteProperty(f.engines.one.answers, endpoint)
      throw new CloudUnreachable('server_unreachable')
    }
    const kept = () => f.workspaces[0]?.sessionIds.slice(2).map(id => f.transfer.texts(id)?.slice(3))
    await returns(f)
    await vi.waitFor(() => { expect(f.engines.one.answers).toEqual({}) })
    await settled()
    const id = f.workspaces[0]?.sessionIds[2] as SessionId
    expect([kept(), f.projects.left()]).toEqual([[['four, there']], [{ id: main, server: one, kept: id }]])
    await meanwhile(f, id)
    f.engines.one.socket.say('$events', { type: 'emit', event: 'api-session/status', args: [main, false] })
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([]) })
    expect([kept(), f.there.texts(main), f.transfer.away()]).toEqual([copies, undefined, []])
  })

  it('asks nothing about a conversation that went back there first', async () => {
    const f = await continued(() => undefined)
    const holding = Promise.withResolvers<undefined>()
    const hold = f.transfer.hold.bind(f.transfer)
    const held = vi.spyOn(f.transfer, 'hold').mockImplementationOnce(async (...args) => {
      await holding.promise
      await hold(...args)
    })
    f.engines.one.answers['sessionTransfer/open'] = async ({ directory }) => {
      await f.there.open(main, directory as string)
      f.there.append(main, { text: 'four' })
    }
    const switching = f.cloud.switch(shop, main, one, {}, signal)
    await vi.waitFor(() => { expect(held).toHaveBeenCalledOnce() })
    f.engines.one.down = undefined
    await vi.advanceTimersByTimeAsync(10_000)
    expect(f.projects.left()).toEqual([{ id: main, server: one }])
    holding.resolve(undefined)
    expect(await switching).toEqual(done)
    await settled()
    expect([f.projects.left(), f.workspaces[0]?.sessionIds]).toEqual([[], [main, second]])
    expect(f.there.texts(main)).toEqual(['one', 'two', 'three', 'four'])
    expect(f.engines.one.calls.filter(([endpoint]) => endpoint === 'sessionTransfer/take')).toHaveLength(1)
  })

  it('asks each server it left for its own part, also while the conversation is at another one', async () => {
    const fresh = 'session-fresh' as SessionId
    const f = await continued(({ there }) => {
      there.append(main, { text: 'four, one' })
      there.append(agent, { text: 'more, one' })
      there.add(fresh, ['new, one'], main)
    })
    const known = new Set(f.transfer.logs.keys())
    expect(await f.cloud.switch(shop, main, two, {}, signal)).toEqual(done)
    f.engines.two.transfer.append(main, { text: 'four, two' })
    f.engines.two.leave()
    await settled()
    expect(await f.cloud.switch(shop, main, null, copied, signal)).toEqual(done)
    expect(f.projects.left()).toEqual([{ id: main, server: one }, { id: main, server: two }])

    const kept = () => f.workspaces[0]?.sessionIds.slice(2).map(id => f.transfer.texts(id)?.at(-1))
    f.engines.two.down = undefined
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([{ id: main, server: one }]) })
    expect(kept()).toEqual(['four, two'])
    expect(await f.cloud.switch(shop, main, two, {}, signal)).toEqual(done)
    const at = f.transfer.placeOf(main)
    expect(at?.place).toBe(two)

    f.engines.one.down = undefined
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([]) })
    expect([kept(), f.there.texts(main), f.transfer.placeOf(main)]).toEqual([['four, two', 'four, one'], undefined, at])

    const beside = [...f.transfer.logs.keys()].filter(id => !known.has(id) && !f.workspaces[0]?.sessionIds.includes(id))
    expect(beside.map(id => [f.transfer.texts(id), f.transfer.logs.get(id)?.header.parentSession])).toEqual([
      [['of the subagent', 'more, one'], main], [['new, one'], main],
    ])
    for (const text of ['a', 'b', 'c']) f.engines.two.transfer.append(agent, { text })
    expect(await f.cloud.switch(shop, main, null, {}, signal)).toEqual(done)
    expect(f.transfer.texts(agent)).toEqual(['of the subagent', 'a', 'b', 'c'])
    expect(await f.cloud.switch(shop, main, two, {}, signal)).toEqual(done)
    expect(f.engines.two.transfer.texts(fresh)).toEqual(['new, one'])
  })

  it.each<[string, unknown, CloudSwitch]>([
    ['files fail for another reason', new CloudFilesError('missing'), { outcome: 'files', reason: 'missing' }],
    ['something else fails', new Error('broken'), { outcome: 'failed' }],
  ])('stays away when %s', async (_case, error, outcome) => {
    const f = await away()
    f.files.flush.mockRejectedValueOnce(error)
    expect(await f.cloud.switch(shop, main, null, copied, signal)).toEqual(outcome)
    expect(f.projects.get(shop)?.away).toBe(true)
  })
})

describe('the other conversations of a project', () => {
  it('follow it before their next message, and answer from where they are until then', async () => {
    const f = await away()
    expect(await f.call('session/page', { a: 1 }, second)).toEqual({ ok: true, value: 'here' })
    expect(f.here).toHaveBeenLastCalledWith({ args: { a: 1 } })
    f.engines.one.answers['session/prompt'] = () => 'there'
    expect(await f.call('session/prompt', { text: 'olá' }, second)).toEqual({ ok: true, value: 'there' })
    // What the user waits for goes first, and the list of the server is read again after it.
    expect(f.engines.one.calls.slice(-2)).toEqual([['session/prompt', { text: 'olá' }], ['session/list', { _request: {} }]])
    expect(f.there.texts(second)).toEqual(['one', 'two', 'three'])

    expect(await f.cloud.switch(shop, main, null, {}, signal)).toEqual(done)
    expect([...f.transfer.places.keys()]).toEqual([second])
    expect(await f.call('session/prompt', { text: 'olá' }, second)).toEqual({ ok: true, value: 'here' })
    expect(f.transfer.away()).toEqual([])
    expect(await f.call('session/prompt', {}, alone)).toEqual({ ok: true, value: 'here' })
  })

  it('go without a question first, unless the server has part of them', async () => {
    const f = await away(({ transfer }) => { transfer.add(third, ['one', 'two', 'three']) })
    f.workspaces[0]?.sessionIds.push(third)
    f.there.add(third, ['one'])
    const asked = async (id: SessionId) => {
      f.engines.one.calls.length = 0
      expect(await f.call('session/prompt', {}, id)).toEqual({ ok: true, value: null })
      return f.engines.one.calls.map(([endpoint]) => endpoint)
    }
    const went = ['sessionTransfer/open', 'session/prompt', 'session/list']
    expect(await asked(second)).toEqual(['sessionTransfer/write', 'sessionTransfer/write', ...went])
    expect(await asked(third)).toEqual([
      'sessionTransfer/write', 'sessionTransfer/describe', 'sessionTransfer/describe', 'sessionTransfer/write', ...went,
    ])
    expect([second, third].map(id => f.there.texts(id))).toEqual([['one', 'two', 'three'], ['one', 'two', 'three']])
  })

  it('stay here when the server stops answering while it receives them', async () => {
    const f = await away()
    f.engines.one.answers['sessionTransfer/write'] = () => { throw new CloudUnreachable('server_unreachable') }
    expect(await f.call('session/prompt', {}, second)).toEqual(unreachable)
    expect([...f.transfer.places.keys()]).toEqual([main])
  })

  it('stay when the project returns while they wait for their turn to follow it', async () => {
    const f = await away()
    f.workspaces[0]?.sessionIds.push(third)
    f.transfer.add(third, ['one'])
    const sending = Promise.withResolvers<undefined>()
    f.engines.one.answers['sessionTransfer/write'] = async ({ sessionId, batch }) => {
      await sending.promise
      return f.there.write(sessionId as SessionId, batch as never)
    }
    const calls = (id: SessionId) => f.engines.one.calls.filter(([, args]) => args.sessionId === id).map(([endpoint]) => endpoint)
    const following = f.call('session/prompt', {}, second)
    await vi.waitFor(() => { expect(calls(second)).toContain('sessionTransfer/write') })
    const waiting = f.call('session/prompt', {}, third)
    const returning = f.cloud.switch(shop, main, null, {}, signal)
    await settled()
    sending.resolve(undefined)
    expect(await Promise.all([following, returning, waiting])).toEqual([{ ok: true, value: null }, done, { ok: true, value: 'here' }])
    expect([f.projects.get(shop)?.away, calls(third)]).toEqual([false, []])
  })

  it('go with the subagent that was asked for something, which never goes alone', async () => {
    const helper = 'session-helper' as SessionId
    const f = await away(({ transfer }) => { transfer.add(helper, ['help'], second) })
    f.engines.one.answers['subagents/prompt'] = () => 'there'
    f.engines.one.calls.length = 0
    expect(await f.call('subagents/prompt', {}, agent)).toEqual({ ok: true, value: 'there' })
    expect(f.engines.one.calls).toEqual([['subagents/prompt', {}]])
    expect(await f.call('subagents/prompt', {}, helper)).toEqual({ ok: true, value: 'there' })
    expect([...f.transfer.places]).toEqual([
      [main, { place: one, directory: '/root/shop' }], [second, { place: one, directory: '/root/shop' }],
    ])
    expect([f.there.texts(helper), f.there.directories.has(helper)]).toEqual([['help'], false])
  })

  it('go to the folder of this project when they came from another one', async () => {
    const f = await fixture(async ({ projects, transfer, engines }) => {
      await projects.claim(shop, one)
      await projects.update(shop, { away: true, directory: '/root/shop' })
      await transfer.mark(second, { place: one, directory: '/root/other' })
      engines.one.transfer.add(second, ['one', 'two', 'three', 'four'])
    })
    await vi.waitFor(() => { expect(f.transfer.texts(second)).toHaveLength(4) })
    expect(f.engines.one.transfer.directories.get(second)).toBe('/root/other')
    await f.call('session/prompt', {}, second)
    expect(f.engines.one.transfer.directories.get(second)).toBe('/root/shop')
    expect(f.transfer.placeOf(second)).toEqual({ place: one, directory: '/root/shop' })
  })
})

describe('calls of the page', () => {
  it('reach the side that runs the conversation, with its subagents', async () => {
    const f = await away()
    f.engines.one.answers['session/state'] = ({ of }) => `state of ${String(of)}`
    f.engines.one.answers['goals/get'] = () => { throw new RemoteError('gateway/bad-request', 'no goal', {}) }
    f.there.add('session-new-subagent' as SessionId, ['x'], main)
    f.engines.one.socket.say('$events', { type: 'emit', event: 'api-session/added', args: [row('session-new-subagent' as SessionId, { parentSessionId: main })] })
    await vi.waitFor(async () => {
      expect(await f.call('session/state', { of: 'new' }, 'session-new-subagent' as SessionId)).toEqual({ ok: true, value: 'state of new' })
    })
    expect(await f.call('session/state', { of: 'main' }, main)).toEqual({ ok: true, value: 'state of main' })
    expect(await f.call('goals/get', {}, main)).toMatchObject({ ok: false, error: { message: 'no goal' } })
    f.here.mockClear()
    for (const [endpoint, id] of [['workspace/list', main], ['session/state', undefined], ['session/state', 'session-unknown' as SessionId]] as const) {
      expect(await f.call(endpoint, {}, id)).toEqual({ ok: true, value: 'here' })
    }
    expect(f.here).toHaveBeenCalledTimes(3)
  })

  it('read the copy kept here while the server is away, and refuse the others', async () => {
    const f = await away()
    f.engines.one.answers['session/cancel'] = () => { throw new Error('unexpected') }
    await expect(f.call('session/cancel', {}, main)).rejects.toThrow('unexpected')
    await leaves(f)
    expect(await f.call('session/page', {}, main)).toEqual({ ok: true, value: 'here' })
    expect(await f.call('job/list', {}, main)).toEqual(unreachable)
    expect(await f.call('session/page', {}, second)).toEqual({ ok: true, value: 'here' })
  })

  it('wait for the server with every subagent, also when it did not answer since this computer started', async () => {
    const f = await fixture(async ({ projects, transfer, engines }) => {
      engines.one.down = 'server_unreachable'
      await projects.claim(shop, one)
      await projects.update(shop, { away: true, directory: '/root/shop' })
      await transfer.mark(main, { place: one, directory: '/root/shop' })
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const prompt = f.call('session/prompt', {}, agent)
    expect(await f.call('session/cancel', {}, agent)).toEqual(unreachable)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await prompt).toEqual(unreachable)
    expect(f.here).not.toHaveBeenCalled()
    expect(await f.call('session/page', {}, agent)).toEqual({ ok: true, value: 'here' })
  })

  it('take a message to a server that comes back, and refuse it at once when that is off', async () => {
    const f = await away()
    await leaves(f)
    const sent = (id: SessionId) => f.call('session/prompt', { of: id }, id)
    const waiting = [sent(main), sent(second)]
    await settled()
    f.engines.one.calls.length = 0
    await returns(f)
    expect(await Promise.all(waiting)).toEqual([{ ok: true, value: null }, { ok: true, value: null }])
    expect(f.engines.one.calls.filter(([endpoint]) => endpoint === 'session/prompt').map(([, { of }]) => of)).toEqual([main, second])
    expect(f.there.texts(second)).toEqual(['one', 'two', 'three'])
    f.engines.one.leave('server_stopped')
    await settled()
    expect(await sent(main)).toEqual(unreachable)
  })

  it('send a message again after its connection is lost, and nothing else', async () => {
    const f = await away()
    const lose = () => {
      f.engines.one.leave()
      f.engines.one.down = undefined
      throw new CloudUnreachable('server_unreachable')
    }
    const received = vi.fn<(args: Record<string, unknown>) => unknown>(() => 'accepted')
    f.engines.one.answers['session/prompt'] = received.mockImplementationOnce(lose)
    expect(await f.call('session/prompt', { request: { requestId: 'r' } }, main)).toEqual({ ok: true, value: 'accepted' })
    expect(received.mock.calls).toEqual([[{ request: { requestId: 'r' } }], [{ request: { requestId: 'r' } }]])
    const executed = f.engines.one.answers['commands/execute'] = vi.fn(lose)
    expect(await f.call('commands/execute', {}, main)).toEqual(unreachable)
    expect(executed).toHaveBeenCalledOnce()
    expect(f.engines.one.sockets).toHaveLength(2)
  })

  it('send a message at most twice over a connection that keeps working', async () => {
    const f = await away()
    const received = f.engines.one.answers['session/prompt'] = vi.fn(() => { throw new CloudUnreachable('server_unreachable') })
    expect(await f.call('session/prompt', {}, main)).toEqual(unreachable)
    expect(received).toHaveBeenCalledTimes(2)
  })

  it('send a message without waiting for what the server did meanwhile to be copied', async () => {
    const f = await away()
    await leaves(f)
    f.there.append(main, { text: 'four' })
    const reading = Promise.withResolvers<undefined>()
    f.engines.one.answers['sessionTransfer/read'] = async ({ sessionId, offset }) => {
      await reading.promise
      return f.there.read(sessionId as SessionId, offset as number)
    }
    await returns(f)
    expect(await f.call('session/prompt', {}, main)).toEqual({ ok: true, value: null })
    expect(f.transfer.texts(main)).toHaveLength(3)
    reading.resolve(undefined)
    vi.useRealTimers()
    await vi.waitFor(() => { expect(f.transfer.texts(main)).toEqual(['one', 'two', 'three', 'four']) })
  })

  it('leave a conversation that came back as it is, although its copy was still on its way', async () => {
    const f = await away()
    await leaves(f)
    f.there.append(main, { text: 'there' })
    const reading = Promise.withResolvers<undefined>()
    const read = f.engines.one.answers['sessionTransfer/read'] = vi.fn(async ({ sessionId, offset }: Record<string, unknown>) => {
      await reading.promise
      return f.there.read(sessionId as SessionId, offset as number)
    })
    f.engines.one.answers['sessionTransfer/take'] = () => { throw new CloudUnreachable('server_unreachable') }
    await returns(f)
    vi.useRealTimers()
    await vi.waitFor(() => { expect(read).toHaveBeenCalled() })
    expect(await f.cloud.switch(shop, main, null, { copied: true }, signal)).toEqual(done)
    reading.resolve(undefined)
    await settled()
    expect([f.transfer.away(), f.transfer.texts(main)]).toEqual([[], ['one', 'two', 'three']])
    f.transfer.append(main, { text: 'here' })
    expect(f.transfer.texts(main)).toEqual(['one', 'two', 'three', 'here'])
    expect(f.there.texts(main)).toEqual(['one', 'two', 'three', 'there'])
    expect(f.projects.left()).toEqual([{ id: main, server: one }])
  })

  it('name files as the side that reads them', async () => {
    const f = await away()
    const named = (folder: string) => ({ path: `${folder}/a.ts`, options: { baseFile: `${folder}/b.ts`, root: shop }, lines: [1], limit: null })
    await f.call('workspaceFiles/read', named(shop), main)
    expect(f.engines.one.calls.at(-1)).toEqual(['workspaceFiles/read', named('/root/shop')])
    await f.call('workspaceFiles/read', named('/root/shop'), second)
    expect(f.here).toHaveBeenLastCalledWith({ args: named(shop) })
    await f.call('session/openWorkspacePath', named('/root/shop'), main)
    expect(f.here).toHaveBeenLastCalledWith({ args: named(shop) })
  })

  it('list conversations of both sides together', async () => {
    const f = await away()
    f.engines.one.rows = [row(main, { updatedAt: 5, running: true }), row('session-foreign' as SessionId)]
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    f.cloud.reset()
    await settled()
    expect(f.files.cut.mock.calls).toEqual(expect.arrayContaining([[one, true], [one]]))
    f.here.mockResolvedValue({ ok: true, value: { items: [row(main), row(second, { updatedAt: 3 })] } })
    const listed = async () => {
      const answer = await f.call('session/list')
      return answer.ok ? (answer.value as { items: SessionSummary[] }).items : []
    }
    await returns(f)
    expect(await listed()).toEqual([
      row(main, { updatedAt: 5, running: true }), row(second, { updatedAt: 3 }), row(agent, { parentSessionId: main }),
    ])
    f.engines.one.leave()
    await settled()
    expect((await listed())[0]).toEqual(row(main, { updatedAt: 5 }))
    const refused = { ok: false, error: { code: 'gateway/internal', message: 'broken', details: {} } } as const
    f.here.mockResolvedValue(refused)
    expect(await f.call('session/list')).toEqual(refused)
  })

  /** Fork as this computer does, from everything it has. */
  function forking(f: Fixture) {
    f.here.mockImplementation(async (payload) => {
      const from = (payload as { args: { request: { sessionId: SessionId } } }).args.request.sessionId
      const sessionId = `session-fork-${String(f.transfer.logs.size)}` as SessionId
      f.transfer.add(sessionId, [])
      for (const { type, data } of f.transfer.logs.get(from)?.events ?? []) f.transfer.append(sessionId, data, type)
      return { ok: true, value: { sessionId } }
    })
    return async (from: SessionId) => {
      const request = { request: { sessionId: from } }
      const answer = await f.relays.calls?.invoke({ endpoint: 'session/fork', payload: { args: request }, signal, resources: [] },
        () => f.here({ args: request }))
      return answer?.ok === true ? f.transfer.texts((answer.value as { sessionId: SessionId }).sessionId) : answer
    }
  }

  it('fork from everything the server did, or from the copy kept here, with what they may do here', async () => {
    const f = await away(({ transfer }) => { transfer.append(main, { text: 'project only' }, 'sandbox/mode') })
    const fork = forking(f)
    const started = ['one', 'two', 'three', 'project only']
    expect(await fork(main)).toEqual(started)
    f.there.append(main, { text: 'everything' }, 'sandbox/mode')
    expect(await fork(main)).toEqual([...started, 'everything', 'project only'])
    f.there.append(main, { text: 'five' })
    f.engines.one.answers['sessionTransfer/read'] = () => { throw new CloudUnreachable('server_unreachable') }
    expect(await fork(main)).toEqual(unreachable)
    await leaves(f)
    expect(await fork(main)).toEqual([...started, 'everything', 'project only'])
    expect(await fork(alone)).toEqual(['alone'])
    expect([f.transfer.texts(main), f.transfer.away().map(([id]) => id)]).toEqual([[...started, 'everything'], [main]])
    f.here.mockResolvedValue({ ok: false, error: { code: 'session/fork-unavailable', message: 'nothing to fork', details: {} } } as never)
    const refused = { ok: false, error: { message: 'nothing to fork' } }
    expect(await f.call('session/fork', { request: { sessionId: main } })).toMatchObject(refused)
  })

  it('fork a subagent from what it did there, and leave it with its conversation', async () => {
    const fresh = 'session-fresh' as SessionId
    const f = await away(({ transfer, engines }) => {
      engines.one.rows = [row(fresh, { parentSessionId: main })]
      for (const id of [main, agent]) transfer.append(id, { text: `limit of ${id}` }, 'sandbox/mode')
    })
    const fork = forking(f)
    f.there.add(fresh, ['new'], main)
    for (const id of [agent, fresh]) f.there.append(id, { text: 'everything' }, 'sandbox/mode')
    expect(await fork(agent)).toEqual(['of the subagent', `limit of ${agent}`, 'everything', `limit of ${agent}`])
    expect(await fork(fresh)).toEqual(['new', 'everything', `limit of ${main}`])
    expect(f.transfer.away()).toEqual([[main, { place: one, directory: '/root/shop' }], [agent, { place: one }], [fresh, { place: one }]])

    for (const text of ['a', 'b', 'c']) f.there.append(agent, { text })
    f.engines.one.answers['sessionTransfer/read'] = ({ offset }) => {
      if (offset === 5) throw new CloudUnreachable('server_unreachable')
      return f.there.read(agent, offset as number)
    }
    expect(await fork(agent)).toEqual(unreachable)
    delete f.engines.one.answers['sessionTransfer/read']
    expect(await f.cloud.switch(shop, main, null, {}, signal)).toEqual(done)
    expect(f.transfer.texts(agent)?.slice(-2)).toEqual(['c', `limit of ${agent}`])
    expect(f.transfer.texts(fresh)?.slice(-2)).toEqual(['everything', `limit of ${main}`])
    expect(await fork(agent)).toEqual(f.transfer.texts(agent))
    expect(f.transfer.away()).toEqual([])
  })

  it('fork a conversation only after it changed side', async () => {
    const f = await away()
    f.there.append(main, { text: 'four' })
    const leaving = Promise.withResolvers<undefined>()
    f.engines.one.answers['sessionTransfer/take'] = async ({ sessionId, place }) => {
      await leaving.promise
      return f.there.take(sessionId as SessionId, place as string)
    }
    f.here.mockImplementation(async () => ({ ok: true, value: [f.transfer.texts(main)?.length, f.transfer.away().length] }))
    const returning = f.cloud.switch(shop, main, null, {}, signal)
    await vi.waitFor(() => { expect(f.engines.one.calls.at(-1)?.[0]).toBe('sessionTransfer/take') })
    const forking = f.call('session/fork', { request: { sessionId: agent } })
    await settled()
    expect(f.here).not.toHaveBeenCalled()
    leaving.resolve(undefined)
    expect(await Promise.all([returning, forking])).toEqual([done, { ok: true, value: [4, 0] }])
  })

  it('archive and delete on both sides, the server first', async () => {
    const f = await away()
    const request = { request: { sessionId: main } }
    expect(await f.call('workspace/archiveSession', { request: { sessionId: second } })).toEqual({ ok: true, value: 'here' })
    expect(f.engines.one.calls.map(([endpoint]) => endpoint)).not.toContain('workspace/archiveSession')
    expect(await f.call('workspace/archiveSession', request)).toEqual({ ok: true, value: 'here' })
    expect(f.engines.one.calls.at(-1)).toEqual(['workspace/archiveSession', request])
    f.here.mockClear()

    f.engines.one.answers['workspace/deleteSession'] = () => { throw new RemoteError('gateway/bad-request', 'active', {}) }
    expect(await f.call('workspace/deleteSession', request)).toMatchObject({ ok: false, error: { message: 'active' } })
    f.engines.one.answers['workspace/deleteSession'] = () => { throw new Error('unexpected') }
    await expect(f.call('workspace/deleteSession', request)).rejects.toThrow('unexpected')
    expect([f.here.mock.calls, f.transfer.away().length]).toEqual([[], 1])

    delete f.engines.one.answers['workspace/deleteSession']
    expect(await f.call('workspace/deleteSession', request)).toEqual({ ok: true, value: 'here' })
    expect(f.transfer.away()).toEqual([])
  })

  it('do not archive what the server could not archive', async () => {
    const f = await away()
    await leaves(f)
    expect(await f.call('workspace/archiveSession', { request: { sessionId: main } })).toEqual(unreachable)
    expect(f.here).not.toHaveBeenCalled()
  })
})

describe('streams of the page', () => {
  /** A stream of this computer that stays open after its items. */
  const endless = (...items: unknown[]) => async function* () {
    yield* items
    await new Promise(() => undefined)
  }
  const follow = { request: { address: main, activate: true } }

  it('follow a conversation to the side where it goes', async () => {
    const f = await fixture()
    const local = vi.fn(endless('copy'))
    const shown = await f.open('session/follow', follow, main, local)
    expect(await shown.next()).toEqual({ done: false, value: 'copy' })
    expect(local).toHaveBeenCalledExactlyOnceWith({ payload: { args: follow }, signal: expect.any(AbortSignal) as AbortSignal })
    const ended = shown.next()
    await f.cloud.switch(shop, main, one, {}, signal)
    expect(await ended).toEqual({ done: true, value: undefined })

    const there = await f.open('session/follow', follow, main, endless('never'))
    const item = there.next()
    await vi.waitFor(() => { expect(f.engines.one.socket.opened('session/follow')).toEqual({ args: follow }) })
    f.engines.one.socket.say('session/follow', 'live')
    expect(await item).toEqual({ done: false, value: 'live' })
    await vi.waitFor(() => { expect(f.engines.one.socket.received).toContainEqual(expect.objectContaining({ type: 'item', value: 'typed' })) })
    const failed = there.next()
    f.engines.one.socket.finish('session/follow', 'no such conversation')
    await expect(failed).rejects.toThrow('no such conversation')
  })

  it('end once a lost server is back, so that the page asks for the rest', async () => {
    const f = await away()
    const shown = await f.open('session/follow', follow, main, endless('never'))
    const live = shown.next()
    await vi.waitFor(() => { expect(f.engines.one.socket.opened('session/follow')).toBeDefined() })
    f.engines.one.socket.say('session/follow', 'live')
    expect(await live).toEqual({ done: false, value: 'live' })
    const ended = vi.fn()
    const ending = shown.next().then(ended)
    await leaves(f)
    expect(ended).not.toHaveBeenCalled()
    await returns(f)
    await ending
    expect(ended).toHaveBeenCalledWith({ done: true, value: undefined })
  })

  it('show the copy kept here until the server answers', async () => {
    const f = await away()
    await leaves(f)
    const local = vi.fn(endless('copy'))
    const shown = await f.open('session/follow', follow, main, local)
    expect(await shown.next()).toEqual({ done: false, value: 'copy' })
    expect(local).toHaveBeenCalledExactlyOnceWith({
      payload: { args: { request: { address: main } } }, signal: expect.any(AbortSignal) as AbortSignal,
    })
    const ended = shown.next()

    const caller = new AbortController()
    const left = (await f.open('job/follow', {}, main, endless('never'), caller.signal)).next()
    const waiting = (await f.open('job/follow', { id: 'a' }, main, endless('never'))).next()
    await settled()
    caller.abort()
    expect(await left).toEqual({ done: true, value: undefined })
    await returns(f)
    expect(await ended).toEqual({ done: true, value: undefined })
    await vi.waitFor(() => { expect(f.engines.one.socket.opened('job/follow')).toEqual({ args: { id: 'a' } }) })
    f.engines.one.socket.finish('job/follow')
    expect(await waiting).toEqual({ done: true, value: undefined })
  })

  it('open with the copy kept here when the page accepts one, also while the conversation changes side', async () => {
    const f = await away()
    const opening = { type: 'snapshot', cursor: 1, records: [{ event: { type: 'turn/start' } }] }
    const closed = vi.fn()
    const local = vi.fn(async function* () {
      try {
        yield opening
        await new Promise(() => undefined)
      } finally {
        closed()
      }
    })
    const wanted = { request: { ...follow.request, copy: true } }
    const copied = async (): Promise<void> => {
      const shown = await f.open('session/follow', wanted, main, local)
      expect(await shown.next()).toEqual({ done: false, value: { ...opening, copy: true } })
      expect(await shown.next()).toEqual({ done: true, value: undefined })
      expect(closed).toHaveBeenCalledOnce()
      expect(local).toHaveBeenCalledExactlyOnceWith({ payload: { args: { request: { address: main } } }, signal })
      expect(f.engines.one.socket.opened('session/follow')).toBeUndefined()
      closed.mockClear()
      local.mockClear()
    }
    await copied()

    const taken = Promise.withResolvers<SessionId[]>()
    f.engines.one.answers['sessionTransfer/take'] = () => taken.promise
    const back = f.cloud.switch(shop, main, null, {}, signal)
    await vi.waitFor(() => { expect(f.transfer.placeOf(main)).toMatchObject({ moving: 'back' }) })
    await copied()
    taken.resolve([main])
    await back

    // Here nothing else has more, so the page follows the conversation itself.
    const shown = await f.open('session/follow', wanted, main, local)
    expect(await shown.next()).toEqual({ done: false, value: opening })
    expect(local).toHaveBeenCalledExactlyOnceWith({ payload: { args: follow }, signal: expect.any(AbortSignal) as AbortSignal })

    const opened = Promise.withResolvers<undefined>()
    f.engines.one.answers['sessionTransfer/open'] = () => opened.promise
    local.mockClear()
    const out = f.cloud.switch(shop, main, one, {}, signal)
    await vi.waitFor(() => { expect(f.transfer.placeOf(main)).toBeDefined() })
    closed.mockClear()
    await copied()
    opened.resolve(undefined)
    await out
  })

  it('open with the copy of a turn that is longer than the window', async () => {
    const f = await away()
    const opening = { type: 'snapshot', cursor: 900, hasMore: true, records: [{ event: { type: 'step/start' } }] }
    const shown = await f.open('session/follow', { request: { ...follow.request, copy: true } }, main, endless(opening))
    expect(await shown.next()).toEqual({ done: false, value: { ...opening, copy: true } })
    await shown.return?.()
  })

  it('ask the server when the copy kept here has nothing to show', async () => {
    const f = await away()
    const missing = new RemoteError('session/not-found', 'no such conversation', { sessionId: main })
    const refuse = (error: Error) => async function* () {
      await Promise.reject(error)
      yield undefined
    }
    const locals: [(() => AsyncIterable<unknown>), number][] = [
      [endless({ type: 'snapshot', records: [{ event: { type: 'session/title' } }] }), 0],
      [async function* () { /* nothing */ }, 0],
      [refuse(missing), 0],
      [refuse(new Error('damaged')), 1],
    ]
    for (const [local, warned] of locals) {
      f.warn.mockClear()
      const shown = await f.open('session/follow', { request: { ...follow.request, copy: true } }, main, local)
      const item = shown.next()
      f.engines.one.socket.received.length = 0
      // A server of another version refuses fields that it does not know.
      await vi.waitFor(() => { expect(f.engines.one.socket.opened('session/follow')).toEqual({ args: follow }) })
      f.engines.one.socket.say('session/follow', 'live')
      expect(await item).toEqual({ done: false, value: 'live' })
      expect(f.warn).toHaveBeenCalledTimes(warned)
      await shown.return?.()
    }
  })

  it('never end before the opening while another side may give it', async () => {
    const f = await away()
    const local = vi.fn(endless('copy'))
    const lost = await f.open('session/follow', follow, main, local)
    const first = lost.next()
    await vi.waitFor(() => { expect(f.engines.one.socket.opened('session/follow')).toBeDefined() })
    await leaves(f)
    expect(await first).toEqual({ done: false, value: 'copy' })
    await returns(f)
    expect(await lost.next()).toEqual({ done: true, value: undefined })
    vi.useRealTimers()

    f.engines.one.socket.received.length = 0
    const moved = await f.open('session/follow', follow, main, local)
    const second = moved.next()
    await vi.waitFor(() => { expect(f.engines.one.socket.opened('session/follow')).toBeDefined() })
    await f.cloud.switch(shop, main, null, {}, signal)
    expect(await second).toEqual({ done: false, value: 'copy' })
    expect(local).toHaveBeenLastCalledWith({ payload: { args: follow }, signal: expect.any(AbortSignal) as AbortSignal })
  })

  it('close what the side gives when the page stops reading', async () => {
    const f = await fixture()
    const closed = vi.fn()
    const shown = await f.open('session/follow', follow, main, async function* () {
      try {
        yield 'item'
        yield 'more'
      } finally {
        closed()
      }
    })
    await shown.next()
    await shown.return?.()
    expect(closed).toHaveBeenCalledOnce()
    await f.cloud.switch(shop, main, one, {}, signal)
    const there = await f.open('session/follow', follow, main, endless('never'))
    const item = there.next()
    await vi.waitFor(() => { expect(f.engines.one.socket.opened('session/follow')).toBeDefined() })
    f.engines.one.socket.say('session/follow', 'live')
    await item
    await there.return?.()
    expect(f.engines.one.socket.received.at(-1)).toMatchObject({ type: 'cancel' })
  })

  it('end without an opening when the side that has the conversation gives none', async () => {
    const f = await fixture()
    const here = await f.open('session/follow', follow, main, async function* () { /* nothing */ })
    expect(await here.next()).toEqual({ done: true, value: undefined })
    await f.cloud.switch(shop, main, one, {}, signal)
    const there = (await f.open('session/follow', follow, main, endless('never'))).next()
    await vi.waitFor(() => { expect(f.engines.one.socket.opened('session/follow')).toBeDefined() })
    f.engines.one.socket.finish('session/follow')
    expect(await there).toEqual({ done: true, value: undefined })
    await leaves(f)
    const copied = await f.open('session/follow', follow, main, async function* () { /* nothing */ })
    expect(await copied.next()).toEqual({ done: true, value: undefined })
  })

  it('wait for the first attempt to reach the server before the copy stands for the conversation', async () => {
    const connecting = Promise.withResolvers<undefined>()
    const f = await fixture(async ({ projects, transfer, engines }) => {
      engines.one.opening = connecting.promise
      engines.one.down = 'server_unreachable'
      await projects.claim(shop, one)
      await projects.update(shop, { away: true, directory: '/root/shop' })
      await transfer.mark(main, { place: one, directory: '/root/shop' })
    })
    const local = vi.fn(endless('copy'))
    const caller = new AbortController()
    const left = (await f.open('session/follow', follow, main, local, caller.signal)).next()
    const item = (await f.open('session/follow', follow, main, local)).next()
    await settled()
    caller.abort()
    expect(await left).toEqual({ done: true, value: undefined })
    expect(local).not.toHaveBeenCalled()
    connecting.resolve(undefined)
    expect(await item).toEqual({ done: false, value: 'copy' })
  })

  it('leave the others to this computer', async () => {
    const f = await away()
    const shown = await f.open('workspace/watch', {}, undefined, endless('here'))
    expect(await shown.next()).toEqual({ done: false, value: 'here' })
  })

  it('join what both sides announce, with the questions that still wait', async () => {
    const f = await away()
    const asked = { type: 'waterfall', event: 'user-question/request', eventId: 'q1', agentId: main }
    f.engines.one.socket.say('$events', { type: 'ready', clientId: 'client-9' }, asked)
    await settled()
    const ended = Promise.withResolvers<undefined>()
    const announced = await f.open('$events', {}, undefined, async function* () {
      yield { type: 'ready', clientId: 'page' }
      yield { type: 'emit', event: 'of-this-computer', args: [] }
      await ended.promise
    })
    const next = async (): Promise<unknown> => (await announced.next()).value
    expect([await next(), await next(), await next()]).toEqual([
      { type: 'ready', clientId: 'page' }, asked, { type: 'emit', event: 'of-this-computer', args: [] },
    ])
    const activity = { type: 'emit', event: 'api-session/activity', args: [main, 9] }
    f.engines.one.socket.say('$events', activity)
    expect(await next()).toEqual(activity)
    expect(await f.call('$events/result', { eventId: 'unknown' })).toEqual({ ok: true, value: 'here' })
    f.engines.one.answers['$events/result'] = () => { throw new CloudUnreachable('server_unreachable') }
    expect(await f.call('$events/result', { eventId: 'q1', clientId: 'page' })).toEqual(unreachable)
    f.engines.one.answers['$events/result'] = ({ clientId }) => clientId
    expect(await f.call('$events/result', { eventId: 'q1', clientId: 'page' })).toEqual({ ok: true, value: 'client-9' })
    expect(await next()).toEqual({ type: 'cancel', eventId: 'q1' })
    ended.resolve(undefined)
    expect(await next()).toBeUndefined()
  })

  it.each([
    ['$events', { type: 'emit', event: 'of-this-computer', args: [] }, { type: 'emit', event: 'api-session/activity', args: [main, 9] }],
    ['session/control', { type: 'baseline', value: { projections: {} } }, { type: 'projection', sessionId: main, seq: 2, changes: [] }],
  ])('tell nothing more to a page that left "%s"', async (endpoint, late, frame) => {
    const f = await away()
    const more = Promise.withResolvers<undefined>()
    const page = await f.open(endpoint, {}, undefined, async function* () {
      yield { type: 'ready', clientId: 'page' }
      await more.promise
      yield late
    })
    await page.next()
    await page.return?.()
    more.resolve(undefined)
    await settled()
    const push = vi.spyOn(Outlet.prototype, 'push')
    onTestFinished(() => { push.mockRestore() })
    f.engines.one.socket.say(endpoint, frame)
    await settled()
    expect(push).not.toHaveBeenCalled()
  })

  it('join the observable values of both sides after those of this computer', async () => {
    const f = await away()
    const values = { asOfSeq: 1, values: { title: 'A' } }
    f.engines.one.socket.say('session/control', { type: 'baseline', value: { projections: { [main]: values, 'session-foreign': values } } })
    await settled()
    const ended = Promise.withResolvers<undefined>()
    const local = [{ type: 'projection', sessionId: second, seq: 1, changes: [] }, { type: 'baseline', value: { projections: {} } }]
    const observed = await f.open('session/control', {}, undefined, async function* () {
      yield* local
      await ended.promise
    })
    const next = async (): Promise<unknown> => (await observed.next()).value
    expect([await next(), await next(), await next()]).toEqual([
      ...local, { type: 'projection', sessionId: main, seq: 1, changes: [{ key: 'title', val: 'A' }] },
    ])
    const change = { type: 'projection', sessionId: main, seq: 2, changes: [{ key: 'title', val: 'B' }] }
    f.engines.one.socket.say('session/control', change)
    expect(await next()).toEqual(change)
    ended.resolve(undefined)
    expect(await next()).toBeUndefined()
  })
})

describe('requests of exact routes', () => {
  const text = async (response: Promise<Response>) => (await response).text()

  it('reach the server of the conversation or of the file', async () => {
    const f = await away()
    expect(await text(f.request('changes.diff?sessionId=session-main&seq=4'))).toBe('from the server')
    expect(await text(f.request('media?path=%2Froot%2Fshop%2Fa.png'))).toBe('from the server')
    expect(await text(f.request('upload?sessionId=session-second', { method: 'POST', body: 'x' }))).toBe('from the server')
    expect(f.there.texts(second)).toHaveLength(3)
    expect(f.links.one.requests.map(({ method, url }) => [method, new URL(url).pathname])).toEqual([
      ['GET', '/api/changes.diff'], ['GET', '/api/media'], ['POST', '/api/upload'],
    ])
    expect(await text(f.request('plugins'))).toBe('here unchanged')
    expect(await text(f.request('server-browser.file?sessionId=session-main', { method: 'POST', body: 'x' }))).toBe('here unchanged')
    expect(await text(f.request('media?path=%2Froot%2Fshopping%2Fa.png'))).toBe('here unchanged')
    f.links.one.respond = () => { throw new Error('unexpected') }
    await expect(f.request('media?path=%2Froot%2Fshop%2Fa.png')).rejects.toThrow('unexpected')
  })

  it('read files of this computer when the server is away or the conversation came back', async () => {
    const f = await away()
    const local = 'here ?sessionId=session-main&path=%2Fwork%2Fshop%2Fa.png'
    const media = 'media?sessionId=session-main&path=%2Froot%2Fshop%2Fa.png'
    await leaves(f)
    expect(await text(f.request(media))).toBe(local)
    expect((await f.request('upload?sessionId=session-main', { method: 'POST', body: 'x' })).status).toBe(503)
    await returns(f)
    expect(await text(f.request(media))).toBe('from the server')
    expect(await f.cloud.switch(shop, main, null, {}, signal)).toEqual(done)
    expect(await text(f.request(media))).toBe(local)
  })

  it('open files that a conversation shows with the applications of this computer', async () => {
    const f = await away()
    f.links.one.respond = () => Response.json({ files: [{ path: 'src/a.ts' }, { path: '/root/shop/b.ts' }] })
    const applications = await f.request('changes.open?sessionId=session-main&seq=4&index=0')
    expect(await applications.json()).toEqual([{ id: 'editor' }])
    expect(f.links.one.requests.map(({ url }) => url)).toEqual(['http://localhost/api/changes.summary?sessionId=session-main&seq=4&index=0'])
    const read = f.sessionController.workspacePathApplications.mock.calls
    expect(read.map(([request]) => request)).toEqual([{ path: join(shop, 'src/a.ts') }])
    for (const query of ['', '&action=reveal', '&application=editor']) {
      expect((await f.request(`changes.open?sessionId=session-main&seq=4&index=1${query}`, { method: 'POST' })).status).toBe(204)
    }
    const path = '/work/shop/b.ts'
    const opened = f.sessionController.openWorkspacePath.mock.calls
    expect(opened.map(([request]) => request)).toEqual([{ path }, { path, action: 'reveal' }, { path, application: 'editor' }])
    expect(await text(f.request('changes.open?sessionId=session-main&seq=4&index=9'))).toBe('here unchanged')
  })

  it('open files of conversations that run here with their own route, unless only the server named them so', async () => {
    const f = await away()
    const shows = (path: string) => { f.sessionQuery.readEvent.mockResolvedValue({ target: { data: { files: [{ path }] } } }) }
    const presented = (id: SessionId, init?: RequestInit) => f.request(`present.open?sessionId=${id}&seq=4&index=0`, init)
    const changed = (id: SessionId, init?: RequestInit) => f.request(`changes.open?sessionId=${id}&seq=4&index=0`, init)
    shows('/root/shop/a.ts')
    for (const init of [{}, { method: 'POST' }]) {
      expect(await text(presented(second, init))).toBe('here unchanged')
      expect(await text(changed(second, init))).toBe('here unchanged')
    }
    expect(f.transfer.placeOf(second)).toBeUndefined()
    expect(f.sessionQuery.readEvent).not.toHaveBeenCalled()

    f.route.mockImplementation(async () => new Response('no such file', { status: 404 }))
    expect(await (await presented(second)).json()).toEqual([{ id: 'editor' }])
    expect((await presented(second, { method: 'POST' })).status).toBe(204)
    expect([f.sessionController.workspacePathApplications, f.sessionController.openWorkspacePath].map(({ mock }) => mock.calls[0]?.[0]))
      .toEqual([{ path: '/work/shop/a.ts' }, { path: '/work/shop/a.ts' }])
    for (const refused of [presented(alone), changed(second)]) expect(await text(refused)).toBe('no such file')
    for (const own of ['/work/shop/a.ts', 'a.ts']) {
      shows(own)
      for (const init of [{}, { method: 'POST' }]) expect(await text(presented(second, init))).toBe('no such file')
    }
    f.sessionQuery.readEvent.mockRejectedValue(new Error('no such event'))
    expect(await text(presented(second))).toBe('no such file')

    for (const outside of ['../a.ts', '/work/a.ts', '/root/shop/../../work/shopping/a.ts', '..']) {
      shows(outside)
      f.links.one.respond = () => Response.json({ files: [{ path: outside }] })
      for (const id of [main, second]) expect(await text(presented(id, { method: 'POST' }))).toBe('no such file')
      expect(await text(changed(main, { method: 'POST' }))).toBe('no such file')
    }
    expect(f.sessionController.openWorkspacePath).toHaveBeenCalledOnce()
    shows('..a.ts')
    expect(await (await presented(main)).json()).toEqual([{ id: 'editor' }])
    expect(f.sessionController.workspacePathApplications).toHaveBeenLastCalledWith({ path: join(shop, '..a.ts') }, expect.any(AbortSignal))
  })

  it('read a file in the project of its conversation when two servers use the same folder', async () => {
    const f = await fixture(async ({ projects, project }) => {
      project('/work/blog', third)
      for (const [path, server] of [[shop, one], ['/work/blog', two]] as const) {
        await projects.claim(path, server)
        await projects.update(path, { directory: '/root/app' })
      }
    })
    const read = (id: SessionId) => text(f.request(`media?sessionId=${id}&path=%2Froot%2Fapp%2Fa.png`))
    expect(await Promise.all([read(main), read(third)])).toEqual([
      'here ?sessionId=session-main&path=%2Fwork%2Fshop%2Fa.png', 'here ?sessionId=session-third&path=%2Fwork%2Fblog%2Fa.png',
    ])
  })
})

describe('a computer that starts again', () => {
  const at = { place: one, directory: '/root/shop' }

  it.each(['opening', 'back'] as const)('undoes a move that stopped while "%s"', async (moving) => {
    const f = await fixture(async ({ transfer, engines }) => {
      await transfer.mark(main, { ...at, moving })
      engines.one.transfer.add(main, ['one', 'two', 'three', 'four'])
    })
    await vi.waitFor(() => { expect(f.transfer.away()).toEqual([]) })
    expect(f.transfer.texts(main)).toHaveLength(4)
    expect(f.engines.one.transfer.placeOf(main)).toEqual({ place: 'computer' })
  })

  it('forgets a move that did not reach the server, and tells when it cannot', async () => {
    const f = await fixture(({ transfer }) => transfer.mark(main, { ...at, moving: 'out' }))
    await vi.waitFor(() => { expect(f.transfer.away()).toEqual([]) })
    expect(f.engines.one.sockets).toEqual([])
    const broken = await fixture(async ({ transfer }) => {
      await transfer.mark(main, { ...at, moving: 'out' })
      vi.spyOn(transfer, 'release').mockRejectedValueOnce(new Error('disk error'))
    })
    await vi.waitFor(() => { expect(broken.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('disk error')) })
  })

  it('discards only the copy that was being written, and brings all of it when its server answers', async () => {
    const partial = 'session-partial' as SessionId
    const answering = Promise.withResolvers<undefined>()
    const f = await fixture(async ({ transfer, projects, engines }) => {
      transfer.add(partial, ['one', 'two'])
      await transfer.hold(partial, { place: one })
      await projects.leave({ id: main, server: one, kept: partial, partial: true })
      await projects.leave({ id: second, server: two, kept: alone })
      engines.two.opening = answering.promise
      engines.one.transfer.add(main, ['one', 'two', 'three', 'four, there'])
      engines.one.opening = answering.promise
    })
    await vi.waitFor(() => { expect(f.transfer.texts(partial)).toBeUndefined() })
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([{ id: main, server: one }, { id: second, server: two, kept: alone }]) })
    expect([f.transfer.away(), f.workspaces[0]?.sessionIds, f.transfer.texts(alone)]).toEqual([[], [main, second], ['alone']])
    answering.resolve(undefined)
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([]) })
    expect(f.workspaces[0]?.sessionIds.slice(2).map(id => f.transfer.texts(id))).toEqual([['one', 'two', 'three', 'four, there']])
    expect(f.transfer.texts(main)).toEqual(['one', 'two', 'three'])
    expect(f.warn).not.toHaveBeenCalled()
  })

  it('adopts a finished copy, and starts over the one that never began', async () => {
    const [finished, never] = ['session-finished', 'session-never'] as SessionId[] as [SessionId, SessionId]
    const answering = Promise.withResolvers<undefined>()
    const f = await fixture(async ({ transfer, projects, engines }) => {
      transfer.add(finished, ['one', 'two', 'three', 'four, there', 'mine'])
      await projects.leave({ id: main, server: one, kept: finished, partial: true })
      await projects.leave({ id: second, server: one, kept: never, partial: true })
      engines.one.transfer.add(main, ['one', 'two', 'three', 'four, there'])
      engines.one.opening = answering.promise
    })
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([{ id: main, server: one, kept: finished }, { id: second, server: one }]) })
    expect(f.workspaces[0]?.sessionIds).toEqual([main, second, finished])
    answering.resolve(undefined)
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([]) })
    expect([f.workspaces[0]?.sessionIds, f.transfer.texts(finished)?.at(-1)]).toEqual([[main, second, finished], 'mine'])
    expect(f.engines.one.transfer.logs.size).toBe(0)
  })

  it('returns its subagents with what the user allowed here after a return that was interrupted', async () => {
    const fresh = 'session-fresh' as SessionId
    const f = await fixture(async ({ transfer, engines }) => {
      for (const id of [main, agent]) transfer.append(id, { text: 'project only' }, 'sandbox/mode')
      await transfer.mark(main, { ...at, moving: 'back' })
      transfer.add(fresh, ['new'], main)
      await transfer.limit(agent, agent)
      await transfer.limit(fresh, main)
      for (const [id, texts] of [[main, ['one', 'two', 'three']], [agent, ['of the subagent']], [fresh, ['new']]] as const) {
        engines.one.transfer.add(id, texts, id === main ? undefined : main)
        if (id !== fresh) engines.one.transfer.append(id, { text: 'project only' }, 'sandbox/mode')
        engines.one.transfer.append(id, { text: 'everything' }, 'sandbox/mode')
      }
      for (const id of [agent, fresh]) {
        transfer.append(id, { text: 'everything' }, 'sandbox/mode')
        await transfer.hold(id, { place: one })
      }
    })
    await vi.waitFor(() => { expect(f.transfer.away()).toEqual([]) })
    const last = ['everything', 'project only']
    expect([main, agent, fresh].map(id => f.transfer.texts(id)?.slice(-2))).toEqual([last, last, last])
  })

  it('gives back what was copied without a move that waits for the rest, with what it may do here', async () => {
    const [forked, nested] = ['session-forked', 'session-nested'] as SessionId[] as [SessionId, SessionId]
    const answering = Promise.withResolvers<undefined>()
    const f = await fixture(async ({ transfer, projects, engines }) => {
      engines.one.opening = answering.promise
      transfer.add(forked, ['forked'])
      transfer.add(nested, ['nested'], second)
      for (const id of [agent, forked, nested]) {
        transfer.append(id, { text: 'project only' }, 'sandbox/mode')
        await transfer.limit(id, id)
        transfer.append(id, { text: 'everything' }, 'sandbox/mode')
        await transfer.mark(id, { place: one, ...id === forked ? { moving: 'out' } : {} })
      }
      await transfer.mark(second, at)
      await projects.claim(shop, one)
      await projects.update(shop, { away: true, directory: '/root/shop' })
    })
    await vi.waitFor(() => { expect(f.transfer.away()).toEqual([[nested, { place: one }], [second, at]]) })
    expect([agent, forked, nested].map(id => f.transfer.texts(id)?.at(-1))).toEqual(['project only', 'project only', 'everything'])
    answering.resolve(undefined)
  })

  it('keeps the subagents of a conversation whose return was interrupted, until it returns with them', async () => {
    const nested = 'session-nested-subagent' as SessionId
    const answering = Promise.withResolvers<undefined>()
    const f = await fixture(async ({ transfer, engines }) => {
      transfer.add(nested, ['nested'], agent)
      await transfer.mark(main, { ...at, moving: 'back' })
      for (const id of [agent, nested]) await transfer.hold(id, { place: one })
      engines.one.transfer.add(main, ['one', 'two', 'three', 'four'])
      engines.one.transfer.add(agent, ['of the subagent', 'more'], main)
      engines.one.transfer.add(nested, ['nested', 'more'], agent)
      engines.one.opening = answering.promise
    })
    await settled()
    expect(f.transfer.away()).toEqual([[main, { ...at, moving: 'back' }], [agent, { place: one }], [nested, { place: one }]])
    expect([agent, nested].map(id => f.transfer.texts(id))).toEqual([['of the subagent'], ['nested']])
    const release = vi.spyOn(f.transfer, 'release')
    answering.resolve(undefined)
    await vi.waitFor(() => { expect(f.transfer.away()).toEqual([]) })
    expect([main, agent, nested].map(id => f.transfer.texts(id)?.length)).toEqual([4, 2, 2])
    expect(release.mock.calls).toEqual([[nested], [agent], [main]])
    expect(f.engines.one.calls.map(([endpoint]) => endpoint)).not.toContain('sessionTransfer/open')
    expect(f.warn).not.toHaveBeenCalled()
  })

  it('asks a server that no project uses any more for what it did', async () => {
    const f = await fixture(async ({ projects, engines }) => {
      await projects.claim(shop, two)
      await projects.leave({ id: main, server: one })
      engines.one.transfer.add(main, ['one', 'two', 'three', 'four, there'])
    })
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([]) })
    expect(f.workspaces[0]?.sessionIds.slice(2).map(id => f.transfer.texts(id)?.at(-1))).toEqual(['four, there'])
  })

  it('answers here when a move was interrupted and its server does not answer', async () => {
    const f = await fixture(async ({ transfer, engines }) => {
      await transfer.mark(main, { ...at, moving: 'opening' })
      engines.one.down = 'starting'
    })
    expect(await f.call('session/prompt', {}, main)).toEqual({ ok: true, value: 'here' })
    expect([f.transfer.away(), f.projects.left()]).toEqual([[], [{ id: main, server: one }]])
  })

  it('follows again what its servers have, and keeps the files of projects there the same', async () => {
    const f = await fixture(async ({ projects, transfer, engines }) => {
      await projects.claim(shop, one)
      await projects.update(shop, { away: true, directory: '/root/shop', secrets: true })
      await projects.claim('/work/never-copied', one)
      await projects.claim('/work/blog', two)
      await projects.leave({ id: second, server: two })
      await transfer.mark(main, at)
      engines.one.transfer.add(main, ['one', 'two', 'three', 'four'])
    })
    await vi.waitFor(() => { expect(f.transfer.texts(main)).toHaveLength(4) })
    expect(f.engines.one.transfer.directories.get(main)).toBe('/root/shop')
    expect(f.files.keep.mock.calls).toEqual([[expect.objectContaining({ root: shop, secrets: true })]])
    expect((await places(f)).servers.map(({ id }) => id)).toEqual([one, two])
    await vi.waitFor(() => { expect(f.projects.left()).toEqual([]) })
    const asked = (engine: Engine) => engine.calls.filter(([, args]) => args.sessionId === second).map(([endpoint]) => endpoint)
    expect([asked(f.engines.one), asked(f.engines.two)]).toEqual([[], ['sessionTransfer/describe']])
  })
})

describe('what a server announces', () => {
  it('copies logs that grew, and files once a conversation finished', async () => {
    const f = await away()
    f.there.append(main, { text: 'four' })
    f.engines.one.socket.say('sessionTransfer/changes', { sessionIds: [main, second] }, { sessionIds: [main] })
    await vi.waitFor(() => { expect(f.transfer.texts(main)).toEqual(['one', 'two', 'three', 'four']) })
    f.files.flush.mockClear()
    const finished = (id: string) => ({ type: 'emit', event: 'api-session/status', args: [id, false] })
    f.engines.one.socket.say('$events', finished('session-foreign'), finished(main))
    await vi.waitFor(() => { expect(f.files.flush).toHaveBeenCalledExactlyOnceWith(f.projects.get(shop)?.identity) })
  })

  it('copies again after a copy that lost its server', async () => {
    const f = await away()
    f.there.append(main, { text: 'four' })
    f.engines.one.answers['sessionTransfer/read'] = () => {
      delete f.engines.one.answers['sessionTransfer/read']
      throw new CloudUnreachable('server_unreachable')
    }
    f.engines.one.socket.say('sessionTransfer/changes', { sessionIds: [main] }, { sessionIds: [main] })
    await vi.waitFor(() => { expect(f.transfer.texts(main)).toHaveLength(4) })
    expect(f.warn).not.toHaveBeenCalled()
  })

  it('leaves alone a conversation that came back while its server was away', async () => {
    const f = await away()
    await leaves(f)
    const reading = Promise.withResolvers<undefined>()
    const mark = vi.spyOn(f.transfer, 'mark').mockImplementationOnce(async () => { await reading.promise })
    const switching = f.cloud.switch(shop, main, null, { copied: true }, signal)
    await vi.waitFor(() => { expect(mark).toHaveBeenCalledOnce() })
    f.engines.one.calls.length = 0
    await returns(f)
    reading.resolve(undefined)
    expect(await switching).toEqual(done)
    await settled()
    expect(f.engines.one.calls.map(([endpoint]) => endpoint)).not.toContain('sessionTransfer/open')
  })

  it('gives the program of the files a session of the server, unless it does not answer', async () => {
    const f = await away()
    const access = (rejected: boolean) => f.files.options.access(one, rejected)
    expect(await access(false)).toEqual({ address: '127.0.0.1:9', fingerprint: 'a'.repeat(64), session: 'session' })
    expect(await access(true)).toMatchObject({ session: 'new-session' })
    await leaves(f)
    await expect(access(false)).rejects.toThrow('server_unreachable')
    expect(f.files.cut).toHaveBeenCalledExactlyOnceWith(one)
  })
})

describe('the state of the cloud mode', () => {
  it('tells every change until nobody listens', async () => {
    const f = await fixture()
    const watcher = new AbortController()
    const told = f.cloud.watch(watcher.signal)
    expect((await told.next()).value).toEqual({ available: true, projects: [], servers: [], absence: null })
    await f.cloud.switch(shop, main, one, {}, signal)
    const same = state({})
    f.files.states.set(f.projects.get(shop)?.identity ?? '', same)
    f.files.options.changed()
    let last: CloudPlaces | undefined
    while (last?.projects[0]?.files !== same) last = (await told.next()).value as CloudPlaces
    expect(last).toEqual({
      available: true, projects: [{ path: shop, server: one, directory: '/root/shop', away: true, secrets: false, files: same, going: false }],
      servers: [{ id: one, state: 'ready' }], absence: null,
    })
    watcher.abort()
    expect(await told.next()).toEqual({ done: true, value: undefined })
  })

  it('tells what the user missed until it was seen', async () => {
    const f = await fixture()
    const since = '2026-12-31T08:00:00Z'
    const missed = { id: main, state: 'finished', at: '2026-12-31T09:00:00Z' }
    f.engines.one.base = () => ({ status: 200, text: JSON.stringify({ since, conversations: [missed] }) })
    await f.cloud.switch(shop, main, one, {}, signal)
    await vi.waitFor(async () => { expect((await places(f)).absence).toEqual({ since, conversations: [missed] }) })
    expect(f.engines.one.asked).toEqual([['POST', '/v1/cloud/away', '{}']])
    f.cloud.seen(main)
    expect((await places(f)).absence).toBeNull()
  })

  it('applies what the user decides about the files of a known project', async () => {
    const f = await away()
    const identity = f.projects.get(shop)?.identity
    f.files.resolve.mockResolvedValueOnce(['a (server).ts'])
    expect(await f.cloud.resolve(shop, 'a.ts', 'both')).toEqual(['a (server).ts'])
    expect(f.files.resolve).toHaveBeenCalledExactlyOnceWith(identity, 'a.ts', 'both')
    expect(await f.cloud.restore(shop)).toBe(true)
    expect(f.files.restore).toHaveBeenCalledExactlyOnceWith(identity)
    expect(await f.cloud.allowSecrets(shop, true)).toBe(true)
    expect(f.files.keep).toHaveBeenLastCalledWith(expect.objectContaining({ identity, secrets: true }))
    expect((await places(f)).projects[0]?.secrets).toBe(true)
    f.files.keep.mockRejectedValueOnce(new CloudFilesError('unreachable'))
    expect(await f.cloud.allowSecrets(shop, false)).toBe(true)
    expect((await places(f)).projects[0]?.secrets).toBe(false)

    f.files.restore.mockRejectedValueOnce(new CloudFilesError('unreachable'))
    expect(await f.cloud.restore(shop)).toBe(false)
    expect(f.warn).not.toHaveBeenCalled()
    f.files.resolve.mockRejectedValueOnce(new Error('unexpected'))
    expect(await f.cloud.resolve(shop, 'a.ts', 'server')).toBeNull()
    expect(f.warn).toHaveBeenCalledOnce()
    expect([await f.cloud.resolve('/work/other', 'a.ts', 'server'), await f.cloud.restore('/work/other'), await f.cloud.allowSecrets('/work/other', true)])
      .toEqual([null, false, false])
  })

  it('is explained in the log of this computer', async () => {
    const f = await fixture()
    f.files.options.warn(Object.assign(new Error('without a stack'), { stack: undefined }))
    f.cloud.warn('only text')
    expect(f.warn.mock.calls).toEqual([['cloud conversations: without a stack'], ['cloud conversations: only text']])
  })

  it('ends with the plugin that offers it', async () => {
    const f = await away()
    await f.ctx.fiber.dispose()
    expect(f.files.close).toHaveBeenCalledOnce()
    expect(f.engines.one.sockets.map(({ readyState }) => readyState)).toEqual([3])
    expect(f.relays.calls).toBeUndefined()
  })
})
