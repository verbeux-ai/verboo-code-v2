/** Persisted Browser tab snapshots shared by the body and title slots. */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { changeRequestLimit, type ChangeBatch, type ChangeRequest } from './changeRequests.ts'
import { recordBrowserVisit, type BrowserVisit } from './visits.ts'
import type { BrowserTabState } from './BrowserPersistence.ts'

/** All Browser tabs in one Session-scoped store. */
export interface BrowserState {
  byTab: Record<TabId, BrowserTabState>
  changes?: ChangeBatch
  visits?: readonly BrowserVisit[]
}

type BrowserActions = {
  visit: (draft: BrowserState, target: { url: string; title: string }, now: number) => void
  replace: (draft: BrowserState, tabId: TabId, state: BrowserTabState) => void
  addChange: (draft: BrowserState, item: ChangeRequest) => void
  editChange: (draft: BrowserState, id: string, instruction: string) => void
  removeChange: (draft: BrowserState, id: string) => void
  startBatch: (draft: BrowserState, id: string) => void
  clearBatch: (draft: BrowserState, id: string) => void
  forget: (draft: BrowserState, tabId: TabId) => void
}

/**
 * Declare the Session-scoped Browser persistence store.
 * @returns a fresh store handle for Slot registration.
 */
export function createBrowserStore(): EngineStoreHandle<BrowserState, BrowserActions> {
  return defineStore({
    init: (): BrowserState => ({ byTab: {} }),
    persist: 'dsh.sidebar-browser.v1',
    actions: {
      visit: (draft, target, now) => { draft.visits = [...recordBrowserVisit(draft.visits ?? [], target, now)] },
      replace: (draft, tabId: TabId, state: BrowserTabState) => { draft.byTab[tabId] = state },
      addChange: (draft, item) => {
        const batch = draft.changes
        if (batch?.submitted || (batch?.items.length ?? 0) >= changeRequestLimit) return
        draft.changes = { id: batch?.id ?? randomUUID(), items: [...(batch?.items ?? []), item] }
      },
      editChange: (draft, id, instruction) => {
        const batch = draft.changes
        if (batch === undefined || batch.submitted) return
        draft.changes = { ...batch, items: batch.items.map(item => item.id === id ? { ...item, instruction } : item) }
      },
      removeChange: (draft, id) => {
        const batch = draft.changes
        if (batch === undefined || batch.submitted) return
        const items = batch.items.filter(item => item.id !== id)
        if (items.length === 0) delete draft.changes
        else draft.changes = { ...batch, items }
      },
      startBatch: (draft, id) => {
        if (draft.changes?.id === id) draft.changes = { ...draft.changes, submitted: true }
      },
      clearBatch: (draft, id) => {
        if (draft.changes?.id === id) delete draft.changes
      },
      forget: (draft, tabId: TabId) => {
        const byTab: BrowserState['byTab'] = {}
        for (const [id, state] of Object.entries(draft.byTab) as [TabId, BrowserTabState][]) {
          if (id !== tabId) byTab[id] = state
        }
        draft.byTab = byTab
      },
    },
  })
}

/** Browser store handle shared by body and title registrations. */
export type BrowserStore = ReturnType<typeof createBrowserStore>
