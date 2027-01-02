/** The sign-ins and keys that the assistant may use on one server. Secrets go in and never come back. */
import { useEffect, useId, useRef, useState } from 'react'
import { Modal, SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives'
import type { CloudServer, VaultItem, VaultResult, VaultUse } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { ProductProps } from './contracts.ts'
import type { Key } from './locales.ts'
import { ago } from './ago.ts'
import { Glyph } from './Glyph.tsx'
import { Busy, Notice, PageHead } from './PageParts.tsx'
import { folderName, VaultFields } from './VaultFields.tsx'
import { changeOf, complete, draftOf, refusals, shownSite, type VaultActions, type VaultDraft } from './vault.ts'
import base from './Product.module.css'
import css from './Vault.module.css'

type Translate = ProductProps['t']
type Props = VaultActions & {
  readonly t: Translate
  readonly locale: string
  readonly server: Pick<CloudServer, 'id' | 'name'>
  readonly onBack: () => void
}

/** Shorter lists are read at a glance. */
const SEARCH_FROM = 8
/** Largest file that is read. Exports of thousands of sign-ins are far smaller. */
const MAX_FILE = 4 * 1024 * 1024
const uses = { 'sign-in': 'vaultUsedSignIn', 'request': 'vaultUsedRequest', 'file': 'vaultUsedFile' } as const satisfies Record<VaultUse['what'], Key>

/** What is being changed: an item, or a new one. */
interface Editing {
  readonly item?: VaultItem
  readonly draft: VaultDraft
}

function Uses({ item, server, t, locale, listVaultUses }: Pick<Props, 'server' | 't' | 'locale' | 'listVaultUses'> & { item: VaultItem }) {
  const [list, setList] = useState<readonly VaultUse[]>([])
  const read = useRef(listVaultUses)
  read.current = listVaultUses
  useEffect(() => {
    const control = new AbortController()
    void read.current(server.id, item.id, control.signal).then((answer) => {
      if (answer.ok && !control.signal.aborted) setList(answer.data)
    })
    return () => { control.abort() }
  }, [server.id, item.id])
  if (list.length === 0) return null
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' })
  return <section className={css.uses} aria-label={t('vaultUses')}>
    <h3>{t('vaultUses')}</h3>
    <ul>{list.slice(0, 20).map((use, index) => <li key={`${use.at}-${index}`}>
      <span title={use.where}>{t(uses[use.what], { where: use.what === 'file' ? folderName(use.where) : shownSite(use.where) })}</span>
      <time dateTime={use.at}>{when.format(new Date(use.at))}</time>
    </li>)}</ul>
  </section>
}

/**
 * Show what the vault of one server has, and let the user add, change and erase it.
 * @param props - server and commands over its vault.
 * @returns the content of the page.
 */
export function VaultPage(props: Props) {
  const { t, locale, server } = props
  const [list, setList] = useState<VaultResult<readonly VaultItem[]> | null>(null)
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<Editing | null>(null)
  const [erasing, setErasing] = useState<VaultItem | null>(null)
  const [sending, setSending] = useState(false)
  const [refused, setRefused] = useState<Key | null>(null)
  const [told, setTold] = useState<{ readonly text: string; readonly error: boolean } | null>(null)
  const [round, setRound] = useState(0)
  const file = useRef<HTMLInputElement>(null)
  const form = useId()
  const read = useRef(props.listVault)
  read.current = props.listVault
  useEffect(() => {
    const control = new AbortController()
    void read.current(server.id, control.signal).then((answer) => {
      // What was read before stays on the screen while the server does not answer.
      if (!control.signal.aborted) setList(before => answer.ok || before?.ok !== true ? answer : before)
    })
    return () => { control.abort() }
  }, [server.id, round])
  const refresh = () => { setRound(value => value + 1) }
  const projects = props.vaultProjects(server.id)

  /** Run one command, and either explain why it was refused or read the list again. */
  const run = async (task: () => Promise<VaultResult<unknown>>): Promise<void> => {
    setSending(true)
    setRefused(null)
    const answer = await task()
    setSending(false)
    if (!answer.ok && answer.code !== 'item-not-found') {
      setRefused(refusals[answer.code])
      return
    }
    setEditing(null)
    setErasing(null)
    setTold(answer.ok ? null : { text: t(refusals[answer.code]), error: true })
    refresh()
  }
  const open = (next: Editing) => {
    setRefused(null)
    setEditing(next)
  }
  const take = async (chosen: File): Promise<void> => {
    setSending(true)
    setTold(null)
    const answer: Awaited<ReturnType<typeof props.importVault>> = chosen.size > MAX_FILE ? { ok: false, code: 'file-unreadable' }
      : await props.importVault(server.id, await chosen.text())
    setSending(false)
    setTold(answer.ok ? { text: t('vaultImported', answer.data), error: false } : { text: t(refusals[answer.code]), error: true })
    if (answer.ok) refresh()
  }

  const items = list?.ok === true ? list.data : []
  const wanted = query.trim().toLowerCase()
  const shown = items.filter(item => wanted === '' || [item.title, item.username, ...item.sites].some(text => text.toLowerCase().includes(wanted)))
  const add = (kind: VaultItem['kind']) => { open({ draft: draftOf({ kind }) }) }
  const draft = editing?.draft
  const change = (next: Partial<VaultDraft>) => { setEditing(now => now && { ...now, draft: { ...now.draft, ...next } }) }
  const item = editing?.item
  const login = draft?.kind === 'login'
  const ready = draft !== undefined && complete(draft, item?.hasPassword === true) && !sending
  return <>
    <button type="button" className={`${base.backButton} ${css.back}`} onClick={props.onBack}>
      <Glyph name="chevron-left" size={15} />{t('servers')}
    </button>
    <PageHead title={t('vault')} description={t('vaultSubtitle', { server: server.name })} t={t} onRefresh={refresh} />
    {told !== null && <Notice text={told.text} error={told.error} icon="circle-check" />}
    <input ref={file} type="file" hidden accept=".csv,text/csv" aria-label={t('vaultImport')} onChange={(event) => {
      const chosen = event.target.files?.[0]
      // The same file can be chosen again after it was corrected.
      event.target.value = ''
      if (chosen !== undefined) void take(chosen)
    }} />
    {list === null ? <Busy label={t('loading')} /> : !list.ok ? <Notice error text={t(refusals[list.code])} retry={refresh} label={t('retry')} /> : <>
      <div className={css.tools}>
        {items.length > SEARCH_FROM && <input type="search" value={query} placeholder={t('vaultSearch')} aria-label={t('vaultSearch')}
          onChange={(event) => { setQuery(event.target.value) }} />}
        {items.length > 0 && <>
          <button type="button" className={base.secondary} disabled={sending} onClick={() => { file.current?.click() }}>{t('vaultImport')}</button>
          <button type="button" className={base.primary} onClick={() => { add('login') }}>{t('vaultAdd')}</button>
        </>}
      </div>
      {items.length === 0 ? <div className={css.empty}>
        <Glyph name="shield-check" size={22} />
        <h2>{t('vaultEmpty')}</h2>
        <p>{t('vaultEmptyHint')}</p>
        <div>
          <button type="button" className={base.secondary} disabled={sending} onClick={() => { file.current?.click() }}>{t('vaultImport')}</button>
          <button type="button" className={base.primary} onClick={() => { add('login') }}>{t('vaultAdd')}</button>
        </div>
      </div> : shown.length === 0 ? <p className={css.none} role="status">{t('vaultNoMatch')}</p>
        : <ul className={css.list} aria-label={t('vault')}>{shown.map(one => <li key={one.id}>
          <button type="button" className={css.row} onClick={() => { open({ item: one, draft: draftOf(one) }) }}>
            <Glyph name={one.kind === 'login' ? 'circle-user-round' : 'code-2'} size={16} />
            <strong>{one.title}</strong>
            <span>{[
              one.username, ...one.sites.slice(0, 1).map(shownSite).filter(site => site !== one.title),
              ...one.readable ? [t('vaultReadableShort')] : [],
              ...one.project === '' ? [] : [projects.find(project => project.directory === one.project)?.title ?? folderName(one.project)],
            ].filter(part => part !== '').join(' · ')}</span>
            <time dateTime={one.lastUse?.at}>{one.lastUse === null ? t('vaultNeverUsed') : t('vaultLastUse', { when: ago(one.lastUse.at, locale) })}</time>
          </button>
        </li>)}</ul>}
    </>}
    <Modal open={editing !== null} onClose={() => { setEditing(null) }} title={item?.title ?? t('vaultAddTitle')} closeLabel={t('close')}
      className={base.confirmDialog as string} contentClassName={css.scroll as string}
      footer={<>
        {item !== undefined && <button type="button" className={`${base.textButton} ${css.erase}`} data-tone="danger" disabled={sending}
          onClick={() => { setEditing(null); setRefused(null); setErasing(item) }}>{t('vaultErase')}</button>}
        <button type="button" className={base.secondary} onClick={() => { setEditing(null) }}>{t('cancel')}</button>
        <button type="submit" form={form} className={base.primary} disabled={!ready}>{t('save')}</button>
      </>}>
      {draft !== undefined && <form id={form} className={css.form} onSubmit={(event) => {
        event.preventDefault()
        if (!ready) return
        const change = changeOf(draft)
        void run(() => item === undefined ? props.addVaultItem(server.id, change) : props.editVaultItem(server.id, item.id, change))
      }}>
        {item === undefined && <SegmentedControl id={`${form}-kind`} label={t('vaultKind')} value={draft.kind}
          options={[{ value: 'login', label: t('vaultLogin') }, { value: 'key', label: t('vaultKey') }]} onChange={(kind) => { change({ kind }) }} />}
        <div className={css.form} id={`${form}-kind-${draft.kind}-panel`} role={item === undefined ? 'tabpanel' : undefined}
          aria-labelledby={item === undefined ? `${form}-kind-${draft.kind}` : undefined}>
          <VaultFields key={draft.kind} t={t} draft={draft} change={change} stored={item} projects={projects}
            {...item === undefined ? { first: login ? 'sites' : 'title' } : {}}
            fields={login ? ['sites', 'username', 'password', 'code'] : ['title', 'password', 'sites', 'readable']}
            more={login ? ['title', 'project'] : ['header', 'project']} />
        </div>
        {refused !== null && <p className={base.error} role="alert">{t(refused)}</p>}
        {item?.lastUse && <Uses item={item} server={server} t={t} locale={locale} listVaultUses={props.listVaultUses} />}
      </form>}
    </Modal>
    <Modal open={erasing !== null} onClose={() => { setErasing(null) }} title={t('vaultEraseTitle', { name: erasing?.title ?? '' })}
      description={t('vaultEraseDescription')} closeLabel={t('close')} className={base.confirmDialog as string}
      footer={<>
        <button type="button" className={base.secondary} onClick={() => { setErasing(null) }}>{t('cancel')}</button>
        <button type="button" className={base.primary} disabled={sending}
          onClick={erasing === null ? undefined : () => { void run(() => props.removeVaultItem(server.id, erasing.id)) }}>{t('vaultErase')}</button>
      </>}>
      {refused !== null && <p className={base.error} role="alert">{t(refused)}</p>}
    </Modal>
  </>
}
