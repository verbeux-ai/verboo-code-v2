/** What the latest occurrence of a task came to, when it did not simply run. */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ScheduleCatalogEntry, ScheduleFailures } from '@deepseek-ai/dsh-schedule/client'
import { formatScheduleAbsolute } from './schedule-format.ts'
import css from './TaskManagerPage.module.css'

const CAUSES = {
  run: 'guard.failedRun', check: 'guard.failedCheck', delivery: 'guard.failedDelivery',
} as const satisfies Record<ScheduleFailures['cause'], string>

/**
 * Show why a task failed or was paused, or why its latest occurrence passed without the AI.
 * @param props - Task, and the manager's copy.
 * @returns One notice, or nothing when the latest occurrence ran.
 */
export function TaskOutcome({ task, t }: { readonly task: ScheduleCatalogEntry } & PropsLocale<'schedule.manager'>): ReactNode {
  const { failures, lastSkip, lastDelivery } = task
  const time = (at: string): string => formatScheduleAbsolute(at, t('time.locale'))
  if (failures !== undefined) {
    const paused = failures.paused === true && task.status === 'paused'
    return <div className={clsx(css.notice, css.failureNotice)} role="status">
      {paused && <strong>{t('guard.paused', { count: failures.count })}</strong>}
      <p>{t(CAUSES[failures.cause], { time: time(failures.scheduledAt) })}
        {!paused && failures.count > 1 && <>{' '}{t('guard.failedCount', { count: failures.count })}</>}</p>
      {failures.detail !== undefined && <code>{failures.detail}</code>}
    </div>
  }
  if (lastSkip === undefined || lastDelivery !== undefined && lastDelivery.scheduledAt > lastSkip.scheduledAt) return null
  return <p className={css.outcome} role="status">
    {t(lastSkip.reason === 'nothing' ? 'guard.nothing' : 'guard.skipped', { time: time(lastSkip.scheduledAt) })}</p>
}
