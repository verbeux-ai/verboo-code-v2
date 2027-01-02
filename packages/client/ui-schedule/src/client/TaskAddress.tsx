/** The web address that starts one task, with the actions that open, replace and close it. */
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import clsx from 'clsx'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ScheduleCatalogEntry } from '@deepseek-ai/dsh-schedule/client'
import {
  Button, IconCheckOutlineRegular, IconCopyOutlineRegular, Modal, Switch, Tooltip, useClipboardCopy,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { ScheduleAddress, ScheduleAddresses } from './addresses.ts'
import { formatScheduleAbsolute } from './schedule-format.ts'
import { taskRepeats } from './task-record.ts'
import css from './TaskManagerPage.module.css'

/** Time between reads while the address waits for its server, and while it only tells the latest request. */
const WAITING_MS = 3_000
const OPEN_MS = 15_000

type Open = Extract<ScheduleAddress, { state: 'open' }>

/** An address that exists, ready to copy. */
function AddressLine({ address, disabled, paused, onReplace, t }: PropsLocale<'schedule.manager'> & {
  readonly address: Open
  readonly disabled: boolean
  readonly paused: boolean
  readonly onReplace: () => void
}): ReactNode {
  const { copied, onCopy } = useClipboardCopy(address.url)
  return <>
    <div className={css.addressLine}>
      <input readOnly value={address.url} aria-label={t('address.title')} onFocus={(event) => { event.currentTarget.select() }} />
      <Tooltip label={t(copied ? 'address.copied' : 'address.copy')} side="bottom" delayMs={500} portal>
        <span><Button size="sm" className={css.detailIconButton} aria-label={t(copied ? 'address.copied' : 'address.copy')} onClick={onCopy}>
          {copied ? <IconCheckOutlineRegular /> : <IconCopyOutlineRegular />}</Button></span>
      </Tooltip>
    </div>
    <p className={css.fieldHelp}>{t('address.help')}</p>
    {paused && <p className={css.fieldHelp} role="status">{t('address.paused')}</p>}
    <div className={css.addressFacts}>
      <span>{address.lastAt === null ? t('address.never')
        : t('address.last', { time: formatScheduleAbsolute(address.lastAt, t('time.locale')) })}</span>
      <Button size="sm" disabled={disabled} onClick={onReplace}>{t('address.renew')}</Button>
    </div>
  </>
}

/**
 * Show the address that starts a task, or offer one for a task with a schedule.
 * @param props - Task, the service that owns the addresses, and the manager's copy.
 * @returns The address section, or nothing for a task that runs only once.
 */
export function TaskAddress({ task, addresses, t }: PropsLocale<'schedule.manager'> & {
  readonly task: ScheduleCatalogEntry
  readonly addresses: ScheduleAddresses
}): ReactNode {
  const { id } = task
  // Without an address, nothing starts a task that has no schedule.
  const required = task.kind === 'hook'
  const offered = required || taskRepeats(task)
  const [address, setAddress] = useState<ScheduleAddress>()
  const [failed, setFailed] = useState(false)
  const [change, setChange] = useState<'open' | 'renew' | 'close' | null>(null)
  const [asking, setAsking] = useState<'renew' | 'close' | null>(null)
  useEffect(() => {
    if (!offered) return
    const control = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const ask = async (action: 'read' | 'open' | 'renew' | 'close'): Promise<void> => {
      const answer = await addresses.request(id, action, control.signal)
      if (control.signal.aborted) return
      if (required && answer.state === 'closed') return ask('open')
      setFailed(answer.state === 'failed')
      // What was last known stays on screen while the server does not say otherwise.
      if (answer.state !== 'failed') setAddress(answer)
      if (action !== 'read') setChange(null)
      timer = setTimeout(() => { void ask('read') }, answer.state === 'open' ? OPEN_MS : WAITING_MS)
    }
    void ask(change ?? 'read')
    return () => { control.abort(); clearTimeout(timer) }
  }, [id, offered, required, addresses, change])
  if (!offered || address === undefined && !required && !failed) return null
  const open = address?.state === 'open' ? address : undefined
  const state = open === undefined ? address?.state : undefined
  const on = change === 'open' || change !== 'close' && open !== undefined
  const notice = failed ? 'address.failed' : state === 'unavailable' ? 'address.unavailable'
    : required && state === 'here' ? 'address.here' : required && open === undefined || change === 'open' ? 'address.preparing' : undefined
  return <section className={clsx(css.editorField, css.address)} aria-label={t('address.title')}>
    {required ? <h3>{t('address.title')}</h3> : <div className={css.ruleRows}><div className={css.ruleRow}>
      <span className={css.switchText}><span className={css.ruleLabel}>{t('address.also')}</span>
        <span className={css.switchHelp}>{t(state === 'here' ? 'address.here' : 'address.alsoHelp')}</span></span>
      <Switch checked={on} disabled={change !== null || open === undefined && state !== 'closed'} label={t('address.also')}
        onChange={(next) => { if (next) setChange('open'); else setAsking('close') }} />
    </div></div>}
    {open !== undefined && <AddressLine address={open} disabled={change !== null} paused={task.status === 'paused'}
      onReplace={() => { setAsking('renew') }} t={t} />}
    {notice !== undefined && <p className={css.fieldHelp} role={failed ? 'alert' : 'status'}>{t(notice)}</p>}
    <Modal open={asking !== null} className={css.confirmDialog as string} contentClassName={css.confirmContent as string}
      title={t(asking === 'close' ? 'address.closeTitle' : 'address.renewTitle')} description={t('address.lost')} closeLabel={t('delete.close')}
      onClose={() => { setAsking(null) }} footer={<div className={css.confirmActions}>
        <Button data-modal-autofocus onClick={() => { setAsking(null) }}>{t('delete.cancel')}</Button>
        <Button onClick={() => { setChange(asking); setAsking(null) }}>{t(asking === 'close' ? 'address.close' : 'address.renew')}</Button>
      </div>} />
  </section>
}
