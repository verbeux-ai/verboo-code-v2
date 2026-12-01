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
})
