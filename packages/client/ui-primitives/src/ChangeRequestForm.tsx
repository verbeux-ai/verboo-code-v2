/** Compact editor for a comment on a selected part of a preview. */
import { useId, useState, type ReactNode } from 'react'
import { Button } from './Button.tsx'
import css from './ChangeRequestForm.module.css'

interface ChangeRequestProps {
  readonly title: string
  readonly selection: string
  readonly placeholder: string
  readonly add: string
  readonly cancel: string
  readonly unavailable: string
  readonly initialInstruction?: string
  readonly onCancel: () => void
  readonly onAdd: (instruction: string) => boolean
}

/** @param props - localized copy and draft callbacks. @returns a focused, keyboard-operable request form. */
export function ChangeRequestForm(props: ChangeRequestProps): ReactNode {
  const heading = useId()
  const [draft, setDraft] = useState(props.initialInstruction ?? '')
  const [failed, setFailed] = useState(false)
  const canSubmit = draft.trim().length > 0
  return <form className={css.form} aria-labelledby={heading}
    onKeyDown={(event) => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
        event.preventDefault()
        event.stopPropagation()
        props.onCancel()
      }
    }}
    onSubmit={(event) => {
      event.preventDefault()
      const instruction = draft.trim()
      if (canSubmit && !props.onAdd(instruction)) setFailed(true)
    }}>
    <strong className={css.title} id={heading}>{props.title}</strong>
    <div className={css.selection}>{props.selection}</div>
    <textarea rows={2} maxLength={4000} value={draft} autoFocus
      aria-label={props.placeholder} placeholder={props.placeholder} onChange={(event) => {
        setDraft(event.currentTarget.value)
        if (failed) setFailed(false)
      }} />
    {failed && <div className={css.error} role="alert">{props.unavailable}</div>}
    <div className={css.actions}>
      <Button size="sm" onClick={props.onCancel}>{props.cancel}</Button>
      <Button size="sm" type="submit" variant="primary" disabled={!canSubmit}>{props.add}</Button>
    </div>
  </form>
}
