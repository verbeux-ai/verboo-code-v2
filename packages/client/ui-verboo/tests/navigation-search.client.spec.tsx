// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { NavigationSearch, type NavigationResult } from '../src/client/NavigationSearch.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

it('searches projects and conversations, wraps selection and keeps focus while choosing', () => {
  const t = makeTranslate(en)
  const onClose = vi.fn()
  const run = vi.fn()
  const results: NavigationResult[] = [
    { id: 'new', title: 'New conversation', icon: 'square-pen', run: vi.fn() },
    { id: 'session:one', title: 'Review the project', icon: 'message-square', run: vi.fn() },
    { id: 'project:one', title: 'Verboo Code', icon: 'folder-closed', run },
  ]
  const view = render(<NavigationSearch open={false} t={t} results={results} onClose={onClose} />)
  view.rerender(<NavigationSearch open t={t} results={results} onClose={onClose} />)
  const input = screen.getByRole('combobox', { name: en.navSearch })
  const conversation = screen.getByRole('option', { name: 'Review the project' })
  const scrollIntoView = vi.fn()
  const create = screen.getByRole('option', { name: 'New conversation' })
  Object.defineProperty(conversation, 'scrollIntoView', { value: scrollIntoView })
  Object.defineProperty(create, 'scrollIntoView', { value: vi.fn() })
  expect(screen.queryByRole('option', { name: 'Verboo Code' })).toBeNull()
  fireEvent.keyDown(input, { key: 'ArrowUp' })
  expect(conversation.getAttribute('aria-selected')).toBe('true')
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  fireEvent.keyDown(input, { key: 'Tab' })
  expect(create.getAttribute('aria-selected')).toBe('true')

  fireEvent.change(input, { target: { value: 'code verboo' } })
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  expect(onClose).not.toHaveBeenCalled()
  const project = screen.getByRole('option', { name: 'Verboo Code' })
  const mouseDown = createEvent.mouseDown(project)
  fireEvent(project, mouseDown)
  expect(mouseDown.defaultPrevented).toBe(true)
  fireEvent.click(project)
  expect(onClose).toHaveBeenCalledOnce()
  expect(run).toHaveBeenCalledOnce()

  fireEvent.change(input, { target: { value: 'missing' } })
  expect(screen.getByRole('status').textContent).toBe(en.navNoResults)
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onClose).toHaveBeenCalledOnce()
  fireEvent.change(input, { target: { value: 'Verboo' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onClose).toHaveBeenCalledTimes(2)
  expect(run).toHaveBeenCalledTimes(2)
})
