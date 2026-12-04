import { describe, expect, it } from 'vitest'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit'
import { BrowserNavigation } from '../src/client/browser/BrowserNavigation.ts'
import { createBrowserStore } from '../src/client/browser/store.ts'

const TAB = 'browser-tab' as TabId

describe('Browser persistence store', () => {
  it('replaces snapshots and forgets only the closed tab', () => {
    const store = createBrowserStore().create()
    const first = new BrowserNavigation()
    first.navigate({ kind: 'https', url: 'https://example.test/', title: 'example.test' })
    store.actions.replace(TAB, first.snapshot)
    const other = 'other-tab' as TabId
    store.actions.replace(other, BrowserNavigation.empty())
    store.actions.addChange({
      id: 'request', instruction: 'Move the heading',
      element: { title: 'Preview', text: 'Heading', target: 'h1', url: 'https://example.test/', capturedAt: '2026-11-28T21:00:00Z' },
    })
    expect(BrowserNavigation.current(store.getSnapshot().byTab[TAB])?.url).toBe('https://example.test/')
    store.actions.forget(TAB)
    expect(store.getSnapshot().byTab[TAB]).toBeUndefined()
    expect(store.getSnapshot().byTab[other]).toBeDefined()
    store.actions.forget(other)
    expect(store.getSnapshot().changes?.items.map(item => item.id)).toEqual(['request'])
  })
})
