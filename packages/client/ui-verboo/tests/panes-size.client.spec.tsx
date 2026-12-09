// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { OwnerOf } from '@deepseek-ai/dsh-client-ui-slots'
import { Panes, type PanesProps } from '../src/client/panes/Panes.tsx'
import type { PaneSnapshot } from '../src/client/panes/controller.ts'
import type { PaneLeaf } from '../src/client/panes/layout.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('lets CSS resize the canvas while measurements update split controls independently', () => {
  const first: PaneLeaf = { kind: 'pane', id: 'first', sessionId: null }
  const second: PaneLeaf = { kind: 'pane', id: 'second', sessionId: null }
  const state: PaneSnapshot = {
    layout: { version: 1, root: first, focused: first.id },
    restoring: false, references: new Map(), choosing: null, busy: null, failure: null, focusRequest: null,
  }
  let reportSize = () => {}
  vi.stubGlobal('ResizeObserver', class {
    constructor(update: () => void) { reportSize = update }
    observe() {}
    disconnect() {}
  })
  const props = {
    minimumWidth: 360, minimumHeight: 280,
    usePanes: select => select(state), usePaneSaveError: select => select(false),
    useWindowHeaderTarget: select => select(null),
    usePanePreferences: select => select({
      status: 'loading', value: undefined, base: undefined, user: undefined, revision: undefined, writable: false,
    }),
    SessionProvider: ({ children }) => children,
    renderSlot: (key, owner) => {
      expect(key).toBe('verboo.pane')
      const { pane, canSplitX } = owner as Partial<OwnerOf<'verboo.pane'>>
      if (pane === undefined || canSplitX === undefined) throw new Error('Missing pane slot owner')
      return <button type="button" disabled={!canSplitX}>{pane.id}</button>
    },
    focusPaneInput: vi.fn(), focusPane: vi.fn(), resizePane: vi.fn(), savePanes: vi.fn(), t: key => key,
  } satisfies Pick<PanesProps, 'minimumWidth' | 'minimumHeight' | 'usePanes' | 'usePaneSaveError' | 'usePanePreferences' | 'useWindowHeaderTarget'
    | 'SessionProvider' | 'renderSlot' | 'focusPaneInput' | 'focusPane' | 'resizePane' | 'savePanes' | 't'>
  const { rerender } = render(<Panes {...props as PanesProps} />)
  const pane = screen.getByRole('button', { name: first.id })
  const canvas = pane.closest<HTMLElement>('[data-pane-id]')!.parentElement!
  const viewport = canvas.parentElement!
  function measure(width: number, height: number) {
    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, value: width }, clientHeight: { configurable: true, value: height },
    })
    act(reportSize)
    expect(canvas.style.width).toBe('')
    expect(canvas.style.height).toBe('')
  }
  measure(980, 600)
  expect((pane as HTMLButtonElement).disabled).toBe(false)
  measure(700, 600)
  expect((pane as HTMLButtonElement).disabled).toBe(true)
  expect(canvas.style.minWidth).toBe('')

  state.layout.root = { kind: 'split', id: 'split', axis: 'x', ratio: 0.5, first, second }
  rerender(<Panes {...props as PanesProps} />)
  expect(canvas.style.minWidth).toBe('720px')
  expect(canvas.style.minHeight).toBe('280px')
  const divider = screen.getByRole('separator')
  fireEvent.keyDown(divider, { key: 'ArrowRight' })
  expect(props.resizePane).toHaveBeenLastCalledWith('split', 0.5)
  measure(900, 600)
  fireEvent.keyDown(divider, { key: 'ArrowRight' })
  expect(props.resizePane).toHaveBeenLastCalledWith('split', 0.525)
})
