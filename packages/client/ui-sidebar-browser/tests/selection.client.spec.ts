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
