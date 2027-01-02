/** The vault stays on the server: this computer sends secrets and reads only what an item is. */
import { expect, it, vi } from 'vitest'
import { CloudUnreachable } from '../src/cloud-link.ts'
import {
  addToVault, editVault, listVault, readPasswordExport, removeFromVault, vaultUses,
} from '../src/cloud-vault.ts'
import type { VaultItemId } from '../src/types.ts'

const signal = new AbortController().signal
const stored = (title: string) => ({
  id: title, kind: 'login', title, username: 'ana', sites: [], header: '', readable: false, project: '', hasPassword: true, hasCode: false,
  createdAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-01T00:00:00Z', lastUse: null,
})
const server = (status: number, body: unknown) => {
  const vault = vi.fn(async () => ({ status, text: typeof body === 'string' ? body : JSON.stringify(body) }))
  return { vault }
}
const id = 'a/b' as VaultItemId

it('lists, stores, changes and erases items', async () => {
  const list = server(200, { items: [stored('Zeta'), stored('alfa')] })
  expect(await listVault(list, signal)).toMatchObject({ ok: true, data: [{ title: 'alfa' }, { title: 'Zeta' }] })
  expect(await addToVault(list, [{ title: 'Zeta', password: 'x' }], 'talk', signal)).toMatchObject({ ok: true })
  expect(await addToVault(list, [{ title: 'Zeta' }], undefined, signal)).toMatchObject({ ok: true })
  expect(list.vault.mock.calls.slice(1)).toEqual([
    ['POST', '', '{"items":[{"title":"Zeta","password":"x"}],"room":"talk"}', signal], ['POST', '', '{"items":[{"title":"Zeta"}]}', signal],
  ])
  const one = server(200, stored('Zeta'))
  expect(await editVault(one, id, { title: 'Zeta' }, signal)).toMatchObject({ ok: true, data: { title: 'Zeta' } })
  expect(one.vault).toHaveBeenCalledWith('PATCH', '/a%2Fb', '{"title":"Zeta"}', signal)
  const gone = server(204, '')
  expect(await removeFromVault(gone, id, signal)).toEqual({ ok: true, data: null })
  expect(gone.vault.mock.calls).toEqual([['DELETE', '/a%2Fb', undefined, signal]])
  const used = { at: '2027-01-01T00:00:00Z', what: 'sign-in', where: 'shop.example' }
  expect(await vaultUses(server(200, { uses: [used] }), id, signal)).toEqual({ ok: true, data: [used] })
})

it.each([
  [404, { error: 'item_not_found' }, 'item-not-found'], [422, { error: 'code_invalid' }, 'code-invalid'], [422, { error: 'item_invalid' }, 'item-invalid'],
  [409, { error: 'vault_full' }, 'vault-full'], [500, { error: 'vault_not_saved' }, 'not-saved'], [502, '<html>', 'not-saved'],
  [404, '', 'unavailable'], [404, '404 page not found', 'unavailable'], [200, { strange: true }, 'not-saved'],
])('explains the answer %i %j', async (status, body, code) => {
  const failed = { ok: false, code }
  for (const call of [
    listVault(server(status, body), signal),
    vaultUses(server(status, body), id, signal), addToVault(server(status, body), [], undefined, signal),
    editVault(server(status, body), id, {}, signal)]) expect(await call).toEqual(failed)
  if (status !== 200) expect(await removeFromVault(server(status, body), id, signal)).toEqual(failed)
})

it('tells a server that is away from one without a vault', async () => {
  const away = (state: 'server_unreachable' | 'unavailable') => ({ vault: () => Promise.reject(new CloudUnreachable(state)) })
  expect(await listVault(away('server_unreachable'), signal)).toEqual({ ok: false, code: 'server-unreachable' })
  expect(await listVault(away('unavailable'), signal)).toEqual({ ok: false, code: 'unavailable' })
  expect(await removeFromVault(server(200, {}), id, signal)).toEqual({ ok: false, code: 'not-saved' })
})

it('reads the exports of Chrome, Bitwarden and 1Password', () => {
  expect(readPasswordExport('\uFEFFname,url,username,password,note\r\nshop.example,https://shop.example/login?a=1,ana,"a,""b""\nc",\r\nempty,https://x.example,ana,,\r\n')).toEqual({
    items: [{ kind: 'login', title: 'shop.example', username: 'ana', password: 'a,"b"\nc', sites: ['https://shop.example'] }], skipped: 1,
  })
  expect(readPasswordExport([
    'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp',
    ',,login,Mail,,,0,"https://mail.example,androidapp://com.mail,mail.example.org",ana,secret,GEZD GNBV GY3T QOJQ',
    ',,note,Recipe,text,,0,,,,', ',,login,Game,,,0,http://[bad,ana,secret,steam://ABC', ',,login,Code only,,,0,,ana,,otpauth://totp/x?secret=GEZDGNBVGY3TQOJQ',
  ].join('\n'))).toEqual({
    items: [
      { kind: 'login', title: 'Mail', username: 'ana', password: 'secret', sites: ['https://mail.example', 'https://mail.example.org'], code: 'GEZD GNBV GY3T QOJQ' },
      { kind: 'login', title: 'Game', username: 'ana', password: 'secret', sites: [] },
      { kind: 'login', title: 'Code only', username: 'ana', password: '', sites: [], code: 'otpauth://totp/x?secret=GEZDGNBVGY3TQOJQ' },
    ], skipped: 1,
  })
  expect(readPasswordExport('Title,Url,Username,Password,OTPAuth\n,https://a.example,ana,pw,\n,,ana,pw,\n')).toEqual({
    items: [{ kind: 'login', username: 'ana', password: 'pw', sites: ['https://a.example'] }], skipped: 1,
  })
  expect(readPasswordExport('a,b\r1,2')).toBeUndefined()
  expect(readPasswordExport('username,note\nana,x')).toBeUndefined()
  expect(readPasswordExport('')).toBeUndefined()
})
