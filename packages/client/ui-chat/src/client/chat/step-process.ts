/** Step-run grouping and localized titles for projected step-process activity. */
import type { ChatViewSlotProps } from '../contract/slots.ts'
import type { ProcessActivitySummary } from '../contract/process-groups.ts'
import type { ChatPresentationPolicy } from '../presentation-policy.ts'

/**
 * Decide whether a Turn shows its step runs behind group headers or flat.
 * Detailed keeps the open Turn, and the latest completed Turn until the next input, flat.
 * @param grouping - the work-details mode's step grouping.
 * @param turnOpen - whether the Turn is still running.
 * @param deferCollapse - whether the latest completed Turn stays flat until the next input.
 * @returns whether the step runs render as group headers.
 */
export function stepRunsGrouped(
  grouping: ChatPresentationPolicy['stepGrouping'],
  turnOpen: boolean,
  deferCollapse: boolean,
): boolean {
  return grouping === 'collapsed' || (grouping === 'history' && !turnOpen && !deferCollapse)
}

/**
 * Compose a closed group's localized title from the number of actions it holds.
 *
 * The transcript shows one group per Turn, so listing the categories repeated
 * the same sentence once per reply and read as noise. The count keeps the
 * closed row to one short line while the body still holds every action.
 * A single action takes its own key because the locales inflect the noun.
 * @param summary - ranked work and phase evidence for this range.
 * @param t - Chat namespace translator.
 * @returns the secondary disclosure title.
 */
export function processTitle(
  summary: ProcessActivitySummary,
  t: ChatViewSlotProps['t'],
): string {
  const total = summary.counts.reduce((sum, entry) => sum + entry.count, 0)
  if (total === 0) return t('message.stepProcess.done.thinking')
  return t(total === 1 ? 'message.stepProcess.done.summaryOne' : 'message.stepProcess.done.summary', { count: total })
}

/**
 * Title an open group while no tool runs: the request analysis before any non-Context work, then the completed work and the next step.
 * @param summary - ranked work and phase evidence for this range.
 * @param t - Chat namespace translator.
 * @returns the live title without its detail.
 */
export function thinkingTitle(
  summary: ProcessActivitySummary,
  t: ChatViewSlotProps['t'],
): string {
  const first = summary.counts[0]
  if (first === undefined || first.kind === 'context') return t('message.stepProcess.thinking')
  return t('message.stepProcess.thinkingNext', { title: processTitle(summary, t) })
}
