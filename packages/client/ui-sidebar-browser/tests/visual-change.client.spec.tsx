// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import { BrowserChangeRequest } from '../src/client/view/BrowserChangeRequest.tsx'

afterEach(cleanup)

const translate: TranslateNS<'sidebarBrowser'> = key => key
const element = {
  title: 'Test page', url: 'https://example.test', capturedAt: '2026-11-28T00:00:00Z',
  target: 'button#review', selector: '#review', text: 'Review', x: 32,
}

it('offers one natural-language input and adds only a nonempty instruction', () => {
  const add = vi.fn(() => true)
  render(<BrowserChangeRequest element={element} t={translate} onCancel={vi.fn()} onAdd={add} />)
  const input = screen.getByRole('textbox', { name: 'change.describe' })
  const submit = screen.getByRole('button', { name: 'change.add' }) as HTMLButtonElement

  expect(screen.getAllByRole('textbox')).toEqual([input])
  expect(screen.queryByText('#review')).toBeNull()
  expect(document.activeElement).toBe(input)
  expect(submit.disabled).toBe(true)
  fireEvent.change(input, { target: { value: '   ' } })
  expect(submit.disabled).toBe(true)
  fireEvent.change(input, { target: { value: '  Make this button easier to find. ' } })
  expect(add).not.toHaveBeenCalled()
  fireEvent.click(submit)
  expect(add).toHaveBeenCalledExactlyOnceWith('Make this button easier to find.')
})

it('keeps the instruction when adding fails and cancels through Escape', () => {
  const cancel = vi.fn()
  render(<BrowserChangeRequest element={{ ...element, text: '' }} t={translate} onCancel={cancel} onAdd={() => false} />)
  expect(screen.getByText('Test page')).toBeTruthy()
  const input = screen.getByRole('textbox', { name: 'change.describe' }) as HTMLTextAreaElement
  fireEvent.change(input, { target: { value: 'Move the action higher on the page.' } })
  fireEvent.click(screen.getByRole('button', { name: 'change.add' }))
  expect(screen.getByRole('alert').textContent).toBe('change.add-failed')
  expect(input.value).toBe('Move the action higher on the page.')
  fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
  expect(cancel).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: 'Move the primary action.' } })
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(cancel).toHaveBeenCalledOnce()
})

it('queues on Enter and inserts a newline at the cursor on Ctrl+Enter or Alt+Enter', () => {
  const add = vi.fn(() => true)
  render(<BrowserChangeRequest element={element} t={translate} onCancel={vi.fn()} onAdd={add} />)
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'change.describe' })

  fireEvent.change(input, { target: { value: 'FirstSecond' } })
  input.setSelectionRange(5, 5)
  fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true })
  input.setSelectionRange(input.value.length, input.value.length)
  fireEvent.keyDown(input, { key: 'Enter', altKey: true })
  expect(input.value).toBe('First\nSecond\n')
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  expect(add).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(add).toHaveBeenCalledExactlyOnceWith('First\nSecond')
})
