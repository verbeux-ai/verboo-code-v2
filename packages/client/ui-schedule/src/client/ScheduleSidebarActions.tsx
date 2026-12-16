import { useCallback } from 'react'
import { Button, IconPlusOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'

/** Reuse the scheduler's creation action in its desktop navigation context. */
export function ScheduleSidebarActions({ afterNavigate, onNewTask, t }:
  Pick<PropsRuntime<'sidebar.context'>, 'afterNavigate'> & PropsLocale<'schedule.manager'> & InjectFace<{ onNewTask(this: void): void }>) {
  const create = useCallback(() => { afterNavigate(); onNewTask() }, [afterNavigate, onNewTask])
  return <Button variant="outline" size="sm" icon={<IconPlusOutlineRegular size={16} />} onClick={create}>
    {t('empty.action')}
  </Button>
}
