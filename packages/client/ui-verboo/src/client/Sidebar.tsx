import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import {
  Menu,
  MenuItemButton,
  type MenuEntry,
  Modal,
  Tooltip,
  useCollapseSettled,
  useModalLayer,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { FactoryComponentPropsOf } from '@deepseek-ai/dsh-client-ui-slots'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SidebarProps, ProductProps } from './contracts.ts'
import { Brand, BrandMark } from './Brand.tsx'
import { CloudMark, CloudPercent } from './CloudStatus.tsx'
import { CloudReturn } from './CloudReturn.tsx'
import { CloudTip } from './CloudTip.tsx'
import { Glyph } from './Glyph.tsx'
import { DesktopUpdate } from './DesktopUpdate.tsx'
import { railPopupRect } from './rail-popup.ts'
import { UsageMeters } from './UsageMeters.tsx'
import { SignOutDialog } from './SignOutDialog.tsx'
import { sidebarConversationOrder, sidebarConversationRows } from './panes/ConversationSwitcher.tsx'
import { NavigationSearch, type NavigationResult } from './NavigationSearch.tsx'
import css from './Product.module.css'
const panels = {
  analytics: 'verboo.analytics' as MainPanelId,
  connections: 'verboo.connections' as MainPanelId,
  servers: 'verboo.servers' as MainPanelId,
  plan: 'verboo.plan' as MainPanelId,
  preferences: 'verboo.preferences' as MainPanelId,
}

/** Recent conversations revealed each time scrolling approaches the end of the list. */
const RECENT_PAGE = 20

/**
 * Open account navigation above the sidebar control in expanded and collapsed layouts.
 * @param options - profile identity, sidebar layout and navigation actions.
 * @returns the account control and its navigation menu.
 */
export function AccountMenu({ name, wide, selected, go, help, openSupport, signOut, busy = false, signOutFailed = false, t }: {
  name: string | null | undefined
  wide: boolean
  selected: MainPanelId | null
  go: (id: MainPanelId) => void
  help: () => void
  openSupport: () => void
  signOut?: (() => Promise<boolean>) | undefined
  busy?: boolean
  signOutFailed?: boolean
  t: SidebarProps['t']
}) {
  const [open, setOpen] = useState(false)
  const [confirmSignOut, setConfirmSignOut] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const getMenuRect = useCallback(() => railPopupRect(trigger), [])
  const displayName = name?.trim() || t('account')
  const words = name?.trim().split(/\s+/u) ?? []
  const initials = [words[0], words.length > 1 ? words.at(-1) : undefined]
    .map(word => Array.from(word ?? '')[0] ?? '').join('').toLocaleUpperCase()
  const avatar = <span className={css.avatar} aria-hidden="true">{initials || <Glyph name="circle-user-round" size={18} />}</span>
  const entries = [
    { id: 'preferences', icon: 'settings-2' },
    { id: 'analytics', icon: 'chart-no-axes-combined' },
    { id: 'plan', icon: 'credit-card' },
  ] as const
  const active = entries.some(({ id }) => panels[id] === selected)
  const footer: MenuEntry[] = [{
    id: 'help',
    label: <span className={css.profileHelpLabel}>{t('helpMenu')}<Glyph name="chevron-right" size={14} /></span>,
    icon: <Glyph name="circle-help" size={16} />,
    submenu: [
      { id: 'helpCenter', label: t('helpCenter'), icon: <Glyph name="globe" size={16} /> },
      { id: 'documentation', label: t('documentation'), icon: <Glyph name="book-open-text" size={16} /> },
    ],
  }]
  if (signOut !== undefined) footer.push({ id: 'signOut', label: t('signOut'), icon: <Glyph name="log-out" size={16} /> })
  return <>
    <Menu open={open} onClose={() => { setOpen(false) }} side={wide ? 'top' : 'right'}
      portal align={wide ? 'start' : 'end'} autoFocus getAnchorRect={getMenuRect}
      className={css.profileMenu} listClassName={css.profileMenuList} footer={footer}
      onSelect={(id) => {
        setOpen(false)
        switch (id) {
          case 'helpCenter': openSupport(); break
          case 'documentation': help(); break
          case 'signOut': setConfirmSignOut(true); break
        }
      }}
      anchor={<Tooltip portal label={t('account')} disabled={wide}>
        <button ref={trigger} type="button" className={css.profileShortcut} data-active={active}
          aria-label={t('account')} aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
          {avatar}
          {wide && <><span className={css.profileName}>{displayName}</span><Glyph name="chevron-down" size={16} /></>}
        </button>
      </Tooltip>}>
      <div className={css.profileMenuIdentity} role="presentation">
        {avatar}
        <span>{displayName}</span>
      </div>
      {entries.map(({ id, icon }) => <MenuItemButton key={id} icon={<Glyph name={icon} size={16} />}
        current={selected === panels[id]} onSelect={() => { setOpen(false); go(panels[id]) }}>
        {t(id)}
      </MenuItemButton>)}
    </Menu>
    {signOut !== undefined && <SignOutDialog open={confirmSignOut} busy={busy} failed={signOutFailed}
      onClose={() => { setConfirmSignOut(false) }} signOut={signOut} t={t} />}
  </>
}

function ConversationRow({
  session,
  active,
  props,
  close,
}: {
  session: SessionSummary
  active: boolean
  props: SidebarProps
  close: () => void
}) {
  const connection = props.useExecutionConnection(state => state)
  const waiting = props.useSessionStatus(state => state.get(session.id)?.pendingInteraction !== undefined)
  const state = connection === undefined ? 'connecting' : connection !== 'connected' ? 'reconnecting' : waiting ? 'waiting' : session.running ? 'working' : 'idle'
  const title = session.blank ? props.t('newTask') : session.displayTitle
  const openMenu = (point: { x: number; y: number }) =>{
    props.sessionMenu(session.id, session.displayTitle, point) }
  return (
    <div
      className={css.sessionItem}
      data-active={active}
      data-verboo-session={session.id}
      data-state={state}
      onContextMenu={(event) => {
        event.preventDefault()
        openMenu({ x: event.clientX, y: event.clientY })
      }}
    >
      <button
        className={css.sessionRow}
        aria-label={title}
        aria-current={active ? 'page' : undefined}
        title={title}
        onClick={() => {
          props.openSession(session.id)
          close()
        }}
      >
        {state === 'working' && (
          <span className={css.sessionActivity} role="status" aria-label={props.t('executionWorking')}>
            <Glyph name="loader-circle" size={12} />
          </span>
        )}
        {state === 'waiting' && <span className={css.sessionWaiting} role="status" aria-label={props.t('executionWaiting')} title={props.t('executionWaiting')} />}
        <span className={css.sessionTitle}>{title}</span>
      </button>
      <Tooltip portal label={props.t('conversationActions')}>
        <button
          className={css.rowMore}
          aria-label={`${props.t('conversationActions')}: ${title}`}
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect()
            openMenu({ x: box.right, y: box.bottom })
          }}
        >
          <Glyph name="ellipsis" size={15} />
        </button>
      </Tooltip>
    </div>
  )
}
/** Render a project with an accessible animated conversation list.
 * @param options - project data, session rows, navigation actions and close behavior.
 * @returns the project disclosure and its action menu.
 */
export function ProjectGroup({
  workspace,
  sessions,
  current,
  props,
  query,
  close,
}: {
  workspace: WorkspaceView
  sessions: SessionSummary[]
  current: SessionId | undefined
  props: SidebarProps
  query: string
  close: () => void
}) {
  const [menu, setMenu] = useState(false)
  const cloudOffered = props.useProjectCloud(workspace.path, cloud => cloud?.offered === true)
  const cloudTurn = props.useProjectCloud(workspace.path, cloud =>
    cloud?.offered !== true || cloud.change !== null ? null : cloud.place?.away === true ? 'cloudTurnOff' : 'cloudTurnOn')
  const cloudDetails = props.useProjectCloud(workspace.path, cloud =>
    cloud?.offered === true && (cloud.place !== null || cloud.change !== null))
  const savedExpanded = props.useProjectDisclosure(s => s.value?.collapsedProjectFolders[workspace.workspaceId] !== true)
  const [pendingExpanded, setPendingExpanded] = useState<boolean | null>(null)
  const [disclosureFailed, setDisclosureFailed] = useState(false)
  const expanded = pendingExpanded ?? savedExpanded
  const write = useRef(0)
  const listId = useId()
  const toggleRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (pendingExpanded === savedExpanded) setPendingExpanded(null)
  }, [pendingExpanded, savedExpanded])
  const toggle = async () => {
    const next = !expanded
    const revision = ++write.current
    if (!next && listRef.current?.contains(document.activeElement)) toggleRef.current?.focus()
    setPendingExpanded(next)
    setDisclosureFailed(false)
    const saved = await props.setProjectExpanded(workspace.workspaceId, next).catch(() => false)
    if (!saved && revision === write.current) {
      setPendingExpanded(null)
      setDisclosureFailed(true)
    }
  }
  const [action, setAction] = useState<'rename' | 'remove' | null>(null)
  const [title, setTitle] = useState(workspace.title)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const submit = async () => {
    setBusy(true)
    setFailed(false)
    try {
      if (action === 'rename')
        await props.renameProject(workspace.workspaceId, title.trim())
      else await props.removeProject(workspace.workspaceId)
      setAction(null)
    } catch (_error) {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={css.projectGroup}>
      <div className={css.projectHeader} data-verboo-project>
        <CloudMark path={workspace.path} title={workspace.title} useProjectCloud={props.useProjectCloud}
          openCloud={props.openCloud} toggleCloud={props.toggleCloud} t={props.t} />
        <button type="button" className={css.projectToggle} ref={toggleRef}
          aria-expanded={expanded} aria-controls={listId} onClick={() => { void toggle() }}>
          {!cloudOffered && <Glyph name="folder" size={16} />}
          <span>{workspaceDisplayTitle(workspace.title,props.t('workspace'))}</span>
        </button>
        <CloudPercent path={workspace.path} useProjectCloud={props.useProjectCloud} t={props.t} />
        <Menu
          open={menu}
          onClose={() =>{  setMenu(false) }}
          portal
          align="end"
          anchor={
            <button
              className={css.rowMore}
              aria-label={`${props.t('projectActions')}: ${workspace.title}`}
              onClick={(event) => {
                event.preventDefault()
                setMenu(!menu)
              }}
            >
              <Glyph name="ellipsis" size={15} />
            </button>
          }
          items={[
            ...cloudTurn === null ? [] : [{ id: 'cloudTurn', label: props.t(cloudTurn) }],
            ...cloudDetails ? [{ id: 'cloudDetails', label: props.t('cloudDetails') }] : [],
            {
              id: 'rename',
              label: props.t('renameProject'),
              disabled: !props.useWorkspaceAccess(
                workspace.workspaceId,
                'workspace/rename',
              ),
            },
            {
              id: 'remove',
              label: props.t('removeProject'),
              disabled: !props.useWorkspaceAccess(
                workspace.workspaceId,
                'workspace/delete',
              ),
            },
          ]}
          onSelect={(id) => {
            setMenu(false)
            if (id === 'cloudTurn' || id === 'cloudDetails') {
              if (id === 'cloudTurn') props.toggleCloud(workspace.path)
              else props.openCloud(workspace.path)
              return
            }
            setFailed(false)
            setTitle(workspace.title)
            setAction(id === 'rename' ? 'rename' : 'remove')
          }}
        />
      </div>
      {disclosureFailed && <p className={css.error} role="alert">{props.t('actionFailed')}</p>}
      <div className={css.projectDisclosure} data-expanded={expanded}>
        <div className={css.projectDisclosureInner} id={listId} ref={listRef} aria-hidden={!expanded}
          {...{ inert: expanded ? undefined : '' }}>
          <div className={css.sessionList}>
            {query === '' && (
              <button
                className={css.projectStart}
                onClick={() => {
                  props.openWorkspace(workspace.workspaceId)
                  close()
                }}
              >
                <Glyph name="plus" size={13} />
                {props.t('newTask')}
              </button>
            )}
            {sessions.map(session => (
              <ConversationRow
                key={session.id}
                session={session}
                active={current === session.id}
                props={props}
                close={close}
              />
            ))}
          </div>
        </div>
      </div>
      <Modal
        open={action !== null}
        onClose={() => {
          if (!busy) setAction(null)
        }}
        title={props.t(action === 'rename' ? 'renameProject' : 'removeProject')}
        description={props.t(
          action === 'rename'
            ? 'renameProjectDescription'
            : 'removeProjectDescription',
        )}
        closeLabel={props.t('close')}
        className={css.confirmDialog as string}
        footer={
          <>
            <button
              className={css.secondary}
              disabled={busy}
              onClick={() =>{  setAction(null) }}
            >
              {props.t('cancel')}
            </button>
            <button
              className={css.primary}
              disabled={busy || (action === 'rename' && title.trim() === '')}
              onClick={() => {
                void submit()
              }}
            >
              {props.t(action === 'rename' ? 'save' : 'removeProject')}
            </button>
          </>
        }
      >
        <div className={css.connectForm}>
          {action === 'rename' ? (
            <>
              <label htmlFor={`project-${workspace.workspaceId}`}>
                {props.t('projectName')}
              </label>
              <input
                id={`project-${workspace.workspaceId}`}
                value={title}
                maxLength={100}
                onChange={(event) =>{  setTitle(event.target.value) }}
                data-modal-autofocus
              />
            </>
          ) : (
            <p className={css.confirmIdentity}>{workspace.title}</p>
          )}
          {failed && (
            <p className={css.error} role="alert">
              {props.t('actionFailed')}
            </p>
          )}
        </div>
      </Modal>
    </div>
  )
}
/** Product navigation reads the canonical Workspace and Session controllers. */
export function Sidebar(props: SidebarProps) {
  const { t, collapsed, drawer, toggleSidebar, usePanelInfo } = props
  const windowHeader = globalThis.__VERBOO_DESKTOP__?.titlebar !== undefined
  const state = props.useProduct(s => s)
  const desktopUpdate = props.useDesktopUpdate(s => s)
  const navigationSearch = props.useNavigationSearch(s => s)
  const extras = props.useNavigation(s => s)
  const selected = usePanelInfo(s => s.activePanelId)
  const ref = useRef<HTMLDivElement>(null)
  // Collapse is a slide plus crossfade, never a morph: the content keeps its
  // expanded layout (frozen inline width) and fades in place while the frame's
  // column slides and clips it. The rail layout only applies once the fade has
  // settled, so no row reflows mid-slide and nothing pops.
  const settled = useCollapseSettled(collapsed, drawer)
  const wide = drawer || !collapsed || !settled
  // The frozen width is the last expanded one; the sliding column then clips
  // the fading content instead of squeezing it.
  const lastWideWidth = useRef(props.width)
  if (drawer || !collapsed) lastWideWidth.current = props.width
  // Only a live collapse animates the rail in; a page that starts collapsed
  // renders it statically.
  const animateRail = useRef(!collapsed)
  if (drawer || !collapsed) animateRail.current = !collapsed
  useModalLayer(ref, !windowHeader && drawer && !collapsed, toggleSidebar)
  useEffect(() => {
    if (!windowHeader || !drawer || collapsed || navigationSearch) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing
        || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey
        || document.querySelector('[role="dialog"][aria-modal="true"], [role="menu"]')) return
      event.preventDefault()
      toggleSidebar()
      document.querySelector<HTMLButtonElement>('[data-sidebar-toggle]')?.focus({ preventScroll: true })
    }
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('keydown', escape) }
  }, [windowHeader, drawer, collapsed, navigationSearch, toggleSidebar])
  const workspaces = props.useWorkspaces(s => s)
  const sessions = props.useSessions(s => s)
  const current = Object.values(sessions.byId).find(
    s => (s.retainedBy.mainView ?? 0) > 0,
  )?.id
  const [adding, setAdding] = useState(false)
  const [projectError, setProjectError] = useState(false)
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [archived, setArchived] = useState(false)
  const [projectsExpanded, setProjectsExpanded] = useState(true)
  const [recentsExpanded, setRecentsExpanded] = useState(true)
  const [recentLimit, setRecentLimit] = useState(RECENT_PAGE)
  const recentEnd = useRef<HTMLDivElement>(null)
  const projectsId = useId()
  const recentsId = useId()
  const openProject = async () => {
    setAdding(true)
    setProjectError(false)
    try {
      await props.addProject()
    } catch (_error) {
      setProjectError(true)
    } finally {
      setAdding(false)
    }
  }
  const closeDrawer = () => {
    if (drawer && !collapsed) toggleSidebar()
  }
  const go = (id: MainPanelId | null) => {
    closeDrawer()
    props.selectPanel(id)
  }
  const needle = query.trim().toLocaleLowerCase()
  const rows = (ids: readonly SessionId[]) =>
    sidebarConversationRows(ids, sessions, workspaces, current, archived)
      .filter(s => needle === '' || s.displayTitle.toLocaleLowerCase().includes(needle))
  const owned = new Set(workspaces.items.flatMap(w => w.sessionIds))
  const ungrouped = rows(sessions.ids.filter(id => !owned.has(id)))
  const update = <DesktopUpdate state={desktopUpdate} t={t} install={props.installDesktopUpdate}
    setPaused={props.pauseDesktopUpdate} cancel={props.cancelDesktopUpdate} retry={props.retryDesktopUpdate} />
  const account = (full: boolean) => <AccountMenu name={state.profile?.name} wide={full} selected={selected} go={go} t={t}
    help={props.help} openSupport={props.openSupport} signOut={state.view?.status === 'credential-stored' ? () => props.signOut() : undefined}
    busy={state.busy !== null} signOutFailed={state.actionFailed === 'sign-out'} />
  const projectTools = (
    <div className={css.sectionActions}>
      {(windowHeader || wide) && (
        <Tooltip
          portal
          label={t(archived ? 'showActive' : 'showArchived')}
        >
          <button
            className={css.iconButton}
            aria-label={t(archived ? 'showActive' : 'showArchived')}
            aria-pressed={archived}
            onClick={() =>{  setArchived(!archived) }}
          >
            <Glyph name="archive" size={14} />
          </button>
        </Tooltip>
      )}
      <Tooltip portal label={t('addProject')}>
        <button
          className={css.iconButton}
          disabled={adding}
          aria-label={t('addProject')}
          data-verboo-tour-project
          onClick={() => {
            void openProject()
          }}
        >
          <Glyph name={adding ? 'loader-circle' : 'plus'} size={15} />
        </button>
      </Tooltip>
    </div>
  )
  const projectGroups = (
    <>
      {needle === '' && !archived && <CloudReturn {...props} opened={closeDrawer} />}
      {needle === '' && !archived && <CloudTip useCloudTip={props.useCloudTip} dismissCloudTip={props.dismissCloudTip} t={t} />}
      {workspaces.items
        .map(workspace => ({
          workspace,
          rows: rows(workspace.sessionIds),
        }))
        .filter(
          ({ workspace, rows }) =>
            needle === '' ||
            rows.length > 0 ||
            workspace.title.toLocaleLowerCase().includes(needle),
        )
        .map(({ workspace, rows }) => (
          <ProjectGroup
            key={workspace.workspaceId}
            workspace={workspace}
            sessions={rows}
            current={selected === null ? current : undefined}
            props={props}
            query={query}
            close={closeDrawer}
          />
        ))}
    </>
  )
  const recent = windowHeader
    ? (archived
      ? sidebarConversationRows(sessions.ids.filter(id => !owned.has(id)), sessions, workspaces, current, true)
      : sidebarConversationOrder(sessions, workspaces, current).filter(session => !session.blank))
      .sort((left, right) => right.updatedAt - left.updatedAt)
    : []
  const moreRecent = recent.length > recentLimit
  useEffect(() => {
    const end = recentEnd.current
    if (end === null) return
    if (typeof IntersectionObserver === 'undefined') {
      setRecentLimit(Infinity)
      return
    }
    // A new observer reports its target immediately, so each page keeps loading until the list outgrows the scroll area.
    const observer = new IntersectionObserver((entries) => {
      if (entries.at(-1)?.isIntersecting === true) setRecentLimit(recentLimit + RECENT_PAGE)
    }, { root: end.closest('[data-verboo-navigation-scroll]'), rootMargin: '0px 0px 240px' })
    observer.observe(end)
    return () => { observer.disconnect() }
  }, [recentLimit, moreRecent])
  const automation = extras.find(panel => panel.id === 'schedules')
  const start = () => {
    closeDrawer()
    props.startSession()
  }
  const railEntries = [
    { id: null, label: t('navHome'), icon: 'house' },
    { id: panels.connections, label: t('connections'), icon: 'cable' },
    ...(state.servers?.enabled === true ? [{ id: panels.servers, label: t('servers'), icon: 'server' } as const] : []),
    ...(automation === undefined ? [] : [{ id: automation.id, label: t('automations'), icon: 'clock-3' } as const]),
  ] as const
  const searchResults: NavigationResult[] = !navigationSearch ? [] : [
    ...sidebarConversationOrder(sessions, workspaces, current)
      .filter(session => !session.blank)
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .map(session => ({ id: `session:${session.id}`, title: session.displayTitle, icon: 'message-square' as const,
        run: () => { closeDrawer(); props.openSession(session.id) } })),
    ...workspaces.items.map(project => ({ id: `project:${project.workspaceId}`,
      title: workspaceDisplayTitle(project.title, t('workspace')), icon: 'folder-closed' as const,
      run: () => { closeDrawer(); props.openWorkspace(project.workspaceId) } })),
    { id: 'new', title: t('newTask'), icon: 'square-pen', run: start },
    { id: 'project', title: t('addProject'), icon: 'folder-plus', run: () => { void openProject() } },
    ...railEntries.map(({ id, label, icon }) => ({ id: `area:${id}`, title: label, icon, run: () => { go(id) } })),
  ]
  if (windowHeader) return (
    <div ref={ref} className={css.desktopSidebar} data-verboo-shell data-wide={!collapsed} data-context-open={!collapsed || undefined}>
      <div className={css.desktopRail} data-verboo-rail>
        <nav className={css.railNavigation} aria-label={t('navigation')}>
          {railEntries.map(({ id, label, icon }) => (
            <Tooltip portal key={id ?? 'home'} label={label}>
              <button type="button" className={css.navRow} data-active={selected === id} aria-label={label}
                aria-current={selected === id ? 'page' : undefined}
                data-verboo-tour-connections={id === panels.connections || undefined}
                onClick={() => { props.selectPanel(id) }}>
                <Glyph name={icon} />
              </button>
            </Tooltip>
          ))}
        </nav>
        <footer className={css.railFoot}>
          {props.renderSlot('sidebar.footer.row', { wide: false })}
          <UsageMeters {...props} wide={false} />
          {account(false)}
        </footer>
      </div>
      <div id="verboo-desktop-context" className={css.desktopContext} hidden={collapsed}>
        <div className={css.sidebarHead}>
          <Brand t={t} />
          <Tooltip portal label={t('searchShort')}>
            <button type="button" className={css.iconButton} aria-label={t('searchShort')} onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true })
              props.setNavigationSearch(true)
            }}>
              <Glyph name="search" />
            </button>
          </Tooltip>
        </div>
        <button type="button" className={css.newTask} onClick={start}>
          <Glyph name="square-pen" />
          <span>{t('newTask')}</span>
        </button>
        <div className={css.desktopScroll} data-verboo-navigation-scroll>
          <div className={css.sectionHeader}>
            <button type="button" className={css.sectionToggle} aria-expanded={projectsExpanded}
              aria-controls={projectsId} onClick={() => { setProjectsExpanded(value => !value) }}>
              {t(archived ? 'archived' : 'projects')}<Glyph name={projectsExpanded ? 'chevron-down' : 'chevron-right'} size={14} />
            </button>
            {projectTools}
          </div>
          {(projectError || workspaces.state === 'error') && (
            <p className={css.error} role="alert">
              {t(projectError ? 'actionFailed' : 'projectsUnavailable')}
            </p>
          )}
          <div id={projectsId} hidden={!projectsExpanded}>
            {projectGroups}
            {workspaces.phase === 'ready' && workspaces.items.length === 0 && (
              <p className={css.sidebarEmpty}>{t('projectsEmpty')}</p>
            )}
          </div>
          {(recent.length > 0 || !archived) && <section className={css.recentSection}>
            <div className={css.sectionHeader}>
              <button type="button" className={css.sectionToggle} aria-expanded={recentsExpanded}
                aria-controls={recentsId} onClick={() => { setRecentsExpanded(value => !value) }}>
                {t(archived ? 'conversations' : 'navRecent')}<Glyph name={recentsExpanded ? 'chevron-down' : 'chevron-right'} size={14} />
              </button>
            </div>
            <div id={recentsId} hidden={!recentsExpanded}>
              {recent.slice(0, recentLimit).map(session => (
                <ConversationRow key={session.id} session={session} active={current === session.id} props={props} close={closeDrawer} />
              ))}
              {moreRecent && <div ref={recentEnd} className={css.recentEnd} aria-hidden="true" data-verboo-recent-end />}
            </div>
          </section>}
        </div>
      </div>
      <div className={css.desktopUpdateDock}>{update}</div>
      <NavigationSearch open={navigationSearch} t={t} results={searchResults} onClose={() => {
        props.setNavigationSearch(false)
      }} />
    </div>
  )
  const content = (
    <div ref={ref} className={css.sidebar} data-wide={wide} data-verboo-shell
      data-sidebar-fading={!drawer && collapsed && wide || undefined}
      data-sidebar-rail={!wide && animateRail.current || undefined}
      style={wide ? { width: !drawer && collapsed ? lastWideWidth.current : props.width } : undefined}>
      <div className={css.sidebarHead}>
        {wide ? <Brand t={t} /> : <BrandMark />}
        <Tooltip portal label={t(collapsed ? 'expand' : 'collapse')}>
          <button
            className={css.iconButton}
            aria-label={t(collapsed ? 'expand' : 'collapse')}
            onClick={toggleSidebar}
            data-sidebar-toggle
          >
            <Glyph
              name={collapsed ? 'panel-left-open' : 'panel-left-close'}
              size={17}
            />
          </button>
        </Tooltip>
      </div>
      <Tooltip portal label={t('newTask')} disabled={wide}>
        <button
          className={css.newTask}
          onClick={() => {
            props.startSession()
            closeDrawer()
          }}
          aria-label={t('newTask')}
        >
          <span className={css.newTaskIcon}><Glyph name="plus" size={14} /></span>
          {wide && <span>{t('newTask')}</span>}
        </button>
      </Tooltip>
      <nav className={css.navigation} aria-label={t('navigation')}>
        <Tooltip portal label={t('searchProjects')} disabled={wide}>
          <button className={css.navRow} aria-label={t('searchProjects')} aria-pressed={searching}
            onClick={() => {
              // The rail has no room for the field, so searching expands the column first.
              if (collapsed) toggleSidebar()
              setSearching(!searching)
            }}>
            <Glyph name="search" />
            {wide && <span>{t('searchShort')}</span>}
          </button>
        </Tooltip>
        <Tooltip portal label={t('workspace')} disabled={wide}>
          <button
            className={css.navRow}
            data-active={selected === null}
            onClick={() =>{  go(null) }}
            aria-label={t('workspace')}
            aria-current={selected === null ? 'page' : undefined}
          >
            <Glyph name="layout-grid" />
            {wide && <span>{t('workspace')}</span>}
          </button>
        </Tooltip>
        <Tooltip portal label={t('connections')} disabled={wide}>
          <button
            className={css.navRow}
            data-active={selected === panels.connections}
            onClick={() =>{  go(panels.connections) }}
            aria-label={t('connections')}
            data-verboo-tour-connections
            aria-current={selected === panels.connections ? 'page' : undefined}
          >
            <Glyph name="cable" />
            {wide && <span>{t('connections')}</span>}
            {wide &&
              state.connections?.accounts.some(
                a => a.status === 'connected',
              ) && <i className={css.dot} />}
          </button>
        </Tooltip>
        {state.servers?.enabled === true && <Tooltip portal label={t('servers')} disabled={wide}>
          <button className={css.navRow} data-active={selected === panels.servers} aria-label={t('servers')}
            aria-current={selected === panels.servers ? 'page' : undefined} onClick={() => { go(panels.servers) }}>
            <Glyph name="server" />
            {wide && <span>{t('servers')}</span>}
          </button>
        </Tooltip>}
        {extras.map(panel => (
          <Tooltip portal key={panel.id} label={panel.label} disabled={wide}>
            <button
              className={css.navRow}
              data-active={selected === panel.id}
              onClick={() =>{  go(panel.id) }}
              aria-label={panel.label}
            >
              <Glyph name={panel.id === 'schedules' ? 'clock-3' : 'workflow'} />
              {wide && (
                <span>
                  {panel.id === 'schedules'
                    ? t('automations')
                    : panel.id === 'jobs'
                      ? t('tasks')
                      : panel.label}
                </span>
              )}
            </button>
          </Tooltip>
        ))}
      </nav>
      <div className={css.projectArea}>
        <div className={css.sectionHeader}>
          {wide && (
            <p className={css.sectionLabel}>
              {t(archived ? 'archived' : 'projects')}
            </p>
          )}
          {projectTools}
        </div>
        {searching && wide && (
          <label className={css.projectSearch}>
            <input
              autoFocus
              value={query}
              placeholder={t('searchProjects')}
              aria-label={t('searchProjects')}
              onChange={(event) =>{  setQuery(event.target.value) }}
            />
          </label>
        )}
        {(projectError || workspaces.state === 'error') && (
          <p className={css.error} role="alert">
            {t(projectError ? 'actionFailed' : 'projectsUnavailable')}
          </p>
        )}
        {wide && (
          <div className={css.projectList}>
            {projectGroups}
            {ungrouped.length > 0 && (
              <div className={css.ungrouped}>
                <p className={css.sectionLabel}>{t('conversations')}</p>
                {ungrouped.map(session => (
                  <ConversationRow
                    key={session.id}
                    session={session}
                    active={session.id === current && selected === null}
                    props={props}
                    close={closeDrawer}
                  />
                ))}
              </div>
            )}
            {workspaces.phase === 'ready' &&
              workspaces.items.length === 0 &&
              ungrouped.length === 0 && (
              <p className={css.sidebarEmpty}>{t('projectsEmpty')}</p>
            )}
          </div>
        )}
      </div>
      {update}
      <footer className={css.sidebarFoot}>
        {props.renderSlot('sidebar.footer.row', { wide })}
        <UsageMeters {...props} wide={wide} />
        {account(wide)}
      </footer>
    </div>
  )
  return content
}
export function Leading(props: ProductProps) {
  if (globalThis.__VERBOO_DESKTOP__?.titlebar !== undefined) return null
  return (
    <Tooltip portal label={props.t('expand')}>
      <button
        className={css.iconButton}
        onClick={props.toggleSidebar}
        aria-label={props.t('expand')}
        data-sidebar-opener
      >
        <Glyph name="panel-left-open" />
      </button>
    </Tooltip>
  )
}
export function PanelIcon({
  id,
  size,
  active,
  renderSlot,
}: FactoryComponentPropsOf<'sidebar.panel.icon'>) {
  return renderSlot('sidebar.panellist', { size, active }, { only: id })
}
