import { expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { emptyBrowserFrame, type BrowserFrameState } from '../src/client/browser/BrowserFrame.ts'
import { createSelectionCapture } from '../src/client/tauri/selection.ts'

const session = 'conversation-a' as SessionId
const url = 'https://orders.example/pedidos?state=private'
const selection = { status: 'selected', text: 'Order etc', title: 'Orders', url: 'https://orders.example/pedidos',
  capturedAt: '2026-11-28T18:00:00.000Z' }
const after = Date.parse(selection.capturedAt) - 1

it('reads the visible tab from the current conversation and drops a capture across any conversation switch', async () => {
  const mounted = createSnapshotStore<SessionId | undefined>(session)
  const frame: BrowserFrameState = { ...emptyBrowserFrame(), address: 'observed', target: { kind: 'https', title: 'Orders', url } }
  const page = { tabId: 'orders-tab', handle: 'orders-guest', selectionReady: true, getSnapshot: () => frame }
  const reply = Promise.withResolvers<unknown>()
  const command = vi.fn().mockReturnValueOnce(reply.promise).mockResolvedValue(selection)
  const capture = createSelectionCapture({ mounted }, new Map([[session, new Set([page])]]), { command })

  await expect(capture('other-conversation', page.tabId, after)).resolves.toEqual({ status: 'changed' })
  await expect(capture(session, 'other-tab', after)).resolves.toEqual({ status: 'unavailable' })
  expect(command).not.toHaveBeenCalled()

  const pending = capture(session, page.tabId, after)
  mounted.set('conversation-b' as SessionId)
  mounted.set(session)
  reply.resolve(selection)
  await expect(pending).resolves.toEqual({ status: 'changed' })
  await expect(capture(session, page.tabId, after)).resolves.toEqual(selection)
  expect(command.mock.calls).toEqual([
    ['orders-guest', { type: 'selection', expectedUrl: url, after }],
    ['orders-guest', { type: 'selection', expectedUrl: url, after }],
  ])
})

it('keeps page selection tied to the same ready guest and rejects private URL information', async () => {
  const mounted = createSnapshotStore<SessionId | undefined>(session)
  const target = { kind: 'https' as const, title: 'Orders', url }
  let frame: BrowserFrameState = { ...emptyBrowserFrame(), target, loading: true }
  const page = { tabId: 'orders-tab', handle: 'orders-guest', selectionReady: true, getSnapshot: () => frame }
  const pages = new Set([page])
  const command = vi.fn()
  const capture = createSelectionCapture({ mounted }, new Map([[session, pages]]), { command })
  const withoutGuest = 'unmounted-guest' as SessionId
  mounted.set(withoutGuest)
  await expect(capture(withoutGuest, page.tabId, after)).resolves.toEqual({ status: 'unavailable' })
  mounted.set(session)
  await expect(capture(session, page.tabId, after)).resolves.toEqual({ status: 'unavailable' })
  frame = { ...frame, loading: false, target: undefined }
  await expect(capture(session, page.tabId, after)).resolves.toEqual({ status: 'unavailable' })
  expect(command).not.toHaveBeenCalled()
  frame = { ...frame, target }

  for (const status of ['empty', 'too-large', 'sensitive', 'changed']) {
    command.mockResolvedValueOnce({ status })
    await expect(capture(session, page.tabId, after)).resolves.toEqual({ status })
  }
  command.mockRejectedValueOnce(new Error('guest disconnected'))
  await expect(capture(session, page.tabId, after)).resolves.toEqual({ status: 'unavailable' })
  for (const result of [
    null, 'selection', {}, { status: 'unknown' }, { status: 'selected' },
    { ...selection, text: 12 }, { ...selection, text: ' ' }, { ...selection, title: 12 },
    { ...selection, url }, { ...selection, capturedAt: 12 }, { ...selection, capturedAt: 'unreadable' },
  ]) {
    command.mockResolvedValueOnce(result)
    await expect(capture(session, page.tabId, after)).resolves.toEqual({ status: 'unavailable' })
  }
  const inFlight = Promise.withResolvers<unknown>()
  command.mockReturnValueOnce(inFlight.promise)
  const pending = capture(session, page.tabId, after)
  pages.delete(page)
  pages.add({ ...page, handle: 'replaced-guest' })
  inFlight.resolve(selection)
  await expect(pending).resolves.toEqual({ status: 'changed' })

  const staleUrl = Promise.withResolvers<unknown>()
  command.mockReturnValueOnce(staleUrl.promise)
  const navigating = capture(session, page.tabId, after)
  frame = { ...frame, target: { ...target, url: 'https://orders.example/receipts' } }
  staleUrl.resolve(selection)
  await expect(navigating).resolves.toEqual({ status: 'changed' })

  const reload = Promise.withResolvers<unknown>()
  command.mockReturnValueOnce(reload.promise)
  const reloading = capture(session, page.tabId, after)
  frame = { ...frame, loading: true }
  reload.resolve(selection)
  await expect(reloading).resolves.toEqual({ status: 'changed' })
})
