// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WindowZoom } from '../src/client/WindowZoom.tsx'
import { en } from '../src/client/locales.ts'

const messages: Readonly<Record<string, string>> = en
const translate = (key: string) => messages[key] ?? key

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('uses the saved level, queues repeated shortcuts, and offers a temporary reset control', async () => {
  vi.useFakeTimers()
  const zoom = { read: vi.fn().mockResolvedValue(120), set: vi.fn().mockResolvedValue(undefined) }
  vi.stubGlobal('__VERBOO_DESKTOP__', { zoom })
  render(<WindowZoom t={translate} />)
  expect(screen.queryByRole('group', { name: 'App zoom' })).toBeNull()
  await act(async () => {
    expect(fireEvent.keyDown(window, { key: '+', shiftKey: true, ctrlKey: true })).toBe(false)
    fireEvent.keyDown(window, { key: '=', ctrlKey: true })
    fireEvent.keyDown(window, { key: '-', ctrlKey: true })
    fireEvent.keyDown(window, { key: '-', ctrlKey: true, altKey: true })
  })
  expect(zoom.set.mock.calls).toEqual([[130], [140], [130]])
  expect(screen.getByRole('status').textContent).toBe('130%')
  const controls = screen.getByRole('group', { name: 'App zoom' })
  fireEvent.mouseEnter(controls)
  act(() => { vi.advanceTimersByTime(2600) })
  expect(screen.getByRole('status').textContent).toBe('130%')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reset' })) })
  expect(zoom.set).toHaveBeenLastCalledWith(100)
  expect(screen.getByRole('status').textContent).toBe('100%')
  fireEvent.mouseLeave(controls)
  act(() => { vi.advanceTimersByTime(2600) })
  expect(screen.queryByRole('group', { name: 'App zoom' })).toBeNull()
})

it('keeps browser keyboard shortcuts when the desktop zoom bridge is absent', () => {
  render(<WindowZoom t={translate} />)
  expect(fireEvent.keyDown(window, { key: '+', ctrlKey: true })).toBe(true)
  expect(screen.queryByRole('group')).toBeNull()
})

it('honors the Mac modifier, clamps the limits, and handles a failed zoom without changing the displayed level', async () => {
  vi.useFakeTimers()
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
  const zoom = { read: vi.fn().mockResolvedValue(295), set: vi.fn().mockResolvedValue(undefined) }
  vi.stubGlobal('__VERBOO_DESKTOP__', { zoom })
  const view = render(<WindowZoom t={translate} />)
  await act(async () => {
    expect(fireEvent.keyDown(window, { key: '+', ctrlKey: true })).toBe(true)
    expect(fireEvent.keyDown(window, { key: '+', metaKey: true, ctrlKey: true })).toBe(true)
    expect(fireEvent.keyDown(window, { key: '+', metaKey: true, isComposing: true })).toBe(true)
    expect(fireEvent.keyDown(window, { key: '=', metaKey: true, shiftKey: true })).toBe(true)
    expect(fireEvent.keyDown(window, { key: 'p', metaKey: true })).toBe(true)
    fireEvent.keyDown(window, { code: 'NumpadAdd', metaKey: true })
    fireEvent.keyDown(window, { code: 'NumpadAdd', metaKey: true })
  })
  expect(zoom.set).toHaveBeenCalledExactlyOnceWith(300)
  const out = () => screen.getByRole<HTMLButtonElement>('button', { name: en.windowZoomOut })
  const reset = () => screen.getByRole<HTMLButtonElement>('button', { name: en.windowZoomReset })
  expect(screen.getByRole<HTMLButtonElement>('button', { name: en.windowZoomIn }).disabled).toBe(true)

  zoom.set.mockRejectedValueOnce(new Error('Webview rejected zoom'))
  await act(async () => { fireEvent.click(out()) })
  expect(screen.getByRole('status').textContent).toBe('300%')
  expect(screen.getByRole('alert').textContent).toBe(en.windowZoomFailed)
  await act(async () => { fireEvent.keyDown(window, { code: 'Numpad0', metaKey: true }) })
  expect(reset().disabled).toBe(true)
  expect(screen.queryByRole('alert')).toBeNull()
  await act(async () => {
    for (let i = 0; i < 6; i++) fireEvent.keyDown(window, { code: 'NumpadSubtract', metaKey: true })
  })
  expect(out().disabled).toBe(true)
  expect(screen.getByRole('status').textContent).toBe('50%')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.windowZoomIn })) })
  expect(screen.getByRole('status').textContent).toBe('60%')
  fireEvent.focus(out())
  fireEvent.blur(out(), { relatedTarget: reset() })
  act(() => { vi.advanceTimersByTime(2600) })
  expect(screen.getByRole('group')).toBeTruthy()
  fireEvent.blur(reset(), { relatedTarget: document.body })
  act(() => { vi.advanceTimersByTime(2600) })
  expect(screen.queryByRole('group')).toBeNull()
  view.unmount()
  expect(fireEvent.keyDown(window, { key: '+', metaKey: true })).toBe(true)
})

it('allows zoom after a failed initial read and ignores queued commands after unmount', async () => {
  const first = Promise.withResolvers<undefined>()
  const zoom = { read: vi.fn().mockRejectedValue(new Error('Read unavailable')), set: vi.fn(() => first.promise) }
  vi.stubGlobal('__VERBOO_DESKTOP__', { zoom })
  const view = render(<WindowZoom t={translate} />)
  await act(async () => {
    fireEvent.keyDown(window, { key: '=', ctrlKey: true })
    fireEvent.keyDown(window, { key: '0', ctrlKey: true })
  })
  expect(zoom.set).toHaveBeenCalledExactlyOnceWith(110)
  view.unmount()
  await act(async () => { first.resolve(undefined) })
  expect(zoom.set).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('group')).toBeNull()
})

it('drops a late initial read and a late failure from a disposed zoom control', async () => {
  const firstRead = Promise.withResolvers<number>()
  const oldZoom = { read: vi.fn(() => firstRead.promise), set: vi.fn() }
  vi.stubGlobal('__VERBOO_DESKTOP__', { zoom: oldZoom })
  const first = render(<WindowZoom t={translate} />)
  first.unmount()
  await act(async () => { firstRead.resolve(180) })
  expect(oldZoom.set).not.toHaveBeenCalled()

  const write = Promise.withResolvers<undefined>()
  const zoom = { read: vi.fn().mockResolvedValue(100), set: vi.fn(() => write.promise) }
  vi.stubGlobal('__VERBOO_DESKTOP__', { zoom })
  const second = render(<WindowZoom t={translate} />)
  await act(async () => { fireEvent.keyDown(window, { key: '=', ctrlKey: true }) })
  expect(zoom.set).toHaveBeenCalledExactlyOnceWith(110)
  second.unmount()
  await act(async () => { write.reject(new Error('Window closed')) })
  expect(screen.queryByRole('alert')).toBeNull()
})
