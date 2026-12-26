// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { MainPanelId, PanelInfo } from '@deepseek-ai/dsh-client-ui-layout/client'
import { afterEach, expect, it, vi } from 'vitest'
import { WindowHeader } from '../src/client/WindowHeader.tsx'
import { en } from '../src/client/locales.ts'
import { snapshotOf } from './cloud-fixture.client.ts'

afterEach(cleanup)

const messages: Readonly<Record<string, string>> = en
const t = (key: string) => messages[key] ?? key

it('owns chat controls in the native header and omits the sidebar toggle on global pages', () => {
  const toggleSidebar = vi.fn()
  const startSession = vi.fn()
  const openNavigationSearch = vi.fn()
  const setConversationHeader = vi.fn()
  const panel: PanelInfo = { activePanelId: null }
  const usePanelInfo = <T,>(select: (state: PanelInfo) => T): T => select(panel)
  const cloud = snapshotOf()
  const toggleCloud = vi.fn()
  const props = { t, usePanelInfo, toggleSidebar, startSession, openNavigationSearch, setConversationHeader, renderSlot: vi.fn(() => null),
    useCloud: <T,>(select: (state: typeof cloud) => T): T => select(cloud), toggleCloud, openCloud: vi.fn() }
  const view = render(<WindowHeader {...props} titlebar="overlay" sidebarCollapsed={false} />)
  expect(setConversationHeader).toHaveBeenCalledWith(view.container.querySelector('[data-verboo-window-header-outlet]'))
  expect(props.renderSlot).toHaveBeenCalledWith('shell.header.rightbar', {})
  const collapse = screen.getByRole('button', { name: en.collapse })
  expect(collapse.getAttribute('aria-expanded')).toBe('true')
  expect(screen.queryByRole('button', { name: en.newTask })).toBeNull()
  expect(screen.queryByRole('button', { name: en.searchShort })).toBeNull()
  fireEvent.click(collapse)
  expect(toggleSidebar).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: en.cloudMode }))
  expect(toggleCloud).toHaveBeenCalledOnce()

  view.rerender(<WindowHeader {...props} titlebar="overlay" sidebarCollapsed />)
  expect(screen.getByRole('button', { name: en.expand })).toBe(collapse)
  fireEvent.click(screen.getByRole('button', { name: en.searchShort }))
  expect(openNavigationSearch).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: en.searchShort }))
  fireEvent.click(screen.getByRole('button', { name: en.newTask }))
  expect(startSession).toHaveBeenCalledOnce()
  const preferences: PanelInfo = { activePanelId: 'verboo.preferences' as MainPanelId }
  view.rerender(<WindowHeader {...props} titlebar="native" sidebarCollapsed
    usePanelInfo={select => select(preferences)} />)
  expect(setConversationHeader).toHaveBeenLastCalledWith(null)
  expect(screen.queryByRole('button', { name: en.expand })).toBeNull()
  expect(screen.queryByRole('button', { name: en.cloudMode })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.newTask }))
  expect(toggleSidebar).toHaveBeenCalledOnce()
  expect(startSession).toHaveBeenCalledTimes(2)

  view.rerender(<WindowHeader {...props} titlebar="native" sidebarCollapsed />)
  expect(screen.getByRole('button', { name: en.expand })).toBeDefined()
})
