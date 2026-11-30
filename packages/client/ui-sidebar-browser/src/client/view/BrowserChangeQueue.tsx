import { useRef, useState } from 'react'
import { Button, ChangeRequestForm } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import { changeBatchPrompt, type ChangeBatch } from '../browser/changeRequests.ts'
import type { BrowserBodyProps } from './BrowserBody.tsx'
import css from './Browser.module.css'

interface Props {
  readonly batch: ChangeBatch
  readonly actions: BrowserBodyProps['actions']
  readonly submit: (id: string, text: string) => Promise<boolean>
  readonly picking: boolean
  readonly t: TranslateNS<'sidebarBrowser'>
}

/** Review and submit all changes for the current conversation. */
export function BrowserChangeQueue({ batch, actions, submit, picking, t }: Props) {
  const active = useRef(false)
  const [sending, setSending] = useState(false)
  const [editing, setEditing] = useState<string>()
  const [expanded, setExpanded] = useState(false)
  const [failed, setFailed] = useState(false)
  const editable = !batch.submitted && !sending
  const title = t('change.queue', { count: String(batch.items.length) })

  const send = async (): Promise<void> => {
    if (active.current || editing !== undefined || picking) return
    active.current = true
    setSending(true)
    setFailed(false)
    actions.startBatch(batch.id)
    try {
      if (await submit(batch.id, changeBatchPrompt(batch, t))) actions.clearBatch(batch.id)
      else setFailed(true)
    } catch (_error) {
      setFailed(true)
    } finally {
      active.current = false
      setSending(false)
    }
  }

  return <section className={css.changeQueue} aria-label={title}>
    <div className={css.changeQueueBar}>
      <Button size="sm" aria-expanded={expanded} onClick={() => { setExpanded(!expanded) }}>{title}</Button>
      <Button size="sm" variant="primary" disabled={picking || sending || editing !== undefined} onClick={() => { void send() }}>
        {t(sending ? 'change.sending' : batch.submitted ? 'change.retry' : 'change.submit')}
      </Button>
    </div>
    {failed && <div className={css.changeNotice} role="alert">{t('change.send-failed')}</div>}
    {expanded && <ol className={css.changeItems}>
      {batch.items.map((item, index) => <li key={item.id}>
        {editing === item.id && editable
          ? <ChangeRequestForm title={t('change.edit')} selection={item.element.text || item.element.title || item.element.url}
            placeholder={t('change.describe')} initialInstruction={item.instruction} add={t('change.save')} cancel={t('change.cancel')}
            unavailable={t('change.add-failed')} onCancel={() => { setEditing(undefined) }}
            onAdd={(instruction) => {
              actions.editChange(item.id, instruction)
              setEditing(undefined)
              return true
            }} />
          : <>
            <p>{item.instruction}</p>
            <small>{item.element.text || item.element.title || item.element.url}</small>
            {editable && <div className={css.changeItemActions}>
              <Button size="sm" aria-label={t('change.edit-item', { item: String(index + 1) })}
                onClick={() => { setEditing(item.id) }}>{t('change.edit')}</Button>
              <Button size="sm" aria-label={t('change.remove-item', { item: String(index + 1) })}
                onClick={() => { actions.removeChange(item.id) }}>{t('change.remove')}</Button>
            </div>}
          </>}
      </li>)}
    </ol>}
  </section>
}
