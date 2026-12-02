import { describe, expect, it } from 'vitest'
import { recordBrowserVisit, searchBrowserVisits } from '../src/client/browser/visits.ts'

describe('sidebar visit history', () => {
  it('searches the latest visit by title and path without retaining query values from the page', () => {
    const base = 'https://site.example/orders'
    const earlier = recordBrowserVisit([], { url: base + '?token=earlier', title: 'Orders' }, 1)
    const updated = recordBrowserVisit(earlier, { url: base + '?token=updated#details', title: 'Order details' }, 2)
    expect(updated).toEqual([{ url: base, title: 'Order details', visitedAt: 2 }])
    expect(searchBrowserVisits(updated, 'ORDER details', 3)).toEqual(updated)
    expect(searchBrowserVisits(updated, 'token', 3)).toEqual([])
    expect(searchBrowserVisits(updated, 'orders', 31 * 24 * 60 * 60 * 1000)).toEqual([])
  })

  it('bounds URLs, titles, retained visits and search results', () => {
    const now = 31 * 24 * 60 * 60 * 1000
    const previous = [
      ...Array.from({ length: 101 }, (_, index) => ({
        url: `https://site.example/orders/${index}`, title: 'Orders', visitedAt: now - index - 1,
      })),
      { url: 'https://site.example/old', title: 'Expired', visitedAt: 0 },
    ]
    expect(recordBrowserVisit(previous, { url: 'https://site.example/' + 'x'.repeat(2048), title: 'Oversized' }, now)).toBe(previous)
    const updated = recordBrowserVisit(previous, {
      url: 'https://user:private@site.example/orders/201?ticket=private#fragment',
      title: 'x'.repeat(300),
    }, now)
    expect(updated).toHaveLength(100)
    expect(updated[0]).toEqual({ url: 'https://site.example/orders/201', title: 'x'.repeat(256), visitedAt: now })
    expect(searchBrowserVisits(updated, 'orders', now)).toEqual(updated.slice(0, 8))
    expect(searchBrowserVisits(updated, '   ', now)).toEqual([])
    expect(recordBrowserVisit(previous.slice(-1), { url: 'https://site.example/new', title: 'New' }, now))
      .toEqual([{ url: 'https://site.example/new', title: 'New', visitedAt: now }])
  })
})
