import { describe, expect, it, vi } from 'vitest'
import { RecentHtml } from '../src/markdown/recent-html.ts'

describe('RecentHtml', () => {
  it('builds each source once while it is kept', () => {
    const recent = new RecentHtml(100)
    const build = vi.fn(() => '<b>a</b>')
    expect([recent.read('a', build), recent.read('a', build)]).toEqual(['<b>a</b>', '<b>a</b>'])
    expect(build).toHaveBeenCalledOnce()
  })

  it('drops what was read longest ago when the characters exceed the limit', () => {
    const recent = new RecentHtml(10)
    const build = vi.fn(() => '1234')
    for (const source of ['a', 'b', 'a', 'c']) recent.read(source, build)
    build.mockClear()
    recent.read('a', build)
    expect(build).not.toHaveBeenCalled()
    recent.read('b', build)
    expect(build).toHaveBeenCalledOnce()
  })

  it('returns an entry larger than the limit without keeping it or dropping others for it', () => {
    const recent = new RecentHtml(10)
    const build = vi.fn(() => '1234')
    recent.read('a', build)
    const large = vi.fn(() => 'x'.repeat(20))
    expect([recent.read('large', large), recent.read('large', large)].map(({ length }) => length)).toEqual([20, 20])
    expect(large).toHaveBeenCalledTimes(2)
    recent.read('a', build)
    expect(build).toHaveBeenCalledOnce()
  })
})
