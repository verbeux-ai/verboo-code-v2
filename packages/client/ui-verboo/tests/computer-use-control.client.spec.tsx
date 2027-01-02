// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-ui-renderer/src/client/bind.ts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ComputerUseState } from '@deepseek-ai/dsh-client-external-links/client'
import type { ComputerUseSnapshot } from '../src/client/computer-use.ts'
import { ComputerUseControl, shortcutLabel, type ComputerUseControlProps } from '../src/client/ComputerUseControl.tsx'
import { en } from '../src/client/locales.ts'
import { t } from './cloud-fixture.client.ts'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const on: ComputerUseState = {
  supported: true, on: true, shortcut: 'ctrl+space', shortcuts: ['ctrl+space', 'alt+space'], stop: 'escape', shortcutTaken: false,
  captureAllowed: true, inputAllowed: true, balloons: true,
}

function show(native: ComputerUseState | null, failed = false) {
  const store = createSnapshotStore<ComputerUseSnapshot>({ native, failed })
  const computer = { refresh: vi.fn(), set: vi.fn(), setShortcut: vi.fn(), requestPermission: vi.fn(), toggleBar: vi.fn() }
  const props = { t, computer, useComputerUse: bindSnapshotSelector(store) } as Partial<ComputerUseControlProps> as ComputerUseControlProps
  return { ...render(<ComputerUseControl {...props} />), computer, store }
}
const open = (label: string) => { fireEvent.click(screen.getByRole('button', { name: label })) }
const press = (name: string) => { fireEvent.click(screen.getByRole('button', { name })) }

it('is absent where the system has no computer control', () => {
  expect(show(null).container.childElementCount).toBe(0)
})

it('offers only the switch while control is off', () => {
  const { computer } = show({ ...on, on: false, captureAllowed: false, inputAllowed: false })
  expect(screen.queryByRole('dialog')).toBeNull()
  open(en.computerOff)
  expect(computer.refresh).toHaveBeenCalledOnce()
  expect(screen.queryByText(en.computerShortcut)).toBeNull()
  expect(screen.queryByRole('button', { name: en.computerPermit })).toBeNull()
  fireEvent.click(screen.getByRole('switch', { name: en.computerTitle }))
  expect(computer.set).toHaveBeenCalledExactlyOnceWith(true)
})

it('asks for each permission that macOS still keeps and reads them again on return', () => {
  const { computer } = show({ ...on, captureAllowed: false, inputAllowed: false })
  open(en.computerOn)
  const permits = screen.getAllByRole('button', { name: en.computerPermit })
  for (const permit of permits) fireEvent.click(permit)
  expect(computer.requestPermission.mock.calls).toEqual([['capture'], ['input']])
  fireEvent.focus(window)
  expect(computer.refresh).toHaveBeenCalledTimes(2)
})

it('opens the bar and changes its shortcut', () => {
  const { computer } = show({ ...on, shortcutTaken: true }, true)
  open(en.computerOn)
  expect(screen.getByRole('status').textContent).toBe(en.computerShortcutTaken)
  expect(screen.getByRole('alert').textContent).toBe(en.computerFailed)
  fireEvent.change(screen.getByRole('combobox', { name: en.computerShortcut }), { target: { value: 'alt+space' } })
  expect(computer.setShortcut).toHaveBeenCalledExactlyOnceWith('alt+space')
  press(en.computerBarOpen)
  expect(computer.toggleBar).toHaveBeenCalledOnce()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('closes with Escape without stopping the conversation', () => {
  show(on)
  const outside = vi.fn()
  document.addEventListener('keydown', outside)
  open(en.computerOn)
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'a' })
  expect(screen.queryByRole('dialog')).not.toBeNull()
  outside.mockClear()
  fireEvent.keyDown(document.body, { key: 'Escape' })
  document.removeEventListener('keydown', outside)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(outside).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: en.computerOn }))
})

it('writes shortcuts the way each system does', () => {
  expect(shortcutLabel('ctrl+shift+space', true, 'Space')).toBe('⌃ ⇧ Space')
  expect(shortcutLabel('ctrl+alt+space', false, 'Space')).toBe('Ctrl + Alt + Space')
  expect(shortcutLabel('ctrl+k', false, 'Space')).toBe('Ctrl + k')
})

it('asks once for a shared screen and tells where it is stopped', () => {
  const { computer } = show({ ...on, shortcuts: [], stop: 'desktop', captureAllowed: false, inputAllowed: false })
  open(en.computerOn)
  expect(screen.getByText(en.computerShare)).toBeTruthy()
  expect(screen.getByText(en.computerShareHint)).toBeTruthy()
  expect(screen.queryByText(en.computerInput)).toBeNull()
  expect(screen.queryByText(en.computerShortcut)).toBeNull()
  expect(screen.getByText(en.computerStopDesktop)).toBeTruthy()
  press(en.computerPermit)
  expect(computer.requestPermission).toHaveBeenCalledExactlyOnceWith('capture')
})
