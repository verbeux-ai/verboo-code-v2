/** What the screens of the vault share: their commands, and how a form becomes a change. */
import type {
  CloudServerId, VaultChange, VaultItem, VaultItemId, VaultResult, VaultUse,
} from '@deepseek-ai/dsh-api-verboo-product/types'
import type { Key } from './locales.ts'

/** A project that works on a server, with its folder there. */
export interface VaultProject {
  readonly directory: string
  readonly title: string
}

/** Commands over the vault of one server. None of them rejects. */
export interface VaultActions {
  listVault(this: void, server: CloudServerId, signal: AbortSignal): Promise<VaultResult<readonly VaultItem[]>>
  addVaultItem(this: void, server: CloudServerId, item: VaultChange): Promise<VaultResult<unknown>>
  editVaultItem(this: void, server: CloudServerId, id: VaultItemId, change: VaultChange): Promise<VaultResult<unknown>>
  removeVaultItem(this: void, server: CloudServerId, id: VaultItemId): Promise<VaultResult<unknown>>
  listVaultUses(this: void, server: CloudServerId, id: VaultItemId, signal: AbortSignal): Promise<VaultResult<readonly VaultUse[]>>
  importVault(this: void, server: CloudServerId, text: string): Promise<VaultResult<{ readonly stored: number; readonly skipped: number }>>
  /** Projects that work, or worked, on the server. */
  vaultProjects(this: void, server: CloudServerId): readonly VaultProject[]
}

/** What the user wrote so far. */
export interface VaultDraft {
  readonly kind: VaultItem['kind']
  readonly title: string
  readonly sites: string
  readonly username: string
  readonly password: string
  /** Undefined keeps the code that the item has. */
  readonly code: string | undefined
  readonly header: string
  readonly readable: boolean
  readonly project: string
}

/**
 * Say an address as people do.
 * @param site - stored address of a site or a service.
 * @returns the address without its protocol and final slash.
 */
export function shownSite(site: string): string {
  return site.replace(/^https:\/\//u, '').replace(/\/$/u, '')
}

/**
 * Start a form.
 * @param item - item to change, or what is already known of a new one.
 * @returns the form without secrets, which never come back from the server.
 */
export function draftOf(item: Pick<VaultItem, 'kind'> & Partial<VaultItem>): VaultDraft {
  return {
    kind: item.kind, title: item.title ?? '', sites: (item.sites ?? []).map(shownSite).join(', '), username: item.username ?? '', password: '',
    code: item.hasCode === true ? undefined : '', header: item.header ?? '', readable: item.readable ?? false, project: item.project ?? '',
  }
}

/**
 * Read a form.
 * @param draft - what the user wrote.
 * @returns the change for the server. A secret that was left empty stays as it is.
 */
export function changeOf(draft: VaultDraft): VaultChange {
  const { kind, password, code } = draft
  return {
    kind, title: draft.title.trim(), sites: draft.sites.split(/[\s,]+/u).filter(site => site !== ''), project: draft.project,
    ...password === '' ? {} : { password },
    ...kind === 'key' ? { header: draft.header.trim(), readable: draft.readable }
      : { username: draft.username.trim(), ...code === undefined ? {} : { code: code.trim() } },
  }
}

/**
 * Tell whether a form can be sent.
 * @param draft - what the user wrote.
 * @param stored - whether the server already has the secret.
 * @returns whether nothing that the server needs is missing.
 */
export function complete(draft: VaultDraft, stored: boolean): boolean {
  return (stored || draft.password !== '') && (draft.kind === 'login' ? draft.sites.trim() !== '' : draft.title.trim() !== '')
}

/** What to tell about each refusal. */
export const refusals = {
  'server-unreachable': 'vaultUnreachable', 'unavailable': 'vaultUnavailable', 'item-not-found': 'vaultGone', 'code-invalid': 'vaultCodeInvalid',
  'item-invalid': 'vaultInvalid', 'vault-full': 'vaultFull', 'not-saved': 'vaultNotSaved', 'file-unreadable': 'vaultFileUnreadable',
} as const satisfies Record<Extract<VaultResult<never>, { ok: false }>['code'], Key>
