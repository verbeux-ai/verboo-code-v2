// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { WorkspaceSnapshot, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ConnectionId } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { ConnectionState } from '@deepseek-ai/dsh-client-connection/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { PendingApproval } from '@deepseek-ai/dsh-client-ui-approval/src/client/contract/slots.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ComponentProps } from 'react'
import type { SidebarProps } from '../src/client/contracts.ts'
import { Leading, PanelIcon, ProjectGroup, Sidebar } from '../src/client/Sidebar.tsx'
import { initialProductSnapshot } from '../src/client/model.ts'
import type { CloudAbsence } from '@deepseek-ai/dsh-api-verboo-product/types'
import { pt } from '../src/client/locales.ts'
import { placeOf, projectCloud, shop, snapshotOf } from './cloud-fixture.client.ts'

const workspace: WorkspaceView = {
  workspaceId: 'project' as WorkspaceView['workspaceId'], path: '/projects/example',
  title: 'Exemplo', sessionIds: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
}
const disclosure: Pick<SidebarProps, 'useProjectDisclosure' | 'setProjectExpanded' | 'useProjectCloud' | 'toggleCloud' | 'openCloud'
| 'useCloudTip' | 'dismissCloudTip' | 'useCloudAbsence' | 'seenInCloud'> = {
  useProjectCloud: projectCloud(() => undefined), toggleCloud: vi.fn(), openCloud: vi.fn(),
  useCloudTip: select => select(false), dismissCloudTip: vi.fn(), useCloudAbsence: select => select(null), seenInCloud: vi.fn(),
  useProjectDisclosure: select => select({ status: 'ready', value: { collapsedProjectFolders: {} },
    base: undefined, user: undefined, revision: 0, writable: true }),
  setProjectExpanded: vi.fn().mockResolvedValue(true),
}
const props = {
  ...disclosure,
  t: (key: keyof typeof pt) => pt[key],
  useWorkspaceAccess: () => true,
  openWorkspace: vi.fn(),
  renameProject: vi.fn(),
  removeProject: vi.fn(),
} as SidebarProps

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

function renderProject() {
  return render(<ProjectGroup workspace={workspace} sessions={[]} current={undefined} props={props} query="" close={() => {}} />)
}

const session = (id: string, options: Partial<SessionSummary> = {}): SessionSummary => ({
  id: id as SessionId, displayTitle: id, updatedAt: 0, blank: false, running: false, retainedBy: {}, ...options,
})

function navigation() {
  const active = session('Planejar revisão', { running: true, retainedBy: { mainView: 1 } })
  const other = session('Conversa pessoal')
  const previous = session('Arquivo de compras')
  const blank = session('Sessão sem título', { blank: true })
  const rows = [active, other, previous, blank]
  const sessions: SessionListState = { ids: rows.map(row => row.id), byId: Object.fromEntries(rows.map(row => [row.id, row])),
    phase: 'ready', projectionsBySession: {} }
  const project = { ...workspace, sessionIds: [active.id, previous.id, blank.id] }
  const workspaces: WorkspaceSnapshot = { items: [project], archivedSessionIds: [previous.id], pinnedSessionIds: [],
    state: 'idle', phase: 'ready', error: null }
  const product = initialProductSnapshot()
  const state: {
    connection: ConnectionState | undefined
    waiting: boolean
    selected: MainPanelId | null
    workspaces: WorkspaceSnapshot
  } = {
    connection: 'connected', waiting: false, selected: null, workspaces,
  }
  const locale: Readonly<Record<string, string>> = pt
  const approval = new PendingApproval(active.id, { toolName: 'fixture' })
  const sidebar: Pick<SidebarProps, 'collapsed' | 'drawer' | 'width' | 't' | 'useProduct' | 'useDesktopUpdate' | 'useNavigation'
  | 'usePanelInfo' | 'useWorkspaces' | 'useSessions' | 'useSessionStatus' | 'useExecutionConnection' | 'useWorkspaceAccess'
  | 'toggleSidebar' | 'selectPanel' | 'openSession' | 'startSession' | 'openWorkspace' | 'renameProject' | 'removeProject'
  | 'addProject' | 'sessionMenu' | 'renderSlot' | 'installDesktopUpdate' | 'retryDesktopUpdate' | 'openSupport'
  | 'useNavigationSearch' | 'setNavigationSearch' | 'usePreferences' | 'useResource' | 'useStaminaModel' | 'useExternalStatus'
  | 'useProjectDisclosure' | 'setProjectExpanded' | 'usePinnedServers'> = {
    ...disclosure,
    usePinnedServers: select => select({ status: 'ready', value: { pinnedServers: {} },
      base: undefined, user: undefined, revision: 0, writable: true }),
    collapsed: false, drawer: false, width: 254, t: key => locale[key] ?? key,
    useProduct: select => select(product), useDesktopUpdate: select => select({ phase: 'idle', percent: null }),
    useNavigationSearch: select => select(false), setNavigationSearch: vi.fn(),
    usePreferences: select => select({
      locale: 'pt-BR', theme: 'system', languages: [], conversationWidth: 'standard', canSetConversationWidth: true,
      fontSizes: { text: 14, code: 11, terminal: 13 },
    }),
    useResource: () => ({ status: 'loading', value: undefined, failure: undefined }),
    useStaminaModel: select => select({ current: null }), useExternalStatus: select => select({ signedIn: false }),
    useNavigation: select => select([
      { id: 'schedules' as MainPanelId, label: 'Agenda' }, { id: 'jobs' as MainPanelId, label: 'Trabalhos' },
      { id: 'fixture-pane' as MainPanelId, label: 'Painel extra' },
    ]),
    usePanelInfo: select => select({ activePanelId: state.selected }),
    useWorkspaces: select => select(state.workspaces), useSessions: select => select(sessions),
    useSessionStatus: select => select(new Map([[active.id, {
      running: active.running, completionUnread: false, pendingInteraction: state.waiting ? approval : undefined,
    }]])),
    useExecutionConnection: select => select(state.connection), useWorkspaceAccess: () => true,
    toggleSidebar: vi.fn(), selectPanel: vi.fn(), openSession: vi.fn(), startSession: vi.fn(), openWorkspace: vi.fn(),
    renameProject: vi.fn(), removeProject: vi.fn(), addProject: vi.fn(), sessionMenu: vi.fn(),
    installDesktopUpdate: vi.fn(), retryDesktopUpdate: vi.fn(), renderSlot: vi.fn(() => null), openSupport: vi.fn(),
  }
  return { sidebar: sidebar as SidebarProps, active, other, previous, project, state, product, sessions }
}

describe('project conversation disclosure', () => {
  it('retains accessible state and inert content through rapid toggles', () => {
    renderProject()
    const toggle = screen.getByRole('button', { name: 'Exemplo' })
    const content = document.getElementById(toggle.getAttribute('aria-controls') ?? '')!
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const start = screen.getByRole('button', { name: 'Nova conversa' })
    start.focus()
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(content.getAttribute('aria-hidden')).toBe('true')
    expect(content.hasAttribute('inert')).toBe(true)
    expect(document.activeElement).toBe(toggle)
    expect(screen.queryByRole('button', { name: 'Nova conversa' })).toBeNull()
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(content.hasAttribute('inert')).toBe(false)
    expect(screen.getByRole('button', { name: 'Nova conversa' })).toBeTruthy()
  })

  it('restores the saved disclosure when the preference write fails', async () => {
    const write = Promise.withResolvers<boolean>()
    const setProjectExpanded = vi.fn<SidebarProps['setProjectExpanded']>()
      .mockReturnValueOnce(write.promise)
      .mockResolvedValueOnce(true)
    render(<ProjectGroup workspace={workspace} sessions={[]} current={undefined}
      props={{ ...props, setProjectExpanded }} query="" close={vi.fn()} />)
    const toggle = screen.getByRole('button', { name: workspace.title })
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(setProjectExpanded).toHaveBeenCalledExactlyOnceWith(workspace.workspaceId, false)

    await act(async () => { write.reject(new Error('Fixture settings unavailable')) })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('alert').textContent).toBe(pt.actionFailed)

    fireEvent.click(toggle)
    await act(async () => {})
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('opens project actions without toggling the conversations', () => {
    renderProject()
    const toggle = screen.getByRole('button', { name: 'Exemplo' })
    fireEvent.click(screen.getByRole('button', { name: 'Ações do projeto: Exemplo' }))
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Renomear projeto')).toBeTruthy()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('turns the cloud on or off in the menu of the project and offers the details when there is something to see', () => {
    const change = { server: shop, waiting: false, copied: 0, started: false }
    const other: WorkspaceView = { ...workspace, workspaceId: 'other' as WorkspaceView['workspaceId'], path: '/projects/other', title: 'Outro' }
    for (const [cloud, marked, listed] of [
      [undefined, false, []], [snapshotOf({ offered: false, place: placeOf() }), false, []],
      [snapshotOf(), true, ['cloudTurnOn']], [snapshotOf({ place: placeOf() }), true, ['cloudTurnOn', 'cloudDetails']],
      [snapshotOf({ place: placeOf({ away: true }) }), true, ['cloudTurnOff', 'cloudDetails']], [snapshotOf({ change }), true, ['cloudDetails']],
    ] as const) {
      const actions = { toggleCloud: vi.fn(), openCloud: vi.fn() }
      const own = { ...props, ...actions, useProjectCloud: projectCloud(path => path === workspace.path ? cloud : snapshotOf()) }
      const view = render(<>{[workspace, other].map(one => <ProjectGroup key={one.workspaceId} workspace={one} sessions={[]}
        current={undefined} props={own} query="" close={vi.fn()} />)}</>)
      expect(view.container.querySelector(`[data-verboo-cloud][aria-label$=': ${workspace.title}']`) !== null).toBe(marked)
      expect(screen.getByRole('button', { name: 'Exemplo' }).querySelector('svg') === null).toBe(marked)
      const open = () => { fireEvent.click(screen.getByRole('button', { name: 'Ações do projeto: Exemplo' })) }
      open()
      expect(screen.getAllByRole('menuitem').map(one => one.textContent))
        .toEqual([...listed.map(key => pt[key]), pt.renameProject, pt.removeProject])
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
      for (const key of listed) {
        open()
        fireEvent.click(screen.getByRole('menuitem', { name: pt[key] }))
        expect(actions[key === 'cloudDetails' ? 'openCloud' : 'toggleCloud']).toHaveBeenCalledExactlyOnceWith(workspace.path)
        expect([screen.queryByRole('menu'), screen.queryByRole('dialog')]).toEqual([null, null])
      }
      view.unmount()
    }
  })

  it('keeps a failed rename editable and submits the trimmed value once the user retries', async () => {
    const save = Promise.withResolvers<undefined>()
    const renameProject = vi.fn<SidebarProps['renameProject']>().mockReturnValueOnce(save.promise).mockResolvedValue(undefined)
    render(<ProjectGroup workspace={workspace} sessions={[]} current={undefined}
      props={{ ...props, renameProject }} query="" close={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: `${pt.projectActions}: ${workspace.title}` }))
    fireEvent.click(screen.getByRole('menuitem', { name: pt.renameProject }))
    const dialog = within(screen.getByRole('dialog', { name: pt.renameProject }))
    const input = dialog.getByLabelText(pt.projectName)
    expect(input).toBe(document.activeElement)
    fireEvent.change(input, { target: { value: '   ' } })
    expect(dialog.getByRole('button', { name: pt.save }).hasAttribute('disabled')).toBe(true)
    fireEvent.change(input, { target: { value: '  Novo título  ' } })
    fireEvent.click(dialog.getByRole('button', { name: pt.save }))
    expect(renameProject).toHaveBeenCalledExactlyOnceWith(workspace.workspaceId, 'Novo título')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(dialog.getByRole('button', { name: pt.cancel }).hasAttribute('disabled')).toBe(true)
    await act(async () => { save.reject(new Error('Fixture request failed')) })
    expect(dialog.getByRole('alert').textContent).toBe(pt.actionFailed)
    expect((input as HTMLInputElement).value).toBe('  Novo título  ')
    fireEvent.click(dialog.getByRole('button', { name: pt.save }))
    await vi.waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(renameProject).toHaveBeenCalledTimes(2)
  })

  it('can cancel project removal and addresses only the confirmed project', async () => {
    const removeProject = vi.fn<SidebarProps['removeProject']>().mockResolvedValue(undefined)
    render(<ProjectGroup workspace={workspace} sessions={[]} current={undefined}
      props={{ ...props, removeProject }} query="" close={vi.fn()} />)
    const open = () => {
      fireEvent.click(screen.getByRole('button', { name: `${pt.projectActions}: ${workspace.title}` }))
      fireEvent.click(screen.getByRole('menuitem', { name: pt.removeProject }))
      return within(screen.getByRole('dialog', { name: pt.removeProject }))
    }
    fireEvent.keyDown(document, { key: 'Escape' })
    let dialog = open()
    expect(dialog.getByText(workspace.title)).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    dialog = open()
    fireEvent.click(dialog.getByRole('button', { name: pt.cancel }))
    expect(removeProject).not.toHaveBeenCalled()
    dialog = open()
    fireEvent.click(dialog.getByRole('button', { name: pt.removeProject }))
    await vi.waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(removeProject).toHaveBeenCalledExactlyOnceWith(workspace.workspaceId)
  })
})

describe('compact product sidebar', () => {
  it.each(['compact', 'desktop'])('lists servers in the %s navigation only for accounts that may use them', (layout) => {
    if (layout === 'desktop') vi.stubGlobal('__VERBOO_DESKTOP__', { titlebar: 'overlay' })
    const { sidebar, product, state } = navigation()
    const view = render(<Sidebar {...sidebar} />)
    expect(screen.queryByRole('button', { name: pt.servers })).toBeNull()
    product.servers = { enabled: false, canBuy: false, waiting: 0, servers: [] }
    view.rerender(<Sidebar {...sidebar} />)
    expect(screen.queryByRole('button', { name: pt.servers })).toBeNull()
    product.servers = { ...product.servers, enabled: true }
    view.rerender(<Sidebar {...sidebar} />)
    fireEvent.click(screen.getByRole('button', { name: pt.servers }))
    expect(sidebar.selectPanel).toHaveBeenLastCalledWith('verboo.servers')
    state.selected = 'verboo.servers' as MainPanelId
    view.rerender(<Sidebar {...sidebar} collapsed={layout === 'compact'} />)
    expect(screen.getByRole('button', { name: pt.servers }).getAttribute('aria-current')).toBe('page')
  })

  it.each(['compact', 'desktop'])('tells above the projects of the %s navigation how to use the cloud, and closes on request', (layout) => {
    if (layout === 'desktop') vi.stubGlobal('__VERBOO_DESKTOP__', { titlebar: 'overlay' })
    const { sidebar } = navigation()
    const view = render(<Sidebar {...sidebar} />)
    expect(screen.queryByRole('complementary')).toBeNull()

    const offered: SidebarProps = { ...sidebar, useCloudTip: select => select(true) }
    view.rerender(<Sidebar {...offered} />)
    const tip = screen.getByRole('complementary', { name: pt.cloudTurnOn })
    expect([...tip.querySelectorAll('p')].map(line => line.textContent)).toEqual([pt.cloudTip, pt.cloudThereHint])
    const project = screen.getByRole('button', { name: workspace.title })
    expect(tip.compareDocumentPosition(project) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: pt.showArchived }))
    expect(screen.queryByRole('complementary')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: pt.showActive }))
    fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: pt.close }))
    expect(sidebar.dismissCloudTip).toHaveBeenCalledExactlyOnceWith(expect.anything())
    expect(sidebar.toggleCloud).not.toHaveBeenCalled()
  })

  it('lists what happened while the application was closed, what needs an answer first', () => {
    vi.useFakeTimers({ now: new Date('2027-01-01T12:00:00Z') })
    const { sidebar, other } = navigation()
    const pending = { running: false, completionUnread: false, pendingInteraction: new PendingApproval(other.id, { toolName: 'fixture' }) }
    const rows = [other.id, 'Arquivo de compras', 'Sessão sem título', 'Planejar revisão'] as SessionId[]
    const missed = (id: SessionId, at: string, what: 'finished' | 'failed' | 'waiting' = 'finished') => ({ id, state: what, at })
    const shown = (conversations: CloudAbsence['conversations']): SidebarProps =>
      ({ ...sidebar, useSessionStatus: select => select(new Map([[other.id, pending]])), useCloudAbsence: select => select({ since: '2027-01-01T07:00:00Z', conversations }) })
    const view = render(<Sidebar {...shown([
      missed(rows[1]!, '2027-01-01T11:30:00Z'), missed(rows[3]!, '2027-01-01T11:00:00Z', 'failed'), missed(rows[0]!, '2027-01-01T10:00:00Z', 'waiting'),
      missed(rows[2]!, '2027-01-01T09:00:00Z', 'waiting'), missed('apagada' as SessionId, '2027-01-01T09:00:00Z'),
    ])} />)
    const list = () => within(screen.getByRole('region', { name: pt.cloudAway }))
    expect(list().getAllByRole('listitem').map(row => row.textContent))
      .toEqual([`Conversa pessoal${pt.cloudAwayWaiting}`, 'Arquivo de comprashá 30 min.', `Planejar revisão${pt.cloudAwayFailed}`])
    fireEvent.click(list().getByRole('button', { name: /^Conversa pessoal/ }))
    expect(sidebar.seenInCloud).toHaveBeenLastCalledWith(other.id)
    expect(sidebar.openSession).toHaveBeenLastCalledWith(other.id)
    fireEvent.click(list().getByRole('button', { name: pt.close }))
    expect(sidebar.seenInCloud).toHaveBeenLastCalledWith(null)

    view.rerender(<Sidebar {...shown([missed(rows[2]!, '2027-01-01T09:00:00Z', 'waiting')])} />)
    expect(screen.queryByRole('region', { name: pt.cloudAway })).toBeNull()

    const sessions = sidebar.useSessions(value => value)
    const untitled = { ...sessions.byId[rows[1]!]!, blank: true }
    const many: SidebarProps = { ...shown([0, 1, 2, 3, 4].map(() => missed(rows[1]!, '2027-01-01T11:30:00Z', 'failed'))),
      useSessions: select => select({ ...sessions, byId: { ...sessions.byId, [rows[1]!]: untitled } }) }
    const repeated = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    view.rerender(<Sidebar {...many} />)
    repeated.mockRestore()
    expect(list().getAllByRole('listitem').map(row => row.textContent)).toEqual(Array(4).fill(`${pt.newTask}${pt.cloudAwayFailed}`))
    expect(list().getByText(/^e mais/u)).toBeTruthy()
  })

  it('leaves the results of a search without the tip about the cloud', () => {
    const { sidebar } = navigation()
    render(<Sidebar {...sidebar} useCloudTip={select => select(true)} />)
    fireEvent.click(screen.getByRole('button', { name: pt.searchProjects }))
    const field = screen.getByRole('textbox', { name: pt.searchProjects })
    fireEvent.change(field, { target: { value: 'Exemplo' } })
    expect(screen.queryByRole('complementary')).toBeNull()
    fireEvent.change(field, { target: { value: '' } })
    expect(screen.getByRole('complementary')).toBeTruthy()
  })

  it('shows only the current running indicator while preserving a separate conversation menu', () => {
    const { sidebar, active, other, state } = navigation()
    const view = render(<Sidebar {...sidebar} />)
    const activeButton = screen.getByRole('button', { name: active.displayTitle })
    const activeRow = activeButton.closest<HTMLElement>('[data-verboo-session]')!
    const otherRow = screen.getByRole('button', { name: other.displayTitle }).closest<HTMLElement>('[data-verboo-session]')!
    expect(activeButton.getAttribute('aria-current')).toBe('page')
    expect(within(activeRow).getByRole('status', { name: pt.executionWorking })).toBeTruthy()
    expect(within(otherRow).queryByRole('status')).toBeNull()
    const more = within(activeRow).getByRole('button', { name: `${pt.conversationActions}: ${active.displayTitle}` })
    vi.spyOn(more, 'getBoundingClientRect').mockReturnValue(new DOMRect(8, 12, 16, 24))
    fireEvent.click(more)
    expect(sidebar.sessionMenu).toHaveBeenLastCalledWith(active.id, active.displayTitle, { x: 24, y: 36 })
    fireEvent.contextMenu(otherRow, { clientX: 100, clientY: 110 })
    expect(sidebar.sessionMenu).toHaveBeenLastCalledWith(other.id, other.displayTitle, { x: 100, y: 110 })
    fireEvent.click(activeButton)
    expect(sidebar.openSession).toHaveBeenLastCalledWith(active.id)
    expect(sidebar.toggleSidebar).not.toHaveBeenCalled()

    state.waiting = true
    view.rerender(<Sidebar {...sidebar} />)
    expect(activeRow.getAttribute('data-state')).toBe('waiting')
    // A conversation that waits is marked, and nothing turns while no one works.
    expect(within(activeRow).getByRole('status', { name: pt.executionWaiting }).querySelector('svg')).toBeNull()
    state.connection = undefined
    view.rerender(<Sidebar {...sidebar} />)
    expect(activeRow.getAttribute('data-state')).toBe('connecting')
    state.connection = 'disconnected'
    view.rerender(<Sidebar {...sidebar} />)
    expect(activeRow.getAttribute('data-state')).toBe('reconnecting')
    state.connection = 'connected'
    state.waiting = false
    active.running = false
    view.rerender(<Sidebar {...sidebar} />)
    expect(activeRow.getAttribute('data-state')).toBe('idle')
    expect(activeRow.textContent).toBe(active.displayTitle)
  })

  it('filters by conversation and project titles while preserving archive selection', () => {
    const { sidebar, active, other, previous, project } = navigation()
    render(<Sidebar {...sidebar} />)
    expect(screen.queryByRole('button', { name: previous.displayTitle })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: pt.searchProjects }))
    const search = screen.getByRole('textbox', { name: pt.searchProjects })
    fireEvent.change(search, { target: { value: `  ${active.displayTitle.toLocaleUpperCase()}  ` } })
    expect(screen.getByRole('button', { name: active.displayTitle })).toBeTruthy()
    expect(screen.queryByRole('button', { name: other.displayTitle })).toBeNull()
    expect(screen.getAllByRole('button', { name: pt.newTask })).toHaveLength(1)
    fireEvent.change(search, { target: { value: project.title } })
    expect(screen.getByRole('button', { name: project.title })).toBeTruthy()
    expect(screen.queryByRole('button', { name: active.displayTitle })).toBeNull()
    fireEvent.change(search, { target: { value: 'Tudo diferente' } })
    expect(screen.queryByRole('button', { name: project.title })).toBeNull()
    fireEvent.change(search, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: pt.showArchived }))
    expect(screen.getByRole('button', { name: previous.displayTitle })).toBeTruthy()
    expect(screen.queryByRole('button', { name: active.displayTitle })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: pt.showActive }))
    expect(screen.queryByRole('button', { name: previous.displayTitle })).toBeNull()
  })

  it('keeps an expanding rail and drawer commands independent of the selected panel', () => {
    const { sidebar, state, product, active, project } = navigation()
    state.selected = 'verboo.connections' as MainPanelId
    product.connections = { available: true, toolkits: [], accounts: [{ id: 'connection' as ConnectionId,
      toolkit: 'fixture', label: 'Fixture', status: 'connected' }] }
    const view = render(<Sidebar {...sidebar} collapsed />)
    expect(view.container.querySelector('[data-verboo-shell]')?.getAttribute('data-wide')).toBe('false')
    expect(screen.queryByRole('button', { name: active.displayTitle })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: pt.searchProjects }))
    expect(sidebar.toggleSidebar).toHaveBeenCalledOnce()
    view.rerender(<Sidebar {...sidebar} drawer />)
    expect(screen.getByRole('textbox', { name: pt.searchProjects })).toBeTruthy()
    expect(screen.getByRole('button', { name: pt.connections }).getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('button', { name: pt.connections }).querySelector('i')).toBeTruthy()
    expect(screen.getByRole('button', { name: active.displayTitle }).getAttribute('aria-current')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: pt.workspace }))
    expect(sidebar.selectPanel).toHaveBeenLastCalledWith(null)
    fireEvent.click(screen.getByRole('button', { name: pt.connections }))
    expect(sidebar.selectPanel).toHaveBeenLastCalledWith('verboo.connections')
    expect(screen.getByText(pt.automations)).toBeTruthy()
    expect(screen.getByText(pt.tasks)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Painel extra' }))
    expect(sidebar.selectPanel).toHaveBeenLastCalledWith('fixture-pane')
    const conversations = screen.getAllByRole('button', { name: pt.newTask })
    fireEvent.click(conversations[0]!)
    expect(sidebar.startSession).toHaveBeenCalledOnce()
    fireEvent.click(conversations[1]!)
    expect(sidebar.openWorkspace).toHaveBeenCalledExactlyOnceWith(project.workspaceId)
    expect(sidebar.toggleSidebar).toHaveBeenCalledTimes(6)
  })

  it('freezes the expanded width until the compact rail settles', async () => {
    vi.useFakeTimers()
    const { sidebar } = navigation()
    const view = render(<Sidebar {...sidebar} />)
    view.rerender(<Sidebar {...sidebar} collapsed width={64} />)
    const shell = view.container.querySelector<HTMLElement>('[data-verboo-shell]')!
    expect(shell.getAttribute('data-sidebar-fading')).toBe('true')
    expect(shell.style.width).toBe(`${sidebar.width}px`)
    await act(async () => { await vi.advanceTimersByTimeAsync(150) })
    expect(shell.getAttribute('data-sidebar-rail')).toBe('true')
    expect(shell.style.width).toBe('')
  })

  it('keeps the selected ungrouped conversation and labels a retained blank', () => {
    const { sidebar, state, active, other, sessions } = navigation()
    sessions.byId[active.id] = { ...active, retainedBy: {} }
    sessions.byId[other.id] = { ...other, retainedBy: { mainView: 1 } }
    const view = render(<Sidebar {...sidebar} />)
    expect(screen.getByRole('button', { name: other.displayTitle }).getAttribute('aria-current')).toBe('page')
    state.selected = 'verboo.analytics' as MainPanelId
    view.rerender(<Sidebar {...sidebar} />)
    expect(screen.getByRole('button', { name: other.displayTitle }).getAttribute('aria-current')).toBeNull()
    state.selected = null
    const draft = Object.values(sessions.byId).find(row => row.blank)!
    sessions.byId[other.id] = { ...other, retainedBy: {} }
    sessions.byId[draft.id] = { ...draft, retainedBy: { mainView: 1 } }
    view.rerender(<Sidebar {...sidebar} />)
    expect(screen.getAllByRole('button', { name: pt.newTask }).find(button => button.getAttribute('aria-current') === 'page')).toBeTruthy()
    expect(screen.queryByText(draft.displayTitle)).toBeNull()
  })

  it('recovers a failed project creation and replaces the loading or empty message correctly', async () => {
    const { sidebar, sessions, state } = navigation()
    const created = Promise.withResolvers<undefined>()
    const addProject = vi.fn<SidebarProps['addProject']>().mockReturnValueOnce(created.promise).mockResolvedValue(undefined)
    const view = render(<Sidebar {...sidebar} addProject={addProject} />)
    const add = screen.getByRole('button', { name: pt.addProject })
    fireEvent.click(add)
    expect(add.hasAttribute('disabled')).toBe(true)
    await act(async () => { created.reject(new Error('Fixture permissions failure')) })
    expect(screen.getByRole('alert').textContent).toBe(pt.actionFailed)
    await act(async () => { fireEvent.click(add) })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(addProject).toHaveBeenCalledTimes(2)

    sessions.ids = []
    sessions.byId = {}
    state.workspaces = { ...state.workspaces, state: 'error', phase: 'pending', items: [] }
    view.rerender(<Sidebar {...sidebar} addProject={addProject} />)
    expect(screen.getByRole('alert').textContent).toBe(pt.projectsUnavailable)
    expect(screen.queryByText(pt.projectsEmpty)).toBeNull()
    state.workspaces = { ...state.workspaces, state: 'idle', phase: 'ready' }
    view.rerender(<Sidebar {...sidebar} addProject={addProject} />)
    expect(screen.getByText(pt.projectsEmpty)).toBeTruthy()
  })

  it('leaves window controls in the native header and routes account actions through the sidebar menu', async () => {
    vi.stubGlobal('__VERBOO_DESKTOP__', { titlebar: 'overlay' })
    const { sidebar, product } = navigation()
    product.view = { status: 'credential-stored', attempt: null, links: { usageUrl: '', topUpUrl: '' } }
    const help = vi.fn()
    const signOut = vi.fn<SidebarProps['signOut']>().mockResolvedValue(true)
    render(<><Leading {...sidebar} /><Sidebar {...sidebar} help={help} signOut={signOut} /></>)
    expect(screen.queryByRole('button', { name: pt.expand })).toBeNull()
    expect(screen.queryByRole('button', { name: pt.collapse })).toBeNull()
    const account = screen.getByRole('button', { name: pt.account })
    fireEvent.click(account)
    fireEvent.click(screen.getByRole('menuitem', { name: pt.helpMenu }))
    fireEvent.click(screen.getByRole('menuitem', { name: pt.documentation }))
    expect(help).toHaveBeenCalledOnce()
    fireEvent.click(account)
    fireEvent.click(screen.getByRole('menuitem', { name: pt.signOut }))
    expect(signOut).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: pt.confirmSignOut })) })
    expect(signOut).toHaveBeenCalledOnce()
  })

  it('replaces the rail support link with the help center in the account menu', () => {
    vi.stubGlobal('__VERBOO_DESKTOP__', { titlebar: 'native' })
    const { sidebar } = navigation()
    const { container } = render(<Sidebar {...sidebar} help={vi.fn()} />)
    const footer = container.querySelector('footer')!
    expect(within(footer).queryByRole('link')).toBeNull()
    expect(within(footer).getAllByRole('button')).toHaveLength(1)
    expect(footer.querySelector('[data-usage-meters]')?.nextElementSibling)
      .toBe(within(footer).getByRole('button', { name: pt.account }).closest('footer > *'))
    const account = within(footer).getByRole('button', { name: pt.account })
    fireEvent.click(account)
    const help = screen.getByRole('menuitem', { name: pt.helpMenu })
    expect(help.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(help)
    expect(help.getAttribute('aria-expanded')).toBe('true')
    expect(sidebar.openSupport).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('menuitem', { name: pt.helpCenter }))
    expect(sidebar.openSupport).toHaveBeenCalledExactlyOnceWith()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('opens from the shell and delegates panel icon rendering through the requested slot', () => {
    const { sidebar } = navigation()
    const renderSlot = vi.fn(() => null)
    const id = 'fixture-pane' as MainPanelId
    const icon = { id, size: 20, active: true, renderSlot, renderFactorySlot: () => null } as ComponentProps<typeof PanelIcon>
    render(<><Leading {...sidebar} /><PanelIcon {...icon} /></>)
    fireEvent.click(screen.getByRole('button', { name: pt.expand }))
    expect(sidebar.toggleSidebar).toHaveBeenCalledOnce()
    expect(renderSlot).toHaveBeenCalledWith('sidebar.panellist', { size: 20, active: true }, { only: id })
  })
})

it('keeps the desktop rail mounted and restores Home disclosures after switching areas and collapsing', () => {
  vi.stubGlobal('__VERBOO_DESKTOP__', { titlebar: 'native' })
  const { sidebar, state, active, other, previous } = navigation()
  const view = render(<Sidebar {...sidebar} />)
  const home = screen.getByRole('button', { name: pt.navHome })
  const connections = screen.getByRole('button', { name: pt.connections })
  const recents = screen.getByRole('button', { name: pt.navRecent })
  const list = document.getElementById(recents.getAttribute('aria-controls')!)!
  expect(within(list).getByRole('button', { name: active.displayTitle })).toBeDefined()
  expect(within(list).getByRole('button', { name: other.displayTitle })).toBeDefined()
  expect(within(list).queryByRole('button', { name: previous.displayTitle })).toBeNull()
  expect(screen.getByRole('button', { name: pt.automations })).toBeDefined()
  expect(screen.queryByRole('button', { name: pt.tasks })).toBeNull()

  fireEvent.click(recents)
  expect(screen.getByRole('button', { name: pt.projects }).getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(connections)
  expect(sidebar.selectPanel).toHaveBeenCalledWith('verboo.connections')
  state.selected = 'verboo.connections' as MainPanelId
  view.rerender(<Sidebar {...sidebar} collapsed />)
  expect(connections.getAttribute('aria-current')).toBe('page')
  expect(screen.queryByRole('button', { name: pt.navRecent })).toBeNull()
  expect(screen.queryByRole('button', { name: pt.plugins })).toBeNull()

  fireEvent.click(home)
  state.selected = null
  view.rerender(<Sidebar {...sidebar} collapsed />)
  expect(screen.getByRole('button', { name: pt.navHome })).toBe(home)
  expect(screen.getByRole('button', { name: pt.account })).toBeDefined()
  view.rerender(<Sidebar {...sidebar} />)
  expect(screen.getByRole('button', { name: pt.navRecent })).toBe(recents)
  expect(recents.getAttribute('aria-expanded')).toBe('false')
})

it('searches desktop conversations, projects and actions by keyboard and restores the trigger on Escape', async () => {
  vi.stubGlobal('__VERBOO_DESKTOP__', { titlebar: 'overlay' })
  const { sidebar, active, previous, project } = navigation()
  let isOpen = false
  const props: SidebarProps = { ...sidebar, useNavigationSearch: <T,>(select: (open: boolean) => T): T => select(isOpen),
    setNavigationSearch: (open: boolean) => { isOpen = open; view.rerender(<Sidebar {...props} />) } }
  const view = render(<Sidebar {...props} />)
  const trigger = screen.getByRole('button', { name: pt.searchShort })
  fireEvent.click(trigger)
  const input = screen.getByRole('combobox', { name: pt.navSearch })
  expect(document.activeElement).toBe(input)
  for (const title of [active.displayTitle, project.title, pt.addProject]) {
    fireEvent.change(input, { target: { value: title } })
    expect(screen.getByRole('option', { name: title })).toBeDefined()
  }
  fireEvent.change(input, { target: { value: previous.displayTitle } })
  expect(screen.queryByRole('option')).toBeNull()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(document.activeElement).toBe(trigger)
  expect(screen.queryByRole('dialog')).toBeNull()

  fireEvent.click(trigger)
  const reopened = screen.getByRole('combobox')
  fireEvent.change(reopened, { target: { value: active.displayTitle } })
  const matched = screen.getByRole('option', { name: active.displayTitle })
  Object.defineProperty(matched, 'scrollIntoView', { value: vi.fn() })
  fireEvent.keyDown(reopened, { key: 'ArrowDown' })
  fireEvent.keyDown(reopened, { key: 'Enter' })
  expect(sidebar.openSession).toHaveBeenCalledExactlyOnceWith(active.id)
  for (const [title, invoked, args] of [
    [project.title, sidebar.openWorkspace, [project.workspaceId]],
    [pt.newTask, sidebar.startSession, []],
    [pt.addProject, sidebar.addProject, []],
    [pt.automations, sidebar.selectPanel, ['schedules']],
  ] as const) {
    fireEvent.click(trigger)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: title } })
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: title })) })
    expect(invoked).toHaveBeenCalledWith(...args)
  }
})


it('prioritizes open overlays before closing the native navigation drawer', () => {
  vi.stubGlobal('__VERBOO_DESKTOP__', { titlebar: 'native' })
  const { sidebar } = navigation()
  const view = render(<Sidebar {...sidebar} drawer />)
  for (const options of [{ key: 'Enter' }, { ctrlKey: true }, { altKey: true }, { metaKey: true },
    { shiftKey: true }, { isComposing: true }]) {
    fireEvent.keyDown(document, { key: 'Escape', ...options })
  }
  const prevented = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
  prevented.preventDefault()
  fireEvent(document, prevented)
  const menu = document.createElement('div')
  menu.setAttribute('role', 'menu')
  document.body.append(menu)
  try {
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(sidebar.toggleSidebar).not.toHaveBeenCalled()
  } finally {
    menu.remove()
  }
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(sidebar.toggleSidebar).toHaveBeenCalledOnce()

  view.rerender(<><button data-sidebar-toggle>Toggle fixture</button><Sidebar {...sidebar} drawer /></>)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(sidebar.toggleSidebar).toHaveBeenCalledTimes(2)
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Toggle fixture' }))
  view.rerender(<Sidebar {...sidebar} drawer collapsed />)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(sidebar.toggleSidebar).toHaveBeenCalledTimes(2)
  view.rerender(<Sidebar {...sidebar} drawer useNavigationSearch={select => select(true)} />)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(sidebar.toggleSidebar).toHaveBeenCalledTimes(2)
})

it('closes the drawer before navigating so the new page does not reopen it', () => {
  const { sidebar } = navigation()
  render(<Sidebar {...sidebar} drawer />)
  fireEvent.click(screen.getByRole('button', { name: pt.connections }))
  expect(sidebar.toggleSidebar).toHaveBeenCalledOnce()
  expect(sidebar.selectPanel).toHaveBeenCalledExactlyOnceWith('verboo.connections')
  expect(vi.mocked(sidebar.toggleSidebar).mock.invocationCallOrder[0])
    .toBeLessThan(vi.mocked(sidebar.selectPanel).mock.invocationCallOrder[0]!)
})

function addRecents(sessions: SessionListState, total: number) {
  for (let count = 0; count < total; count++) {
    const entry = session(`Recent ${count}`, { updatedAt: count + 1 })
    sessions.ids = [...sessions.ids, entry.id]
    sessions.byId[entry.id] = entry
  }
}

it('loads recent conversations as scrolling approaches the end of the list', () => {
  vi.stubGlobal('__VERBOO_DESKTOP__', { titlebar: 'native' })
  const observers: {
    target: Element | null
    options: IntersectionObserverInit | undefined
    report: (isIntersecting: boolean) => void
  }[] = []
  const disconnect = vi.fn()
  vi.stubGlobal('IntersectionObserver', class {
    private readonly entry: typeof observers[number]
    constructor(callback: (entries: Pick<IntersectionObserverEntry, 'isIntersecting'>[]) => void, options?: IntersectionObserverInit) {
      this.entry = { target: null, options, report: (isIntersecting) => { act(() => { callback([{ isIntersecting }]) }) } }
      observers.push(this.entry)
    }

    observe(target: Element) { this.entry.target = target }
    disconnect = disconnect
  })
  const { sidebar, sessions } = navigation()
  addRecents(sessions, 45)
  const view = render(<Sidebar {...sidebar} />)
  const list = document.getElementById(screen.getByRole('button', { name: pt.navRecent }).getAttribute('aria-controls')!)!
  const rows = () => list.querySelectorAll('[data-verboo-session]').length
  expect(within(list).queryByRole('button', { name: pt.showMore })).toBeNull()
  expect(rows()).toBe(20)
  expect(observers).toHaveLength(1)
  expect(observers[0]!.options?.root).toBe(document.querySelector('[data-verboo-navigation-scroll]'))
  expect(list.contains(observers[0]!.target)).toBe(true)
  observers[0]!.report(false)
  expect(rows()).toBe(20)
  observers[0]!.report(true)
  expect(rows()).toBe(40)
  expect(disconnect).toHaveBeenCalledTimes(1)
  observers[1]!.report(true)
  // Active and other conversations join the 45 added here.
  expect(rows()).toBe(47)
  expect(observers).toHaveLength(2)
  view.unmount()
  expect(disconnect).toHaveBeenCalledTimes(2)
})

it('shows every recent conversation when the browser cannot observe scrolling', () => {
  vi.stubGlobal('__VERBOO_DESKTOP__', { titlebar: 'native' })
  vi.stubGlobal('IntersectionObserver', undefined)
  const { sidebar, sessions } = navigation()
  addRecents(sessions, 45)
  render(<Sidebar {...sidebar} />)
  expect(screen.getByRole('button', { name: 'Recent 0' })).toBeTruthy()
})

it('handles desktop projects, archived recents and a missing scheduler without moving the rail', async () => {
  vi.stubGlobal('__VERBOO_DESKTOP__', { titlebar: 'native' })
  const { sidebar, sessions, state, other } = navigation()
  addRecents(sessions, 3)
  const addProject = vi.fn<SidebarProps['addProject']>().mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue(undefined)
  const view = render(<Sidebar {...sidebar} addProject={addProject} />)
  const projectToggle = screen.getByRole('button', { name: pt.projects })
  fireEvent.click(projectToggle)
  expect(projectToggle.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(projectToggle)
  const recents = screen.getByRole('button', { name: pt.navRecent })
  const list = document.getElementById(recents.getAttribute('aria-controls')!)!
  expect(within(list).getByRole('button', { name: 'Recent 0' })).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: pt.addProject })) })
  expect(screen.getByRole('alert').textContent).toBe(pt.actionFailed)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: pt.addProject })) })
  fireEvent.click(screen.getByRole('button', { name: pt.showArchived }))
  expect(screen.queryByRole('button', { name: pt.conversations })).toBeNull()

  state.workspaces = { ...state.workspaces, archivedSessionIds: [other.id] }
  view.rerender(<Sidebar {...sidebar} />)
  expect(screen.getByRole('button', { name: pt.conversations })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: pt.showActive }))
  state.workspaces = { ...state.workspaces, items: [], state: 'error', phase: 'ready' }
  view.rerender(<Sidebar {...sidebar} />)
  expect(screen.getByRole('alert').textContent).toBe(pt.projectsUnavailable)
  expect(screen.getByText(pt.projectsEmpty)).toBeTruthy()

  state.selected = 'schedules' as MainPanelId
  view.rerender(<Sidebar {...sidebar} collapsed />)
  expect(screen.getByRole('button', { name: pt.automations }).getAttribute('aria-current')).toBe('page')
  view.rerender(<Sidebar {...sidebar} useNavigation={select => select([])} />)
  expect(screen.queryByRole('button', { name: pt.automations })).toBeNull()
})
