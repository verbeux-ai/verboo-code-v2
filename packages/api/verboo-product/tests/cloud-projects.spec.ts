/** What this computer remembers about projects used in the cloud, in real storage. */
import { getEventListeners } from 'node:events'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { describe, expect, it, vi } from 'vitest'
import { CloudProjects } from '../src/cloud-projects.ts'
import { Outlet, pause, until } from '../src/cloud-streams.ts'
import { storage } from './cloud-fixture.ts'

describe('projects used in the cloud', () => {
  it('keep their identity and decision with another server, but not their directory there', async () => {
    const ctx = await storage()
    const projects = await CloudProjects.open(ctx)
    const first = await projects.claim('/work/shop', 'one')
    expect(first).toEqual({ identity: expect.any(String) as string, server: 'one', away: false })
    await projects.update('/work/shop', { directory: '/root/shop', secrets: true, away: true })
    expect(await projects.claim('/work/shop', 'one')).toEqual({ ...first, directory: '/root/shop', secrets: true, away: true })
    expect(await projects.claim('/work/shop', 'two')).toEqual({ identity: first.identity, server: 'two', secrets: true, away: false })
    await projects.close()

    const again = await CloudProjects.open(ctx)
    expect(again.all()).toEqual([['/work/shop', { identity: first.identity, server: 'two', secrets: true, away: false }]])
    expect(again.get('/work/other')).toBeUndefined()
    await again.close()
  })

  it('keep what a first copy waits for until another server is used', async () => {
    const ctx = await storage()
    const projects = await CloudProjects.open(ctx)
    const { identity } = await projects.claim('/work/shop', 'one')
    const copying = { going: 'session-1' as SessionId, whole: true, stopped: false }
    await projects.update('/work/shop', copying)
    await projects.close()

    const again = await CloudProjects.open(ctx)
    expect(again.get('/work/shop')).toEqual({ identity, server: 'one', away: false, ...copying })
    expect(await again.claim('/work/shop', 'two')).toEqual({ identity, server: 'two', away: false })
    await again.close()
  })

  it.each([
    ['/work/shop', '/work/shop/src/a.ts', '/root/shop/src/a.ts'],
    ['/work/shop', '/work/shop', '/root/shop'],
    ['C:\\work\\shop', 'C:\\work\\shop\\src\\a.ts', '/root/shop/src/a.ts'],
    ['\\\\nas\\shop', '\\\\nas\\shop\\a.ts', '/root/shop/a.ts'],
  ])('in %s name %s as %s on the server, and back', async (path, here, there) => {
    const projects = await CloudProjects.open(await storage())
    await projects.claim('/work/new', 'one')
    await projects.claim(path, 'one')
    expect(projects.named(here, 'one')).toBe(here)
    await projects.update(path, { directory: '/root/shop' })
    expect(projects.named(here, 'one')).toBe(there)
    expect(projects.named(there, null)).toBe(here)
    await projects.close()
  })

  it('are found by any folder inside them, on both sides', async () => {
    const projects = await CloudProjects.open(await storage())
    for (const [path, directory] of [['/work', '/root/work'], ['/work/shop', '/root/work/shop'], ['/work/blog', '/root/work/blog']] as const) {
      await projects.claim(path, 'one')
      await projects.update(path, { directory })
    }
    await projects.claim('/work/new', 'one')
    expect(['/work/shop/api', '/work/shopping', '/works'].map(file => projects.around(file))).toEqual(['/work/shop', '/work', undefined])
    expect(['/root/work/shop', '/root/work/shopping', '/root'].map(file => projects.across('one', file))).toEqual(['/work/shop', '/work', undefined])
    expect(projects.across('two', '/root/work')).toBeUndefined()
  })

  it('leave alone files of no project, of another project, or for another server', async () => {
    const projects = await CloudProjects.open(await storage())
    for (const name of ['shop', 'blog']) {
      await projects.claim(`/work/${name}`, 'one')
      await projects.update(`/work/${name}`, { directory: `/root/${name}` })
    }
    expect(projects.named('/work/shopping/a.ts', 'one')).toBe('/work/shopping/a.ts')
    expect(projects.named('/work/shop/a.ts', 'two')).toBe('/work/shop/a.ts')
    expect(projects.named('/root/blog/a.ts', null, '/work/shop')).toBe('/root/blog/a.ts')
    expect(projects.named('/root/blog/a.ts', null, '/work/blog')).toBe('/work/blog/a.ts')
    await projects.close()
  })

  it('remember for each server which conversations continued here without it', async () => {
    const ctx = await storage()
    const before = await CloudProjects.open(ctx)
    const [id, other, kept] = ['session-1', 'session-2', 'session-kept'] as SessionId[] as [SessionId, SessionId, SessionId]
    for (const left of [{ id, server: 'one' }, { id, server: 'two' }, { id: other, server: 'one' }]) await before.leave(left)
    expect(before.keptOf(id, 'one')).toBeUndefined()
    await before.leave({ id, server: 'one', kept })
    await before.leave({ id: other, server: 'one', kept, partial: true })
    await before.close()

    const projects = await CloudProjects.open(ctx)
    const left = () => projects.left().map(one => [one.id, one.server, one.kept, one.partial]).sort()
    const others = [[id, 'two', undefined, undefined], [other, 'one', kept, true]]
    expect(left()).toEqual([[id, 'one', kept, undefined], ...others])
    expect([projects.keptOf(id, 'one'), projects.keptOf(id, 'two'), projects.keptOf(other, 'one')]).toEqual([kept, undefined, undefined])
    await projects.settle(id, 'one')
    expect([left(), projects.keptOf(id, 'one')]).toEqual([others, undefined])
    await projects.close()
  })
})

describe('streams of several Hosts', () => {
  async function collect(source: AsyncIterable<unknown>) {
    const items: unknown[] = []
    for await (const item of source) items.push(item)
    return items
  }

  it('join what was pushed with a source, and end or fail with it', async () => {
    const joined = new Outlet<string>()
    joined.push('pushed')
    const all = collect(joined.read())
    await joined.follow((async function* () { yield 'followed' })(), (frame) => { joined.push(frame) })
    expect(await all).toEqual(['pushed', 'followed'])

    const failing = new Outlet<string>()
    const failed = collect(failing.read())
    await failing.follow((async function* () { yield await Promise.reject(new Error('source failed')) })(), () => undefined)
    await expect(failed).rejects.toThrow('source failed')
  })

  it('stop at a signal without waiting for the next item', async () => {
    const waiting = new AbortController()
    const returned = Promise.withResolvers<undefined>()
    let first = true
    const source = {
      [Symbol.asyncIterator]: () => ({
        next: () => {
          if (first) {
            first = false
            return Promise.resolve({ value: 'one', done: false })
          }
          queueMicrotask(() => { waiting.abort() })
          return new Promise<IteratorResult<unknown>>(() => undefined)
        },
        return: () => {
          returned.resolve(undefined)
          return Promise.reject(new Error('already gone'))
        },
      }),
    }
    expect(await collect(until(source, waiting.signal))).toEqual(['one'])
    await returned.promise
  })

  it('leave no listener behind, whether a wait ends with its time or with its signal', async () => {
    const waiting = new AbortController()
    await pause(1, waiting.signal)
    expect(getEventListeners(waiting.signal, 'abort')).toEqual([])
    const long = pause(60_000, waiting.signal)
    expect(getEventListeners(waiting.signal, 'abort')).toHaveLength(1)
    waiting.abort()
    await long
    await pause(60_000, waiting.signal)
    expect(getEventListeners(waiting.signal, 'abort')).toEqual([])
  })

  it('end with a source that has nothing to release', async () => {
    const next = vi.fn(() => Promise.resolve({ value: undefined, done: true as const }))
    const source = { [Symbol.asyncIterator]: () => ({ next }) }
    expect(await collect(until(source, AbortSignal.abort()))).toEqual([])
    expect(next).not.toHaveBeenCalled()
    expect(await collect(until(source, new AbortController().signal))).toEqual([])
    expect(next).toHaveBeenCalledOnce()
  })
})
