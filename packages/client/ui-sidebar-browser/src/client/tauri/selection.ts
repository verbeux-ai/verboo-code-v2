/** Capture one user-selected excerpt from the visible page in the current conversation. */
import type { Context } from '@deepseek-ai/cordis'
import type { TauriSidebarAgent } from './agent.ts'
import type { TauriPage } from './page.ts'

/** A captured excerpt with source metadata or the reason capture stopped. */
export type PageSelection =
  | { readonly status: 'selected'; readonly text: string; readonly title: string; readonly url: string; readonly capturedAt: string }
  | { readonly status: 'empty' | 'too-large' | 'sensitive' | 'changed' | 'unavailable' }

/**
 * Consume a completed text selection and its source from the requested tab.
 * @param sidebar - Sidebar that identifies the current conversation.
 * @param pages - Native pages retained for each conversation.
 * @param bridge - Desktop guest command transport.
 * @returns The selection capture callback for a conversation and tab.
 */
export function createSelectionCapture(sidebar: Pick<Context['sidebarRight'], 'mounted'>,
  pages: ReadonlyMap<string, ReadonlySet<Pick<TauriPage, 'tabId' | 'handle' | 'selectionReady' | 'getSnapshot'>>>,
  bridge: Pick<TauriSidebarAgent, 'command'>): (sessionId: string, tabId: string, after: number) => Promise<PageSelection> {
  return async (sessionId, tabId, after) => {
    if (sidebar.mounted.getSnapshot() !== sessionId) return { status: 'changed' }
    const findPage = () => [...(pages.get(sessionId) ?? [])].find(candidate => candidate.tabId === tabId)
    const page = findPage()
    const snapshot = page?.getSnapshot()
    const target = snapshot?.target
    const expectedUrl = target?.url
    if (page?.selectionReady !== true || snapshot?.loading || expectedUrl === undefined) return { status: 'unavailable' }
    const conversation = new AbortController()
    const unsubscribe = sidebar.mounted.subscribe(() => { conversation.abort() })
    let result: unknown
    try {
      result = await bridge.command(page.handle, { type: 'selection', expectedUrl, after })
    } catch (_error) {
      return { status: 'unavailable' }
    } finally {
      unsubscribe()
    }
    const activePage = findPage()
    if (conversation.signal.aborted || activePage?.selectionReady !== true || activePage !== page) return { status: 'changed' }
    const current = activePage.getSnapshot()
    if (current.target !== target || current.loading) return { status: 'changed' }
    if (result === null || typeof result !== 'object' || !('status' in result)) return { status: 'unavailable' }
    switch (result.status) {
      case 'empty': case 'too-large': case 'sensitive': case 'changed': return { status: result.status }
      case 'selected': {
        const { origin, pathname } = new URL(expectedUrl)
        if ('text' in result && typeof result.text === 'string' && result.text.trim() !== ''
          && 'title' in result && typeof result.title === 'string'
          && 'url' in result && result.url === origin + pathname
          && 'capturedAt' in result && typeof result.capturedAt === 'string' && Date.parse(result.capturedAt) >= after) {
          return { status: 'selected', text: result.text, title: result.title, url: result.url, capturedAt: result.capturedAt }
        }
        break
      }
    }
    return { status: 'unavailable' }
  }
}
