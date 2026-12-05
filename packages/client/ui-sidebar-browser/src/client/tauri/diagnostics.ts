import type { TauriSidebarAgent } from './agent.ts'
import type { TauriPage } from './page.ts'

/** A script error reported by the current page. */
export interface ScriptFailure {
  readonly message: string
  readonly source: string
  readonly line: number
}

/** A failed resource load with an HTTP status when available. */
export interface ResourceFailure {
  readonly url: string
  readonly status: number | null
}

/** Bounded script and resource failures from the visible page. */
export interface PageDiagnostics {
  readonly errors: readonly ScriptFailure[]
  readonly resources: readonly ResourceFailure[]
}

/** Read diagnostics for the tab only while its address matches. */
export type ReadPageDiagnostics = (tabId: string, expectedUrl: string) => Promise<PageDiagnostics | undefined>

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * Read and filter diagnostics from the matching active native page.
 * @param page - Page retained for the requested tab, if available.
 * @param bridge - Desktop guest command transport.
 * @param expectedUrl - Address that must still be loaded when diagnostics are fetched.
 * @returns The current failures, or undefined if the page is unavailable.
 */
export async function readPageDiagnostics(page: TauriPage | undefined, bridge: TauriSidebarAgent,
  expectedUrl: string): Promise<PageDiagnostics | undefined> {
  const matches = (candidate: TauriPage | undefined): candidate is TauriPage =>
    candidate?.automationReady === true && candidate.getSnapshot().target?.url === expectedUrl
  if (!matches(page)) return undefined
  const reply = await bridge.command(page.handle, { type: 'diagnostics', expectedUrl })
  if (!matches(page) || !record(reply) || reply.status !== 'diagnostics') return undefined
  const errors: unknown[] = Array.isArray(reply.errors) ? reply.errors : []
  const resources: unknown[] = Array.isArray(reply.resources) ? reply.resources : []
  return {
    errors: errors.slice(0, 20).flatMap(value => record(value) && typeof value.message === 'string'
      && typeof value.source === 'string' && typeof value.line === 'number'
      ? [{ message: value.message, source: value.source, line: value.line }] : []),
    resources: resources.slice(0, 20).flatMap(value => record(value) && typeof value.url === 'string'
      && (value.status === null || typeof value.status === 'number')
      ? [{ url: value.url, status: value.status }] : []),
  }
}
