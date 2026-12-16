/* @vitest-environment jsdom */
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SupportChatShortcut } from '../src/client/SupportChatShortcut.tsx'
import { SupportChat } from '../src/client/support-chat.ts'
import type { SidebarProps } from '../src/client/contracts.ts'

const native = {
  framework: 'tauri' as const,
  protocolVersion: 1,
  openExternal: vi.fn(async () => {}),
  openSupportChat: vi.fn<NonNullable<NonNullable<typeof globalThis.__VERBOO_DESKTOP__>['openSupportChat']>>(async () => {}),
  closeSupportChat: vi.fn<(operation: string) => Promise<void>>(async () => {}),
  watchSupportChat: vi.fn<NonNullable<NonNullable<typeof globalThis.__VERBOO_DESKTOP__>['watchSupportChat']>>(),
}
const labels = { title: 'Support chat', loading: 'Opening chat', unavailable: 'Chat unavailable' }
const t = ((key: string) => key) as SidebarProps['t']

beforeEach(() => {
  vi.resetAllMocks()
  native.watchSupportChat.mockReturnValue(() => {})
  vi.stubGlobal('__VERBOO_DESKTOP__', native)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('opens the isolated support window for a signed identity and closes it when the account is removed', async () => {
  const getSupportIdentity = vi.fn(async () => 'header.payload.signature')
  const { unmount } = render(createElement(SupportChatShortcut, { t, getSupportIdentity }))
  const button = screen.getByRole('button', { name: 'supportChat' })
  await vi.waitFor(() => {
    expect(native.openSupportChat).toHaveBeenCalledWith(expect.objectContaining({ show: false }))
  })
  await act(async () => { fireEvent.click(button) })
  expect(getSupportIdentity).toHaveBeenCalledTimes(2)
  expect(native.openSupportChat).toHaveBeenLastCalledWith(expect.objectContaining({
    ssoToken: 'header.payload.signature', title: 'supportChat', loading: 'supportChatLoading', show: true,
  }))
  const [presentation] = native.openSupportChat.mock.lastCall!
  unmount()
  expect(native.closeSupportChat).toHaveBeenCalledWith(presentation.operation)
})

it('reports an unavailable support identity and allows retry', async () => {
  const getSupportIdentity = vi.fn<SidebarProps['getSupportIdentity']>()
    .mockResolvedValue('header.payload.signature')
    .mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined)
  const { unmount } = render(createElement(SupportChatShortcut, { t, getSupportIdentity }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'supportChat' })) })
  expect(native.openSupportChat).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog', { name: 'supportChat' }).textContent).toContain('supportChatUnavailable')

  fireEvent.click(screen.getAllByRole('button', { name: 'close' })[0]!)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'supportChat' })) })
  fireEvent.click(screen.getAllByRole('button', { name: 'close' }).at(-1)!)
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'supportChat' })) })
  expect(native.openSupportChat).toHaveBeenCalledOnce()
  unmount()
})

it('discards a token that returns after its account was removed', async () => {
  const chat = new SupportChat(native)
  let complete!: (token: string) => void
  const getIdentity = vi.fn(() => new Promise<string>((resolve) => { complete = resolve }))
  const opening = chat.open(getIdentity, labels)
  expect(chat.open(getIdentity, labels)).toBe(opening)
  chat.dispose()
  complete('header.payload.signature')
  await expect(opening).resolves.toBe(false)
  await expect(chat.open(getIdentity, labels)).resolves.toBe(false)
  expect(native.openSupportChat).not.toHaveBeenCalled()
})

it('closes again if the native window opens just after the account is removed', async () => {
  let finishOpening!: () => void
  native.closeSupportChat.mockRejectedValueOnce(new Error('window already closed'))
  native.openSupportChat.mockImplementationOnce(() => new Promise<void>((resolve) => { finishOpening = resolve }))
  const chat = new SupportChat(native)
  const opening = chat.open(async () => 'header.payload.signature', labels)
  await vi.waitFor(() => { expect(native.openSupportChat).toHaveBeenCalledOnce() })
  chat.dispose()
  finishOpening()
  await expect(opening).resolves.toBe(false)
  expect(native.closeSupportChat).toHaveBeenCalledTimes(2)
})

it('fails safely when support is unavailable in the native bridge or its request fails', async () => {
  const chat = new SupportChat({ framework: 'tauri', protocolVersion: 1, openExternal: native.openExternal })
  await expect(chat.open(async () => 'header.payload.signature', labels)).resolves.toBe(false)
  const withNative = new SupportChat(native)
  await expect(withNative.open(async () => { throw new Error('fixture transport failure') }, labels)).resolves.toBe(false)
  expect(native.openSupportChat).not.toHaveBeenCalled()
})

it('keeps the shortcut inert without a native bridge', async () => {
  vi.stubGlobal('__VERBOO_DESKTOP__', undefined)
  const getSupportIdentity = vi.fn(async () => 'fixture-token')
  render(createElement(SupportChatShortcut, { t, getSupportIdentity, welcomePage: true }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'supportChat' })) })
  expect(getSupportIdentity).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('ignores updates after dispose and permits a bridge without a watcher', () => {
  const withoutWatcher = new SupportChat({ framework: 'tauri', protocolVersion: 1, openExternal: native.openExternal })
  const listener = vi.fn()
  expect(withoutWatcher.subscribe(listener)).toBeUndefined()
  const chat = new SupportChat(native)
  chat.subscribe(listener)
  chat.dispose()
  native.watchSupportChat.mock.lastCall![0]({ operation: 'disposed', unread: 1, reply: true })
  expect(listener).not.toHaveBeenCalled()
})

it('shows the current account’s unread replies while the window is hidden', async () => {
  const getSupportIdentity = vi.fn(async () => 'header.payload.signature')
  const { unmount } = render(createElement(SupportChatShortcut, { t, getSupportIdentity }))
  await vi.waitFor(() => { expect(native.openSupportChat).toHaveBeenCalledOnce() })
  const [presentation] = native.openSupportChat.mock.lastCall!
  const [receive] = native.watchSupportChat.mock.lastCall!
  expect(presentation.show).toBe(false)

  act(() => { receive({ operation: 'old-account', unread: 8, reply: true }) })
  expect(screen.queryByText('supportNewReply')).toBeNull()
  act(() => { receive({ operation: presentation.operation, unread: null, reply: false }) })
  expect(screen.getByRole('button', { name: 'supportChat' })).toBeTruthy()
  act(() => { receive({ operation: presentation.operation, unread: 105, reply: false }) })
  expect(screen.getByRole('button', { name: 'supportUnread' }).textContent).toBe('99+')
  act(() => { receive({ operation: presentation.operation, unread: 2, reply: true }) })
  expect(screen.getByRole('status').textContent).toBe('supportNewReply')
  expect(screen.getByRole('button', { name: 'supportUnread' }).textContent).toBe('2')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'supportViewReply' })) })
  expect(native.openSupportChat).toHaveBeenLastCalledWith(expect.objectContaining({ show: true }))
  act(() => { receive({ operation: presentation.operation, unread: 2, reply: true }) })

  fireEvent.click(screen.getByRole('button', { name: 'supportDismissNotice' }))
  expect(screen.queryByText('supportNewReply')).toBeNull()
  expect(screen.getByRole('button', { name: 'supportUnread' }).textContent).toBe('2')
  act(() => { receive({ operation: presentation.operation, unread: 0, reply: false }) })
  expect(screen.getByRole('button', { name: 'supportChat' })).toBeTruthy()
  unmount()
})

it('waits for onboarding and identity, then opens the welcome receipt directly', async () => {
  const getSupportIdentity = vi.fn(async () => 'header.payload.signature')
  const conversationId = 'conversation_01h455vb4pex5vsknk084sn02q'
  const requestSupportWelcome = vi.fn(async () => ({ conversationId }))
  const props = { t, getSupportIdentity, requestSupportWelcome }
  const { rerender } = render(createElement(SupportChatShortcut, { ...props, welcomePage: false }))
  await vi.waitFor(() => { expect(native.openSupportChat).toHaveBeenCalledOnce() })
  const [presentation] = native.openSupportChat.mock.lastCall!
  const [receive] = native.watchSupportChat.mock.lastCall!
  act(() => { receive({ operation: presentation.operation, unread: 0, reply: false }) })
  expect(requestSupportWelcome).not.toHaveBeenCalled()

  rerender(createElement(SupportChatShortcut, { ...props, welcomePage: true }))
  await screen.findByRole('button', { name: 'supportViewReply' })
  expect(requestSupportWelcome).toHaveBeenCalledOnce()
  expect(screen.getByRole('button', { name: 'supportUnreadOne' }).textContent).toBe('1')
  fireEvent.click(screen.getByRole('button', { name: 'supportDismissNotice' }))
  expect(screen.queryByRole('button', { name: 'supportViewReply' })).toBeNull()
  rerender(createElement(SupportChatShortcut, { ...props, welcomePage: false }))
  rerender(createElement(SupportChatShortcut, { ...props, welcomePage: true }))
  expect(requestSupportWelcome).toHaveBeenCalledOnce()
  act(() => { receive({ operation: presentation.operation, unread: 0, reply: false }) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'supportUnreadOne' })) })
  expect(native.openSupportChat).toHaveBeenLastCalledWith(expect.objectContaining({ show: true, conversationId }))
  expect(screen.queryByRole('button', { name: 'supportViewReply' })).toBeNull()
})

it.each([null, { pending: true }])('stops the welcome retry budget after the third response %j', async (lastResponse) => {
  vi.useFakeTimers()
  const getSupportIdentity = vi.fn(async () => 'fixture-token')
  const requestSupportWelcome = vi.fn<SidebarProps['requestSupportWelcome']>()
    .mockRejectedValueOnce(new Error('temporarily unavailable')).mockResolvedValueOnce({ pending: true }).mockResolvedValue(lastResponse)
  const props = { t, getSupportIdentity, requestSupportWelcome, welcomePage: true }
  const { rerender } = render(createElement(SupportChatShortcut, props))
  await act(async () => {})
  const [presentation] = native.openSupportChat.mock.lastCall!
  await act(async () => { native.watchSupportChat.mock.lastCall![0]({ operation: presentation.operation, unread: 0, reply: false }) })
  await act(async () => { await vi.runAllTimersAsync() })
  expect(requestSupportWelcome).toHaveBeenCalledTimes(3)
  if (lastResponse === null) {
    rerender(createElement(SupportChatShortcut, { ...props, welcomePage: false }))
    rerender(createElement(SupportChatShortcut, props))
    expect(requestSupportWelcome).toHaveBeenCalledTimes(3)
  }
  expect(screen.queryByRole('status')).toBeNull()
})

it('stops a welcome request if the user leaves the home screen', async () => {
  const getSupportIdentity = vi.fn(async () => 'fixture-token')
  const pending = Promise.withResolvers<{ conversationId: string }>()
  const requestSupportWelcome = vi.fn<SidebarProps['requestSupportWelcome']>(() => pending.promise)
  const props = { t, getSupportIdentity, requestSupportWelcome, welcomePage: true }
  const { rerender } = render(createElement(SupportChatShortcut, props))
  await act(async () => {})
  const [presentation] = native.openSupportChat.mock.lastCall!
  act(() => { native.watchSupportChat.mock.lastCall![0]({ operation: presentation.operation, unread: 0, reply: false }) })
  rerender(createElement(SupportChatShortcut, { ...props, welcomePage: false }))
  expect(requestSupportWelcome.mock.lastCall![0].aborted).toBe(true)
  await act(async () => { pending.resolve({ conversationId: 'unused' }) })
  expect(screen.queryByRole('status')).toBeNull()
})

it('cleans up an opening window when its shortcut unmounts', async () => {
  const opening = Promise.withResolvers<undefined>()
  native.openSupportChat.mockImplementationOnce(async () => {}).mockImplementationOnce(() => opening.promise)
  const getSupportIdentity = vi.fn(async () => 'fixture-token')
  const { unmount } = render(createElement(SupportChatShortcut, { t, getSupportIdentity }))
  await act(async () => {})
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'supportChat' })) })
  expect(screen.getByRole('button', { name: 'supportChat' }).hasAttribute('disabled')).toBe(true)
  unmount()
  await act(async () => { opening.resolve(undefined) })
  expect(native.closeSupportChat).toHaveBeenCalledTimes(2)
})
