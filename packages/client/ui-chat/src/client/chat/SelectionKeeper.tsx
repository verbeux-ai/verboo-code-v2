/** Text selection that survives rows changing places. */
import { Component } from 'react'

interface HeldSelection {
  readonly anchorNode: Node
  readonly anchorOffset: number
  readonly focusNode: Node
  readonly focusOffset: number
}

function holds({ node, offset }: { node: Node; offset: number }): boolean {
  return node.isConnected && offset <= (node instanceof Text ? node.length : node.childNodes.length)
}

/** Moving a row in the document clears a selection inside it. This selects the same text again in the commit that moved it. */
export class SelectionKeeper extends Component<{
  /** Changes when a row moves. Reading the selection makes the browser lay out the page, so other changes must not. */
  readonly place: string
}> {
  override shouldComponentUpdate(next: Readonly<{ place: string }>): boolean { return next.place !== this.props.place }

  override getSnapshotBeforeUpdate(): HeldSelection | null {
    const selection = document.getSelection()
    if (selection === null || selection.isCollapsed) return null
    // A selection that is not collapsed has both ends.
    const { anchorNode, anchorOffset, focusNode, focusOffset } = selection as Selection & HeldSelection
    return { anchorNode, anchorOffset, focusNode, focusOffset }
  }

  override componentDidUpdate(_props: object, _state: object, held: HeldSelection | null): void {
    if (held === null) return
    const { anchorNode, anchorOffset, focusNode, focusOffset } = held
    const selection = document.getSelection() as Selection
    if (selection.anchorNode === anchorNode && selection.focusNode === focusNode) return
    if (!holds({ node: anchorNode, offset: anchorOffset }) || !holds({ node: focusNode, offset: focusOffset })) return
    selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset)
  }

  override render(): null { return null }
}
