/** Typed desktop preview operations and validation on the same visible guest. */
import type { WorkspaceSource } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { TauriSidebarAgent } from './agent.ts'
import type { TauriPage } from './page.ts'

export type PreviewAction = { readonly type: 'inspect' | 'stop' | 'check' }
  | { readonly type: 'start'; readonly command: string }

export type PreviewStatus = 'idle' | 'stopped' | 'starting' | 'ready' | 'http-error' | 'server-exited'
  | 'server-unreachable' | 'timed-out' | 'no-script' | 'config-error' | 'config-changed'
  | 'workspace-unavailable' | 'port-busy' | 'spawn-error' | 'server-limit'

export interface PreviewSnapshot {
  readonly status: PreviewStatus
  readonly command: string | null
  readonly url: string | null
  readonly expectedText: string | null
  readonly httpStatus: number | null
}

export type ProjectPreviewBridge = (workspace: string, action: PreviewAction) => Promise<PreviewSnapshot>

export type Verification = 'verified' | 'http-only' | 'missing-text' | 'page-unavailable' | 'preserved'

export type ProfileAction = { readonly type: 'get' }
  | { readonly type: 'remember'; readonly enabled: boolean }
  | { readonly type: 'clear'; readonly id: string }

export type BrowserProfileBridge = (workspace: string, action: ProfileAction) => Promise<boolean>

export interface BrowserProfileServices {
  get(workspace: string): Promise<boolean>
  remember(workspace: string, enabled: boolean): Promise<boolean>
  clear(workspace: string, tabId: string): Promise<boolean>
}

export interface ProjectPreviewServices {
  readonly profile?: BrowserProfileServices
  readonly workspaceList: WorkspaceSource
  readonly run: ProjectPreviewBridge
  onTurnComplete(callback: () => void): () => void
  verify(tabId: string, preview: PreviewSnapshot, signal: AbortSignal, reload: boolean): Promise<Verification>
}

function loaded(value: unknown): value is {
  readonly status: 'loaded'
  readonly documentId: string
  readonly canReload: boolean
  readonly matchesText: boolean
} {
  return typeof value === 'object' && value !== null && 'status' in value && value.status === 'loaded'
    && 'documentId' in value && typeof value.documentId === 'string'
    && 'canReload' in value && typeof value.canReload === 'boolean'
    && 'matchesText' in value && typeof value.matchesText === 'boolean'
}

/** Observe the checked route. Reload it only when the same page has relinquished input. */
export async function verifyPreview(page: TauriPage | undefined, agent: TauriSidebarAgent | undefined,
  preview: PreviewSnapshot, signal: AbortSignal, reload: boolean): Promise<Verification> {
  const expectedUrl = preview.url
  if (page === undefined || expectedUrl === null) return 'page-unavailable'
  const inspect = async (): Promise<unknown> => {
    const state = page.getSnapshot()
    if (state.error !== undefined || state.target?.url !== expectedUrl || !page.selectionReady) return null
    if (agent?.available !== true) return state.loading ? null : 'http-only'
    if (state.loading) return null
    return agent.command(page.handle, { type: 'inspectPreview', expectedUrl,
      ...(preview.expectedText === null ? {} : { expectedText: preview.expectedText }) })
  }
  const deadline = Date.now() + 8_000
  let previousDocument: string | undefined
  let anyMissing = false
  while (Date.now() < deadline) {
    signal.throwIfAborted()
    if (reload && (page.agentPaused || page.getSnapshot().agentControl?.actionInFlight)) return 'preserved'
    const result = await inspect()
    signal.throwIfAborted()
    if (result === 'http-only') return 'http-only'
    if (loaded(result) && result.documentId !== previousDocument) {
      if (reload && previousDocument === undefined) {
        if (!result.canReload) return 'preserved'
        previousDocument = result.documentId
        page.reload()
      } else if (result.matchesText) return 'verified'
      else anyMissing = true
    }
    await new Promise<void>((resolve) => { setTimeout(resolve, 250) })
  }
  return anyMissing ? 'missing-text' : 'page-unavailable'
}
