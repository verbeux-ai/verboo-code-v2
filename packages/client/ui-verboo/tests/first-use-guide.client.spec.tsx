// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FirstUseProps } from '../src/client/contracts.ts'
import { FirstUseTour } from '../src/client/FirstUseTour.tsx'
import { pt } from '../src/client/locales.ts'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function fixture(visible = true, measurable = true) {
  const actions = {
    observeFirstUse: vi.fn(),
    startFirstUse: vi.fn(),
    observeFirstUseStep: vi.fn(),
    backFirstUse: vi.fn(),
    finishFirstUse: vi.fn(),
  }
  const props: FirstUseProps = {
    t: (key, args) => (pt[key as keyof typeof pt] ?? key).replace(/\{(\w+)\}/g, (token, field: string) => {
      const values = args as Record<string, string> | undefined
      return values?.[field] ?? token
    }),
    useFirstUse: select => select({ visible, measurable }),
    ...actions,
  }
  return { props, actions }
}

it('opens a skippable welcome and waits for analytics authorization to count the view', () => {
  const { props, actions } = fixture(true, false)
  const view = render(<FirstUseTour {...props} />)
  expect(screen.getByRole('dialog', { name: pt.firstUseWelcome })).toBeTruthy()
  expect(screen.getByText(pt.firstUseThanks)).toBeTruthy()
  expect(actions.observeFirstUse).not.toHaveBeenCalled()
  view.rerender(<FirstUseTour {...props} useFirstUse={select => select({ visible: true, measurable: true })} />)
  expect(actions.observeFirstUse).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: pt.firstUseLater }))
  expect(actions.finishFirstUse).toHaveBeenCalledWith(false)
  expect(actions.startFirstUse).not.toHaveBeenCalled()
})

it('starts on request, supports stepping back, and completes only on the last step', () => {
  const { props, actions } = fixture()
  render(<FirstUseTour {...props} />)
  fireEvent.click(screen.getByRole('button', { name: pt.firstUseStart }))
  expect(actions.startFirstUse).toHaveBeenCalledOnce()
  expect(screen.getByRole('dialog', { name: pt.firstUseProjectTitle })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: pt.firstUseNext }))
  expect(screen.getByRole('dialog', { name: pt.firstUseModelTitle })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: pt.firstUseBack }))
  expect(screen.getByRole('dialog', { name: pt.firstUseProjectTitle })).toBeTruthy()
  for (let step = 0; step < 4; step++) fireEvent.click(screen.getByRole('button', { name: pt.firstUseNext }))
  expect(screen.getByRole('dialog', { name: pt.firstUseToolsTitle })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: pt.firstUseNext }))
  expect(screen.getByRole('dialog', { name: pt.connections })).toBeTruthy()
  expect(screen.getByText(pt.firstUseConnectionsBody)).toBeTruthy()
  expect(actions.finishFirstUse).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: pt.firstUseDone }))
  expect(actions.observeFirstUseStep).toHaveBeenCalledWith('desktop_first_use_step_connections', 'started')
  expect(actions.observeFirstUseStep).toHaveBeenLastCalledWith('desktop_first_use_step_connections', 'completed')
  expect(actions.backFirstUse).toHaveBeenCalledOnce()
  expect(actions.finishFirstUse).toHaveBeenCalledExactlyOnceWith(true)
})

it('closes a running tour with Escape', () => {
  const { props, actions } = fixture()
  render(<FirstUseTour {...props} />)
  fireEvent.click(screen.getByRole('button', { name: pt.firstUseStart }))
  fireEvent.keyDown(screen.getByRole('dialog', { name: pt.firstUseProjectTitle }), { key: 'Escape' })
  expect(actions.observeFirstUseStep).toHaveBeenLastCalledWith('desktop_first_use_step_project', 'cancelled')
  expect(actions.finishFirstUse).toHaveBeenCalledExactlyOnceWith(false)
})

it('uses the visible control of the focused pane and repositions as the pane changes', () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
  const positions: Record<string, DOMRect> = {
    'other-project': new DOMRect(50, 80, 40, 30),
    'focused-project': new DOMRect(180, 120, 40, 30),
    'hidden-project': new DOMRect(320, 120, 40, 30),
    'empty-project': new DOMRect(320, 120, 40, 0),
    'off-right-project': new DOMRect(window.innerWidth, 120, 40, 30),
    'off-left-project': new DOMRect(-40, 120, 40, 30),
    'off-bottom-project': new DOMRect(320, window.innerHeight, 40, 30),
    'off-top-project': new DOMRect(320, -30, 40, 30),
    'model': new DOMRect(400, 420, 160, 30),
    'composer': new DOMRect(360, 45, 200, 35),
  }
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.getAttribute('role') === 'dialog' ? new DOMRect(0, 0, 220, 100) : positions[this.id] ?? new DOMRect()
  })
  const { props } = fixture()
  render(<>
    <button id="other-project" type="button" data-verboo-tour-project>Other project</button>
    <section data-pane-focused>
      <button id="focused-project" type="button" data-verboo-tour-project>Focused project</button>
      <button id="hidden-project" type="button" data-verboo-tour-project style={{ visibility: 'hidden' }}>Invisible project</button>
      <button id="empty-project" type="button" data-verboo-tour-project>Empty project</button>
      <button id="off-right-project" type="button" data-verboo-tour-project>Off right</button>
      <button id="off-left-project" type="button" data-verboo-tour-project>Off left</button>
      <button id="off-bottom-project" type="button" data-verboo-tour-project>Off bottom</button>
      <button id="off-top-project" type="button" data-verboo-tour-project>Off top</button>
      <button id="model" type="button" data-model-selection-trigger>Model</button>
      <section id="composer" data-composer-card />
    </section>
    <FirstUseTour {...props} />
  </>)
  fireEvent.click(screen.getByRole('button', { name: pt.firstUseStart }))
  const dialog = screen.getByRole('dialog', { name: pt.firstUseProjectTitle })
  expect(dialog.getAttribute('data-point')).toBe('right')
  expect(dialog.style.left).toBe('238px')

  // Repeated measurements preserve the position through unrelated resize events.
  act(() => { window.dispatchEvent(new Event('resize')); vi.advanceTimersToNextFrame() })
  expect(dialog.style.left).toBe('238px')
  const focusedProject = screen.getByRole('button', { name: 'Focused project' })
  focusedProject.hidden = true
  act(() => { window.dispatchEvent(new Event('resize')); vi.advanceTimersToNextFrame() })
  expect(dialog.style.left).toBe('108px')

  // At the bottom edge, the centered placement flips above the target.
  positions['other-project'] = new DOMRect(window.innerWidth - 65, window.innerHeight - 50, 45, 25)
  dialog.style.setProperty('--dsh-frame-overlay-top', '35px')
  act(() => { window.dispatchEvent(new Event('scroll')); vi.advanceTimersToNextFrame() })
  expect(dialog.getAttribute('data-point')).toBe('above')
  expect(dialog.style.left).toBe(`${window.innerWidth - 236}px`)
  screen.getByRole('button', { name: 'Other project' }).hidden = true
  act(() => { window.dispatchEvent(new Event('resize')); vi.advanceTimersToNextFrame() })
  expect(dialog.getAttribute('data-point')).toBeNull()

  fireEvent.keyDown(dialog, { key: 'ArrowRight' })
  expect(screen.getByRole('dialog', { name: pt.firstUseModelTitle }).getAttribute('data-point')).toBe('above')
  fireEvent.keyDown(dialog, { key: 'ArrowRight' })
  expect(screen.getByRole('dialog', { name: pt.firstUseMessageTitle }).getAttribute('data-point')).toBe('below')
  fireEvent.keyDown(dialog, { key: 'ArrowRight' })
  expect(screen.getByRole('dialog', { name: pt.firstUseSplitTitle }).getAttribute('data-point')).toBeNull()
  expect(dialog.style.transform).toBe('translate(-50%, -50%)')
})

it('keeps keyboard shortcuts local and resets to the welcome when the tour is dismissed', () => {
  const { props, actions } = fixture(true, false)
  const view = render(<FirstUseTour {...props} />)
  fireEvent.click(screen.getByRole('button', { name: pt.firstUseStart }))
  const dialog = screen.getByRole('dialog', { name: pt.firstUseProjectTitle })
  const modified = [{ altKey: true }, { shiftKey: true }, { metaKey: true }, { ctrlKey: true },
    { isComposing: true }, { repeat: true }]
  for (const modifiers of modified) fireEvent.keyDown(dialog, { key: 'ArrowRight', ...modifiers })
  expect(dialog.getAttribute('aria-label')).toBe(pt.firstUseProjectTitle)
  fireEvent.keyDown(dialog, { key: 'ArrowLeft' })
  expect(actions.backFirstUse).not.toHaveBeenCalled()
  fireEvent.keyDown(dialog, { key: 'ArrowRight' })
  expect(dialog.getAttribute('aria-label')).toBe(pt.firstUseModelTitle)
  fireEvent.keyDown(dialog, { key: 'ArrowLeft' })
  expect(dialog.getAttribute('aria-label')).toBe(pt.firstUseProjectTitle)
  expect(actions.backFirstUse).toHaveBeenCalledOnce()
  expect(actions.observeFirstUseStep).not.toHaveBeenCalledWith(expect.anything(), 'started')

  view.rerender(<FirstUseTour {...props} useFirstUse={select => select({ visible: false, measurable: false })} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  view.rerender(<FirstUseTour {...props} />)
  expect(screen.getByRole('dialog', { name: pt.firstUseWelcome })).toBeTruthy()
})
