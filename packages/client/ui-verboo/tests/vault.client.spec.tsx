// @vitest-environment jsdom
/** Secrets go from a form to the server of the user, and the screens only ever show what came back without them. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import type { ServerRequest } from '@deepseek-ai/dsh-browser-use-verboo-server/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import type { ToolResultNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { VaultItem, VaultItemId, VaultResult, VaultUse } from '@deepseek-ai/dsh-api-verboo-product/types'
import { VaultPage } from '../src/client/VaultPage.tsx'
import { ServerRequestCard } from '../src/client/ServerRequestCard.tsx'
import type { PendingServerRequest } from '../src/client/server-request.ts'
import { VaultRequestRow } from '../src/client/VaultRequestRow.tsx'
import { vaultActions, vaultAnswer } from '../src/client/vault-commands.ts'
import { changeOf, draftOf } from '../src/client/vault.ts'
import { shop, t } from './cloud-fixture.client.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers() })

const item = (change: Partial<VaultItem> = {}): VaultItem => ({
  id: 'one' as VaultItemId, kind: 'login', title: 'GitHub', username: 'ana', sites: ['https://github.com'], header: '', readable: false, project: '',
  hasPassword: true, hasCode: false, createdAt: '2027-01-01T10:00:00Z', updatedAt: '2027-01-01T10:00:00Z', lastUse: null, ...change,
})
const key = item({ id: 'two' as VaultItemId, kind: 'key', title: 'Mail', username: '', sites: ['https://api.mail.example'], readable: true, project: '/projects/old' })
const good = <Value,>(data: Value): VaultResult<Value> => ({ ok: true, data })
const bad = (code: Extract<VaultResult<never>, { ok: false }>['code']): VaultResult<never> => ({ ok: false, code })

type Page = ComponentProps<typeof VaultPage>

async function open(list: VaultResult<readonly VaultItem[]> = good([]), change: Partial<Page> = {}) {
  const actions = {
    listVault: vi.fn<Page['listVault']>(async () => list), addVaultItem: vi.fn<Page['addVaultItem']>(async () => good(null)),
    editVaultItem: vi.fn<Page['editVaultItem']>(async () => good(null)), removeVaultItem: vi.fn<Page['removeVaultItem']>(async () => good(null)),
    listVaultUses: vi.fn<Page['listVaultUses']>(async () => good([])), importVault: vi.fn<Page['importVault']>(async () => good({ stored: 2, skipped: 1 })),
    vaultProjects: vi.fn<Page['vaultProjects']>(() => [{ directory: '/projects/shop', title: 'Shop' }]), onBack: vi.fn(),
  }
  const view = render(<VaultPage t={t} locale="en" server={{ id: shop, name: 'Store' }} {...actions} {...change} />)
  await act(async () => {})
  return { ...view, ...actions }
}

const press = async (name: string, within_: HTMLElement = document.body) => {
  await act(async () => { fireEvent.click(within(within_).getByRole('button', { name })) })
}
const write = (label: string, value: string) => { fireEvent.change(screen.getByLabelText(label), { target: { value } }) }
const choose = async (view: { container: HTMLElement }, file: File) => {
  const input = view.container.querySelector<HTMLInputElement>('input[type=file]')
  if (input === null) throw new Error('No file field')
  await act(async () => { fireEvent.change(input, { target: { files: [file] } }) })
}

describe('the commands of the vault', () => {
  it('reach the server, and treat a Host that does not answer as a server that does not', async () => {
    const names = ['listVault', 'addVaultItem', 'editVaultItem', 'removeVaultItem', 'listVaultUses', 'importVault', 'answerVaultRequest'] as const
    const verboo = Object.fromEntries(names.map(name => [name, vi.fn(async () => ({ ok: true, value: good(name) }))]))
    const ctx = { remote: { verboo } } as never
    const commands = vaultActions(ctx, { projectsOn: () => [] })
    const { signal } = new AbortController()
    const one = 'one' as VaultItemId
    const all = () => [
      commands.listVault(shop, signal), commands.addVaultItem(shop, { title: 'A' }), commands.editVaultItem(shop, one, { title: 'A' }),
      commands.removeVaultItem(shop, one), commands.listVaultUses(shop, one, signal), commands.importVault(shop, 'csv'),
      vaultAnswer(ctx, 'talk' as SessionId)({ title: 'A' }),
    ]
    expect(await Promise.all(all())).toEqual(names.map(name => good(name)))
    expect(names.map(name => verboo[name]!.mock.calls[0])).toEqual([
      [shop, signal], [shop, { title: 'A' }], [shop, one, { title: 'A' }], [shop, one], [shop, one, signal], [shop, 'csv'], ['talk', { title: 'A' }],
    ])
    for (const name of names) verboo[name]!.mockResolvedValue({ ok: false } as never)
    expect(await Promise.all(all())).toEqual(names.map(() => bad('server-unreachable')))
  })
})

describe('the vault of a server', () => {
  it('starts empty and stores a sign-in without an empty field becoming a secret', async () => {
    const view = await open()
    expect(screen.getByText('Nothing saved yet')).toBeTruthy()
    await press('Add')
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save' })
    expect(save.disabled).toBe(true)
    fireEvent.submit(save.form as HTMLFormElement)
    expect(view.addVaultItem).not.toHaveBeenCalled()
    write('Site', 'github.com, gist.github.com')
    write('User or email', ' ana ')
    write('Password', 's3cret pass ')
    write('Verification code', 'JBSW Y3DP')
    const password = screen.getByLabelText<HTMLInputElement>('Password')
    expect(password.type).toBe('password')
    fireEvent.click(screen.getAllByRole('button', { name: 'Show' })[0] as HTMLElement)
    expect(password.type).toBe('text')
    fireEvent.change(screen.getByLabelText('Where it can be used'), { target: { value: '/projects/shop' } })
    await press('Save')
    expect(view.addVaultItem).toHaveBeenCalledWith(shop, {
      kind: 'login', title: '', sites: ['github.com', 'gist.github.com'], project: '/projects/shop', username: 'ana', password: 's3cret pass ', code: 'JBSW Y3DP',
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(view.listVault).toHaveBeenCalledTimes(2)
  })

  it('stores a key for its service', async () => {
    const view = await open()
    await press('Add')
    fireEvent.click(screen.getByRole('tab', { name: 'API key' }))
    write('Name', 'Mail')
    write('Key', 'sk-123')
    write('API address', 'api.mail.example')
    write('Header', 'X-API-Key')
    fireEvent.click(screen.getByRole('switch'))
    await press('Save')
    expect(view.addVaultItem).toHaveBeenCalledWith(shop, {
      kind: 'key', title: 'Mail', sites: ['api.mail.example'], project: '', password: 'sk-123', header: 'X-API-Key', readable: true,
    })
  })

  it('says why the server refused, and keeps what was written', async () => {
    const view = await open(good([]), { addVaultItem: vi.fn<Page['addVaultItem']>(async () => bad('code-invalid')) })
    await press('Add')
    write('Site', 'github.com')
    write('Password', 'x')
    await press('Save')
    expect(screen.getByRole('alert').textContent).toBe('This verification code is not a valid setup key.')
    expect(screen.getByLabelText<HTMLInputElement>('Password').value).toBe('x')
    await press('Cancel')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(view.listVault).toHaveBeenCalledTimes(1)
    await press('Add')
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  })

  it('lists what each item is for and when it was used', async () => {
    vi.useFakeTimers({ now: new Date('2027-01-03T12:00:00Z'), toFake: ['Date'] })
    const at = (time: string) => ({ at: time, what: 'sign-in', where: 'https://github.com' }) as const
    await open(good([
      item(), key, item({ id: 'a' as VaultItemId, title: 'github.com', lastUse: at('2027-01-03T11:59:40Z') }),
      item({ id: 'b' as VaultItemId, title: 'Hour', project: '/projects/shop', lastUse: at('2027-01-03T10:30:00Z') }), item({ id: 'c' as VaultItemId, title: 'Day', lastUse: at('2027-01-01T11:00:00Z') }),
    ]))
    expect(screen.getAllByRole('listitem').map(row => row.textContent)).toEqual([
      'GitHubana · github.comNever used', 'Mailapi.mail.example · Readable by programs · oldNever used', 'github.comanaUsed this minute',
      'Hourana · github.com · ShopUsed 1 hour ago', 'Dayana · github.comUsed 2 days ago',
    ])
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('searches a long list', async () => {
    await open(good(Array.from({ length: 9 }, (_, index) => item({ id: `n${index}` as VaultItemId, title: `Site ${index}` }))))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'site 7' } })
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nothing' } })
    expect(screen.getByRole('status').textContent).toBe('Nothing found.')
  })

  it('changes an item without asking for its secrets again', async () => {
    const uses: VaultUse[] = [
      { at: '2027-01-02T10:00:00Z', what: 'sign-in', where: 'https://github.com' }, { at: '2027-01-01T10:00:00Z', what: 'file', where: '/projects/shop/.env' },
      { at: '2027-01-01T09:00:00Z', what: 'request', where: 'https://api.github.com' },
    ]
    const one = item({ hasCode: true, project: '/projects/old', lastUse: uses[0] as VaultUse })
    const view = await open(good([one]), { listVaultUses: vi.fn<Page['listVaultUses']>(async () => good(uses)) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /GitHub/u })) })
    expect(within(screen.getByRole('region', { name: 'Recent use' })).getAllByRole('listitem').map(row => row.querySelector('span')?.textContent))
      .toEqual(['Signed in to github.com', 'Written to .env', 'Sent to api.github.com'])
    expect(screen.getByLabelText<HTMLInputElement>('Password').placeholder).toBe('Saved. Type to replace it.')
    write('Name', 'Work')
    await press('Save')
    expect(view.editVaultItem).toHaveBeenLastCalledWith(shop, 'one', { kind: 'login', title: 'Work', sites: ['github.com'], project: '/projects/old', username: 'ana' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /GitHub/u })) })
    const code = screen.getByLabelText<HTMLInputElement>('Verification code')
    write('Verification code', 'ABC')
    write('Verification code', '')
    expect(code.placeholder).toBe('Saved. Type to replace it.')
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(code.placeholder).toBe('')
    await press('Save')
    expect(view.editVaultItem.mock.lastCall?.[2]).toMatchObject({ code: '' })
  })

  it('erases an item only after a second answer', async () => {
    const removeVaultItem = vi.fn<Page['removeVaultItem']>(async () => bad('not-saved'))
    const view = await open(good([item()]), { removeVaultItem })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /GitHub/u })) })
    await press('Delete')
    expect(screen.getByRole('dialog', { name: 'Delete GitHub?' })).toBeTruthy()
    expect(removeVaultItem).not.toHaveBeenCalled()
    await press('Delete')
    expect(screen.getByRole('alert').textContent).toBe('It was not saved. Try again.')
    // Another computer erased it in the meantime.
    removeVaultItem.mockResolvedValue(bad('item-not-found'))
    await press('Delete')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('alert').textContent).toBe('This item was already deleted.')
    expect(view.listVault).toHaveBeenCalledTimes(2)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /GitHub/u })) })
    await press('Delete')
    await press('Cancel')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /GitHub/u })) })
    await press('Delete')
    await press('Close')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('also adds and imports to a vault that has items', async () => {
    await open(good([item()]))
    const clicked = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    await press('Import CSV')
    expect(clicked).toHaveBeenCalledOnce()
    await press('Add')
    expect(screen.getByLabelText('Site')).toBeTruthy()
  })

  it('imports a file and says what it holds', async () => {
    const view = await open()
    const clicked = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    await press('Import CSV')
    await choose(view, new File(['name,url,username,password'], 'export.csv'))
    expect(view.importVault).toHaveBeenCalledWith(shop, 'name,url,username,password')
    expect(screen.getByText(/^Sign-ins saved: 2\. Rows without a password: 1\./u)).toBeTruthy()
    expect(view.listVault).toHaveBeenCalledTimes(2)
    const large = new File(['x'], 'large.csv')
    Object.defineProperty(large, 'size', { value: 5 * 1024 * 1024 })
    await choose(view, large)
    expect(view.importVault).toHaveBeenCalledOnce()
    expect(screen.getByRole('alert').textContent).toContain('not a CSV export')
    await act(async () => { fireEvent.change(view.container.querySelector('input[type=file]') as HTMLInputElement, { target: { files: [] } }) })
    cleanup()
    await open(good([item()]))
    await press('Import CSV')
    expect(clicked).toHaveBeenCalledTimes(2)
  })

  it('explains a server that does not answer, and keeps the last list on a later failure', async () => {
    const view = await open(bad('unavailable'))
    expect(screen.getByRole('alert').textContent).toContain('does not have the vault yet')
    view.listVault.mockResolvedValue(good([item()]))
    await press('Try again')
    expect(screen.getByRole('button', { name: /GitHub/u })).toBeTruthy()
    view.listVault.mockResolvedValue(bad('server-unreachable'))
    await press('Refresh')
    expect(screen.getByRole('button', { name: /GitHub/u })).toBeTruthy()
    await press('Servers')
    expect(view.onBack).toHaveBeenCalledOnce()
  })

  it('forgets an answer that comes after the page closed', async () => {
    const answers: (() => void)[] = []
    const late = <Value,>(value: Value) => new Promise<Value>((resolve) => { answers.push(() => { resolve(value) }) })
    const one = item({ lastUse: { at: '2027-01-02T10:00:00Z', what: 'sign-in', where: 'https://github.com' } })
    const view = await open(good([one]), { listVaultUses: vi.fn<Page['listVaultUses']>(() => late(good([]))) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /GitHub/u })) })
    view.listVault.mockImplementation(() => late(good([])))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh', hidden: true }))
    view.unmount()
    expect(answers).toHaveLength(2)
    await act(async () => { for (const answer of answers) answer() })
  })
})

describe('a request of a conversation on a server', () => {
  type Card = ComponentProps<typeof ServerRequestCard>
  const login: ServerRequest = { kind: 'login', name: 'GitHub', site: 'https://github.com/login', reason: 'Publicar o site', variable: '' }

  function ask(request: ServerRequest, save: Card['saveSecret'] = async () => good(null)) {
    const f = { saveSecret: vi.fn<Card['saveSecret']>(save), showPage: vi.fn(), answer: vi.fn() }
    const matched: PendingServerRequest = { kind: 'server-request', key: '1', sessionId: 'talk' as SessionId, request, answer: f.answer }
    return { ...f, view: render(<ServerRequestCard {...{ matched, t, saveSecret: f.saveSecret, showPage: f.showPage } as Card} />) }
  }

  it('sends a sign-in to the server and not to the conversation', async () => {
    const f = ask(login)
    expect(screen.getByRole('form', { name: 'The AI needs the sign-in of GitHub' }).textContent).toContain('Publicar o site')
    expect(screen.getByLabelText<HTMLInputElement>('Site').value).toBe('github.com/login')
    fireEvent.submit(screen.getByRole('form'))
    expect(f.saveSecret).not.toHaveBeenCalled()
    write('User or email', 'ana')
    write('Password', 's3cret')
    await press('Save')
    expect(f.saveSecret).toHaveBeenCalledExactlyOnceWith({
      kind: 'login', title: 'GitHub', sites: ['github.com/login'], project: '', username: 'ana', password: 's3cret', code: '',
    })
    expect(f.answer.mock.calls).toEqual([['done']])
  })

  it('says before a key is saved that the assistant will be able to read it, and keeps it when the server does not answer', async () => {
    const f = ask({ kind: 'key', name: 'Mail', site: '', reason: '', variable: 'MAIL_KEY' }, async () => bad('server-unreachable'))
    expect(f.view.container.textContent).toContain('The AI will be able to read it.')
    write('Key', 'sk-1')
    await press('Save')
    expect(f.saveSecret).toHaveBeenCalledWith({ kind: 'key', title: 'Mail', sites: [], project: '', password: 'sk-1', header: '', readable: true })
    expect(screen.getByRole('alert').textContent).toBe('The server did not answer. Try again.')
    expect(screen.getByLabelText<HTMLInputElement>('Key').value).toBe('sk-1')
    await press('Not now')
    expect(f.answer.mock.calls).toEqual([['declined']])
  })

  it('offers the address of a key that only the server adds', () => {
    ask({ kind: 'key', name: 'https://api.mail.example', site: 'https://api.mail.example', reason: 'x', variable: '' })
    expect(screen.getByRole('form', { name: 'The AI needs the key of https://api.mail.example' }).textContent).toContain('The AI does not see it.')
    expect(screen.getByLabelText<HTMLInputElement>('API address').value).toBe('api.mail.example')
  })

  it('says what to do in the page', async () => {
    const f = ask({ kind: 'page', step: 'captcha', message: 'Resolva o captcha' })
    expect(screen.getByRole('region', { name: 'The AI needs you in the browser' }).textContent).toContain('Resolva o captcha')
    await press('Show page')
    expect(f.showPage).toHaveBeenCalledOnce()
    await press('Done')
    await press('Not now')
    expect(f.answer.mock.calls).toEqual([['done'], ['declined']])
  })

  it('takes one line of the conversation', () => {
    type Row = ComponentProps<typeof VaultRequestRow>
    const argsRaw = JSON.stringify({ kind: 'login', name: 'GitHub' })
    const row = (props: Pick<Row, 'phase' | 'block'>) => <VaultRequestRow {...{ ...props, t, toolName: 'vault_ask_user', callId: 'call' } as Row} />
    const settled = (answer: string, raw = argsRaw): ToolResultNode => ({
      kind: 'tool-result', seq: 2, time: 2, callId: 'call', name: 'vault_ask_user', args: PartialArguments.fromText(raw),
      call: { name: 'vault_ask_user', argsRaw: raw }, callTime: 1, content: [{ type: 'text', text: answer }], isError: false, subCalls: [],
    })
    const head = { callId: 'call', name: 'vault_ask_user', turn: 1, step: 1, time: 0, subCalls: [], args: new PartialArguments() }
    const view = render(row({ phase: 'preparing', block: { ...head, phase: 'preparing' } }))
    expect(view.container.textContent).toBe('VaultLoading')
    view.rerender(row({ phase: 'start', block: { ...head, phase: 'start', argsRaw } }))
    expect(view.container.textContent).toBe('GitHubWaiting for you')
    for (const [answer, text] of [
      ['{"status":"saved"}', 'Saved in the vault'], ['{"status":"declined"}', 'Not given'], ['{"status":"no-answer"}', 'No answer'], ['Error: aborted', 'Request closed'],
    ] as const) {
      view.rerender(row({ phase: 'result', block: settled(answer) }))
      expect(view.container.textContent).toBe(`GitHub${text}`)
    }
    view.rerender(row({ phase: 'result', block: settled('{"status":"saved"}', '{"kind":"key","site":"https://api.mail.example"}') }))
    expect(view.container.textContent).toBe('https://api.mail.exampleSaved in the vault')
  })
})

it('starts a form from what is known of an item', () => {
  expect(changeOf(draftOf({ kind: 'key' }))).toEqual({ kind: 'key', title: '', sites: [], project: '', header: '', readable: false })
})
