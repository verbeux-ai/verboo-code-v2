// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { AccountMenu } from '../src/client/Sidebar.tsx'
import { pt } from '../src/client/locales.ts'
import { railPopupRect } from '../src/client/rail-popup.ts'

afterEach(() => { cleanup() })
const t = (key: string) => (pt as Record<string, string>)[key] ?? key
const outside = { openSupport: vi.fn(), help: vi.fn() }

it.each([true, false])('opens account navigation from the sidebar, wide=%s', (wide) => {
  const go = vi.fn()
  render(<AccountMenu name="Savas" wide={wide} selected={null} go={go} {...outside} t={t} />)
  const trigger = screen.getByRole('button', { name: pt.account })
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(trigger)
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(screen.getByRole('menuitem', { name: pt.analytics }))
  expect(go).toHaveBeenCalledWith('verboo.analytics')
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('menuitem', { name: pt.preferences }))
  expect(go).toHaveBeenLastCalledWith('verboo.preferences')
})

it('opens My plan from the account menu', () => {
  const go = vi.fn()
  render(<AccountMenu name="Savas" wide selected={null} go={go} {...outside} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: pt.account }))
  fireEvent.click(screen.getByRole('menuitem', { name: pt.plan }))
  expect(go).toHaveBeenCalledWith('verboo.plan')
})

it('offers support and documentation under Help, even without a signed-in account', () => {
  const support = vi.fn()
  const help = vi.fn()
  render(<AccountMenu name={null} wide={false} selected={null} go={vi.fn()} openSupport={support} help={help} t={t} />)
  const trigger = screen.getByRole('button', { name: pt.account })
  fireEvent.click(trigger)
  const items = within(screen.getByRole('menu')).getAllByRole('menuitem')
  expect(items.map(item => item.textContent)).toEqual([pt.preferences, pt.analytics, pt.plan, pt.helpMenu])
  const glyphs = items.map(item => item.querySelector('svg')!)
  expect(new Set(glyphs.map(glyph => glyph.getAttribute('width')))).toEqual(new Set(['16']))
  expect(new Set(glyphs.map(glyph => glyph.innerHTML)).size).toBe(glyphs.length)
  fireEvent.click(screen.getByRole('menuitem', { name: pt.helpMenu }))
  fireEvent.click(screen.getByRole('menuitem', { name: pt.helpCenter }))
  expect(support).toHaveBeenCalledOnce()
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('menuitem', { name: pt.helpMenu }))
  fireEvent.click(screen.getByRole('menuitem', { name: pt.documentation }))
  expect(help).toHaveBeenCalledOnce()
})

it('opens inside the panel beside the icon rail instead of over its edge', () => {
  expect(railPopupRect({ current: null })).toBeNull()
  const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('[data-verboo-rail]')) return new DOMRect(0, 0, 52, 700)
    return this.getAttribute('aria-haspopup') === 'menu' ? new DOMRect(7, 100, 38, 40) : new DOMRect()
  })
  try {
    const menu = <AccountMenu name="Savas" wide={false} selected={null} go={vi.fn()} {...outside} t={t} />
    const left = () => {
      fireEvent.click(screen.getByRole('button', { name: pt.account }))
      return screen.getByRole('menu').style.left
    }
    const rail = render(<div data-verboo-rail>{menu}</div>)
    expect(left()).toBe('64px')
    rail.unmount()
    render(menu)
    expect(left()).toBe('49px')
  } finally {
    rects.mockRestore()
  }
})

it('dismisses the account menu with Escape', () => {
  const go = vi.fn()
  render(<AccountMenu name="Savas" wide selected={null} go={go} {...outside} t={t} />)
  const trigger = screen.getByRole('button', { name: pt.account })
  fireEvent.click(trigger)
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(go).not.toHaveBeenCalled()
})

it('shows the account name and only signs out after confirmation', async () => {
  const signOut = vi.fn().mockResolvedValue(true)
  render(<AccountMenu name="Pedro Caliope" wide={false} selected={null} go={vi.fn()} {...outside} signOut={signOut} t={t} />)
  const trigger = screen.getByRole('button', { name: pt.account })
  fireEvent.click(trigger)
  const menu = screen.getByRole('menu')
  expect(within(menu).getByText('Pedro Caliope')).toBeTruthy()
  expect(within(menu).getByText('PC')).toBeTruthy()
  fireEvent.click(within(menu).getByRole('menuitem', { name: pt.signOut }))
  const dialog = screen.getByRole('dialog', { name: pt.signOutTitle })
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(within(dialog).getByRole('button', { name: pt.cancel }))
  expect(signOut).not.toHaveBeenCalled()
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('menuitem', { name: pt.signOut }))
  fireEvent.click(screen.getByRole('button', { name: pt.confirmSignOut }))
  expect(signOut).toHaveBeenCalledOnce()
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
})
