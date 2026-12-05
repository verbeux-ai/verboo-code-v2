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
  const setConversationHeader = vi.fn()
  const panel: PanelInfo = { activePanelId: null }
  const usePanelInfo = <T,>(select: (state: PanelInfo) => T): T => select(panel)
  const props = { t, usePanelInfo, toggleSidebar, startSession, setConversationHeader }
  const view = render(<WindowHeader {...props} titlebar="overlay" drawer={false} sidebarCollapsed={false} />)
  expect(setConversationHeader).toHaveBeenCalledWith(view.container.querySelector('[data-verboo-window-conversation]'))
  expect(view.container.querySelector('[data-verboo-window-bar]')?.getAttribute('data-sidebar-docked')).toBe('true')
  const collapse = screen.getByRole('button', { name: en.collapse })
  expect(collapse.getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(collapse)
  fireEvent.click(screen.getByRole('button', { name: en.newTask }))
  expect(toggleSidebar).toHaveBeenCalledOnce()
  expect(startSession).toHaveBeenCalledOnce()

  view.rerender(<WindowHeader {...props} titlebar="overlay" drawer sidebarCollapsed={false} />)
  fireEvent.click(screen.getByRole('button', { name: en.newTask }))
  expect(toggleSidebar).toHaveBeenCalledTimes(2)
  expect(startSession).toHaveBeenCalledTimes(2)

  const preferences: PanelInfo = { activePanelId: 'verboo.preferences' as MainPanelId }
  view.rerender(<WindowHeader {...props} titlebar="native" drawer sidebarCollapsed
    usePanelInfo={select => select(preferences)} />)
  expect(setConversationHeader).toHaveBeenLastCalledWith(null)
  expect(view.container.querySelector('[data-verboo-window-bar]')?.hasAttribute('data-sidebar-docked')).toBe(false)
  expect(screen.getByRole('button', { name: en.expand }).getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(screen.getByRole('button', { name: en.newTask }))
  expect(toggleSidebar).toHaveBeenCalledTimes(2)
  expect(startSession).toHaveBeenCalledTimes(3)

  view.rerender(<WindowHeader {...props} titlebar="native" drawer={false} sidebarCollapsed />)
  expect(screen.getByRole('button', { name: en.expand })).toBeDefined()
})
