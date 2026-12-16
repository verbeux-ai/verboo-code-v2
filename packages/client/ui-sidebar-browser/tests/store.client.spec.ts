import { describe, expect, it } from 'vitest'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import { BrowserNavigation } from '../src/client/browser/BrowserNavigation.ts'
import { createBrowserStore } from '../src/client/browser/store.ts'
import { changeRequestLimit, type ChangeRequest } from '../src/client/browser/changeRequests.ts'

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
  it('keeps recent page visits in the store when a tab is closed', () => {
    const store = createBrowserStore().create()
    const target = { url: 'https://example.test/', title: 'Example' }
    store.actions.visit(target, 1)
    store.actions.visit({ ...target, title: 'New title' }, 2)
    store.actions.forget(TAB)
    expect(store.getSnapshot().visits).toMatchObject([{ url: target.url, title: 'New title' }])
  })

  it('bounds request batches and ignores delayed acknowledgements from an earlier batch', () => {
    const store = createBrowserStore().create()
    const { addChange, editChange, removeChange, startBatch, clearBatch } = store.actions
    const batch = () => store.getSnapshot().changes
    const request = (number: number): ChangeRequest => ({
      id: String(number), instruction: `Change ${number}`, element: {
        title: 'Preview', text: '', target: 'card', url: 'https://example.test/', capturedAt: '2026-11-28T21:00:00Z',
      },
    })
    editChange('absent', 'Ignored')
    removeChange('absent')
    expect(batch()).toBeUndefined()
    for (let number = 1; number <= changeRequestLimit + 1; number++) addChange(request(number))
    const first = batch()
    if (first === undefined) throw new Error('No initial change batch')
    expect(first.items).toHaveLength(changeRequestLimit)
    startBatch(first.id)
    addChange(request(1000))
    editChange('1', 'Too late')
    removeChange('1')
    expect(batch()).toEqual({ ...first, submitted: true })
    clearBatch(first.id)

    addChange(request(1))
    const next = batch()
    if (next === undefined) throw new Error('No replacement change batch')
    expect(next.id).not.toBe(first.id)
    startBatch(first.id)
    clearBatch(first.id)
    expect(batch()).toEqual(next)
    removeChange('1')
    expect(batch()).toBeUndefined()
  })
})
