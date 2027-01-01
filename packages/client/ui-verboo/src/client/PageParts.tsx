import type { ReactNode } from 'react'
import thinkingBoo from './assets/boo-thinking.svg'
import sadBoo from './assets/boo-sad.svg'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ProductError } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { ProductProps } from './contracts.ts'
import { Glyph } from './Glyph.tsx'
import css from './Product.module.css'
import connectionsCss from './Connections.module.css'

/** Product page heading with optional refresh and close actions. */
export function PageHead({ title, description, t, onRefresh, onClose }: {
  title: string
  description: string
  t: ProductProps['t']
  onRefresh?: () => void
  onClose?: () => void
}) {
  return (
    <header className={css.pageHead}>
      <div><h1>{title}</h1><p>{description}</p></div>
      <div className={css.pageActions}>
        {onRefresh && <Button variant="outline" size="sm" className={connectionsCss.action}
          icon={<Glyph name="rotate-cw" size={14} />} onClick={onRefresh}>{t('refresh')}</Button>}
        {onClose && <button type="button" className={css.iconButton} aria-label={t('close')} onClick={onClose}>
          <Glyph name="x" size={18} />
        </button>}
      </div>
    </header>
  )
}

/** The shared page frame for the accounts, providers and plugins views. */
export function ConnectionsLayout({ title, section, tabs, actions, children }: {
  title: string
  section?: 'providers' | 'plugins'
  tabs?: ReactNode
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <main className={connectionsCss.page} data-verboo-page="connections" data-verboo-connections-section={section}>
      <div className={connectionsCss.content}>
        <header className={connectionsCss.heading}>
          <h1>{title}</h1>
          {actions !== undefined && <div className={connectionsCss.actions}>{actions}</div>}
        </header>
        {tabs}
        {children}
      </div>
    </main>
  )
}

/** Account feedback retains its owning action and retry. */
export function Notice({ text, retry, label, error = false, icon = 'triangle-alert' }: {
  text: string
  icon?: 'triangle-alert' | 'circle-check'
  retry?: () => void
  label?: string
  error?: boolean
}) {
  return (
    <div className={error ? css.noticeError : css.notice} role={error ? 'alert' : 'status'}>
      {error ? <div className={css.noticeMascot} aria-hidden="true"><img src={thinkingBoo} alt="" /></div> : <Glyph name={icon} size={18} />}
      <div className={error ? css.noticeCard : css.noticeBody}>
        <p>{text}</p>
        {retry && <button className={css.textButton} onClick={retry}>{label}</button>}
      </div>
    </div>
  )
}

/** Present safe read failures while leaving previously loaded content visible. */
export function ReadFailure({ kind, reason, hasPrevious, retry, signIn, t }: {
  kind: 'plans' | 'connections'
  reason: ProductError | 'unexpected' | undefined
  hasPrevious: boolean
  retry: () => void
  signIn: () => void
  t: ProductProps['t']
}) {
  const signedOut = reason === 'signed_out'
  const title = signedOut ? t('readAuthTitle') : kind === 'plans' ? t('readPlansTitle') : t('readConnectionsTitle')
  const description = signedOut ? t('readAuthDescription')
    : reason === 'account_changed' ? t('readInterrupted')
      : kind === 'connections' && reason === 'unavailable' ? t('connectionUnavailable') : t('readRetryDescription')
  return <div className={css.readFailure} role="alert">
    <img src={signedOut ? sadBoo : thinkingBoo} alt="" />
    <div>
      <strong>{title}</strong>
      <p>{description}</p>
      {hasPrevious && <p>{t('readStale')}</p>}
      <div className={css.readFailureActions}>
        {signedOut && <button type="button" className={css.primary} onClick={signIn}>{t('readSignIn')}</button>}
        <button type="button" className={signedOut ? css.textButton : css.primary} onClick={retry}>{t('retry')}</button>
      </div>
    </div>
  </div>
}

/** Announces a pending page read without placeholder account data. */
export function Busy({ label }: { label: string }) {
  return <div className={css.pageLoading} role="status" aria-label={label}>
    <Glyph name="loader-circle" size={24} className={css.spin} />
  </div>
}
