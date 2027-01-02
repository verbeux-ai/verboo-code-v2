/** Fields of a sign-in or a key. What is typed here goes only to the user's server. */
import { useId, useState, type ReactNode } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { VaultItem } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { ProductProps } from './contracts.ts'
import type { Key } from './locales.ts'
import type { VaultDraft, VaultProject } from './vault.ts'
import product from './Product.module.css'
import css from './Vault.module.css'

type Translate = ProductProps['t']
/** A part of the form. */
export type VaultField = 'title' | 'sites' | 'username' | 'password' | 'code' | 'header' | 'readable' | 'project'

interface Props {
  readonly t: Translate
  readonly draft: VaultDraft
  readonly change: (next: Partial<VaultDraft>) => void
  /** What the server already has of the item. */
  readonly stored?: Pick<VaultItem, 'hasPassword' | 'hasCode'> | undefined
  readonly projects?: readonly VaultProject[]
  readonly fields: readonly VaultField[]
  /** Fields that few people need, closed at first. */
  readonly more?: readonly VaultField[]
  /** Field that receives the keyboard. */
  readonly first?: VaultField
}

function Labeled({ label, hint, children }: {
  label: string
  hint?: string | undefined
  children: (id: string, hint: string | undefined) => ReactNode
}) {
  const id = useId()
  return <div className={css.field}>
    <label htmlFor={id}>{label}</label>
    {children(id, hint === undefined ? undefined : `${id}-hint`)}
    {hint !== undefined && <small id={`${id}-hint`}>{hint}</small>}
  </div>
}

function Secret({ id, value, placeholder, described, first = false, t, onChange, onRemove }: {
  id: string
  value: string
  placeholder?: string | undefined
  described?: string | undefined
  first?: boolean
  t: Translate
  onChange: (value: string) => void
  onRemove?: (() => void) | undefined
}) {
  const [shown, setShown] = useState(false)
  return <span className={css.secret}>
    <input id={id} type={shown ? 'text' : 'password'} value={value} placeholder={placeholder} aria-describedby={described}
      autoComplete="off" autoCapitalize="none" spellCheck={false} data-modal-autofocus={first || undefined} onChange={(event) => { onChange(event.target.value) }} />
    {value !== '' && <button type="button" className={product.textButton} onClick={() => { setShown(!shown) }}>{t(shown ? 'vaultHide' : 'vaultShow')}</button>}
    {onRemove !== undefined && <button type="button" className={product.textButton} onClick={onRemove}>{t('vaultCodeRemove')}</button>}
  </span>
}

/**
 * Show the fields of one item.
 * @param props - what the user wrote so far, and which fields to show.
 * @returns the fields, without a form around them.
 */
export function VaultFields({ t, draft, change, stored, projects = [], fields, more = [], first }: Props) {
  const key = draft.kind === 'key'
  const text = (field: 'title' | 'sites' | 'username' | 'header', label: Key, hint?: Key, placeholder?: string) =>
    <Labeled key={field} label={t(label)} hint={hint && t(hint)}>{(id, described) =>
      <input id={id} value={draft[field]} placeholder={placeholder} aria-describedby={described} autoComplete="off" autoCapitalize="none" spellCheck={false}
        data-modal-autofocus={first === field || undefined} onChange={(event) => { change({ [field]: event.target.value }) }} />}
    </Labeled>
  const show = (field: VaultField): ReactNode => {
    switch (field) {
      case 'title': return text('title', 'vaultName', key ? undefined : 'vaultNameHint')
      case 'sites': return text('sites', key ? 'vaultService' : 'vaultSite', key ? 'vaultServiceHint' : 'vaultSiteHint', key ? 'api.example.com' : 'example.com')
      case 'username': return text('username', 'vaultUsername')
      case 'header': return text('header', 'vaultHeader', 'vaultHeaderHint', 'X-API-Key')
      case 'password': return <Labeled key={field} label={t(key ? 'vaultKeyValue' : 'vaultPassword')}>{id =>
        <Secret id={id} value={draft.password} placeholder={stored?.hasPassword === true ? t('vaultStored') : undefined} first={first === field} t={t}
          onChange={(password) => { change({ password }) }} />}
      </Labeled>
      case 'code': {
        // Undefined keeps what the server has, so an emptied field goes back to it.
        const kept = stored?.hasCode === true ? undefined : ''
        return <Labeled key={field} label={t('vaultCode')} hint={t('vaultCodeHint')}>{(id, described) =>
          <Secret id={id} value={draft.code ?? ''} placeholder={draft.code === undefined ? t('vaultStored') : undefined} described={described} t={t}
            onChange={(code) => { change({ code: code === '' ? kept : code }) }}
            onRemove={draft.code === undefined ? () => { change({ code: '' }) } : undefined} />}
        </Labeled>
      }
      case 'readable': return <label key={field} className={product.settingsSwitch}>
        <span>{t('vaultReadable')}<small>{t('vaultReadableHint')}</small></span>
        <Switch className={product.settingsSwitchControl} label={t('vaultReadable')} checked={draft.readable} onChange={(readable) => { change({ readable }) }} />
      </label>
      case 'project': {
        const known = projects.some(project => project.directory === draft.project)
        return <Labeled key={field} label={t('vaultProject')}>{id =>
          <select id={id} value={draft.project} onChange={(event) => { change({ project: event.target.value }) }}>
            <option value="">{t('vaultEveryProject')}</option>
            {draft.project !== '' && !known && <option value={draft.project}>{folderName(draft.project)}</option>}
            {projects.map(({ directory, title }) => <option key={directory} value={directory}>{title}</option>)}
          </select>}
        </Labeled>
      }
    }
  }
  return <>
    {fields.map(show)}
    {more.length > 0 && <details className={css.more}>
      <summary>{t('vaultMore')}</summary>
      <div>{more.map(show)}</div>
    </details>}
  </>
}

/** Name a folder of the server that no project of this computer uses. */
export function folderName(directory: string): string {
  return directory.slice(directory.lastIndexOf('/') + 1)
}
