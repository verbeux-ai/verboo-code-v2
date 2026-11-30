import type { ToolResultMessage } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'

const successes = new Map<string, readonly string[]>([
  ['sidebar_browser_open', ['attached']],
  ['sidebar_browser_observe', ['observed']],
  ['sidebar_browser_check_styles', ['verified']],
  ['sidebar_browser_act', ['applied', 'verified', 'already-satisfied']],
])
const cancelled = new Set(['cancelled', 'interrupted', 'paused', 'human-input-required'])
const result = z.object({ status: z.string(), dispatched: z.boolean().optional() })

/** Fixed analytics outcomes for a live tool result. */
export type ToolOutcome = 'completed' | 'failed' | 'cancelled'

/**
 * Check whether the tool has a known native sidebar result contract.
 * @param name - name recorded by the live tool call.
 * @returns Whether to classify its result as a sidebar operation.
 */
export function observesSidebarOutcome(name: string): boolean {
  return successes.has(name)
}

/**
 * Read the sidebar result locally and reduce it to an analytics outcome.
 * @param message - tool result from the live turn.
 * @param sidebarTool - recognized sidebar tool correlated to this result.
 * @returns The outcome without tool names, raw statuses, or page content.
 */
export function toolOutcome(message: ToolResultMessage, sidebarTool: string | undefined): ToolOutcome {
  if (message.isError === true) return 'failed'
  if (sidebarTool === undefined) return 'completed'
  const block = message.content.length === 1 ? message.content[0] : undefined
  if (block?.type !== 'text' || block.text.length > 65_536) return 'failed'
  try {
    const parsed = result.safeParse(JSON.parse(block.text))
    if (!parsed.success) return 'failed'
    const { status, dispatched } = parsed.data
    if (cancelled.has(status)) return 'cancelled'
    // A pending receipt can confirm an earlier action while skipping this call.
    if (status === 'verified' && (sidebarTool === 'sidebar_browser_open' ||
      (sidebarTool === 'sidebar_browser_act' && dispatched === false))) return 'cancelled'
    if (status === 'applied' && dispatched !== true) return 'failed'
    return successes.get(sidebarTool)?.includes(status) === true ? 'completed' : 'failed'
  } catch (_error) {
    return 'failed'
  }
}
