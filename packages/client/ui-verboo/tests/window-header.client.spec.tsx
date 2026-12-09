// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { MainPanelId, PanelInfo } from '@deepseek-ai/dsh-client-ui-layout/client'
import { afterEach, expect, it, vi } from 'vitest'
import { WindowHeader } from '../src/client/WindowHeader.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const messages: Readonly<Record<string, string>> = en
const t = (key: string) => messages[key] ?? key

it('owns chat controls in the native header and closes the narrow drawer on new conversation', () => {
  const toggleSidebar = vi.fn()
  const startSession = vi.fn()
  const openNavigationSearch = vi.fn()
  const setConversationHeader = vi.fn()
  const panel: PanelInfo = { activePanelId: null }
  const usePanelInfo = <T,>(select: (state: PanelInfo) => T): T => select(panel)
  const props = { t, usePanelInfo, toggleSidebar, startSession, openNavigationSearch, setConversationHeader, renderSlot: vi.fn(() => null) }
  const view = render(<WindowHeader {...props} titlebar="overlay" drawer={false} sidebarCollapsed={false} />)
  expect(setConversationHeader).toHaveBeenCalledWith(view.container.querySelector('[data-verboo-window-header-outlet]'))
  expect(props.renderSlot).toHaveBeenCalledWith('shell.header.rightbar', {})
  const collapse = screen.getByRole('button', { name: en.collapse })
  expect(collapse.getAttribute('aria-expanded')).toBe('true')
  expect(screen.queryByRole('button', { name: en.newTask })).toBeNull()
  expect(screen.queryByRole('button', { name: en.searchShort })).toBeNull()
  fireEvent.click(collapse)
  expect(toggleSidebar).toHaveBeenCalledOnce()

  view.rerender(<WindowHeader {...props} titlebar="overlay" drawer={false} sidebarCollapsed />)
  expect(screen.getByRole('button', { name: en.expand })).toBe(collapse)
  fireEvent.click(screen.getByRole('button', { name: en.searchShort }))
  expect(openNavigationSearch).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: en.searchShort }))
  fireEvent.click(screen.getByRole('button', { name: en.newTask }))
  expect(startSession).toHaveBeenCalledOnce()
  const preferences: PanelInfo = { activePanelId: 'verboo.preferences' as MainPanelId }
  view.rerender(<WindowHeader {...props} titlebar="native" drawer sidebarCollapsed
    usePanelInfo={select => select(preferences)} />)
  expect(setConversationHeader).toHaveBeenLastCalledWith(null)
  expect(screen.getByRole('button', { name: en.expand }).getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(screen.getByRole('button', { name: en.newTask }))
  expect(toggleSidebar).toHaveBeenCalledOnce()
  expect(startSession).toHaveBeenCalledTimes(2)

  view.rerender(<WindowHeader {...props} titlebar="native" drawer sidebarCollapsed={false}
    usePanelInfo={select => select(preferences)} />)
  fireEvent.click(screen.getByRole('button', { name: en.newTask }))
  expect(toggleSidebar).toHaveBeenCalledTimes(2)
  expect(startSession).toHaveBeenCalledTimes(3)
  view.rerender(<WindowHeader {...props} titlebar="native" drawer={false} sidebarCollapsed />)
  expect(screen.getByRole('button', { name: en.expand })).toBeDefined()
})
