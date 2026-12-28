// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import type { PreparingToolCall, ToolResultNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import type { CloudServer, CloudServerId, CloudServers } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { PreferenceSnapshot } from '../src/client/contracts.ts'
import { ServersPage } from '../src/client/Servers.tsx'
import { ServerToolRow } from '../src/client/ServerToolRow.tsx'
import { initialProductSnapshot } from '../src/client/model.ts'
import { pt } from '../src/client/locales.ts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

const t = (key: keyof typeof pt, values: Record<string, string | number | undefined> = {}) =>
  pt[key].replace(/\{(\w+)\}/gu, (_match, name: string) => String(values[name] ?? ''))
const shop: CloudServer = {
  id: '00000000-0000-4000-8000-000000000601' as CloudServerId, name: 'Loja', status: 'running', address: '203.0.113.7',
  plan: { name: 'Start', vcpu: 2, memoryGb: 3, diskGb: 30 }, expiresAt: '2027-01-24T12:00:00Z', renewable: true,
}
const account = (servers: CloudServer[], extra: Partial<CloudServers> = {}): CloudServers => ({
  enabled: true, canBuy: false, waiting: 0, servers, ...extra,
})

const preferences: PreferenceSnapshot = {
  theme: 'dark', fontSizes: {} as PreferenceSnapshot['fontSizes'], conversationWidth: 'default' as PreferenceSnapshot['conversationWidth'],
  canSetConversationWidth: false, locale: 'pt-BR', languages: [],
}

function show(servers: CloudServers | null, failed = false) {
  const state = { ...initialProductSnapshot(), servers, serversFailed: failed }
  const actions = { loadServers: vi.fn(), controlServer: vi.fn(async () => true), openServersSite: vi.fn() }
  const props: ComponentProps<typeof ServersPage> = {
    t: t as ComponentProps<typeof ServersPage>['t'], ...actions,
    useProduct: select => select(state),
    usePreferences: select => select(preferences),
  }
  return { ...actions, ...render(<ServersPage {...props} />) }
}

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
