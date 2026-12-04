// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WindowZoom } from '../src/client/WindowZoom.tsx'
import { en } from '../src/client/locales.ts'

const messages: Readonly<Record<string, string>> = en
const translate = (key: string) => messages[key] ?? key

afterEach(() => {
  cleanup()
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
