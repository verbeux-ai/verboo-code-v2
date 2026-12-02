// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { DesktopQuitHold, QuitHold, QUIT_CONFIRM_MS } from '../src/client/QuitHold.tsx'
import { pt } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })
function setup(mac = true) {
  vi.useFakeTimers()
  const quit = vi.fn().mockResolvedValue(undefined)
  const copy: Readonly<Record<string, string>> = pt
  render(<QuitHold mac={mac} quit={quit} t={(key, values) =>
    (copy[key] ?? key).replace('{shortcut}', typeof values?.shortcut === 'string' ? values.shortcut : '')} />)
  return { quit, modifier: mac ? { metaKey: true } : { ctrlKey: true } }
}

it.each([true, false])('requires two distinct presses with mac=%s', (mac) => {
  const { quit, modifier } = setup(mac)
  fireEvent.keyDown(window, { code: 'KeyQ', key: 'q', ...modifier })
  expect(screen.getByRole('status').textContent).toContain(mac ? '⌘Q' : 'Ctrl+Q')
  fireEvent.keyDown(window, { code: 'KeyQ', key: 'q', repeat: true, ...modifier })
  expect(quit).not.toHaveBeenCalled()
  fireEvent.keyUp(window, { code: 'KeyQ', key: 'q', ...modifier })
  expect(screen.getByRole('status')).toBeTruthy()
  fireEvent.keyDown(window, { code: 'KeyQ', key: 'q', ...modifier })
  expect(quit).toHaveBeenCalledTimes(1)
  fireEvent.keyUp(window, { code: 'KeyQ', key: 'q', ...modifier })
  fireEvent.keyDown(window, { code: 'KeyQ', key: 'q', ...modifier })
  expect(quit).toHaveBeenCalledTimes(1)
})

it.each(['timeout', 'blur', 'escape'])('cancels confirmation on %s', (reason) => {
  const { quit, modifier } = setup()
  fireEvent.keyDown(window, { code: 'KeyQ', key: 'q', ...modifier })
  fireEvent.keyUp(window, { code: 'KeyQ', key: 'q', ...modifier })
  if (reason === 'timeout') act(() => { vi.advanceTimersByTime(QUIT_CONFIRM_MS) })
  if (reason === 'blur') fireEvent.blur(window)
  if (reason === 'escape') fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.queryByRole('status')).toBeNull()
  fireEvent.keyDown(window, { code: 'KeyQ', key: 'q', ...modifier })
  expect(quit).not.toHaveBeenCalled()
  expect(screen.getByRole('status')).toBeTruthy()
})

it('ignores unrelated combinations and key repeats', () => {
  const { quit } = setup()
  fireEvent.keyDown(window, { code: 'KeyQ', ctrlKey: true })
  fireEvent.keyDown(window, { code: 'KeyQ', metaKey: true, shiftKey: true })
  fireEvent.keyDown(window, { code: 'KeyQ', metaKey: true, repeat: true })
  expect(quit).not.toHaveBeenCalled()
  expect(screen.queryByRole('status')).toBeNull()
})

it.each([true, false])('releases the held shortcut only for its key or modifier with mac=%s', (mac) => {
  const { quit, modifier } = setup(mac)
  const shortcut = { code: 'KeyQ', key: 'q', ...modifier }
  fireEvent.keyDown(window, shortcut)
  fireEvent.keyUp(window, { code: 'KeyA', key: 'a' })
  fireEvent.keyDown(window, shortcut)
  expect(quit).not.toHaveBeenCalled()
  fireEvent.keyUp(window, { key: mac ? 'Meta' : 'Control' })
  fireEvent.keyDown(window, shortcut)
  expect(quit).toHaveBeenCalledOnce()
})

it('cancels an armed quit gesture when the desktop window becomes hidden', () => {
  const { quit, modifier } = setup(false)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const shortcut = { code: 'KeyQ', key: 'q', ...modifier }
  fireEvent.keyDown(window, shortcut)
  fireEvent.keyUp(window, shortcut)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(screen.getByRole('status')).toBeTruthy()
  hidden.mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  expect(screen.queryByRole('status')).toBeNull()
  fireEvent.keyDown(window, shortcut)
  expect(quit).not.toHaveBeenCalled()
})

it('binds the quit gesture only when the native Desktop bridge supplies it', async () => {
  const copy: Readonly<Record<string, string>> = pt
  const quit = vi.fn().mockResolvedValue(undefined)
  const view = render(<DesktopQuitHold t={key => copy[key] ?? key} />)
  const shortcut = { code: 'KeyQ', key: 'q', ctrlKey: true }
  fireEvent.keyDown(window, shortcut)
  expect(screen.queryByRole('status')).toBeNull()
  vi.stubGlobal('__VERBOO_DESKTOP__', { framework: 'tauri', protocolVersion: 1, quit })
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
  view.rerender(<DesktopQuitHold t={key => copy[key] ?? key} />)
  fireEvent.keyDown(window, shortcut)
  expect(screen.getByRole('status')).toBeTruthy()
  fireEvent.keyUp(window, shortcut)
  fireEvent.keyDown(window, shortcut)
  await act(async () => {})
  expect(quit).toHaveBeenCalledOnce()
})

it('shows an error and allows retry after quit fails', async () => {
  const { quit, modifier } = setup()
  quit.mockRejectedValueOnce(new Error('failed'))
  fireEvent.keyDown(window, { code: 'KeyQ', key: 'q', ...modifier })
  fireEvent.keyUp(window, { code: 'KeyQ', key: 'q', ...modifier })
  fireEvent.keyDown(window, { code: 'KeyQ', key: 'q', ...modifier })
  await act(async () => {})
  expect(screen.getByRole('alert')).toBeTruthy()
  fireEvent.keyUp(window, { code: 'KeyQ', key: 'q', ...modifier })
  fireEvent.keyDown(window, { code: 'KeyQ', key: 'q', ...modifier })
  expect(screen.getByRole('status')).toBeTruthy()
})


it('allows another quit gesture after the native request was acknowledged and the user stayed', async () => {
  const { quit, modifier } = setup()
  fireEvent.keyDown(window, { code: 'KeyQ', key: 'q', ...modifier })
  fireEvent.keyUp(window, { code: 'KeyQ', key: 'q', ...modifier })
  fireEvent.keyDown(window, { code: 'KeyQ', key: 'q', ...modifier })
  await act(async () => {})
  fireEvent.keyUp(window, { code: 'KeyQ', key: 'q', ...modifier })
  fireEvent.keyDown(window, { code: 'KeyQ', key: 'q', ...modifier })
  fireEvent.keyUp(window, { code: 'KeyQ', key: 'q', ...modifier })
  fireEvent.keyDown(window, { code: 'KeyQ', key: 'q', ...modifier })
  expect(quit).toHaveBeenCalledTimes(2)
})
