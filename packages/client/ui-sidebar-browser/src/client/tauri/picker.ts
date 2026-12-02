/** Scope native selections to one visible tab in a single conversation. */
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
  /** Visible page area as fractional left, top, right, and bottom coordinates. */
  readonly region?: readonly [number, number, number, number]
}

type PickStatus = 'cancelled' | 'changed' | 'unavailable' | 'sensitive'

/** An image captured from the selected part of the visible page. */
export type PickedArea = { readonly status: 'captured'; readonly image: string }
  | { readonly status: PickStatus }

type ChangeRequest = { readonly mode: 'change'; readonly onPick: (pick: PickedElement) => void }
type AreaRequest = { readonly mode: 'area' }
type SelectablePage = Pick<TauriPage, 'tabId' | 'handle' | 'selectionReady' | 'getSnapshot' | 'beginPicking'>

interface PagePickers {
  pickChangeTarget(sessionId: string, tabId: string, signal: AbortSignal,
    onPick: (element: PickedElement) => void): Promise<PickStatus>
  pickArea(sessionId: string, tabId: string, signal: AbortSignal): Promise<PickedArea>
}

function readRegion(value: unknown): PickedElement['region'] {
  if (!Array.isArray(value) || value.length !== 4) return undefined
  const [left, top, right, bottom] = value as readonly unknown[]
  if (typeof left !== 'number' || typeof top !== 'number' || typeof right !== 'number' || typeof bottom !== 'number'
    || !(left >= 0 && left < right && right <= 1 && top >= 0 && top < bottom && bottom <= 1)) return undefined
  return [left, top, right, bottom]
}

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
 * Create pickers that reserve browser control until a change is drafted or an area is captured.
 * @param sidebar - Sidebar that identifies the current conversation.
 * @param pages - Native pages retained for each conversation.
 * @param bridge - User-initiated guest command transport.
 * @returns Element and area pickers scoped to the current conversation.
 */
export function createPagePicker(sidebar: Pick<Context['sidebarRight'], 'mounted'>,
  pages: ReadonlyMap<string, ReadonlySet<SelectablePage>>, bridge: Pick<TauriSidebarAgent, 'command'>): PagePickers {
  function pick(sessionId: string, tabId: string, signal: AbortSignal, request: ChangeRequest): Promise<PickStatus>
  function pick(sessionId: string, tabId: string, signal: AbortSignal, request: AreaRequest): Promise<PickStatus | PickedArea>
  async function pick(sessionId: string, tabId: string, signal: AbortSignal, request: ChangeRequest | AreaRequest):
  Promise<PickStatus | PickedArea> {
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
    const polling = AbortSignal.any([signal, moved.signal])
    const cancelled = (): boolean => signal.aborted
    const locationChanged = (): boolean =>
      moved.signal.aborted || page.handle !== handle || !page.selectionReady || page.getSnapshot().target?.url !== expectedUrl
    const send = (phase: 'start' | 'check' | 'cancel' | 'capture'): Promise<unknown> =>
      bridge.command(handle, { type: 'picker', expectedUrl, id, phase,
        ...(request.mode === 'area' ? { mode: 'area' } : {}),
      })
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
        if (result.status === 'sensitive') return 'sensitive'
        if (request.mode === 'area') {
          if (result.status === 'selected') {
            const capture = await send('capture')
            if (cancelled()) return 'cancelled'
            if (locationChanged()) return 'changed'
            if (capture !== null && typeof capture === 'object' && 'status' in capture) {
              if (capture.status === 'captured' && 'image' in capture && typeof capture.image === 'string' && capture.image.length > 0) {
                return { status: 'captured', image: capture.image }
              }
              if (capture.status === 'sensitive' || capture.status === 'changed' || capture.status === 'cancelled') {
                return capture.status
              }
            }
            return 'unavailable'
          }
        }
        if (result.status === 'selected' && request.mode === 'change') {
          if (!picked && 'title' in result && typeof result.title === 'string' && 'text' in result
            && typeof result.text === 'string' && 'target' in result && typeof result.target === 'string'
            && 'capturedAt' in result && typeof result.capturedAt === 'string'
            && 'url' in result && result.url === origin + pathname
            && 'x' in result && typeof result.x === 'number' && result.x >= 0 && result.x <= 100) {
            picked = true
            const selector = 'selector' in result && typeof result.selector === 'string' ? result.selector : undefined
            const region = 'region' in result ? readRegion(result.region) : undefined
            if ('region' in result && region === undefined) return 'unavailable'
            request.onPick({
              title: result.title, text: result.text, target: result.target, capturedAt: result.capturedAt, url: result.url, x: result.x,
              ...(selector ? { selector } : {}),
              ...(region === undefined ? {} : { region }),
            })
          }
          if (!picked) return 'unavailable'
        } else if (result.status !== 'picking') {
          return result.status === 'changed' || result.status === 'cancelled' ? result.status : 'unavailable'
        }
        phase = 'check'
        await waitForPoll(polling, picked ? 500 : 160)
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
  return {
    pickChangeTarget(sessionId: string, tabId: string, signal: AbortSignal,
      onPick: (element: PickedElement) => void): Promise<PickStatus> {
      return pick(sessionId, tabId, signal, { mode: 'change', onPick })
    },
    async pickArea(sessionId: string, tabId: string, signal: AbortSignal): Promise<PickedArea> {
      const result = await pick(sessionId, tabId, signal, { mode: 'area' })
      return typeof result === 'string' ? { status: result } : result
    },
  }
}
