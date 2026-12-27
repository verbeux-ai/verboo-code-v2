// @vitest-environment jsdom
/** Render the pane layout and conversation chooser in the Client DOM. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps, ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { SessionBinding, SessionListState, SessionReference, SessionSnapshot, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { EMPTY_CONVERSATION_SNAPSHOT } from '@deepseek-ai/dsh-client-ui-conversation/src/client/contract/snapshot.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { en } from '../src/client/locales.ts'
import { Choices, Pane, PaneControls, Panes, type ChoicesProps, type PaneProps, type PanesProps } from '../src/client/panes/Panes.tsx'
import type { PaneSnapshot } from '../src/client/panes/controller.ts'
import type { PaneLeaf, PaneSplit } from '../src/client/panes/layout.ts'
import { CONVERSATION_WIDTHS } from '../src/config.ts'

const copy: Readonly<Record<string, string>> = en
const t = (key: string) => copy[key] ?? key

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function catalog() {
  const row = (title: string, updatedAt: number): SessionSummary => ({
    id: title as SessionId, displayTitle: title, updatedAt, retainedBy: {}, running: false, blank: false,
  })
  const current = row('Current conversation', 2)
  const latest = row('Newest design', 10)
  const archive = row('Archived result', 20)
  const agent = { ...row('Delegated task', 99), origin: 'subagent' as const }
  const other = row('Other project question', 40)
  const rows = [current, latest, archive, agent, other]
  const sessions: SessionListState = {
    ids: [...rows.map(item => item.id), 'pending-row' as SessionId],
    byId: Object.fromEntries(rows.map(item => [item.id, item])), phase: 'ready', projectionsBySession: {},
  }
  const workspace = (title: string, sessionIds: SessionId[]): WorkspaceView => ({
    workspaceId: title as WorkspaceView['workspaceId'], title, path: `/fixture/${title}`,
    sessionIds, createdAt: '2026-12-02T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z',
  })
  const alpha = workspace('Alpha', [current.id, latest.id, archive.id, agent.id])
  const beta = workspace('Beta', [other.id])
  const workspaces: WorkspaceSnapshot = {
    items: [alpha, beta], archivedSessionIds: [archive.id], pinnedSessionIds: [],
    state: 'idle', phase: 'ready', error: null,
  }
  const left: PaneLeaf = { kind: 'pane', id: 'left', sessionId: current.id }
  const right: PaneLeaf = { kind: 'pane', id: 'right', sessionId: null }
  const root: PaneSplit = { kind: 'split', id: 'primary', axis: 'x', ratio: 0.5, first: left, second: right }
  const snapshot: PaneSnapshot = {
    layout: { version: 1, root, focused: left.id }, restoring: false,
    references: new Map(), choosing: null, busy: null, failure: null, focusRequest: null,
  }
  const state = { workspaces, sessions }
  const choose: ChoicesProps = {
    t, pane: left, inline: true, useSessions: select => select(state.sessions),
    useWorkspaces: select => select(state.workspaces), usePanes: select => select(snapshot),
    selectConversation: vi.fn(), createConversation: vi.fn(async () => {}),
  }
  return { choose, state, snapshot, current, latest, archive, agent, other, alpha, beta, left, right, root }
}

it('filters historical conversations by project, sorts by recency and selects with keyboard focus', () => {
  const f = catalog()
  render(<Choices {...f.choose} />)
  const result = within(screen.getByRole('group', { name: en.paneRecent }))
  const [latest, current] = result.getAllByRole('button')
  expect(latest?.textContent).toBe(f.latest.displayTitle)
  expect(current?.getAttribute('aria-current')).toBe('page')
  expect(current?.textContent).toContain(en.paneOpened)
  expect(result.queryByText(f.archive.displayTitle)).toBeNull()
  expect(result.queryByText(f.agent.displayTitle)).toBeNull()
  expect(result.queryByText(f.other.displayTitle)).toBeNull()
  const search = screen.getByRole('textbox', { name: en.paneSearch })
  expect(document.activeElement).toBe(search)
  const scroll = vi.fn()
  latest!.scrollIntoView = scroll
  current!.scrollIntoView = scroll
  fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
  fireEvent.keyDown(search, { key: 'Enter', ctrlKey: true })
  expect(f.choose.selectConversation).not.toHaveBeenCalled()
  fireEvent.keyDown(search, { key: 'Enter' })
  expect(f.choose.selectConversation).toHaveBeenLastCalledWith(f.left.id, f.latest.id)
  fireEvent.keyDown(search, { key: 'ArrowUp' })
  expect(document.activeElement).toBe(current)
  fireEvent.keyDown(current!, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(latest)
  fireEvent.keyDown(latest!, { key: 'ArrowUp' })
  expect(document.activeElement).toBe(current)
  fireEvent.keyDown(search, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(latest)
  expect(scroll).toHaveBeenCalledTimes(4)
  fireEvent.keyDown(search, { key: 'a' })
  expect(scroll).toHaveBeenCalledTimes(4)
  const projects = screen.getByRole('combobox', { name: en.paneProject })
  fireEvent.keyDown(projects, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(latest)
  fireEvent.change(projects, { target: { value: f.beta.workspaceId } })
  expect(result.getByRole('button', { name: f.other.displayTitle })).toBeTruthy()
  fireEvent.change(search, { target: { value: '  UNKNOWN TITLE  ' } })
  expect(result.getByText(en.paneNoResults)).toBeTruthy()
  fireEvent.keyDown(search, { key: 'Enter' })
  expect(f.choose.selectConversation).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: en.newTask }))
  expect(f.choose.createConversation).toHaveBeenCalledExactlyOnceWith(f.left.id, f.beta.workspaceId)
})

it('falls back to an available project and disables writes while the active pane is busy', async () => {
  const f = catalog()
  const owner = { ...f.right, workspaceId: 'previous-project' as WorkspaceView['workspaceId'] }
  const view = render(<Choices {...f.choose} pane={owner} inline={false} />)
  await act(async () => { await new Promise<number>(resolve => requestAnimationFrame(resolve)) })
  const projects = screen.getByRole<HTMLSelectElement>('combobox', { name: en.paneProject })
  expect(projects.value).toBe(f.alpha.workspaceId)
  expect(screen.getByRole('menuitem', { name: f.latest.displayTitle })).toBeTruthy()
  fireEvent.change(projects, { target: { value: f.beta.workspaceId } })
  f.snapshot.busy = owner.id
  f.snapshot.failure = owner.id
  view.rerender(<Choices {...f.choose} pane={owner} inline={false} />)
  expect(screen.getByRole('alert').textContent).toBe(en.paneCreateFailed)
  expect(screen.getByRole('menuitem', { name: f.other.displayTitle }).hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('button', { name: en.newTask }).hasAttribute('disabled')).toBe(true)
  f.snapshot.busy = null
  f.snapshot.failure = null
  f.state.workspaces = { ...f.state.workspaces, items: [] }
  f.state.sessions.phase = 'pending'
  view.rerender(<Choices {...f.choose} pane={owner} inline={false} />)
  expect(screen.getByText(en.loading)).toBeTruthy()
  expect(screen.getByRole('button', { name: en.newTask }).hasAttribute('disabled')).toBe(true)
})

function sizeObserver(width = 1200, height = 800) {
  const notifications = new Set<() => void>()
  const observed = vi.fn()
  const disconnected = vi.fn()
  const widthRead = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width)
  const heightRead = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(height)
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly notify: () => void) {}
    observe(element: Element) { notifications.add(this.notify); observed(element) }
    disconnect() { notifications.delete(this.notify); disconnected() }
  })
  return { observed, disconnected, resize: (width: number, height: number) => {
    widthRead.mockReturnValue(width)
    heightRead.mockReturnValue(height)
    act(() => { for (const notify of notifications) notify() })
  } }
}

function reference(id: SessionId): SessionReference {
  const binding = { sessionId: id } as SessionBinding
  return { sessionId: id, binding, ready: Promise.resolve(binding), release: vi.fn(), [Symbol.dispose]() { this.release() } }
}

function workspaceView() {
  const f = catalog()
  const model = { saveError: true, width: undefined as 'wide' | undefined }
  const resizePane = vi.fn<PanesProps['resizePane']>()
  const focusPane = vi.fn<PanesProps['focusPane']>()
  const focusPaneInput = vi.fn<PanesProps['focusPaneInput']>()
  const savePanes = vi.fn<PanesProps['savePanes']>()
  const renderSlot = (_seat: 'verboo.pane', owner: Pick<PaneProps, 'pane' | 'canSplitX' | 'canSplitY'>) => <>
    <span data-split-right={owner.canSplitX} data-split-down={owner.canSplitY}>{owner.pane.id}</span>
    <div data-composer-card=""><div data-input-scroll=""><input aria-label={owner.pane.id} /></div></div>
    <button type="button" aria-label={`${owner.pane.id} control`} />
  </>
  const owned: Pick<PanesProps, 't' | 'usePanes' | 'usePaneSaveError' | 'usePanePreferences' | 'SessionProvider'
  | 'renderSlot' | 'resizePane' | 'focusPane' | 'focusPaneInput' | 'savePanes' | 'minimumWidth' | 'minimumHeight'
  | 'useWindowHeaderTarget'> = {
    t, usePanes: f.choose.usePanes, usePaneSaveError: select => select(model.saveError),
    usePanePreferences: select => select({ status: 'ready', value: model.width === undefined ? undefined
      : { conversationWidth: model.width, paneLayout: '' }, user: {}, base: {}, revision: 1, writable: true }),
    useWindowHeaderTarget: select => select(null),
    SessionProvider: ({ session, children, empty }) => <>{session === undefined ? empty?.() : children}</>,
    renderSlot: renderSlot as PanesProps['renderSlot'],
    resizePane, focusPane, focusPaneInput, savePanes, minimumWidth: 180, minimumHeight: 140,
  }
  return { ...f, props: owned as PanesProps, model, resizePane, focusPane, focusPaneInput, savePanes }
}

it('retains pane identities while restoring focus, geometry and the preferred conversation width', () => {
  const size = sizeObserver(0, 0)
  const f = workspaceView()
  f.snapshot.restoring = true
  f.snapshot.layout = { ...f.snapshot.layout, root: f.left }
  const view = render(<Panes {...f.props} />)
  expect(screen.getByRole('status', { name: en.loading })).toBeTruthy()
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(f.focusPaneInput).not.toHaveBeenCalled()
  expect(screen.getByRole('alert').textContent).toContain(en.paneSaveFailed)
  fireEvent.click(screen.getByRole('button', { name: en.retry }))
  expect(f.savePanes).toHaveBeenCalledOnce()
  f.snapshot.restoring = false
  f.snapshot.layout = { ...f.snapshot.layout, root: f.root }
  view.rerender(<Panes {...f.props} />)
  expect(f.focusPaneInput).not.toHaveBeenCalled()
  f.snapshot.references = new Map([[f.left.id, reference(f.current.id)]])
  f.model.saveError = false
  f.model.width = 'wide'
  view.rerender(<Panes {...f.props} />)
  expect(f.focusPaneInput).toHaveBeenCalledExactlyOnceWith(f.left.id)
  const grid = view.container.querySelector<HTMLElement>('[data-verboo-panes]')!
  expect(grid.style.getPropertyValue('--verboo-conversation-max-width')).toBe(`${CONVERSATION_WIDTHS.wide}px`)
  const left = view.container.querySelector<HTMLElement>('[data-pane-id="left"]')!
  expect(left.querySelector('[data-split-right]')?.getAttribute('data-split-right')).toBe('false')
  size.resize(1000, 740)
  expect(left.querySelector('[data-split-right]')?.getAttribute('data-split-right')).toBe('true')
  size.resize(1000, 740)
  expect(view.container.querySelector('[data-pane-id="left"]')).toBe(left)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(f.focusPaneInput).toHaveBeenCalledTimes(1)
  fireEvent.pointerDown(screen.getByRole('textbox', { name: f.right.id }), { button: 0 })
  expect(f.focusPaneInput).toHaveBeenLastCalledWith(f.right.id)
  fireEvent.pointerDown(screen.getByRole('textbox', { name: f.left.id }), { button: 0 })
  expect(f.focusPane).toHaveBeenLastCalledWith(f.left.id)
  fireEvent.focus(screen.getByRole('button', { name: `${f.right.id} control` }))
  expect(f.focusPane).toHaveBeenLastCalledWith(f.right.id)
  view.unmount()
  expect(size.disconnected).toHaveBeenCalledOnce()
})

it.each(['x', 'y'] as const)('keeps pointer and keyboard resizing bounded on the %s axis', (axis) => {
  sizeObserver(1000, 800)
  const f = workspaceView()
  f.root.axis = axis
  render(<Panes {...f.props} />)
  const divider = screen.getByRole('separator', { name: en.paneResize })
  divider.setPointerCapture = vi.fn()
  const hasCapture = vi.fn(() => true)
  divider.hasPointerCapture = hasCapture
  const release = vi.fn()
  divider.releasePointerCapture = release
  expect(divider.getAttribute('aria-orientation')).toBe(axis === 'x' ? 'vertical' : 'horizontal')
  fireEvent.pointerDown(divider, { pointerId: 4, button: 1 })
  fireEvent.pointerMove(divider, { pointerId: 4, clientX: 8, clientY: 4 })
  expect(f.resizePane).not.toHaveBeenCalled()
  const position = axis === 'x' ? { clientX: 500 } : { clientY: 400 }
  fireEvent.pointerDown(divider, { pointerId: 4, button: 0, ...position })
  const moved = axis === 'x' ? { clientX: 600 } : { clientY: 480 }
  fireEvent.pointerMove(divider, { pointerId: 4, ...moved })
  expect(f.resizePane).toHaveBeenLastCalledWith(f.root.id, 0.6, false)
  fireEvent.pointerUp(divider, { pointerId: 4 })
  expect(release).toHaveBeenCalledOnce()
  expect(f.savePanes).toHaveBeenCalledOnce()
  hasCapture.mockReturnValue(false)
  fireEvent.pointerCancel(divider, { pointerId: 7 })
  fireEvent.lostPointerCapture(divider, { pointerId: 7 })
  expect(f.savePanes).toHaveBeenCalledTimes(2)
  fireEvent.keyDown(divider, { key: axis === 'x' ? 'ArrowUp' : 'ArrowLeft' })
  expect(f.resizePane).toHaveBeenCalledTimes(1)
  fireEvent.keyDown(divider, { key: axis === 'x' ? 'ArrowLeft' : 'ArrowUp' })
  expect(f.resizePane).toHaveBeenLastCalledWith(f.root.id, 0.475)
  fireEvent.keyDown(divider, { key: axis === 'x' ? 'ArrowRight' : 'ArrowDown' })
  expect(f.resizePane).toHaveBeenLastCalledWith(f.root.id, 0.525)
  fireEvent.keyDown(divider, { key: 'Home' })
  expect(f.resizePane).toHaveBeenLastCalledWith(f.root.id, 0.5)
})

function conversationView(hasHeader = true) {
  const f = catalog()
  const state: { session: SessionSnapshot | undefined; conversation: typeof EMPTY_CONVERSATION_SNAPSHOT | undefined } = {
    session: { sessionId: f.current.id, pendingSubmissions: [], running: false, subagent: null, removed: false,
      openState: 'loading', openError: null, hasMore: false, loadingOlder: false, catchingUp: false, promptError: null, blank: true,
      lastAgentError: null, promptAttempted: false, awaitingFirstTurn: false },
    conversation: EMPTY_CONVERSATION_SNAPSHOT,
  }
  const focusComposer = vi.fn<PaneProps['focusComposer']>()
  const paneFocusTarget = vi.fn<PaneProps['paneFocusTarget']>().mockReturnValue(null)
  const choosePane = vi.fn<PaneProps['choosePane']>()
  const closePane = vi.fn<PaneProps['closePane']>()
  const splitPane = vi.fn<PaneProps['splitPane']>()
  const onFactory = vi.fn<(seat: string, owner: unknown) => void>()
  const factory: PaneProps['renderFactorySlot'] = (seat, owner): ReactNode => {
    onFactory(seat, owner)
    if (hasHeader && seat === 'conversation.header.content' && owner !== null && typeof owner === 'object'
      && 'onChooseConversation' in owner && typeof owner.onChooseConversation === 'function') {
      const trigger = owner.onChooseConversation as () => void
      return <button type="button" data-conversation-selector="" onClick={trigger}>{en.paneChoose}</button>
    }
    return null
  }
  const pane: Pick<PaneProps, 't' | 'pane' | 'sessionId' | 'useSession' | 'useConversation' | 'useSessions'
  | 'usePanes' | 'useWorkspaces' | 'selectConversation' | 'createConversation' | 'renderFactorySlot' | 'choosePane'
  | 'splitPane' | 'closePane' | 'canSplitX' | 'canSplitY' | 'focusComposer' | 'paneFocusTarget' | 'useWindowHeaderTarget'> = {
    t, pane: f.left, sessionId: f.current.id,
    useSession: select => state.session === undefined ? undefined : select(state.session),
    useConversation: select => state.conversation === undefined ? undefined : select(state.conversation),
    useSessions: f.choose.useSessions, useWorkspaces: f.choose.useWorkspaces, usePanes: f.choose.usePanes,
    selectConversation: f.choose.selectConversation, createConversation: f.choose.createConversation, renderFactorySlot: factory,
    choosePane, splitPane, closePane, canSplitX: true, canSplitY: true, focusComposer, paneFocusTarget,
    useWindowHeaderTarget: select => select(null),
  }
  return { ...f, observation: state, props: pane as PaneProps, focusComposer, paneFocusTarget, choosePane, closePane, splitPane, onFactory }
}

it('renders the correct conversation phase and manages the chooser in the focused pane', async () => {
  const f = conversationView()
  const view = render(<Pane {...f.props} />)
  expect(f.onFactory).toHaveBeenLastCalledWith('conversation.content', { variant: 'embedded', phase: 'settling', hero: false })
  f.observation.session = { ...f.observation.session!, openState: 'open' }
  f.snapshot.focusRequest = { pane: f.left.id, sequence: 1 }
  view.rerender(<Pane {...f.props} />)
  expect(f.focusComposer).toHaveBeenCalledExactlyOnceWith(f.left.id)
  expect(f.onFactory).toHaveBeenLastCalledWith('conversation.content', { variant: 'embedded', phase: 'hero', hero: true })
  f.observation.session = { ...f.observation.session, awaitingFirstTurn: true, blank: false, promptAttempted: true }
  view.rerender(<Pane {...f.props} />)
  expect(f.onFactory).toHaveBeenLastCalledWith('conversation.content', { variant: 'embedded', phase: 'active', hero: false })
  f.observation.session = { ...f.observation.session, running: true }
  view.rerender(<Pane {...f.props} />)
  expect(f.onFactory).toHaveBeenLastCalledWith('conversation.content', { variant: 'embedded', phase: 'active', hero: false })
  f.observation.conversation = { ...EMPTY_CONVERSATION_SNAPSHOT, activeTargets: new Set(['terminal']) }
  view.rerender(<Pane {...f.props} />)
  expect(f.onFactory).toHaveBeenLastCalledWith('conversation.content', { variant: 'embedded', phase: 'active', hero: false })

  const trigger = screen.getByRole('button', { name: en.paneChoose })
  vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 200, 28))
  f.paneFocusTarget.mockReturnValue(trigger)
  fireEvent.click(trigger)
  expect(f.choosePane).toHaveBeenLastCalledWith(f.left.id)
  f.snapshot.choosing = f.left.id
  view.rerender(<Pane {...f.props} />)
  await vi.waitFor(() => { expect(screen.getByRole('menuitem', { name: f.latest.displayTitle })).toBeTruthy() })
  fireEvent.click(trigger)
  expect(f.choosePane).toHaveBeenLastCalledWith(null)
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  expect(f.choosePane).toHaveBeenCalledTimes(3)
  f.snapshot.choosing = null
  view.rerender(<Pane {...f.props} />)
  expect(f.focusComposer).toHaveBeenCalledTimes(1)
})

it('keeps split actions in the desktop toolbar and the titles and close controls in their own pane', () => {
  const f = conversationView()
  f.snapshot.layout = { ...f.snapshot.layout, root: f.left }
  const toolbar = document.createElement('div')
  document.body.append(toolbar)
  try {
    const props: PaneProps = { ...f.props, useWindowHeaderTarget: select => select(toolbar) }
    const view = render(<Pane {...props} />)
    const selector = () => screen.getByRole('button', { name: en.paneChoose })
    expect(toolbar.contains(selector())).toBe(true)
    expect(view.container.contains(selector())).toBe(false)
    f.snapshot.layout = { ...f.snapshot.layout, root: f.root }
    view.rerender(<Pane {...props} />)
    expect(toolbar.contains(selector())).toBe(false)
    expect(view.container.contains(selector())).toBe(true)
    const commands = within(toolbar)
    fireEvent.click(commands.getByRole('button', { name: en.paneSplitRight }))
    expect(f.splitPane).toHaveBeenLastCalledWith(f.left.id, 'x')
    expect(commands.queryByRole('button', { name: en.paneClose })).toBeNull()
    f.snapshot.layout = { ...f.snapshot.layout, focused: f.right.id }
    view.rerender(<><Pane {...props} /><Pane {...props} pane={f.right} sessionId={undefined} /></>)
    fireEvent.click(commands.getByRole('button', { name: en.paneSplitDown }))
    expect(f.splitPane).toHaveBeenLastCalledWith(f.right.id, 'y')
    fireEvent.click(screen.getByRole('button', { name: en.paneClose }))
    expect(f.closePane).toHaveBeenLastCalledWith(f.right.id)
  } finally {
    toolbar.remove()
  }
})

it('opens the chooser inside the conversation panel when its title sits in the window toolbar', () => {
  const f = conversationView()
  const toolbar = document.createElement('div')
  document.body.append(toolbar)
  const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('[data-conversation-selector]')) return new DOMRect(80, 9, 150, 28)
    return this.parentElement === view.container ? new DOMRect(68, 48, 700, 500) : new DOMRect()
  })
  f.snapshot.layout = { ...f.snapshot.layout, root: f.left }
  const toolbarProps: PaneProps = { ...f.props, useWindowHeaderTarget: select => select(toolbar) }
  const view = render(<Pane {...toolbarProps} />)
  const menuTop = () => document.querySelector<HTMLElement>('[data-conversation-choices]')?.closest<HTMLElement>('[role="menu"]')?.style.top
  try {
    f.snapshot.choosing = f.left.id
    view.rerender(<Pane {...toolbarProps} />)
    expect(menuTop()).toBe('60px')
    // A title inside the pane already sits within the panel, so its chooser stays beside it.
    view.rerender(<Pane {...f.props} />)
    expect(menuTop()).toBe('41px')
  } finally {
    rects.mockRestore()
    toolbar.remove()
  }
})

it('leaves an empty pane attached to its own chooser and split commands', () => {
  const f = conversationView()
  f.snapshot.focusRequest = { pane: f.right.id, sequence: 1 }
  render(<Pane {...f.props} pane={f.right} sessionId={undefined} />)
  expect(screen.getByText(en.paneChoose)).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: en.paneSearch }))
  expect(f.onFactory).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: en.paneSplitRight }))
  fireEvent.click(screen.getByRole('button', { name: en.paneSplitDown }))
  expect(f.splitPane.mock.calls).toEqual([[f.right.id, 'x'], [f.right.id, 'y']])
  fireEvent.click(screen.getByRole('button', { name: en.paneClose }))
  expect(f.closePane).toHaveBeenCalledExactlyOnceWith(f.right.id)
})

it('keeps the chooser hidden when the replacement header supplies no anchor', () => {
  const f = conversationView(false)
  f.snapshot.choosing = f.left.id
  render(<Pane {...f.props} />)
  expect(screen.queryByRole('button', { name: en.paneChoose })).toBeNull()
  expect(document.querySelector('[data-conversation-choices] input')?.getAttribute('aria-label')).toBe(en.paneSearch)
  expect(screen.queryByRole('textbox', { name: en.paneSearch })).toBeNull()
})

it('measures only the owning conversation pane and disables splits when its layout reaches capacity', () => {
  const size = sizeObserver(200, 160)
  const f = conversationView()
  let windowToolbar: HTMLDivElement | null = null
  type Controls = ComponentProps<typeof PaneControls>
  const owned: Pick<Controls,
  'usePanes' | 'useWindowHeaderTarget' | 't' | 'sessionId' | 'minimumWidth' | 'minimumHeight' | 'splitPane' | 'closePane'> = {
    usePanes: f.choose.usePanes, t, sessionId: f.current.id, minimumWidth: 180, minimumHeight: 140,
    useWindowHeaderTarget: select => select(windowToolbar),
    splitPane: f.splitPane, closePane: f.closePane,
  }
  const props = owned as Controls
  const isolated = render(<PaneControls {...props} sessionId={'unknown-session' as SessionId} />)
  expect(screen.queryByRole('button')).toBeNull()
  expect(size.observed).not.toHaveBeenCalled()
  isolated.unmount()
  const renderControls = () => <section data-pane-id={f.left.id}><PaneControls {...props} /></section>
  const view = render(renderControls())
  const horizontal = screen.getByRole('button', { name: en.paneSplitRight })
  const vertical = screen.getByRole('button', { name: en.paneSplitDown })
  expect(horizontal.hasAttribute('disabled')).toBe(true)
  expect(vertical.hasAttribute('disabled')).toBe(true)
  size.resize(620, 450)
  size.resize(620, 450)
  expect(horizontal.hasAttribute('disabled')).toBe(false)
  expect(vertical.hasAttribute('disabled')).toBe(false)
  const extra: PaneSplit = { ...f.root, id: 'extra', first: { ...f.right, id: 'extra-left' }, second: { ...f.right, id: 'extra-right' } }
  f.snapshot.layout = { ...f.snapshot.layout, root: { ...f.root, id: 'expanded', first: f.root, second: extra } }
  view.rerender(renderControls())
  expect(horizontal.hasAttribute('disabled')).toBe(true)
  expect(vertical.hasAttribute('disabled')).toBe(true)

  windowToolbar = document.createElement('div')
  view.rerender(renderControls())
  expect(screen.queryByRole('button', { name: en.paneSplitRight })).toBeNull()
  expect(screen.queryByRole('button', { name: en.paneSplitDown })).toBeNull()
  expect(screen.getByRole('button', { name: en.paneClose })).toBeTruthy()
  expect(size.disconnected).toHaveBeenCalledOnce()
})
