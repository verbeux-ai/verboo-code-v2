import type { TauriSidebarAgent } from './agent.ts'
import type { TauriPage } from './page.ts'

export interface ScriptFailure {
  readonly message: string
  readonly source: string
  readonly line: number
}

export interface ResourceFailure {
  readonly url: string
  readonly status: number | null
}

export interface PageDiagnostics {
  readonly errors: readonly ScriptFailure[]
  readonly resources: readonly ResourceFailure[]
}

export type ReadPageDiagnostics = (tabId: string, expectedUrl: string) => Promise<PageDiagnostics | undefined>

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export async function readPageDiagnostics(page: TauriPage | undefined, bridge: TauriSidebarAgent,
  expectedUrl: string): Promise<PageDiagnostics | undefined> {
  if (page?.automationReady !== true || page.getSnapshot().target?.url !== expectedUrl) return undefined
  const reply = await bridge.command(page.handle, { type: 'diagnostics', expectedUrl })
  if (!record(reply) || reply.status !== 'diagnostics') return undefined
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
