import { useCallback, useId, useState } from 'react'
import { Button, ChangeRequestForm, IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, IconListPenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import type { HostObservable, InjectFace, PropsLocale, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import { changeBatchPrompt, type ChangeBatch } from '../browser/changeRequests.ts'
import type { BrowserStore } from '../browser/store.ts'
import css from './Browser.module.css'

/** Transient picker and submission state shared by the browser and composer. */
export interface BrowserChangeActivity {
  readonly pickers: number
  readonly sending: boolean
}

interface BrowserChangeDockInjected {
  readonly hooks: { readonly browserChangeActivity: HostObservable<BrowserChangeActivity> }
  submitChanges(id: string, text: string): Promise<void>
}

type BrowserChangeDockProps = PropsStore<BrowserStore> & PropsLocale<'sidebarBrowser'> & InjectFace<BrowserChangeDockInjected>

/** Mount the current conversation's browser requests above its composer. */
export function BrowserChangeDock({ actions, submitChanges, useBrowserChangeActivity, useStore, t }: BrowserChangeDockProps) {
  const batch = useStore(state => state.changes)
  const { pickers, sending } = useBrowserChangeActivity(state => state)
  if (batch === undefined) return null
  return <BrowserChangeQueue key={batch.id} batch={batch} actions={actions}
    submit={submitChanges} picking={pickers > 0} sending={sending} t={t} />
}

interface Props {
  readonly batch: ChangeBatch
  readonly actions: BrowserChangeDockProps['actions']
  readonly submit: BrowserChangeDockInjected['submitChanges']
  readonly picking: boolean
  readonly sending: boolean
  readonly t: TranslateNS<'sidebarBrowser'>
}

/** Review and submit all changes for the current conversation. */
export function BrowserChangeQueue({ batch, actions, submit, picking, sending, t }: Props) {
  const itemsId = useId()
  const [editing, setEditing] = useState<string>()
  const [expanded, setExpanded] = useState(false)
  const editable = !batch.submitted && !sending
  const editingActive = editable && batch.items.some(item => item.id === editing)
  const title = t('change.queue', { count: String(batch.items.length) })

  const toggleExpanded = useCallback(() => { setExpanded(open => !open) }, [])
  const submitBatch = useCallback(() => { void submit(batch.id, changeBatchPrompt(batch, t)) }, [batch, submit, t])
  const cancelEdit = useCallback(() => { setEditing(undefined) }, [])
  const saveEdit = useCallback((instruction: string) => {
    if (editing === undefined) return false
    actions.editChange(editing, instruction)
    setEditing(undefined)
    return true
  }, [actions, editing])
  const editItem = useCallback((event: React.MouseEvent<HTMLButtonElement>) => { setEditing(event.currentTarget.dataset.changeId) }, [])
  const removeItem = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    const id = event.currentTarget.dataset.changeId
    if (id !== undefined) actions.removeChange(id)
  }, [actions])

  return <section className={css.changeQueue} aria-label={title}>
    <div className={css.changeQueueBar}>
      <Button size="sm" variant="ghost" aria-expanded={expanded} aria-controls={itemsId}
        onClick={toggleExpanded}>
        <IconListPenOutlineRegular size={14} /> {title}
        {expanded ? <IconChevronUpOutlineRegular size={12} /> : <IconChevronDownOutlineRegular size={12} />}
      </Button>
      <Button size="sm" variant="primary" disabled={picking || sending || editingActive}
        onClick={submitBatch}>
        {t(sending ? 'change.sending' : batch.submitted ? 'change.retry' : 'change.submit')}
      </Button>
    </div>
    {batch.submitted && !sending && <div className={css.changeNotice} role="alert">{t('change.send-failed')}</div>}
    <ol id={itemsId} className={css.changeItems} hidden={!expanded}>
      {expanded && batch.items.map((item, index) => <li key={item.id}>
        {editing === item.id && editable
          ? <ChangeRequestForm title={t('change.edit')} selection={item.element.text || item.element.title || item.element.url}
            placeholder={t('change.describe')} initialInstruction={item.instruction} add={t('change.save')} cancel={t('change.cancel')}
            unavailable={t('change.add-failed')} onCancel={cancelEdit} onAdd={saveEdit} />
          : <>
            <p>{item.instruction}</p>
            <small>{item.element.text || item.element.title || item.element.url}</small>
            {editable && <div className={css.changeItemActions}>
              <Button size="sm" aria-label={t('change.edit-item', { item: String(index + 1) })}
                data-change-id={item.id} onClick={editItem}>{t('change.edit')}</Button>
              <Button size="sm" aria-label={t('change.remove-item', { item: String(index + 1) })}
                data-change-id={item.id} onClick={removeItem}>{t('change.remove')}</Button>
            </div>}
          </>}
      </li>)}
    </ol>
  </section>
}
