import { afterEach, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { emptyBrowserFrame } from '../src/client/browser/BrowserFrame.ts'
import type { BrowserTarget } from '../src/client/browser/url.ts'
import type { TauriSidebarAgent } from '../src/client/tauri/agent.ts'
import { createPagePicker, type PickedElement } from '../src/client/tauri/picker.ts'

const session = 'orders-session' as SessionId
const other = 'notes-session' as SessionId
const tabId = 'order-tab'
const url = 'https://preview.example.invalid/orders?view=summary#table'
const target: BrowserTarget = { kind: 'https', url, title: 'Orders' }
const element = {
  status: 'selected',
  title: 'Orders',
  url: 'https://preview.example.invalid/orders',
  capturedAt: '2026-11-10T10:00:00Z',
  target: 'button',
  text: 'Add order',
  x: 40,
} as const

function fixture() {
  const mounted = createSnapshotStore<SessionId | undefined>(session)
  const release = vi.fn()
  const beginPicking = vi.fn<() => (() => void) | undefined>(() => release)
  const state: { handle: string; ready: boolean; target: BrowserTarget | undefined } = {
    handle: 'native-orders', ready: true, target,
  }
  const page = {
    tabId,
    get handle() { return state.handle },
    get selectionReady() { return state.ready },
    getSnapshot: () => ({ ...emptyBrowserFrame(), target: state.target }),
    beginPicking,
  }
  const command = vi.fn<TauriSidebarAgent['command']>().mockResolvedValue({ status: 'cancelled' })
  const pages = new Map([[session, new Set([page])]])
  const picker = createPagePicker({ mounted }, pages, { command })
  const abort = new AbortController()
  const onPick = vi.fn<(picked: PickedElement) => void>()
  return {
    mounted, state, abort, release, beginPicking, command, onPick, picker,
    change: () => picker.pickChangeTarget(session, tabId, abort.signal, onPick),
    area: () => picker.pickArea(session, tabId, abort.signal),
    phases: () => command.mock.calls.flatMap(([_handle, request]) => request.type === 'picker' ? [request.phase] : []),
  }
}

afterEach(() => { vi.useRealTimers() })

it('acquires browser control only for the visible, available tab in the requesting conversation', async () => {
  const f = fixture()
  await expect(f.picker.pickArea(other, tabId, f.abort.signal)).resolves.toEqual({ status: 'cancelled' })
  f.mounted.set(other)
  await expect(f.picker.pickArea(other, tabId, f.abort.signal)).resolves.toEqual({ status: 'unavailable' })
  f.mounted.set(session)
  await expect(f.picker.pickArea(session, 'missing-tab', f.abort.signal)).resolves.toEqual({ status: 'unavailable' })
  f.state.ready = false
  await expect(f.change()).resolves.toBe('unavailable')
  f.state.ready = true
  f.state.target = undefined
  await expect(f.change()).resolves.toBe('unavailable')
  f.state.target = target
  f.beginPicking.mockReturnValueOnce(undefined)
  await expect(f.change()).resolves.toBe('unavailable')
  f.abort.abort()
  await expect(f.change()).resolves.toBe('cancelled')
  expect(f.beginPicking).toHaveBeenCalledTimes(1)
  expect(f.command).not.toHaveBeenCalled()
  expect(f.release).not.toHaveBeenCalled()
})

it.each([
  [null, 'unavailable'], [false, 'unavailable'], [{}, 'unavailable'],
  [{ status: 'unavailable' }, 'unavailable'], [{ status: 'sensitive' }, 'sensitive'],
  [{ status: 'cancelled' }, 'cancelled'], [{ status: 'changed' }, 'changed'],
] as const)('releases the picker after the guest responds %o', async (response, status) => {
  const f = fixture()
  f.command.mockResolvedValueOnce(response)
  await expect(f.change()).resolves.toBe(status)
  expect(f.phases()).toEqual(['start', 'cancel'])
  expect(f.release).toHaveBeenCalledOnce()
  expect(f.onPick).not.toHaveBeenCalled()
})

it('delivers one element and its validated region even if the guest repeats a selection', async () => {
  vi.useFakeTimers()
  const f = fixture()
  const selected = { ...element, selector: 'button.primary', region: [0.1, 0.2, 0.4, 0.5] }
  f.command.mockResolvedValueOnce({ status: 'picking' }).mockResolvedValueOnce(selected).mockResolvedValueOnce(selected)
  const pending = f.change()
  await vi.advanceTimersByTimeAsync(160)
  expect(f.onPick).toHaveBeenCalledExactlyOnceWith({
    title: element.title, url: element.url, text: element.text, target: element.target, capturedAt: element.capturedAt,
    selector: selected.selector, region: selected.region, x: element.x,
  })
  await vi.advanceTimersByTimeAsync(500)
  expect(f.onPick).toHaveBeenCalledTimes(1)
  expect(f.release).not.toHaveBeenCalled()
  f.abort.abort()
  await expect(pending).resolves.toBe('cancelled')
  expect(f.phases()).toEqual(['start', 'check', 'check', 'cancel'])
  const pickerCommands = f.command.mock.calls.map(([, command]) => command)
  const first = pickerCommands[0]
  if (first?.type !== 'picker') throw new Error('Expected a scoped picker request')
  for (const command of pickerCommands) {
    expect(command).toMatchObject({ type: 'picker', id: first.id, expectedUrl: url })
  }
  expect(f.release).toHaveBeenCalledOnce()
})

it.each([undefined, ''])('supports element selection without optional metadata %o', async (selector) => {
  const f = fixture()
  f.command.mockResolvedValueOnce({ ...element, selector })
  f.onPick.mockImplementationOnce(() => { f.abort.abort() })
  await expect(f.change()).resolves.toBe('cancelled')
  expect(f.onPick.mock.lastCall?.[0]).not.toHaveProperty('selector')
  expect(f.onPick.mock.lastCall?.[0]).not.toHaveProperty('region')
  expect(f.release).toHaveBeenCalledOnce()
})

it.each([
  { title: 0 }, { text: undefined }, { target: null }, { capturedAt: false },
  { url: 'https://preview.example.invalid/notes' }, { x: '40' }, { x: -1 }, { x: 101 },
  { region: null }, { region: [0, 0, 1] }, { region: [0, 0, 1, '1'] },
  { region: [0.8, 0, 0.4, 0.4] }, { region: [0, 0, 1, 1.1] },
])('withholds a selection whose guest metadata is inconsistent %o', async (fields) => {
  const f = fixture()
  f.command.mockResolvedValueOnce({ ...element, ...fields })
  await expect(f.change()).resolves.toBe('unavailable')
  expect(f.onPick).not.toHaveBeenCalled()
  expect(f.release).toHaveBeenCalledOnce()
})

it('wakes immediately when a conversation changes during the selection poll', async () => {
  vi.useFakeTimers()
  const f = fixture()
  f.command.mockResolvedValueOnce({ status: 'picking' })
  const pending = f.area()
  await vi.advanceTimersByTimeAsync(0)
  f.mounted.set(other)
  await expect(pending).resolves.toEqual({ status: 'changed' })
  expect(f.phases()).toEqual(['start', 'cancel'])
  expect(f.release).toHaveBeenCalledOnce()
})

it.each(['abort', 'navigate', 'replace', 'hide'] as const)('discards a delayed element after the tab changes: %s', async (action) => {
  const f = fixture()
  const reply = Promise.withResolvers<unknown>()
  f.command.mockReturnValueOnce(reply.promise)
  const pending = f.change()
  if (action === 'abort') f.abort.abort()
  if (action === 'navigate') f.state.target = { ...target, url: 'https://preview.example.invalid/notes' }
  if (action === 'replace') f.state.handle = 'native-replacement'
  if (action === 'hide') f.state.ready = false
  reply.resolve(element)
  await expect(pending).resolves.toBe(action === 'abort' ? 'cancelled' : 'changed')
  expect(f.onPick).not.toHaveBeenCalled()
  expect(f.command.mock.calls.every(([handle]) => handle === 'native-orders')).toBe(true)
  expect(f.release).toHaveBeenCalledOnce()
})

it('captures the selected area from the same guest and clears its selection overlay', async () => {
  const f = fixture()
  f.command.mockResolvedValueOnce({ status: 'selected' }).mockResolvedValueOnce({ status: 'captured', image: 'cG5n' })
  await expect(f.area()).resolves.toEqual({ status: 'captured', image: 'cG5n' })
  expect(f.phases()).toEqual(['start', 'capture', 'cancel'])
  expect(f.command.mock.calls.every(([, command]) => command.type === 'picker' && command.mode === 'area')).toBe(true)
  expect(f.release).toHaveBeenCalledOnce()
})

it.each([
  [undefined, 'unavailable'], [null, 'unavailable'], ['none', 'unavailable'], [{}, 'unavailable'],
  [{ status: 'captured' }, 'unavailable'], [{ status: 'captured', image: false }, 'unavailable'],
  [{ status: 'captured', image: '' }, 'unavailable'],
  [{ status: 'cancelled' }, 'cancelled'], [{ status: 'changed' }, 'changed'], [{ status: 'sensitive' }, 'sensitive'],
] as const)('handles area capture reply %o without exposing an unusable screenshot', async (response, status) => {
  const f = fixture()
  f.command.mockResolvedValueOnce({ status: 'selected' }).mockResolvedValueOnce(response)
  await expect(f.area()).resolves.toEqual({ status })
  expect(f.phases()).toEqual(['start', 'capture', 'cancel'])
  expect(f.release).toHaveBeenCalledOnce()
})

it.each(['aborted', 'moved'] as const)('withholds a captured area after the selection was %s', async (reason) => {
  const f = fixture()
  const capture = Promise.withResolvers<unknown>()
  f.command.mockResolvedValueOnce({ status: 'selected' }).mockReturnValueOnce(capture.promise)
  const pending = f.area()
  await vi.waitFor(() => { expect(f.phases()).toEqual(['start', 'capture']) })
  if (reason === 'aborted') f.abort.abort()
  else f.mounted.set(other)
  capture.resolve({ status: 'captured', image: 'cG5n' })
  await expect(pending).resolves.toEqual({ status: reason === 'aborted' ? 'cancelled' : 'changed' })
  expect(f.release).toHaveBeenCalledOnce()
})

it.each([false, true])('releases browser control when the native transport exits, aborted: %s', async (cancelled) => {
  const f = fixture()
  f.command.mockImplementationOnce(async () => {
    if (cancelled) f.abort.abort()
    throw new Error('Native view unavailable')
  }).mockRejectedValueOnce(new Error('Native view already closed'))
  await expect(f.change()).resolves.toBe(cancelled ? 'cancelled' : 'unavailable')
  expect(f.phases()).toEqual(['start', 'cancel'])
  expect(f.release).toHaveBeenCalledOnce()
})
