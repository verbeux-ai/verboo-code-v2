import { useEffect, useId, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import type { PageDiagnostics, ReadPageDiagnostics } from '../tauri/diagnostics.ts'
import css from './Browser.module.css'

interface Props {
  readonly tabId: string
  readonly visible: boolean
  readonly url: string
  readonly t: TranslateNS<'sidebarBrowser'>
  readonly read: ReadPageDiagnostics
  readonly add: (quote: string) => boolean
}

/** Read diagnostics on demand and attach only the individual record the user chooses. */
export function BrowserDiagnostics({ tabId, visible, url, t, read, add }: Props) {
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<{ readonly key: string; readonly url: string; readonly result?: PageDiagnostics }>()
  const [notice, setNotice] = useState<{ readonly url: string; readonly text: string }>()
  const panel = useId()
  useEffect(() => {
    if (!open || !visible) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    async function refresh(): Promise<void> {
      const result = await read(tabId, url).catch(() => undefined)
      if (!alive) return
      const key = result === undefined ? '' : JSON.stringify(result)
      setState(previous => previous?.key === key && previous.url === url ? previous
        : { key, url, ...(result === undefined ? {} : { result }) })
      timer = setTimeout(() => { void refresh() }, 1400)
    }
    void refresh()
    return () => { alive = false; clearTimeout(timer) }
  }, [open, visible, read, tabId, url])

  const result = state?.url === url ? state.result : undefined
  const safeUrl = new URL(url)
  const route = safeUrl.origin + safeUrl.pathname
  const entries = [
    ...(result?.errors ?? []).map(error => ({
      name: t('diagnostics.script'), summary: error.message,
      source: error.line > 0 ? `${error.source}:${error.line}` : error.source,
    })),
    ...(result?.resources ?? []).map(resource => ({
      name: resource.status === null ? t('diagnostics.request') : `HTTP ${resource.status}`,
      summary: resource.url, source: '',
    })),
  ]
  const share = (entry: typeof entries[number]): void => {
    const accepted = add([t('diagnostics.context', { route }), entry.name, entry.summary, entry.source].filter(Boolean).join('\n'))
    setNotice({ url, text: t(accepted ? 'diagnostics.added' : 'selection.draft-unavailable') })
  }
  return <div className={css.preview}>
    <button type="button" className={`${css.tool} ${css.previewToggle}`} aria-controls={open ? panel : undefined} aria-expanded={open}
      onClick={() => { setOpen(value => !value); setNotice(undefined) }}>{t('diagnostics.title')}</button>
    {open && <div id={panel} className={css.diagnostics}>
      {entries.length === 0 && <p role="status">{t(result === undefined
        ? state?.url === url ? 'diagnostics.unavailable' : 'diagnostics.loading'
        : 'diagnostics.empty')}</p>}
      {entries.length !== 0 && <ul className={css.diagnosticList}>
        {entries.map(entry => <li key={JSON.stringify(entry)}>
          <div className={css.diagnosticEntry}>
            <strong>{entry.name}</strong>
            <span>{entry.summary}</span>
            {entry.source && <small>{entry.source}</small>}
          </div>
          <button type="button" className={`${css.tool} ${css.previewToggle}`} title={t('diagnostics.add')}
            onClick={() => { share(entry) }}>{t('diagnostics.add')}</button>
        </li>)}
      </ul>}
      {notice?.url === url && <p className={css.previewStatus} role="status">{notice.text}</p>}
    </div>}
  </div>
}
