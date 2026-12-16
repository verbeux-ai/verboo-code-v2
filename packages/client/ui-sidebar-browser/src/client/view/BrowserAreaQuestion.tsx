import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import css from './Browser.module.css'

interface Props {
  readonly image: string
  readonly t: TranslateNS<'sidebarBrowser'>
  readonly onCancel: () => void
  readonly onSubmit: (question: string) => Promise<'sent' | 'model' | 'failed'>
}

/**
 * Preview the crop and retain the question if the conversation declines it.
 * @param props - Captured image, localized copy, and conversation submission callbacks.
 * @returns The sidebar question form.
 */
export function BrowserAreaQuestion({ image, t, onCancel, onSubmit }: Props) {
  const input = useRef<HTMLTextAreaElement>(null)
  const submitting = useRef(false)
  const [text, setText] = useState('')
  const [status, setStatus] = useState<'draft' | 'sending' | 'failed' | 'model'>('draft')
  useEffect(() => { input.current?.focus() }, [])

  const send = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const question = text.trim()
    if (!question || submitting.current) return
    submitting.current = true
    setStatus('sending')
    const outcome = await onSubmit(question)
    if (outcome === 'sent') return
    submitting.current = false
    setStatus(outcome)
  }

  return (
    <form className={css.areaQuestion} aria-label={t('area.ask')} aria-busy={status === 'sending'}
      onSubmit={(event) => { void send(event) }}>
      <img className={css.areaPreview} src={`data:image/png;base64,${image}`} alt={t('area.preview')} />
      <textarea ref={input} className={css.areaInput} rows={2} maxLength={4000}
        placeholder={t('area.placeholder')} aria-label={t('area.placeholder')} value={text}
        readOnly={status === 'sending'} onChange={(event) => { setText(event.currentTarget.value) }} />
      {(status === 'failed' || status === 'model') && <p className={css.areaError} role="alert">{t(`area.${status}`)}</p>}
      <div className={css.areaActions}>
        <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={status === 'sending'}>{t('change.cancel')}</Button>
        <Button type="submit" variant="primary" size="sm" disabled={status === 'sending' || !text.trim()}>
          {t(status === 'sending' ? 'area.sending' : 'area.send')}
        </Button>
      </div>
    </form>
  )
}
