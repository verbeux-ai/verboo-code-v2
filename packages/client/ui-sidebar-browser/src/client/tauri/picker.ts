/** Own one native element-picking session until the comment is added or dismissed. */
import type { Context } from '@deepseek-ai/cordis'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { TauriSidebarAgent } from './agent.ts'
import type { TauriPage } from './page.ts'

/** The source snapshot and horizontal placement of a picked HTML element. */
export interface PickedElement {
  readonly title: string
  readonly url: string
  readonly capturedAt: string
  readonly target: string
  readonly text: string
  readonly x: number
  readonly selector?: string
}

type PickStatus = 'cancelled' | 'changed' | 'unavailable'

function waitForPoll(signal: AbortSignal, delay: number): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, delay)
    signal.addEventListener('abort', finish, { once: true })
  })
}

/**
 * Create a picker that holds browser control while the user drafts a change.
 * @param sidebar - Sidebar that identifies the current conversation.
 * @param pages - Native pages retained for each conversation.
 * @param bridge - User-initiated guest command transport.
 * @returns The picker for a conversation and tab.
 */
export function createPagePicker(sidebar: Pick<Context['sidebarRight'], 'mounted'>,
  pages: ReadonlyMap<string, ReadonlySet<TauriPage>>, bridge: TauriSidebarAgent):
(sessionId: string, tabId: string, signal: AbortSignal, onPick: (pick: PickedElement) => void) => Promise<PickStatus> {
  return async (sessionId: string, tabId: string, signal: AbortSignal, onPick: (pick: PickedElement) => void): Promise<PickStatus> => {
    if (signal.aborted || sidebar.mounted.getSnapshot() !== sessionId) return 'cancelled'
    const page = [...(pages.get(sessionId) ?? [])].find(candidate => candidate.tabId === tabId)
    const expectedUrl = page?.getSnapshot().target?.url
    if (!page?.selectionReady || expectedUrl === undefined) return 'unavailable'
    const release = page.beginPicking()
    if (!release) return 'unavailable'
    const id = randomUUID()
    const handle = page.handle
    const moved = new AbortController()
    const unsubscribe = sidebar.mounted.subscribe(() => { moved.abort() })
    const cancelled = (): boolean => signal.aborted
    const locationChanged = (): boolean =>
      moved.signal.aborted || page.handle !== handle || !page.selectionReady || page.getSnapshot().target?.url !== expectedUrl
    const send = (phase: 'start' | 'check' | 'cancel'): Promise<unknown> =>
      bridge.command(handle, { type: 'picker', expectedUrl, id, phase })
    try {
      let phase: 'start' | 'check' = 'start'
      let picked = false
      const { origin, pathname } = new URL(expectedUrl)
      while (!cancelled()) {
        if (locationChanged()) return 'changed'
        const result = await send(phase)
        if (cancelled()) return 'cancelled'
        if (locationChanged()) return 'changed'
        if (result === null || typeof result !== 'object' || !('status' in result)) return 'unavailable'
        if (result.status === 'selected') {
          if (!picked && 'title' in result && typeof result.title === 'string' && 'text' in result
            && typeof result.text === 'string' && 'target' in result && typeof result.target === 'string'
            && 'capturedAt' in result && typeof result.capturedAt === 'string'
            && 'url' in result && result.url === origin + pathname
            && 'x' in result && typeof result.x === 'number' && result.x >= 0 && result.x <= 100) {
            picked = true
            const selector = 'selector' in result && typeof result.selector === 'string' ? result.selector : undefined
            onPick({
              title: result.title, text: result.text, target: result.target, capturedAt: result.capturedAt, url: result.url, x: result.x,
              ...(selector ? { selector } : {}),
            })
          }
          if (!picked) return 'unavailable'
        } else if (result.status !== 'picking') {
          return result.status === 'changed' || result.status === 'cancelled' ? result.status : 'unavailable'
        }
        phase = 'check'
        await waitForPoll(signal, picked ? 500 : 160)
      }
      return 'cancelled'
    } catch (_error) {
      return cancelled() ? 'cancelled' : 'unavailable'
    } finally {
      unsubscribe()
      try { await send('cancel') } catch (_error) { /* The guest may already have closed. */ }
      finally { release() }
    }
  }
}
