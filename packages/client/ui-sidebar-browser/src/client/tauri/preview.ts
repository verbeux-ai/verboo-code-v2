/** Typed desktop preview operations and validation on the same visible guest. */
import type { WorkspaceSource } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { TauriSidebarAgent } from './agent.ts'
import type { TauriPage } from './page.ts'

/** A lifecycle or verification request for a project preview server. */
export type PreviewAction = { readonly type: 'inspect' | 'stop' | 'check' }
  | { readonly type: 'start'; readonly command: string }

/** The current preview server state or a specific startup failure. */
export type PreviewStatus = 'idle' | 'stopped' | 'starting' | 'ready' | 'http-error' | 'server-exited'
  | 'server-unreachable' | 'timed-out' | 'no-script' | 'config-error' | 'config-changed'
  | 'workspace-unavailable' | 'port-busy' | 'spawn-error' | 'server-limit'

/** Latest lifecycle state and expected verification target for a preview server. */
export interface PreviewSnapshot {
  readonly status: PreviewStatus
  readonly command: string | null
  readonly url: string | null
  readonly expectedText: string | null
  readonly httpStatus: number | null
}

/** Native preview command scoped to a workspace. */
export type ProjectPreviewBridge = (workspace: string, action: PreviewAction) => Promise<PreviewSnapshot>

/** Outcome of checking the preview route without discarding active input. */
export type Verification = 'verified' | 'http-only' | 'missing-text' | 'page-unavailable' | 'preserved'

/** Read, change, or clear the browser storage remembered for a project. */
export type ProfileAction = { readonly type: 'get' }
  | { readonly type: 'remember'; readonly enabled: boolean }
  | { readonly type: 'clear'; readonly id: string }

/** Native browser storage command scoped to a workspace. */
export type BrowserProfileBridge = (workspace: string, action: ProfileAction) => Promise<boolean>

/** Controls for the browser data remembered by a project. */
export interface BrowserProfileServices {
  get(workspace: string): Promise<boolean>
  remember(workspace: string, enabled: boolean): Promise<boolean>
  clear(workspace: string, tabId: string): Promise<boolean>
}

/** Server controls and route verification used by the preview pane. */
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

/**
 * Observe the checked route. Reload it only when the same page has relinquished input.
 * @param page - Native page displaying the route, if available.
 * @param agent - Guest command transport used to inspect the rendered page.
 * @param preview - Expected address and content from the server check.
 * @param signal - Cancellation signal for the verification.
 * @param reload - Whether verification requires a new document.
 * @returns The observed status of the route and its expected content.
 */
export async function verifyPreview(
  page: Pick<TauriPage, 'getSnapshot' | 'selectionReady' | 'agentPaused' | 'handle' | 'reload'> | undefined,
  agent: Pick<TauriSidebarAgent, 'command' | 'available'> | undefined,
  preview: PreviewSnapshot, signal: AbortSignal, reload: boolean): Promise<Verification> {
  const expectedUrl = preview.url
  if (page === undefined || expectedUrl === null) return 'page-unavailable'
  const readyPage = () => {
    const state = page.getSnapshot()
    return state.error === undefined && state.target?.url === expectedUrl && page.selectionReady && !state.loading
  }
  const preserveInput = () => reload && (page.agentPaused || page.getSnapshot().agentControl?.actionInFlight)
  const inspect = async (): Promise<unknown> => {
    if (!readyPage()) return null
    if (agent?.available !== true) return 'http-only'
    const result = await agent.command(page.handle, { type: 'inspectPreview', expectedUrl,
      ...(preview.expectedText === null ? {} : { expectedText: preview.expectedText }) })
    return readyPage() ? result : null
  }
  const deadline = Date.now() + 8_000
  let previousDocument: string | undefined
  let anyMissing = false
  while (Date.now() < deadline) {
    signal.throwIfAborted()
    if (preserveInput()) return 'preserved'
    const result = await inspect()
    signal.throwIfAborted()
    if (preserveInput()) return 'preserved'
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
