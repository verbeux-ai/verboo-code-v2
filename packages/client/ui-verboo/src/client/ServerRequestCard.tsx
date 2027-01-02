/** Lets the user do what only they can for a conversation on a server, without writing a secret in it. */
import { useState, type ComponentProps, type ReactNode } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { VaultChange, VaultResult } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { ServerRequest } from '@deepseek-ai/dsh-browser-use-verboo-server/types'
import type { Key } from './locales.ts'
import type { PendingServerRequest } from './server-request.ts'
import { Glyph } from './Glyph.tsx'
import { VaultFields } from './VaultFields.tsx'
import { changeOf, complete, draftOf, refusals, type VaultDraft } from './vault.ts'
import base from './Product.module.css'
import css from './Vault.module.css'

/** What the card does outside the conversation. */
export interface ServerRequestInjected {
  /** Store the item on the server of the conversation, which then goes on. Never rejects. */
  saveSecret(this: void, item: VaultChange): Promise<VaultResult<unknown>>
  /** Open the page that waits, beside the conversation. */
  showPage(this: void): void
}
type Props = PropsRuntime<'conversation.composer'> & { readonly matched: PendingServerRequest } & PropsLocale<'verboo'> & ServerRequestInjected

function Heading({ icon, title, text }: { icon: ComponentProps<typeof Glyph>['name']; title: string; text: string }) {
  return <header>
    <Glyph name={icon} size={16} />
    <div><strong>{title}</strong>{text !== '' && <p>{text}</p>}</div>
  </header>
}

function SecretForm({ request, pending, t, saveSecret }: Pick<Props, 't' | 'saveSecret'> & {
  request: Exclude<ServerRequest, { kind: 'page' }>
  pending: PendingServerRequest
}): ReactNode {
  const { kind, name, site, reason, variable } = request
  const key = kind === 'key'
  const [draft, setDraft] = useState<VaultDraft>(() => draftOf({
    kind, title: name, sites: site === '' ? [] : [site], readable: key && variable !== '',
  }))
  const [sending, setSending] = useState(false)
  const [refused, setRefused] = useState<Key | null>(null)
  const ready = complete(draft, false) && !sending
  const title = t(key ? 'vaultAskKey' : 'vaultAskLogin', { name })
  return <form className={css.request} aria-label={title} onSubmit={(event) => {
    event.preventDefault()
    if (!ready) return
    setSending(true)
    setRefused(null)
    void saveSecret(changeOf(draft)).then((result) => {
      setSending(false)
      if (result.ok) pending.answer('done')
      else setRefused(refusals[result.code])
    })
  }}>
    <Heading icon={key ? 'code-2' : 'circle-user-round'} title={title} text={reason} />
    <div className={css.asked} data-kind={kind}>
      <VaultFields t={t} draft={draft} change={(next) => { setDraft(now => ({ ...now, ...next })) }}
        fields={key ? variable === '' ? ['password', 'sites'] : ['password', 'readable'] : ['sites', 'username', 'password']}
        more={key ? ['title', 'header'] : ['code', 'title']} />
    </div>
    {refused !== null && <p className={base.error} role="alert">{t(refused)}</p>}
    <footer>
      <small><Glyph name="shield-check" size={14} />{t(draft.readable ? 'vaultAskReadable' : 'vaultAskPrivate')}</small>
      <div>
        <button type="button" className={base.secondary} disabled={sending} onClick={() => { pending.answer('declined') }}>{t('vaultAskLater')}</button>
        <button type="submit" className={base.primary} disabled={!ready}>{t('save')}</button>
      </div>
    </footer>
  </form>
}

/**
 * Show one request in place of the message field.
 * @param props - request that waits, and the ways to fulfil it.
 * @returns a form for a secret, or what to do in the page.
 */
export function ServerRequestCard({ matched, t, saveSecret, showPage }: Props) {
  const { request } = matched
  return <div className={css.seat} data-server-request={request.kind}>
    {request.kind !== 'page' ? <SecretForm key={matched.key} request={request} pending={matched} t={t} saveSecret={saveSecret} />
      : <section className={css.request} aria-label={t('serverAskPage')}>
        <Heading icon="globe" title={t('serverAskPage')} text={request.message} />
        <footer>
          <button type="button" className={base.textButton} onClick={showPage}>{t('serverAskShow')}</button>
          <div>
            <button type="button" className={base.secondary} onClick={() => { matched.answer('declined') }}>{t('vaultAskLater')}</button>
            <button type="button" className={base.primary} onClick={() => { matched.answer('done') }}>{t('serverAskDone')}</button>
          </div>
        </footer>
      </section>}
  </div>
}
