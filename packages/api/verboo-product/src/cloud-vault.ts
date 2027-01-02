/** The vault of a customer server as this computer manages it. Secrets go to the server and never come back. */
import { z } from 'zod'
import { CloudUnreachable, type CloudLink } from './cloud-link.ts'
import type { VaultChange, VaultItem, VaultItemId, VaultResult, VaultUse } from './types.ts'

const use = z.object({ at: z.string(), what: z.enum(['sign-in', 'request', 'file']), where: z.string() })
const item = z.object({
  id: z.string().transform(id => id as VaultItemId), kind: z.enum(['login', 'key']), title: z.string(), username: z.string(),
  sites: z.array(z.string()), header: z.string(), readable: z.boolean(), project: z.string(),
  hasPassword: z.boolean(), hasCode: z.boolean(),
  createdAt: z.string(), updatedAt: z.string(), lastUse: use.nullable(),
})
const items = z.object({ items: z.array(item) })
const uses = z.object({ uses: z.array(use) })
const refusal = z.object({ error: z.string() })
const REASONS: Readonly<Record<string, Extract<VaultResult<never>, { ok: false }>['code']>> = {
  item_not_found: 'item-not-found', code_invalid: 'code-invalid', item_invalid: 'item-invalid', vault_full: 'vault-full',
}

type Server = Pick<CloudLink, 'vault'>

async function ask<Value>(
  server: Server, method: 'DELETE' | 'GET' | 'PATCH' | 'POST', path: string, body: object | undefined, read: z.ZodType<Value> | undefined, signal: AbortSignal,
): Promise<VaultResult<Value>> {
  try {
    const answer = await server.vault(method, path, body === undefined ? undefined : JSON.stringify(body), signal)
    if (answer.status === 204 && read === undefined) return { ok: true, data: undefined as Value }
    // A server from before this feature does not know the path, and answers without a reason.
    const why = answer.status === 200 ? undefined : refusal.safeParse(answer.text === '' ? undefined : tryParse(answer.text)).data?.error
    if (answer.status === 404 && why === undefined) return { ok: false, code: 'unavailable' }
    if (answer.status !== 200 || read === undefined) return { ok: false, code: REASONS[why ?? ''] ?? 'not-saved' }
    return { ok: true, data: read.parse(JSON.parse(answer.text)) }
  } catch (error) {
    return { ok: false, code: error instanceof CloudUnreachable ? error.state === 'unavailable' ? 'unavailable' : 'server-unreachable' : 'not-saved' }
  }
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    // A proxy on the way may answer with a page.
    return undefined
  }
}

/**
 * Read every item, without secrets.
 * @param server - way to the server.
 * @param signal - caller cancellation.
 * @returns the items by name.
 */
export async function listVault(server: Server, signal: AbortSignal): Promise<VaultResult<VaultItem[]>> {
  const answer = await ask(server, 'GET', '', undefined, items, signal)
  return answer.ok ? { ok: true, data: answer.data.items.sort((a, b) => a.title.localeCompare(b.title)) } : answer
}

/**
 * Store new items, all of them or none.
 * @param server - way to the server.
 * @param changes - items with their secrets.
 * @param room - conversation that waits for the first item, or undefined.
 * @param signal - caller cancellation.
 * @returns the stored items, without secrets.
 */
export async function addToVault(
  server: Server, changes: readonly VaultChange[], room: string | undefined, signal: AbortSignal,
): Promise<VaultResult<VaultItem[]>> {
  const answer = await ask(server, 'POST', '', { items: changes, ...room === undefined ? {} : { room } }, items, signal)
  return answer.ok ? { ok: true, data: answer.data.items } : answer
}

/**
 * Change one item.
 * @param server - way to the server.
 * @param id - item.
 * @param change - fields that change.
 * @param signal - caller cancellation.
 * @returns the item, without secrets.
 */
export function editVault(server: Server, id: VaultItemId, change: VaultChange, signal: AbortSignal): Promise<VaultResult<VaultItem>> {
  return ask(server, 'PATCH', `/${encodeURIComponent(id)}`, change, item, signal)
}

/**
 * Erase one item for good.
 * @param server - way to the server.
 * @param id - item.
 * @param signal - caller cancellation.
 * @returns whether the server erased it.
 */
export async function removeFromVault(server: Server, id: VaultItemId, signal: AbortSignal): Promise<VaultResult<null>> {
  const answer = await ask(server, 'DELETE', `/${encodeURIComponent(id)}`, undefined, undefined, signal)
  return answer.ok ? { ok: true, data: null } : answer
}

/**
 * Read when one item was used.
 * @param server - way to the server.
 * @param id - item.
 * @param signal - caller cancellation.
 * @returns the latest uses first.
 */
export async function vaultUses(server: Server, id: VaultItemId, signal: AbortSignal): Promise<VaultResult<VaultUse[]>> {
  const answer = await ask(server, 'GET', `/${encodeURIComponent(id)}/uses`, undefined, uses, signal)
  return answer.ok ? { ok: true, data: answer.data.uses } : answer
}

/** Columns of Chrome, Edge, Firefox, Safari, 1Password and Bitwarden exports, by the field that they fill. */
const COLUMNS = {
  kind: ['type'],
  title: ['name', 'title'],
  sites: ['url', 'login_uri', 'website', 'urls'],
  username: ['username', 'login_username'],
  password: ['password', 'login_password'],
  code: ['otpauth', 'login_totp', 'totp', 'one-time password'],
} as const

/**
 * Read the sign-ins of an export of a browser or of a password manager.
 * @param text - CSV file.
 * @returns the sign-ins, and how many rows hold none, or undefined when the file is not such an export.
 */
export function readPasswordExport(text: string): { readonly items: VaultChange[]; readonly skipped: number } | undefined {
  const [head, ...rows] = readCsv(text.replace(/^\uFEFF/u, ''))
  if (head === undefined) return undefined
  const names = head.map(name => name.trim().toLowerCase())
  const at = Object.fromEntries(Object.entries(COLUMNS).map(([field, known]) =>
    [field, names.findIndex(name => (known as readonly string[]).includes(name))])) as Record<keyof typeof COLUMNS, number>
  if (at.password < 0 || at.username < 0) return undefined
  const found: VaultChange[] = []
  for (const row of rows) {
    const read = (field: keyof typeof COLUMNS): string => row[at[field]] ?? ''
    const password = read('password')
    const sites = read('sites').split(/[\s,]+/u).flatMap(site => siteOf(site) ?? []).slice(0, 20)
    const title = read('title').trim().slice(0, 200)
    const code = read('code').trim()
    const works = /^otpauth:\/\/totp\//iu.test(code) || /^[a-z2-7 =-]{8,}$/iu.test(code)
    if (!['', 'login'].includes(read('kind').trim().toLowerCase()) || password === '' && !works || title === '' && sites.length === 0) continue
    found.push({
      kind: 'login', ...title === '' ? {} : { title }, username: read('username').trim().slice(0, 200), password, sites, ...works ? { code } : {},
    })
  }
  return { items: found, skipped: rows.length - found.length }
}

/** Applications of a telephone and other addresses that no browser opens are left out. */
function siteOf(raw: string): string | undefined {
  const site = raw === '' || raw.includes('://') ? raw : `https://${raw}`
  if (!URL.canParse(site)) return undefined
  const { protocol, host, hostname } = new URL(site)
  return (protocol === 'https:' || protocol === 'http:') && hostname !== '' ? `${protocol}//${host}` : undefined
}

/** Rows of RFC 4180. A password may hold commas, quotes and line breaks. */
function readCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const endRow = () => {
    row.push(field)
    if (row.length > 1 || field !== '') rows.push(row)
    row = []
    field = ''
  }
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i)
    if (quoted) {
      if (char !== '"') field += char
      else if (text[i + 1] === '"') {
        field += '"'
        i++
      } else quoted = false
    } else if (char === '"' && field === '') quoted = true
    else if (char === ',') {
      row.push(field)
      field = ''
    } else if (char === '\n') endRow()
    else if (char !== '\r' || text[i + 1] !== '\n') field += char
  }
  endRow()
  return rows
}
