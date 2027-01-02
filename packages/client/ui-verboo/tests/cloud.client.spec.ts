import { getEventListeners } from 'node:events'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { CloudPlace, CloudPlaces, CloudServer, CloudServerId, CloudSwitch } from '@deepseek-ai/dsh-api-verboo-product/types'
import { CloudMode, type CloudApi, type CloudQuestion } from '../src/client/cloud.ts'
import { blog, filesOf, lab, placeOf, server, shop, site } from './cloud-fixture.client.ts'

const retryMs = 2_000
const askMs = 5_000
type State = CloudPlaces['servers'][number]['state']

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function open({ servers = [server(shop, 'Shop')], projects = [], states = {} }: {
  servers?: CloudServer[]
  projects?: CloudPlace[]
  states?: Record<CloudServerId, State>
} = {}) {
  const api = {
    switch: vi.fn<CloudApi['switch']>().mockResolvedValue({ outcome: 'done' }),
    start: vi.fn<CloudApi['start']>().mockResolvedValue(true),
    resolve: vi.fn<CloudApi['resolve']>().mockResolvedValue([]),
    restore: vi.fn<CloudApi['restore']>().mockResolvedValue(true),
    allowSecrets: vi.fn<CloudApi['allowSecrets']>().mockResolvedValue(true),
    join: vi.fn<CloudApi['join']>().mockResolvedValue(true),
    abandon: vi.fn<CloudApi['abandon']>().mockResolvedValue(undefined),
    titleOf: vi.fn<CloudApi['titleOf']>(path => [site, blog].find(one => one.path === path)?.title ?? `Project of ${path}`),
  }
  const mode = new CloudMode(api, retryMs, askMs)
  onTestFinished(() => { mode.dispose() })
  const report = (next: CloudPlace[], now: Record<CloudServerId, State> = states) => {
    const servers = Object.entries(now).map(([id, state]) => ({ id: id as CloudServerId, state }))
    mode.place({ available: true, projects: next, servers, absence: null })
  }
  report(projects)
  mode.own(servers)
  return {
    api, mode, report,
    shown: ({ path } = site) => ({ ...mode.of(path).getSnapshot(), asked: mode.state.getSnapshot().asked }),
    /** Use the button of a project whose conversation is open. */
    toggle: (project = site) => {
      mode.focus(project)
      mode.toggle(project.path)
    },
    details: (project = site) => {
      mode.focus(project)
      mode.details(project.path)
    },
    question: () => mode.state.getSnapshot().asked?.question,
    settle: () => vi.advanceTimersByTimeAsync(0),
    retry: () => vi.advanceTimersByTimeAsync(retryMs),
    destinations: () => api.switch.mock.calls.map(call => call[2]),
    /** Leave the next request to the Host unanswered. */
    hold: () => {
      const { promise, resolve } = Promise.withResolvers<CloudSwitch>()
      api.switch.mockReturnValueOnce(promise)
      return async (result: CloudSwitch) => {
        resolve(result)
        await vi.advanceTimersByTimeAsync(0)
      }
    },
  }
}

it('lists the projects that have a folder on a server, and offers it while it can take one', () => {
  const f = open({ projects: [
    placeOf({ directory: '/projects/site' }), placeOf({ path: blog.path, directory: null }), placeOf({ path: '/work/other', server: lab, directory: '/projects/other' }),
  ] })
  expect(f.mode.projectsOn(shop)).toEqual([{ directory: '/projects/site', title: 'Site' }])
  expect(f.mode.projectsOn(lab)).toEqual([{ directory: '/projects/other', title: 'Project of /work/other' }])
  expect(f.mode.offered).toBe(true)
  f.mode.own([])
  expect(f.mode.offered).toBe(false)
  f.mode.place({ available: false, projects: [], servers: [], absence: null })
  expect(f.mode.offered).toBe(false)
})

it('offers nothing before the first reports and needs a server or a question to do anything', async () => {
  const f = open()
  f.mode.own(null)
  expect(f.shown()).toEqual({ offered: false, servers: [], place: null, next: null, state: 'connecting', change: null, asked: null })
  f.toggle()
  f.mode.decide(shop)
  f.mode.abandon()
  await f.mode.restore()
  await f.mode.allowSecrets(true)
  expect(f.shown().asked).toBeNull()
  const { titleOf: _named, ...operations } = f.api
  for (const operation of Object.values(operations)) expect(operation).not.toHaveBeenCalled()
})

it('is offered to accounts with an active server, and to a project that has to return', () => {
  const one = (status: CloudServer['status']) => [server(shop, 'Shop', status)]
  for (const [servers, projects, offered] of [
    [[], [], false], [[], [placeOf()], false], [[], [placeOf({ away: true })], true],
    [one('creating'), [], false], [one('terminated'), [], false], [one('suspended'), [], false], [one('suspended'), [placeOf({ away: true })], true],
    [one('running'), [], true], [one('stopped'), [], true], [one('reinstalling'), [], true], [one('unknown'), [], true],
  ] as const) expect(open({ servers: [...servers], projects: [...projects] }).shown().offered).toBe(offered)

  const f = open()
  void f.hold()
  f.toggle()
  f.mode.own(one('suspended'))
  expect([f.shown().offered, f.shown(blog).offered]).toEqual([true, false])
  f.mode.place({ available: false, projects: [], servers: [], absence: null })
  expect(f.shown().offered).toBe(false)
})

it('knows when a server can take a project and no listed one uses it', async () => {
  const one = (status: CloudServer['status']) => [server(shop, 'Shop', status)]
  const away = placeOf({ away: true })
  for (const [servers, projects, listed, unused] of [
    [one('running'), [], [site], true], [one('stopped'), [], [site, blog], true], [one('running'), [placeOf()], [site], true],
    [one('running'), [], [], false], [[], [], [site], false], [one('creating'), [], [site], false], [one('suspended'), [], [site], false],
    [one('unknown'), [], [site], false], [one('reinstalling'), [], [site], false],
    [one('running'), [away], [site, blog], false], [one('running'), [away], [blog], true],
  ] as const) {
    const f = open({ servers: [...servers], projects: [...projects] })
    expect(f.mode.unused.getSnapshot()).toBe(false)
    f.mode.list(listed.map(({ path }) => path))
    expect([servers[0]?.status, projects.length, listed.length, f.mode.unused.getSnapshot()])
      .toEqual([servers[0]?.status, projects.length, listed.length, unused])
  }

  const f = open()
  const seen = vi.fn()
  f.mode.list([site.path, blog.path])
  f.mode.unused.subscribe(() => { seen(f.mode.unused.getSnapshot()) })
  const there = f.hold()
  f.toggle()
  f.report([placeOf({ going: true })])
  await there({ outcome: 'done' })
  expect(f.mode.unused.getSnapshot()).toBe(false)
  f.report([away])
  const back = f.hold()
  f.toggle()
  f.report([placeOf()])
  await back({ outcome: 'done' })
  f.mode.place({ available: false, projects: [], servers: [], absence: null })
  expect(seen.mock.calls).toEqual([[false], [true], [false]])
})

it('takes the open conversation along only with its own project', () => {
  const f = open()
  f.mode.focus(site)
  f.mode.toggle(blog.path)
  f.mode.toggle(site.path)
  f.mode.focus(null)
  f.mode.toggle('/work/other')
  expect(f.api.switch.mock.calls.map(call => call.slice(0, 2))).toEqual([[blog.path, null], [site.path, site.sessionId], ['/work/other', null]])
})

it('offers only servers that can work now or after a command', () => {
  const statuses: CloudServer['status'][] = [
    'creating', 'running', 'stopped', 'reinstalling', 'suspended', 'terminating', 'terminated', 'unknown',
  ]
  const f = open({ servers: statuses.map(status => server(status as string as CloudServerId, status, status)) })
  expect(f.shown().servers).toEqual(['running', 'stopped', 'reinstalling', 'suspended', 'unknown']
    .map(status => ({ id: status, name: status, status })))
})

it('takes the project to the only server and brings it back', async () => {
  const f = open({ states: { [shop]: 'ready' } })
  const there = f.hold()
  f.toggle()
  expect(f.shown()).toMatchObject({ change: { server: shop, waiting: false }, state: 'ready' })
  expect(f.api.switch).toHaveBeenCalledExactlyOnceWith(site.path, site.sessionId, shop, {}, expect.any(AbortSignal))
  await there({ outcome: 'done' })
  f.report([placeOf({ away: true })])
  expect(f.shown()).toMatchObject({ change: null, asked: null, place: { away: true }, state: 'ready' })

  const back = f.hold()
  f.toggle()
  expect(f.shown()).toMatchObject({ change: { server: null }, state: 'ready' })
  await back({ outcome: 'done' })
  expect(f.shown()).toMatchObject({ change: null, asked: null })
  expect(f.destinations()).toEqual([shop, null])
})

it('chooses the server of the project, then one that other projects use, then the first, and lets the user change a first choice', () => {
  const both = [server(shop, 'Shop'), server(lab, 'Lab')]
  const suspended = server(shop, 'Shop', 'suspended')
  const other = (id: CloudServerId) => placeOf({ path: blog.path, server: id })
  const cases: [CloudServer[], CloudPlace[], CloudServerId | null, boolean][] = [
    [both, [], shop, true],
    [both, [other(lab)], lab, true],
    [both, [other(lab), placeOf()], shop, false],
    [both, [placeOf({ server: 'erased' as CloudServerId }), other(lab)], lab, false],
    [[suspended, server(lab, 'Lab')], [other(shop)], lab, false],
    [[suspended, server(lab, 'Lab')], [placeOf()], shop, false],
    [[suspended], [], shop, false],
    [[], [], null, false],
  ]
  for (const [servers, projects, next, asks] of cases) {
    const f = open({ servers, projects })
    expect(f.shown().next).toBe(next)
    f.toggle()
    expect(f.destinations()).toEqual(asks || next === null ? [] : [next])
    expect(f.question()).toEqual(asks ? { kind: 'details' } : undefined)
  }
})

it.each(['preparing', 'starting', 'reinstalling', 'ready'] as const)('keeps trying while the server is %s', async (state) => {
  const f = open({ states: { [shop]: 'connecting' } })
  f.api.switch.mockResolvedValueOnce({ outcome: 'unreachable', server: shop, state })
  f.toggle()
  await f.settle()
  f.report([], { [shop]: state })
  expect(f.shown()).toMatchObject({ change: { server: shop, waiting: false }, asked: null, state })
  await vi.advanceTimersByTimeAsync(retryMs - 1)
  expect(f.api.switch).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  expect(f.api.switch).toHaveBeenCalledTimes(2)
  expect(f.shown()).toMatchObject({ change: null, asked: null })
})

it('stops at what only the user can decide', async () => {
  const results: [CloudSwitch, CloudQuestion][] = [
    [{ outcome: 'secrets', files: ['.env'] }, { kind: 'secrets', server: shop, files: ['.env'] }],
    [{ outcome: 'files', reason: 'full' }, { kind: 'files', server: shop, reason: 'full' }],
    [{ outcome: 'failed' }, { kind: 'failed', server: shop }],
    ...(['server_suspended', 'server_unreachable', 'server_unverified', 'unavailable'] as const)
      .map((state): [CloudSwitch, CloudQuestion] =>
        [{ outcome: 'unreachable', server: shop, state }, { kind: 'unreachable', server: shop, state, to: shop }]),
  ]
  for (const [result, question] of results) {
    const f = open()
    f.api.switch.mockResolvedValue(result)
    f.toggle()
    await f.settle()
    expect(f.shown()).toMatchObject({ change: null, asked: { project: site, question } })
    await f.retry()
    expect(f.api.switch).toHaveBeenCalledOnce()
  }
})

it.each(['server_unreachable', 'preparing'] as const)('names the %s server that the project cannot leave', async (state) => {
  const f = open({ projects: [placeOf({ away: true, server: lab })] })
  f.api.switch.mockResolvedValueOnce({ outcome: 'unreachable', server: lab, state })
  f.toggle()
  await f.settle()
  expect(f.question()).toEqual({ kind: 'unreachable', server: lab, state, to: null })
  f.mode.decide(null, { copied: true, take: true })
  expect(f.api.switch).toHaveBeenLastCalledWith(site.path, site.sessionId, null, { copied: true, take: true }, expect.any(AbortSignal))
})

it('asks when the server being left does not answer and nobody knows why', async () => {
  const f = open({ servers: [server(shop, 'Shop'), server(lab, 'Lab')], projects: [placeOf({ away: true })] })
  f.api.switch.mockResolvedValue({ outcome: 'unreachable', server: shop, state: 'server_unreachable' })
  f.details()
  f.mode.decide(lab)
  await f.retry()
  expect(f.question()).toEqual({ kind: 'unreachable', server: shop, state: 'server_unreachable', to: lab })
  expect(f.api.switch).toHaveBeenCalledOnce()
  expect(f.api.start).not.toHaveBeenCalled()
})

it('never lowers what a change copied, whatever is saved meanwhile, and starts over with the next one', async () => {
  const f = open()
  const copied = (files: number, allFiles: number) => {
    f.report([placeOf({ files: filesOf({ state: 'working', step: 'sending', files, allFiles }) }), placeOf({ path: blog.path })])
    return f.shown().change?.copied
  }
  expect(copied(9, 10)).toBeUndefined()
  const answer = f.hold()
  f.toggle()
  expect([copied(1, 10), copied(99, 100), copied(200, 1_000)]).toEqual([10, 99, 99])
  f.report([placeOf({ files: filesOf() })])
  expect(f.shown().change?.copied).toBe(99)
  await answer({ outcome: 'done' })
  void f.hold()
  f.toggle()
  expect([f.shown().change?.copied, copied(200, 1_000)]).toEqual([0, 20])
})

it('waits for the work in progress without asking and tells about it on a click', async () => {
  const f = open()
  f.api.switch.mockResolvedValue({ outcome: 'working' })
  f.toggle()
  await f.settle()
  const waiting = { change: { server: shop, waiting: true }, asked: null }
  expect(f.shown()).toMatchObject(waiting)
  await f.retry()
  expect(f.shown()).toMatchObject(waiting)

  f.toggle()
  const asked = { ...waiting, asked: { project: site, question: { kind: 'change', server: shop } } }
  expect(f.shown()).toMatchObject(asked)
  await f.retry()
  expect(f.shown()).toMatchObject(asked)
  f.mode.dismiss()
  expect(f.shown()).toMatchObject(waiting)
  await f.retry()
  expect(f.api.switch.mock.calls.map(call => call.slice(2, 4))).toEqual(Array(4).fill([shop, {}]))
})

it('gives up the wait or takes over, as the user answers', async () => {
  for (const [answer, change, calls] of [
    [(f: ReturnType<typeof open>) => { f.mode.abandon() }, null, [{}]],
    [(f: ReturnType<typeof open>) => { f.mode.decide(null, { take: true }) }, { server: null, waiting: false }, [{}, { take: true }]],
  ] as const) {
    const f = open({ projects: [placeOf({ away: true })] })
    f.api.switch.mockResolvedValueOnce({ outcome: 'working' })
    f.toggle()
    await f.settle()
    f.toggle()
    expect(f.question()).toEqual({ kind: 'change', server: null })
    answer(f)
    expect(f.shown()).toMatchObject({ change, asked: null })
    expect(f.api.switch.mock.calls[0]?.[4].aborted).toBe(true)
    await f.retry()
    expect(f.shown()).toMatchObject({ change: null, asked: null })
    expect(f.api.switch.mock.calls.map(call => call[3])).toEqual(calls)
  }
})

it('asks once about work that does not end, and not over what the user reads', async () => {
  const f = open()
  f.api.switch.mockResolvedValueOnce({ outcome: 'unreachable', server: shop, state: 'preparing' }).mockResolvedValue({ outcome: 'working' })
  f.details()
  f.toggle()
  await f.retry()
  for (let waited = 0; waited < askMs; waited += retryMs) await f.retry()
  expect([f.shown().change?.waiting, f.question()]).toEqual([true, { kind: 'details' }])
  f.mode.dismiss()
  await f.retry()
  expect([f.shown().change?.waiting, f.question()]).toEqual([true, { kind: 'change', server: shop }])
  f.mode.dismiss()
  for (let waited = 0; waited < 3 * askMs; waited += retryMs) await f.retry()
  expect([f.shown().change?.waiting, f.question()]).toEqual([true, undefined])
  f.details()
  expect(f.question()).toEqual({ kind: 'change', server: shop })
  f.mode.dismiss()

  f.api.switch.mockResolvedValue({ outcome: 'done' })
  await f.retry()
  f.api.switch.mockResolvedValue({ outcome: 'working' })
  f.toggle()
  await f.settle()
  await f.retry()
  await f.retry()
  expect(f.question()).toBeUndefined()
  await f.retry()
  expect(f.question()).toEqual({ kind: 'change', server: shop })
})

it('tells whoever follows a change how it ended', async () => {
  const f = open()
  const results = new Map<string, CloudSwitch>()
  f.api.switch.mockImplementation(async path => results.get(path) ?? { outcome: 'working' })
  for (const project of [blog, site]) {
    f.toggle(project)
    await f.settle()
  }
  f.toggle()
  results.set(blog.path, { outcome: 'done' })
  await f.retry()
  expect(f.shown().asked).toEqual({ project: site, question: { kind: 'change', server: shop } })
  for (const [show, away, result, left] of [
    [f.toggle, false, { outcome: 'files', reason: 'full' }, { kind: 'files', server: shop, reason: 'full' }],
    [f.toggle, false, { outcome: 'done' }, { kind: 'details' }],
    [f.details, false, { outcome: 'done' }, { kind: 'details' }],
    [null, false, { outcome: 'done' }, undefined],
    [f.details, true, { outcome: 'done' }, undefined],
  ] as const) {
    f.mode.abandon()
    f.report([placeOf({ away })])
    results.delete(site.path)
    f.toggle()
    await f.settle()
    show?.()
    results.set(site.path, result)
    await f.retry()
    expect(f.shown().change).toBeNull()
    expect(f.question()).toEqual(left)
    f.mode.dismiss()
  }
})

it('keeps showing a change that waits for something else, until it is given up', async () => {
  const f = open()
  const started = Promise.withResolvers<boolean>()
  f.api.start.mockReturnValueOnce(started.promise)
  const going = { change: { server: shop, waiting: false }, asked: { question: { kind: 'change', server: shop } } }
  for (const [state, starts] of [['preparing', 0], ['server_stopped', 1]] as const) {
    f.api.switch.mockResolvedValue({ outcome: 'working' })
    f.toggle()
    await f.settle()
    f.toggle()
    expect(f.question()).toEqual({ kind: 'change', server: shop })
    f.api.switch.mockResolvedValue({ outcome: 'unreachable', server: shop, state })
    await f.retry()
    expect(f.shown()).toMatchObject(going)
    expect(f.api.start).toHaveBeenCalledTimes(starts)
    f.mode.abandon()
    expect(f.shown()).toMatchObject({ change: null, asked: null })
  }
  const calls = f.api.switch.mock.calls.length
  started.resolve(true)
  await f.retry()
  expect(f.api.switch).toHaveBeenCalledTimes(calls)
})

it('ends every change and question when the account leaves, and works again when it returns', async () => {
  const f = open()
  f.api.switch.mockResolvedValue({ outcome: 'working' })
  for (const project of [blog, site]) {
    f.toggle(project)
    await f.settle()
  }
  f.toggle()
  f.details(blog)
  expect(f.shown().asked).toEqual({ project: site, question: { kind: 'change', server: shop } })
  f.mode.leave()
  expect(f.shown()).toMatchObject({ change: null, asked: null })
  expect(f.api.switch.mock.calls.map(call => call[4].aborted)).toEqual([true, true])
  expect(vi.getTimerCount()).toBe(0)
  await f.retry()
  expect(f.api.switch).toHaveBeenCalledTimes(2)
  expect(f.shown().asked).toBeNull()

  f.api.switch.mockResolvedValue({ outcome: 'done' })
  f.report([])
  f.toggle()
  await f.settle()
  expect(f.api.switch).toHaveBeenCalledTimes(3)
  expect(f.shown()).toMatchObject({ offered: true, change: null, asked: null })
})

it('shows a change on a second click and gives it up only when asked, whatever it was doing', async () => {
  const answering = open()
  const answer = answering.hold()
  answering.toggle()
  answering.toggle()
  expect([answering.question(), answering.api.switch.mock.calls[0]?.[4].aborted]).toEqual([{ kind: 'change', server: shop }, false])
  answering.mode.abandon()
  expect(answering.api.abandon).toHaveBeenCalledExactlyOnceWith(site.path)
  expect(answering.shown().change).toBeNull()
  expect(answering.api.switch.mock.calls[0]?.[4].aborted).toBe(true)
  await answer({ outcome: 'failed' })
  expect(answering.shown().asked).toBeNull()

  const waiting = open()
  waiting.api.switch.mockResolvedValue({ outcome: 'unreachable', server: shop, state: 'preparing' })
  waiting.toggle()
  await waiting.settle()
  waiting.toggle()
  waiting.mode.abandon()
  expect(waiting.shown().change).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
  await waiting.retry()
  expect(waiting.api.switch).toHaveBeenCalledOnce()
})

it.each(['server_stopped', 'server_unreachable'] as const)('turns a server on once and waits while it is still %s', async (state) => {
  const f = open({ states: { [shop]: 'server_stopped' } })
  f.api.switch.mockResolvedValueOnce({ outcome: 'unreachable', server: shop, state: 'server_stopped' })
    .mockResolvedValueOnce({ outcome: 'unreachable', server: shop, state })
    .mockResolvedValueOnce({ outcome: 'unreachable', server: shop, state })
  f.toggle()
  for (const wait of [f.settle, f.retry, f.retry]) {
    await wait()
    expect(f.shown()).toMatchObject({ change: { server: shop, waiting: false }, asked: null })
    expect(f.api.start).toHaveBeenCalledExactlyOnceWith(shop)
  }
  await f.retry()
  expect(f.shown()).toMatchObject({ change: null, asked: null })
  expect(f.destinations()).toEqual([shop, shop, shop, shop])
})

it('reports a server that refused to turn on, unless the change is over', async () => {
  const refuse = async (before: (f: ReturnType<typeof open>) => void) => {
    const f = open({ states: { [shop]: 'server_stopped' } })
    f.api.switch.mockResolvedValue({ outcome: 'unreachable', server: shop, state: 'server_stopped' })
    const started = Promise.withResolvers<boolean>()
    f.api.start.mockReturnValueOnce(started.promise)
    f.toggle()
    await f.settle()
    before(f)
    started.resolve(false)
    await f.retry()
    expect(f.api.switch).toHaveBeenCalledOnce()
    return f
  }
  const refused = await refuse(() => {})
  expect(refused.shown()).toMatchObject({ change: null, asked: { project: site, question: { kind: 'failed', server: shop } } })
  const givenUp = (f: ReturnType<typeof open>) => {
    f.toggle()
    f.mode.abandon()
  }
  for (const end of [givenUp, (f: ReturnType<typeof open>) => { f.mode.dispose() }]) {
    expect((await refuse(end)).shown().asked).toBeNull()
  }
})

it.each(['server_stopped', 'server_suspended'] as const)('leaves a server that is %s with what was copied', async (state) => {
  const f = open({ servers: [server(shop, 'Shop'), server(lab, 'Lab')], projects: [placeOf({ away: true })] })
  const asleep: CloudSwitch = { outcome: 'unreachable', server: shop, state }
  f.api.switch.mockResolvedValueOnce(asleep)
  f.toggle()
  await f.settle()
  expect(f.api.switch.mock.calls.map(call => call.slice(2, 4))).toEqual([[null, {}], [null, { copied: true }]])
  expect(f.shown()).toMatchObject({ change: null, asked: null })

  // The server it goes to is off as well, and only that one has to work.
  f.api.switch.mockClear()
  f.api.switch.mockResolvedValueOnce({ outcome: 'unreachable', server: lab, state: 'server_stopped' }).mockResolvedValueOnce(asleep)
  f.details()
  f.mode.decide(lab, { take: true })
  await f.retry()
  expect(f.api.switch.mock.calls.map(call => call.slice(2, 4)))
    .toEqual([[lab, { take: true }], [lab, { take: true }], [lab, { take: true, copied: true }]])
  expect(f.api.start).toHaveBeenCalledExactlyOnceWith(lab)
  expect(f.shown()).toMatchObject({ change: null, asked: null })

  f.api.switch.mockClear()
  f.api.switch.mockResolvedValue(asleep)
  f.toggle()
  await f.retry()
  expect(f.api.switch).toHaveBeenCalledTimes(2)
  expect(f.question()).toEqual({ kind: 'unreachable', server: shop, state, to: null })
})

it('carries out commands about the files and keeps the details open', async () => {
  const f = open({ projects: [placeOf({ away: true })] })
  await f.mode.resolve('a.ts', 'computer')
  expect(f.api.resolve).not.toHaveBeenCalled()
  f.details()
  for (const keep of ['computer', 'server'] as const) {
    await f.mode.resolve('a.ts', keep)
    expect(f.api.resolve).toHaveBeenLastCalledWith(site.path, 'a.ts', keep)
  }
  await f.mode.restore()
  expect(f.api.restore).toHaveBeenCalledExactlyOnceWith(site.path)
  await f.mode.allowSecrets(true)
  expect(f.api.allowSecrets).toHaveBeenCalledExactlyOnceWith(site.path, true)
  expect(f.question()).toEqual({ kind: 'details' })
  expect(f.api.switch).not.toHaveBeenCalled()
})

const refusals: ((f: ReturnType<typeof open>) => Promise<void>)[] = [
  (f) => { f.api.resolve.mockResolvedValueOnce(null); return f.mode.resolve('a.ts', 'server') },
  (f) => { f.api.restore.mockResolvedValueOnce(false); return f.mode.restore() },
  (f) => { f.api.allowSecrets.mockResolvedValueOnce(false); return f.mode.allowSecrets(true) },
]

it('tells in the details when the Host refuses a command, even after they were closed', async () => {
  for (const refuse of refusals) {
    for (const close of [false, true]) {
      const f = open({ projects: [placeOf()] })
      f.details()
      const refused = refuse(f)
      if (close) f.mode.dismiss()
      await refused
      expect(f.shown().asked).toEqual({ project: site, question: { kind: 'details', failed: true } })
    }
  }
})

it('forgets a refused command once another one begins', async () => {
  const f = open({ projects: [placeOf()] })
  f.details()
  for (const command of [() => f.mode.resolve('a.ts', 'server'), () => f.mode.restore(), () => f.mode.allowSecrets(true)]) {
    for (const refuse of refusals) {
      const refused = refuse(f)
      expect(f.question()).toEqual({ kind: 'details' })
      await refused
      expect(f.question()).toEqual({ kind: 'details', failed: true })
    }
    const accepted = command()
    expect(f.question()).toEqual({ kind: 'details' })
    await accepted
    expect(f.question()).toEqual({ kind: 'details' })
  }
})

it('tells about a refused command without hiding a change in progress', async () => {
  for (const refuse of refusals) {
    const f = open({ projects: [placeOf()] })
    f.api.switch.mockResolvedValue({ outcome: 'working' })
    f.toggle()
    await f.settle()
    f.details()
    for (let attempt = 0; attempt < 2; attempt++) {
      const refused = refuse(f)
      expect(f.question()).toEqual({ kind: 'change', server: shop })
      await refused
      expect(f.question()).toEqual({ kind: 'change', server: shop, failed: true })
    }
    f.api.resolve.mockResolvedValueOnce(['a (server).ts'])
    await f.mode.resolve('a.ts', 'both')
    expect(f.shown()).toMatchObject({ asked: null, change: { server: shop } })
  }
})

it('ends with the page the commands that the Host had not answered', async () => {
  const commands: ((f: ReturnType<typeof open>) => Promise<void>)[] = [
    ...refusals,
    (f) => { f.api.resolve.mockResolvedValueOnce(['a (server).ts']); return f.mode.resolve('a.ts', 'both') },
    f => f.mode.restore(),
  ]
  for (const command of commands) {
    const f = open({ projects: [placeOf()] })
    f.api.switch.mockResolvedValueOnce({ outcome: 'files', reason: 'emptied' })
    f.toggle()
    await f.settle()
    const pending = command(f)
    const last = f.shown()
    f.mode.dispose()
    await pending
    await f.settle()
    expect(f.shown()).toEqual(last)
    expect(f.api.join).not.toHaveBeenCalled()
    expect(f.api.switch).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  }
})

it('asks the assistant to join both versions and tells when the request was not written', async () => {
  const f = open({ projects: [placeOf()] })
  f.api.resolve.mockResolvedValue(['a (server).ts'])
  f.details()
  await f.mode.resolve('a.ts', 'both')
  expect(f.api.join).toHaveBeenCalledExactlyOnceWith(site, 'a.ts', ['a (server).ts'])
  expect(f.shown().asked).toBeNull()

  f.api.join.mockResolvedValueOnce(false)
  f.details()
  await f.mode.resolve('a.ts', 'both')
  expect(f.question()).toEqual({ kind: 'details', failed: true })

  // A command that the Host refuses meanwhile does not keep the dialog over the conversation.
  const copies = Promise.withResolvers<readonly string[]>()
  f.api.resolve.mockReturnValueOnce(copies.promise)
  const joined = f.mode.resolve('a.ts', 'both')
  f.api.allowSecrets.mockResolvedValueOnce(false)
  await f.mode.allowSecrets(true)
  copies.resolve(['a (server).ts'])
  await joined
  expect(f.shown().asked).toBeNull()

  const written = Promise.withResolvers<boolean>()
  f.api.join.mockReturnValueOnce(written.promise)
  f.details()
  const late = f.mode.resolve('a.ts', 'both')
  await f.settle()
  f.mode.dispose()
  written.resolve(false)
  await late
  expect(f.shown().asked).toBeNull()
})

it('offers the whole change again when the files could not be copied back', async () => {
  const f = open()
  f.api.switch.mockResolvedValueOnce({ outcome: 'files', reason: 'emptied' })
  f.toggle()
  await f.settle()
  f.api.restore.mockResolvedValueOnce(false)
  await f.mode.restore()
  expect(f.question()).toEqual({ kind: 'failed', server: shop })
})

it('continues the change that lost files had stopped, unless its question was left', async () => {
  for (const [toggled, away] of [[shop, false], [null, true]] as const) {
    const f = open({ projects: [placeOf({ away })] })
    f.api.switch.mockResolvedValueOnce({ outcome: 'files', reason: 'emptied' })
    f.toggle()
    await f.settle()
    await f.mode.restore()
    expect(f.destinations()).toEqual([toggled, toggled])
    expect(f.shown().asked).toBeNull()
  }
  const left = open()
  left.api.switch.mockResolvedValueOnce({ outcome: 'files', reason: 'missing' })
  left.toggle()
  await left.settle()
  const restored = left.mode.restore()
  left.mode.dismiss()
  await restored
  expect(left.api.switch).toHaveBeenCalledOnce()
})

it('keeps the change of each project apart, and tells only the project that changed', async () => {
  const f = open({ projects: [placeOf({ path: blog.path, server: lab, away: true })], states: { [shop]: 'preparing', [lab]: 'ready' } })
  const answer = f.hold()
  const heard = vi.fn()
  onTestFinished(f.mode.of(blog.path).subscribe(heard))
  expect(f.mode.of(blog.path)).toBe(f.mode.of(blog.path))
  f.toggle()
  expect(f.shown()).toMatchObject({ place: null, change: { server: shop }, state: 'preparing' })
  expect(f.shown(blog)).toMatchObject({ place: { server: lab, away: true }, change: null, state: 'ready' })

  await answer({ outcome: 'secrets', files: ['.env'] })
  expect(f.mode.state.getSnapshot()).toMatchObject({ place: null, asked: { project: site, question: { kind: 'secrets' } } })
  f.mode.decide(shop, { secrets: true })
  expect(f.api.switch).toHaveBeenLastCalledWith(site.path, site.sessionId, shop, { secrets: true }, expect.any(AbortSignal))
  f.report([placeOf({ path: blog.path, server: lab, away: true }), placeOf()], { [shop]: 'ready', [lab]: 'ready' })
  expect(heard).not.toHaveBeenCalled()
  f.report([placeOf({ path: blog.path, server: lab })], { [lab]: 'ready' })
  expect(heard).toHaveBeenCalledOnce()
})

it('shows one question at a time, and only the latest of each project', async () => {
  const f = open({ projects: [placeOf({ path: blog.path })] })
  const answer = f.hold()
  f.toggle()
  f.details(blog)
  const copies = Promise.withResolvers<readonly string[] | null>()
  f.api.resolve.mockReturnValueOnce(copies.promise)
  const joined = f.mode.resolve('a.ts', 'both')
  await answer({ outcome: 'failed' })
  expect(f.shown().asked).toEqual({ project: blog, question: { kind: 'details' } })
  f.api.allowSecrets.mockResolvedValueOnce(false)
  await f.mode.allowSecrets(true)
  expect(f.shown().asked).toEqual({ project: blog, question: { kind: 'details', failed: true } })

  f.mode.dismiss()
  const next = { project: site, question: { kind: 'failed', server: shop } }
  expect(f.shown().asked).toEqual(next)
  copies.resolve(['a (server).ts'])
  await joined
  expect(f.api.join).toHaveBeenCalledExactlyOnceWith(blog, 'a.ts', ['a (server).ts'])
  expect(f.shown().asked).toEqual(next)
  f.mode.dismiss()
  expect(f.shown().asked).toBeNull()
})

it('stops every wait when the page goes away and leaves none behind while it retries', async () => {
  const f = open()
  f.api.switch.mockResolvedValue({ outcome: 'unreachable', server: shop, state: 'starting' })
  f.toggle()
  await f.settle()
  const signal = f.api.switch.mock.calls[0]![4]
  for (let attempt = 0; attempt < 3; attempt++) await f.retry()
  expect(getEventListeners(signal, 'abort')).toHaveLength(1)
  f.toggle(blog)
  await f.settle()
  expect(vi.getTimerCount()).toBe(2)
  const calls = f.api.switch.mock.calls.length
  f.mode.dispose()
  expect(vi.getTimerCount()).toBe(0)
  expect(getEventListeners(signal, 'abort')).toHaveLength(0)
  await f.retry()
  expect(f.api.switch).toHaveBeenCalledTimes(calls)
})

const goingTo = (change: Partial<CloudPlace> = {}) => placeOf({ going: true, ...change })

it('continues once what an earlier page began, after its server is known', async () => {
  const f = open({ servers: [server(lab, 'Lab')], projects: [goingTo(), placeOf({ path: blog.path })] })
  f.api.switch.mockResolvedValue({ outcome: 'working' })
  await f.settle()
  expect(f.api.switch).not.toHaveBeenCalled()
  f.mode.own([server(lab, 'Lab'), server(shop, 'Shop')])
  f.report([goingTo()])
  await f.settle()
  expect(f.api.switch).toHaveBeenCalledExactlyOnceWith(site.path, null, shop, {}, expect.any(AbortSignal))
  expect(f.shown()).toMatchObject({ change: { server: shop, waiting: true }, asked: null })
  await vi.advanceTimersByTimeAsync(askMs + retryMs)
  expect(f.shown().asked?.project).toEqual({ ...site, sessionId: null })

  // The account may come back to the same page.
  f.mode.leave()
  f.mode.own([])
  f.api.switch.mockClear()
  f.report([goingTo()])
  expect(f.api.switch).not.toHaveBeenCalled()
  f.mode.own([server(shop, 'Shop')])
  expect(f.api.switch).toHaveBeenCalledOnce()
})

it('does not begin again a change that ended here, whatever the Host still tells', async () => {
  const f = open()
  f.api.switch.mockResolvedValue({ outcome: 'files', reason: 'full' })
  f.toggle()
  await f.settle()
  f.report([goingTo()])
  await f.retry()
  expect(f.api.switch).toHaveBeenCalledOnce()
  expect(f.question()).toEqual({ kind: 'files', server: shop, reason: 'full' })
})

it('waits without asking for a server that already received files', async () => {
  const f = open({ states: { [shop]: 'ready' } })
  f.api.switch.mockResolvedValue({ outcome: 'unreachable', server: shop, state: 'server_unreachable' })
  f.report([goingTo()])
  for (const wait of [f.settle, f.retry, f.retry]) {
    await wait()
    expect(f.shown()).toMatchObject({ change: { server: shop, waiting: false }, asked: null })
  }
  f.api.switch.mockResolvedValue({ outcome: 'done' })
  await f.retry()
  expect(f.shown()).toMatchObject({ change: null, asked: null })
  expect(f.api.start).not.toHaveBeenCalled()
})

it('begins again only after the Host ended the change that was given up', async () => {
  const f = open()
  f.api.switch.mockResolvedValue({ outcome: 'working' })
  const giveUp = () => {
    f.toggle()
    f.mode.abandon()
  }
  const [first, second] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()]
  f.api.abandon.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  f.toggle()
  giveUp()
  f.toggle()
  giveUp()
  f.toggle()
  expect(f.shown().change).toMatchObject({ server: shop })
  first.resolve(undefined)
  await f.settle()
  expect(f.api.switch).toHaveBeenCalledOnce()
  second.resolve(undefined)
  await f.settle()
  expect(f.api.switch).toHaveBeenCalledTimes(2)
  giveUp()
  await f.settle()
  f.toggle()
  expect(f.api.switch).toHaveBeenCalledTimes(3)
})
