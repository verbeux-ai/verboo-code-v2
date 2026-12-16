import { useCallback, useEffect, useId, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import type { BrowserProfileServices } from '../tauri/preview.ts'
import css from './Browser.module.css'

interface Props {
  readonly services: BrowserProfileServices
  readonly workspace: string
  readonly tabId: string
  readonly visible: boolean
  readonly hasPage: boolean
  readonly busy: boolean
  readonly t: TranslateNS<'sidebarBrowser'>
}

/** Device-local choice for browser data belonging to this project. */
export function ProjectProfile({ services, workspace, tabId, visible, hasPage, busy, t }: Props) {
  const [open, setOpen] = useState(false)
  const [enabled, setEnabled] = useState<boolean>()
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<'unavailable' | 'cleared' | 'enabled' | 'disabled'>()
  const id = useId()
  useEffect(() => {
    if (!open || !visible) return
    let observing = true
    void services.get(workspace).then((value) => {
      if (observing) setEnabled(value)
    }).catch(() => {
      if (observing) setNotice('unavailable')
    })
    return () => { observing = false }
  }, [open, visible, services, workspace])

  async function update(next?: boolean): Promise<void> {
    setSaving(true)
    setNotice(undefined)
    try {
      const value = next === undefined
        ? await services.clear(workspace, tabId)
        : await services.remember(workspace, next)
      setEnabled(value)
      setNotice(next === undefined ? 'cleared' : value ? 'enabled' : 'disabled')
    } catch (_error) {
      setNotice('unavailable')
    } finally {
      setSaving(false)
    }
  }

  const clearProfile = useCallback(() => { void update() }, [update])
  return <div className={css.preview}>
    <button type="button" className={`${css.tool} ${css.previewToggle}`} aria-controls={open ? id : undefined} aria-expanded={open}
      onClick={() => { setOpen(value => !value); setNotice(undefined) }}>{t('profile.title')}</button>
    {open && <div id={id} className={css.previewContent}>
      <label className={css.profileChoice}>
        <input type="checkbox" checked={enabled === true} disabled={enabled === undefined || saving || busy}
          onChange={(event) => { void update(event.currentTarget.checked) }} />
        {t('profile.remember')}
      </label>
      {enabled && hasPage && <Button size="sm" variant="outline" disabled={saving || busy}
        onClick={clearProfile}>{t('profile.clear')}</Button>}
      {notice && <span role="status" className={css.previewStatus}>{t(`profile.${notice}`)}</span>}
    </div>}
  </div>
}
