import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import type { BrowserDownload } from '../browser/BrowserFrame.ts'
import css from './Browser.module.css'

interface Props {
  readonly entries: readonly BrowserDownload[]
  readonly reveal: (id: number) => Promise<boolean>
  readonly t: TranslateNS<'sidebarBrowser'>
}

/**
 * List downloads belonging to the current tab.
 * @param props - Native download entries, safe reveal action and labels.
 * @returns A status panel for the sidebar browser.
 */
export function BrowserDownloads({ entries, reveal, t }: Props) {
  const [failed, setFailed] = useState<number>()
  return <section className={css.downloads} aria-label={t('downloads.title')}>
    {entries.length === 0 ? <p>{t('downloads.empty')}</p> : <ul aria-live="polite">
      {entries.slice().reverse().map(entry => <li key={entry.id}>
        <div>
          <span title={entry.name}>{entry.name}</span>
          <small>{t(`downloads.${entry.status}`)}</small>
          {failed === entry.id && <small role="alert">{t('downloads.reveal-failed')}</small>}
        </div>
        {entry.status === 'complete' && <Button size="sm" onClick={() => {
          void reveal(entry.id).catch(() => false).then((ok) => { setFailed(ok ? undefined : entry.id) })
        }}>{t('downloads.reveal')}</Button>}
      </li>)}
    </ul>}
  </section>
}
