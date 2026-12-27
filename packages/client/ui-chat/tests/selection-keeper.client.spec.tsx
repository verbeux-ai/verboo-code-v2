// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SelectionKeeper } from '../src/client/chat/SelectionKeeper.tsx'

afterEach(() => {
  cleanup()
  document.getSelection()?.removeAllRanges()
  vi.restoreAllMocks()
})

function Rows({ order, text = 'kept words' }: { order: readonly string[]; text?: string }) {
  return <>{order.map(key => <p key={key} data-row={key}>{key === 'read' ? text : key}</p>)}<SelectionKeeper place={order.join()} /></>
}

function select(end: number): void {
  const node = document.querySelector('[data-row="read"]')!.firstChild!
  document.getSelection()!.setBaseAndExtent(node, end, node, 0)
}

describe('SelectionKeeper', () => {
  it('keeps the selected text, in its direction, when its row moves', () => {
    const view = render(<Rows order={['read', 'tools']} />)
    select(4)
    view.rerender(<Rows order={['other', 'tools', 'read']} />)
    const selection = document.getSelection()!
    expect(selection.toString()).toBe('kept')
    expect([selection.anchorOffset, selection.focusOffset]).toEqual([4, 0])
  })

  it('leaves a selection that did not move, and does nothing without one', () => {
    const view = render(<Rows order={['read', 'tools']} />)
    const set = vi.spyOn(Selection.prototype, 'setBaseAndExtent')
    view.rerender(<Rows order={['tools', 'read']} />)
    expect(set).not.toHaveBeenCalled()
    select(4)
    set.mockClear()
    view.rerender(<Rows order={['tools', 'read', 'more']} />)
    expect(set).not.toHaveBeenCalled()
    expect(document.getSelection()!.toString()).toBe('kept')
    vi.spyOn(document, 'getSelection').mockReturnValue(null)
    view.rerender(<Rows order={['read', 'tools', 'more']} />)
    expect(set).not.toHaveBeenCalled()
  })

  it('reads no selection while every row stays in its place', () => {
    const read = vi.spyOn(document, 'getSelection')
    const view = render(<Rows order={['read', 'tools']} />)
    view.rerender(<Rows order={['read', 'tools']} text="more words" />)
    expect(read).not.toHaveBeenCalled()
  })

  it('gives up a selection whose text is gone', () => {
    const view = render(<Rows order={['read', 'tools']} />)
    select(4)
    const set = vi.spyOn(Selection.prototype, 'setBaseAndExtent')
    view.rerender(<Rows order={['tools']} />)
    expect(set).not.toHaveBeenCalled()
    view.rerender(<Rows order={['read', 'tools']} />)
    select(10)
    set.mockClear()
    view.rerender(<Rows order={['other', 'tools', 'read']} text="less" />)
    expect(set).not.toHaveBeenCalled()
  })

  it('keeps a selection whose ends are rows', () => {
    const view = render(<Rows order={['read', 'tools']} />)
    const row = document.querySelector('[data-row="read"]')!
    document.getSelection()!.setBaseAndExtent(row, 0, row, 1)
    view.rerender(<Rows order={['other', 'tools', 'read']} />)
    expect(document.getSelection()!.toString()).toBe('kept words')
  })
})
