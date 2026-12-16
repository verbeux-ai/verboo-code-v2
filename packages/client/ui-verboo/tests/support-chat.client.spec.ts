/* @vitest-environment jsdom */
import { createElement } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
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
afterEach(() => { vi.unstubAllGlobals() })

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
    .mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockResolvedValueOnce('header.payload.signature')
  const { unmount } = render(createElement(SupportChatShortcut, { t, getSupportIdentity }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'supportChat' })) })
  expect(native.openSupportChat).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog', { name: 'supportChat' }).textContent).toContain('supportChatUnavailable')

  fireEvent.click(screen.getAllByRole('button', { name: 'close' })[0]!)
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


it('shows the current account’s unread replies while the window is hidden', async () => {
  const getSupportIdentity = vi.fn(async () => 'header.payload.signature')
  const { unmount } = render(createElement(SupportChatShortcut, { t, getSupportIdentity }))
  await vi.waitFor(() => { expect(native.openSupportChat).toHaveBeenCalledOnce() })
  const [presentation] = native.openSupportChat.mock.lastCall!
  const [receive] = native.watchSupportChat.mock.lastCall!
  expect(presentation.show).toBe(false)

  act(() => { receive({ operation: 'old-account', unread: 8, reply: true }) })
  expect(screen.queryByText('supportNewReply')).toBeNull()
  act(() => { receive({ operation: presentation.operation, unread: 2, reply: true }) })
  expect(screen.getByRole('status').textContent).toBe('supportNewReply')
  expect(screen.getByRole('button', { name: 'supportUnread' }).textContent).toBe('2')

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
  act(() => { receive({ operation: presentation.operation, unread: 0, reply: false }) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'supportViewReply' })) })
  expect(native.openSupportChat).toHaveBeenLastCalledWith(expect.objectContaining({ show: true, conversationId }))
  expect(screen.queryByRole('button', { name: 'supportViewReply' })).toBeNull()
})
