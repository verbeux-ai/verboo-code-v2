// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import type { PreparingToolCall, ToolResultNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import type { CloudServer, CloudServerId, CloudServers, ServerUsage } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { AccountCredentialRevision, AccountUserId } from '@deepseek-ai/dsh-deepseek-account/types'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { Config } from '../src/config.ts'
import type { PreferenceSnapshot } from '../src/client/contracts.ts'
import { ServersPage } from '../src/client/Servers.tsx'
import { ServerToolRow } from '../src/client/ServerToolRow.tsx'
import { ServerBalls } from '../src/client/ServerUsage.tsx'
import { initialProductSnapshot } from '../src/client/model.ts'
import { pt } from '../src/client/locales.ts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

const t = (key: keyof typeof pt, values: Record<string, string | number | undefined> = {}) =>
  pt[key].replace(/\{(\w+)\}/gu, (_match, name: string) => String(values[name] ?? ''))
const shop: CloudServer = {
  id: '00000000-0000-4000-8000-000000000601' as CloudServerId, name: 'Loja', status: 'running', address: '203.0.113.7',
  plan: { name: 'Start', vcpu: 2, memoryGb: 3, diskGb: 30 }, expiresAt: '2027-01-24T12:00:00Z', renewable: true, emailNotices: null,
}
const account = (servers: CloudServer[], extra: Partial<CloudServers> = {}): CloudServers => ({
  enabled: true, canBuy: false, waiting: 0, servers, ...extra,
})

const preferences: PreferenceSnapshot = {
  theme: 'dark', fontSizes: {} as PreferenceSnapshot['fontSizes'], conversationWidth: 'default' as PreferenceSnapshot['conversationWidth'],
  canSetConversationWidth: false, locale: 'pt-BR', languages: [],
}

const GB = 1024 ** 3
const usage: ServerUsage = {
  cpu: { percent: 64, cores: 2 }, memory: { usedBytes: 0.6 * GB, totalBytes: 3 * GB }, disk: { usedBytes: 27.5e9, totalBytes: 32.5e9 },
}
type PageOnly = ComponentProps<typeof ServersPage>
/** One reading as the resource gives it; a failure names its reason. */
interface Reading { value?: ServerUsage; failed?: string }

function observed(servers: CloudServers | null, options: { failed?: boolean; reading?: Reading; pinned?: Record<string, boolean> } = {}) {
  const state = { ...initialProductSnapshot(), servers, serversFailed: options.failed === true,
    view: { status: 'credential-stored' as const, attempt: null, credentialRevision: 'fixture' as AccountCredentialRevision, links: { usageUrl: '', topUpUrl: '' } },
    profile: { id: 'owner' as AccountUserId, name: 'Fixture', contact: null } }
  const { value, failed } = options.reading ?? { value: usage }
  const failure = failed === undefined ? undefined : { code: 'verboo/account-read-unavailable', details: { reason: failed } }
  const read = vi.fn((_address: string) => ({ status: failure === undefined ? 'live' : 'failed', value, failure }))
  const pins = { status: 'ready', value: { pinnedServers: options.pinned ?? {} } } as ConfigFormSnapshot<Pick<Config, 'pinnedServers'>>
  const actions = { pinServer: vi.fn<PageOnly['pinServer']>(async () => true), refreshServerUsage: vi.fn() }
  return { read, actions, props: {
    ...actions, t: t as PageOnly['t'],
    useProduct: (select => select(state)) as PageOnly['useProduct'],
    usePreferences: (select => select(preferences)) as PageOnly['usePreferences'],
    usePinnedServers: (select => select(pins)) as PageOnly['usePinnedServers'],
    useResource: read as PageOnly['useResource'],
  } }
}

function show(servers: CloudServers | null, failed = false, options: { reading?: Reading; pinned?: Record<string, boolean> } = {}) {
  const { read, props, actions: shared } = observed(servers, { failed, ...options })
  const actions = {
    loadServers: vi.fn(), controlServer: vi.fn(async () => true), renameServer: vi.fn(async () => true), openServersSite: vi.fn(),
    setServerNotices: vi.fn(async () => true),
    listVault: vi.fn<PageOnly['listVault']>(async () => ({ ok: true, data: [] })), addVaultItem: vi.fn<PageOnly['addVaultItem']>(),
    editVaultItem: vi.fn<PageOnly['editVaultItem']>(), removeVaultItem: vi.fn<PageOnly['removeVaultItem']>(),
    listVaultUses: vi.fn<PageOnly['listVaultUses']>(), importVault: vi.fn<PageOnly['importVault']>(), vaultProjects: () => [],
  }
  return { ...actions, ...shared, read, ...render(<ServersPage {...props} {...actions} />) }
}

const meter = (name: string) => screen.getByRole('meter', { name })
const pin = () => screen.getByRole('switch', { name: pt.serverPin })

it('shows the address, resources and paid period, and refreshes only while visible', () => {
  const view = show(account([shop]))
  expect(screen.getByText('203.0.113.7')).toBeTruthy()
  expect(screen.getByText('Start, 2 vCPU, 3 GB de memória, 30 GB de disco')).toBeTruthy()
  expect(screen.getByText(/24 de jan\. de 2027/)).toBeTruthy()
  expect(view.loadServers).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(10_000)
  expect(view.loadServers).toHaveBeenCalledTimes(2)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  vi.advanceTimersByTime(10_000)
  expect(view.loadServers).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByRole('button', { name: pt.serverRenew }))
  expect(view.openServersSite).toHaveBeenCalledOnce()
})

it('turns a server off, restarts it and reports a refused command', async () => {
  const view = show(account([shop]))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: pt.serverStop })) })
  expect(view.controlServer).toHaveBeenLastCalledWith(shop, 'stop')
  expect(screen.getByRole('status').textContent).toBe(pt.serverCommandSent)
  view.controlServer.mockResolvedValueOnce(false)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: pt.serverRestart })) })
  expect(view.controlServer).toHaveBeenLastCalledWith(shop, 'restart')
  expect(screen.getByRole('alert').textContent).toBe(pt.serverCommandFailed)
})

it('offers only power on and reinstall for a stopped server', async () => {
  const stopped = { ...shop, status: 'stopped' as const, plan: null, renewable: false }
  const view = show(account([stopped]))
  expect(screen.queryByRole('button', { name: pt.serverRestart })).toBeNull()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: pt.serverStart })) })
  expect(view.controlServer).toHaveBeenCalledExactlyOnceWith(stopped, 'start')
})

it('erases a server only after its exact name is typed', async () => {
  const view = show(account([shop]))
  const open = () => {
    fireEvent.click(screen.getByRole('button', { name: pt.serverReinstall }))
    return within(screen.getByRole('dialog', { name: 'Reinstalar Loja?' }))
  }
  fireEvent.click(open().getByRole('button', { name: pt.cancel }))
  expect(screen.queryByRole('dialog')).toBeNull()
  open()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  const dialog = open()
  const confirm = dialog.getByRole<HTMLButtonElement>('button', { name: pt.serverReinstallAction })
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'loja' } })
  expect(confirm.disabled).toBe(true)
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'Loja' } })
  await act(async () => { fireEvent.click(confirm) })
  expect(view.controlServer).toHaveBeenCalledExactlyOnceWith(shop, 'reinstall')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('explains preparation without a deadline or controls', () => {
  show(account([{ ...shop, status: 'creating', address: null, renewable: false }]))
  expect(screen.getByText(pt.serverCreating)).toBeTruthy()
  expect(screen.queryByText(pt.serverUntil)).toBeNull()
  expect(screen.queryByRole('button', { name: pt.serverStop })).toBeNull()
})

it('sends purchases and paid servers waiting for creation to the website', () => {
  const view = show(account([], { canBuy: true }))
  expect(screen.getByText(pt.serversEmpty)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: pt.serversBuy }))
  expect(view.openServersSite).toHaveBeenCalledOnce()
  view.unmount()
  show(account([], { waiting: 1 }))
  expect(screen.queryByText(pt.serversEmpty)).toBeNull()
  expect(screen.getByRole('button', { name: pt.serversCreate })).toBeTruthy()
})

it('distinguishes loading, a failed first read and a stale reading', () => {
  show(null).unmount()
  const failed = show(null, true)
  expect(screen.queryByRole('status')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: pt.retry }))
  expect(failed.loadServers).toHaveBeenCalledTimes(2)
  failed.unmount()
  show(account([shop]), true)
  expect(screen.getByText('Loja')).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toContain(pt.serversFailed)
})

it('shows memory, processor and disk against what was contracted', () => {
  const view = show(account([shop]))
  expect(view.read).toHaveBeenCalledWith(`dsh-resource://verboo-server-usage/fixture/owner/${shop.id}`)
  expect([pt.serverMemory, pt.serverCpu, pt.serverDisk].map(name => meter(name).getAttribute('aria-valuetext'))).toEqual([
    '20%, 0,6 GB de 3 GB', '64%, 2 vCPU', '91%, 27,5 GB de 30 GB, 2,5 GB livres',
  ])
  expect(meter(pt.serverDisk).closest('li')?.dataset.level).toBe('critical')
  expect(meter(pt.serverCpu).closest('li')?.dataset.level).toBeUndefined()
  fireEvent.click(screen.getByRole('button', { name: pt.refresh }))
  expect(view.refreshServerUsage).toHaveBeenCalledOnce()
  expect(view.loadServers).toHaveBeenCalledTimes(2)
})

it('uses the measured disk without a plan and never shows more than the total', () => {
  const at = (usedBytes: number) => ({ reading: { value: { ...usage, disk: { usedBytes, totalBytes: 32.5e9 } } } })
  const view = show(account([{ ...shop, plan: null }]), false, at(13e9))
  expect(meter(pt.serverDisk).getAttribute('aria-valuetext')).toBe('40%, 13 GB de 32,5 GB, 19,5 GB livres')
  view.unmount()
  show(account([shop]), false, at(31e9))
  expect(meter(pt.serverDisk).getAttribute('aria-valuetext')).toBe('100%, 30 GB de 30 GB, 0 GB livres')
})

it('keeps the last reading marked as old, and shows no number before the first', () => {
  const old = show(account([shop]), false, { reading: { value: usage, failed: 'server_unreachable' } })
  expect(screen.getByText(pt.serverUsageStale)).toBeTruthy()
  expect(meter(pt.serverCpu).getAttribute('aria-valuetext')).toContain('64%')
  expect(old.container.querySelector('[data-verboo-server-meters]')?.hasAttribute('data-stale')).toBe(true)
  old.unmount()
  show(account([shop]), false, { reading: { failed: 'server_unreachable' } }).unmount()
  show(account([shop]), false, { reading: {} })
  expect(screen.queryByText(pt.serverUsageFailed)).toBeNull()
  expect(meter(pt.serverCpu).getAttribute('aria-valuetext')).toBe('–')
})

it('measures only a server that is on', () => {
  expect(show(account([{ ...shop, status: 'stopped' }])).read).not.toHaveBeenCalled()
  expect(screen.queryByRole('meter')).toBeNull()
  expect(pin()).toBeTruthy()
})

it('gives a server another name, and says when it was not saved', async () => {
  const view = show(account([shop]))
  const open = () => {
    fireEvent.click(screen.getByRole('button', { name: `${pt.serverRename}: Loja` }))
    return within(screen.getByRole('dialog', { name: pt.serverRename }))
  }
  fireEvent.click(open().getByRole('button', { name: pt.cancel }))
  expect(screen.queryByRole('dialog')).toBeNull()
  open()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  const dialog = open()
  const field = dialog.getByRole<HTMLInputElement>('textbox', { name: pt.serverName })
  expect([field.value, field.maxLength]).toEqual(['Loja', 60])
  fireEvent.change(field, { target: { value: '  ' } })
  expect(dialog.getByRole<HTMLButtonElement>('button', { name: pt.save }).disabled).toBe(true)
  fireEvent.submit(field.form!)
  expect(view.renameServer).not.toHaveBeenCalled()
  fireEvent.change(field, { target: { value: ' Loja nova ' } })
  view.renameServer.mockResolvedValueOnce(false)
  await act(async () => { fireEvent.submit(field.form!) })
  expect(view.renameServer).toHaveBeenLastCalledWith(shop, 'Loja nova')
  expect(dialog.getByRole('alert').textContent).toBe(pt.serverRenameFailed)
  await act(async () => { fireEvent.submit(field.form!) })
  expect(view.renameServer).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('chooses whether a server writes by e-mail, and says when the choice was not saved', async () => {
  const view = show(account([{ ...shop, emailNotices: null }]))
  expect(screen.queryByRole('switch', { name: pt.serverNotices })).toBeNull()
  view.unmount()
  const offered = { ...shop, emailNotices: true }
  const { setServerNotices } = show(account([offered]))
  const choice = () => screen.getByRole<HTMLButtonElement>('switch', { name: pt.serverNotices })
  expect(choice().getAttribute('aria-checked')).toBe('true')
  setServerNotices.mockResolvedValueOnce(false)
  fireEvent.click(choice())
  expect([choice().getAttribute('aria-checked'), choice().disabled]).toEqual(['false', true])
  await act(async () => undefined)
  expect(setServerNotices).toHaveBeenLastCalledWith(offered, false)
  expect([choice().getAttribute('aria-checked'), screen.getByRole('alert').textContent]).toEqual(['true', pt.settingsSaveFailed])
  await act(async () => { fireEvent.click(choice()) })
  expect(screen.queryByRole('alert')).toBeNull()
})

it('opens the vault of a running server and comes back', async () => {
  show(account([{ ...shop, status: 'stopped' }])).unmount()
  const view = show(account([shop]))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: pt.vault })) })
  expect(view.listVault).toHaveBeenCalledExactlyOnceWith(shop.id, expect.any(AbortSignal))
  expect(screen.getByRole('heading', { name: pt.vault })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: pt.servers }))
  expect(screen.getByText('203.0.113.7')).toBeTruthy()
})

it('keeps a server in the sidebar, and says when the choice was not saved', async () => {
  const view = show(account([shop]))
  expect(pin().getAttribute('aria-checked')).toBe('false')
  view.pinServer.mockResolvedValueOnce(false)
  await act(async () => { fireEvent.click(pin()) })
  expect(view.pinServer).toHaveBeenLastCalledWith(shop.id, true)
  expect(screen.getByRole('alert').textContent).toBe(pt.actionFailed)
  await act(async () => { fireEvent.click(pin()) })
  expect(screen.queryByRole('alert')).toBeNull()
})

it('shows one ball for each pinned server of the account, with memory around the processor', async () => {
  const other = { ...shop, id: '00000000-0000-4000-8000-000000000602' as CloudServerId, name: 'Site' }
  const off = { ...shop, id: '00000000-0000-4000-8000-000000000603' as CloudServerId, name: 'Novo', status: 'creating' as const }
  const pinned = { [shop.id]: true, [other.id]: false, [off.id]: true, gone: true }
  const { props, actions, read } = observed(account([shop, other, off]), { pinned })
  const view = render(<ServerBalls {...props} wide={false} />)
  const balls = view.container.querySelectorAll<HTMLElement>('[data-usage-meter="server"]')
  expect(balls).toHaveLength(1)
  expect(read).toHaveBeenCalledOnce()
  expect([...balls[0]!.querySelectorAll<SVGElement>('[data-usage-arc]')].map(arc => Math.round(Number(arc.dataset.usageArc)))).toEqual([20, 64])
  expect(balls[0]!.querySelector('[data-usage-value]')?.textContent).toBe('64%')
  expect(balls[0]!.getAttribute('aria-label')).toBe('Loja · Memória 20% · CPU 64% · Disco 91%')
  fireEvent.click(balls[0]!)
  expect(screen.getAllByRole('meter')).toHaveLength(3)
  fireEvent.click(screen.getByRole('button', { name: pt.refresh }))
  expect(actions.refreshServerUsage).toHaveBeenCalledOnce()
  await act(async () => { fireEvent.click(pin()) })
  expect(actions.pinServer).toHaveBeenCalledExactlyOnceWith(shop.id, false)
})

it('empties the ball of a server that is off, and shows none before the servers are known', () => {
  const pinned = { [shop.id]: true }
  const { props } = observed(account([{ ...shop, status: 'stopped' }]), { pinned, reading: { value: usage, failed: 'server_stopped' } })
  const view = render(<ServerBalls {...props} wide />)
  const ball = view.container.querySelector<HTMLElement>('[data-usage-meter="server"]')!
  expect(ball.querySelector('[data-usage-arc]')).toBeNull()
  expect(ball.getAttribute('aria-label')).toContain(pt.serverStopped)
  fireEvent.click(ball)
  expect(screen.getByText(pt.serverStopped)).toBeTruthy()
  view.unmount()
  expect(render(<ServerBalls {...observed(null, { pinned }).props} wide />).container.childElementCount).toBe(0)
})

it.each([
  ['{"ok":true,"servers":[]}', 'serverStatusRead'], ['{"ok":true,"queued":"stop"}', 'serverCommandSent'],
  ['{"ok":false,"code":"not_approved"}', 'billingConversationDeclined'], ['{"ok":false,"code":"cancelled"}', 'billingConversationDeclined'],
  ['{"ok":false,"code":"account_changed"}', 'billingConversationAccountChanged'], ['{"ok":false,"code":"server_required"}', 'serverChoose'],
  ['{"ok":false,"code":"server_not_ready"}', 'serverNotReady'], ['{"ok":false,"code":"request_failed"}', 'serverCommandFailed'],
  ['{"ok":false,"code":"confirm_on_servers_page"}', 'serverReinstallOnPage'],
  ['{"ok":true,"exitCode":0,"stdout":"<b>"}', 'serverCommandRan'], ['{"ok":true,"exitCode":1}', 'serverCommandExited'],
  ['{"ok":true,"exitCode":0,"files":3}', 'serverFilesSent'], ['{"ok":true,"exitCode":2,"files":3}', 'serverCommandExited'],
  ['{"ok":false,"code":"server_stopped"}', 'serverNotReady'], ['{"ok":false,"code":"server_unreachable"}', 'serverUnreachable'],
  ['{"ok":false,"code":"server_unverified"}', 'serverUnreachable'], ['{"ok":false,"code":"connection_lost"}', 'serverConnectionLost'],
  ['null', 'serverCommandFailed'], ['not json', 'serverCommandFailed'], [undefined, 'serverCommandFailed'],
] as const)('summarizes the tool result %s', (text, key) => {
  const block: ToolResultNode = {
    kind: 'tool-result', seq: 2, time: 2, callId: 'vps-result', name: 'vps', args: PartialArguments.fromText('{}'),
    call: { name: 'vps', argsRaw: '{}' }, callTime: 1, content: text === undefined ? [] : [{ type: 'text', text }],
    isError: false, subCalls: [],
  }
  const props = { phase: 'result', callId: 'vps-result', toolName: 'vps', block, t } as ComponentProps<typeof ServerToolRow>
  const view = render(<ServerToolRow {...props} />)
  expect(view.container.textContent).toBe(pt.servers + pt[key])
})

it('shows the command that ran', () => {
  const argsRaw = '{"action":"exec","command":"docker compose up -d"}'
  const block: ToolResultNode = {
    kind: 'tool-result', seq: 2, time: 2, callId: 'vps-result', name: 'vps', args: PartialArguments.fromText(argsRaw),
    call: { name: 'vps', argsRaw }, callTime: 1, content: [{ type: 'text', text: '{"ok":true,"exitCode":0,"stdout":"raw output"}' }],
    isError: false, subCalls: [],
  }
  const props = { phase: 'result', callId: 'vps-result', toolName: 'vps', block, t } as ComponentProps<typeof ServerToolRow>
  const view = render(<ServerToolRow {...props} />)
  expect(view.container.textContent).toBe(`${pt.servers}${pt.serverCommandRan}docker compose up -d`)
  const unread = { ...props, block: { ...block, call: null } } as ComponentProps<typeof ServerToolRow>
  view.rerender(<ServerToolRow {...unread} />)
  expect(view.container.querySelector('code')).toBeNull()
})

it('shows a running tool call as loading', () => {
  const block: PreparingToolCall = {
    phase: 'preparing', callId: 'vps-call', name: 'vps', turn: 1, step: 1, time: 1, subCalls: [], args: PartialArguments.fromText(''),
  }
  const props = { phase: 'preparing', callId: 'vps-call', toolName: 'vps', block, t } as ComponentProps<typeof ServerToolRow>
  const view = render(<ServerToolRow {...props} />)
  expect(view.container.textContent).toBe(pt.servers + pt.loading)
})
