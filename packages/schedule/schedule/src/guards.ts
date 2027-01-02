/** Pure rules for occurrences that pass without a delivery, and for failures in a row. */
import { isRecurringScheduleRecord, resolveRecurringOccurrence, type RecurringOccurrence } from './domain.ts'
import type { ScheduleTask } from './storage.ts'
import type { ScheduleFailures, ScheduleSkip } from './types.ts'

/** When a Host pauses a task that keeps failing, and how late an occurrence counts as missed. */
export interface GuardLimits {
  /** Delay after which an undelivered occurrence counts as missed. */
  readonly missedAfterMs: number
  /** Failed occurrences in a row before a repeating task is paused. */
  readonly pauseAfterFailures: number
  /** Least time from the first failure in the row to the pause, so that a short outage pauses nothing. */
  readonly pauseAfterMs: number
}

/**
 * Find the occurrence that a due task would deliver, and the one after it.
 * @param task - Due task.
 * @param now - Explicit evaluation time in epoch milliseconds.
 * @returns Latest due occurrence and the next one, which a one-shot task does not have.
 */
export function dueOccurrence(task: ScheduleTask, now: number): RecurringOccurrence {
  return isRecurringScheduleRecord(task.record)
    ? resolveRecurringOccurrence(task.record, now) : { occurrenceAt: task.record.scheduledAt }
}

/**
 * Move a task past a due occurrence without a delivery.
 * @param task - Due task.
 * @param occurrence - Occurrence that passes, and the next one.
 * @returns Task waiting for the next occurrence, or ended when there is none.
 */
export function passed(task: ScheduleTask, occurrence: RecurringOccurrence): ScheduleTask {
  return {
    ...task,
    record: { ...task.record, scheduledAt: occurrence.nextScheduledAt ?? occurrence.occurrenceAt },
    status: occurrence.nextScheduledAt === undefined ? 'ended' : 'active',
  }
}

/**
 * Let a due occurrence pass by rule. `updatedAt` keeps its value, because nothing that a user edits changed and a
 * frequent check must not invalidate an open editor.
 * @param task - Due task.
 * @param reason - Rule that let it pass.
 * @param now - Explicit evaluation time in epoch milliseconds.
 * @returns Task waiting for the next occurrence. A check that worked ends a row of failed checks.
 */
export function skipped(task: ScheduleTask, reason: ScheduleSkip['reason'], now: number): ScheduleTask {
  const occurrence = dueOccurrence(task, now)
  const { failures, ...rest } = passed(task, occurrence)
  return {
    ...rest,
    lastSkip: { scheduledAt: occurrence.occurrenceAt, skippedAt: new Date(now).toISOString(), reason },
    ...failures === undefined || reason === 'nothing' && failures.cause === 'check' ? {} : { failures },
  }
}

/**
 * Whether a due task lets its latest occurrence pass because the Host is late.
 * @param task - Due task.
 * @param now - Explicit evaluation time in epoch milliseconds.
 * @param limits - How late an occurrence counts as missed.
 * @returns Whether the task skips it.
 */
export function missed(task: ScheduleTask, now: number, limits: GuardLimits): boolean {
  return task.missed === 'skip' && now - Date.parse(dueOccurrence(task, now).occurrenceAt) > limits.missedAfterMs
}

/**
 * Count one failed occurrence, and pause a repeating task that failed too often for too long.
 * @param task - Task whose occurrence failed.
 * @param failure - Occurrence, cause, and report.
 * @param now - Explicit failure time in epoch milliseconds.
 * @param limits - When to pause.
 * @returns Task with the counted failure, or undefined when this failure of this occurrence is already counted.
 */
export function failed(
  task: ScheduleTask, failure: Pick<ScheduleFailures, 'scheduledAt' | 'cause' | 'detail'>, now: number, limits: GuardLimits,
): ScheduleTask | undefined {
  const before = task.failures
  const again = before?.scheduledAt === failure.scheduledAt
  if (again && before.cause === failure.cause) return undefined
  const at = new Date(now).toISOString()
  const count = (before?.count ?? 0) + (again ? 0 : 1)
  const since = before?.since ?? at
  const pause = task.status === 'active' && (task.record.kind === 'hook' || isRecurringScheduleRecord(task.record))
    && count >= limits.pauseAfterFailures && now - Date.parse(since) >= limits.pauseAfterMs
  return {
    ...task,
    failures: {
      count, since, at, scheduledAt: failure.scheduledAt, cause: failure.cause,
      ...failure.detail === undefined || failure.detail === '' ? {} : { detail: failure.detail },
      ...pause ? { paused: true } : {},
    },
    ...pause ? {
      status: 'paused',
      updatedAt: new Date(Math.max(now, task.updatedAt === undefined ? now : Date.parse(task.updatedAt) + 1)).toISOString(),
    } : {},
  }
}
