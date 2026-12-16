/** Product pane composition over the shipped Conversation content and controls. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { Menu, MenuItemButton, Tooltip, observeComposition } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  InjectFace,
  PropsLocale,
  PropsRenderFactories,
  PropsRenderSlots,
  PropsRuntime,
  HostObservable,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { CONVERSATION_WIDTHS, type Config } from '../../config.ts'
import type { PaneSnapshot } from './controller.ts'
import { leaves, MAX_PANES, minimumSize, rectangles, boxAt } from './layout.ts'
import type { PaneAxis, PaneLeaf, PaneNode, PaneRect, PaneSplit } from './layout.ts'
import { Glyph } from '../Glyph.tsx'
import { paneShortcutKeys } from './shortcut-labels.ts'
import css from './Panes.module.css'

/** Narrow pane commands and independent layout observation. */
export interface PanesInjected {
  hooks: {
    panes: HostObservable<PaneSnapshot>
    paneSaveError: HostObservable<boolean>
    panePreferences: HostObservable<ConfigFormSnapshot<Pick<Config, 'paneLayout' | 'conversationWidth'>>>
    windowHeaderTarget: HostObservable<HTMLDivElement | null>
  }
  minimumWidth: number
  minimumHeight: number
  focusPane(id: string): void
  focusPaneInput(id: string): void
  focusComposer(id: string): void
  paneFocusTarget(ownerId: string): HTMLElement | null
  splitPane(id: string, axis: PaneAxis): void
  closePane(id: string): void
  resizePane(id: string, ratio: number, persist?: boolean): void
  savePanes(): void
  choosePane(id: string | null): void
  selectConversation(id: string, sessionId: SessionId): void
  createConversation(id: string, workspaceId: WorkspaceId, adopt?: (sessionId: SessionId) => void): Promise<void>
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** One explicit Session-scoped occurrence of the existing Conversation. */
    'verboo.pane': {
      kind: 'single'
      scope: 'session-maybe'
      owner: { pane: PaneLeaf; canSplitX: boolean; canSplitY: boolean }
    }
  }
}

/** Root renderer receives layout only; stream subscriptions stay inside each pane. */
export type PanesProps = PropsRuntime<'main'> &
  PropsRenderSlots<'verboo.pane'> &
  PropsLocale<'verboo'> &
  InjectFace<PanesInjected>
/** Independent conversation renderer and inherited Session input. */
export type PaneProps = PropsRuntime<'verboo.pane'> &
  PropsRenderFactories &
  PropsLocale<'verboo'> &
  InjectFace<PanesInjected>

/**
 * Find the pane by its layout identity, including from a portaled header.
 * @param id - Identity of a leaf in the pane layout.
 * @returns The mounted pane when it is visible in this workspace.
 */
export function findPaneElement(id: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('[data-pane-id]')].find(element => element.dataset.paneId === id)
}

/** Normalize a rectangle into percentage positioning without remounting leaves during splits.
 * @param box - fractional rectangle.
 * @returns inline geometry. */
function position(box: PaneRect): CSSProperties {
  return {
    left: `${box.x * 100}%`,
    top: `${box.y * 100}%`,
    width: `${box.width * 100}%`,
    height: `${box.height * 100}%`,
  }
}
function splits(node: PaneNode): PaneSplit[] {
  return node.kind === 'pane' ? [] : [node, ...splits(node.first), ...splits(node.second)]
}

/** Use the same infinity mark as the startup document in the workspace. */
function PaneLoading({ label }: { label: string }) {
  return (
    <div className={css.loading} role="status" aria-label={label} data-verboo-pane-loading>
      <span className="verboo-startup-symbol" aria-hidden="true">∞</span>
    </div>
  )
}

/** Resize one subtree with pointer capture and accessible keyboard adjustments. */
function Divider({
  node,
  box,
  width,
  height,
  minimumWidth,
  minimumHeight,
  resize,
  save,
  label,
}: {
  node: PaneSplit
  box: PaneRect
  width: number
  height: number
  minimumWidth: number
  minimumHeight: number
  resize: (id: string, ratio: number, persist?: boolean) => void
  save: () => void
  label: string
}) {
  const horizontal = node.axis === 'x'
  const span = horizontal ? box.width * width : box.height * height
  const first = minimumSize(node.first, minimumWidth, minimumHeight)
  const second = minimumSize(node.second, minimumWidth, minimumHeight)
  const low = (horizontal ? first.width : first.height) / span
  const high = 1 - (horizontal ? second.width : second.height) / span
  const clamp = (ratio: number) => Math.max(low, Math.min(high, ratio))
  const drag = useRef<{ start: number; ratio: number } | null>(null)
  const finish = (event: ReactPointerEvent<HTMLDivElement>) => {
    save()
    drag.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId)
  }
  const style: CSSProperties = horizontal
    ? { left: `${(box.x + box.width * node.ratio) * 100}%`, top: `${box.y * 100}%`, height: `${box.height * 100}%` }
    : { top: `${(box.y + box.height * node.ratio) * 100}%`, left: `${box.x * 100}%`, width: `${box.width * 100}%` }
  return (
    <div
      className={css.divider}
      data-axis={node.axis}
      style={style}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={horizontal ? 'vertical' : 'horizontal'}
      aria-valuemin={Math.round(low * 100)}
      aria-valuemax={Math.round(high * 100)}
      aria-valuenow={Math.round(node.ratio * 100)}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        drag.current = { start: horizontal ? event.clientX : event.clientY, ratio: node.ratio }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        if (drag.current === null) return
        resize(
          node.id,
          clamp(drag.current.ratio + ((horizontal ? event.clientX : event.clientY) - drag.current.start) / span),
          false,
        )
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={() => {
        drag.current = null
      }}
      onKeyDown={(event) => {
        const decrement = horizontal ? 'ArrowLeft' : 'ArrowUp'
        const increment = horizontal ? 'ArrowRight' : 'ArrowDown'
        if (event.key !== decrement && event.key !== increment && event.key !== 'Home') return
        event.preventDefault()
        resize(node.id, clamp(event.key === 'Home' ? 0.5 : node.ratio + (event.key === decrement ? -0.025 : 0.025)))
      }}
    />
  )
}

/** Render stable pane siblings; only their rectangles change when the tree changes.
 * @param props - injected pane data and existing render seats.
 * @returns split workspace. */
export function Panes(props: PanesProps) {
  const { usePanes, SessionProvider, renderSlot, focusPane, focusPaneInput, resizePane, minimumWidth, minimumHeight, t } = props
  const snapshot = usePanes(s => s)
  const saveError = props.usePaneSaveError(value => value)
  const conversationWidth = props.usePanePreferences(value => value.value?.conversationWidth ?? 'standard')
  const hasWindowHeader = props.useWindowHeaderTarget(target => target !== null)
  const restoredFocus = useRef(false)
  useEffect(() => {
    if (
      snapshot.restoring ||
      restoredFocus.current ||
      leaves(snapshot.layout.root).some(p => p.sessionId !== null && !snapshot.references.has(p.id))
    )
      return
    restoredFocus.current = true
    props.focusPaneInput(snapshot.layout.focused)
  }, [snapshot.restoring, snapshot.references])
  const sizeObserver = useRef<ResizeObserver | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const observeSize = useCallback((element: HTMLDivElement | null) => {
    sizeObserver.current?.disconnect()
    sizeObserver.current = null
    if (element === null) return
    const update = () => {
      const { clientWidth: width, clientHeight: height } = element
      if (width > 0 && height > 0)
        setSize(previous => previous.width === width && previous.height === height ? previous : { width, height })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    sizeObserver.current = observer
  }, [])
  const { layout } = snapshot
  const panes = useMemo(() => leaves(layout.root), [layout.root])
  const bounds = minimumSize(layout.root, minimumWidth, minimumHeight)
  const split = panes.length > 1
  const canvasWidth = split ? Math.max(size.width, bounds.width) : size.width
  const canvasHeight = split ? Math.max(size.height, bounds.height) : size.height
  const boxes = useMemo(() => rectangles(layout.root), [layout.root])
  const paneViews = useMemo(() => panes.map((pane) => {
    const box = boxAt(boxes, pane.id)
    const owner = {
      pane,
      canSplitX: panes.length < MAX_PANES && box.width * canvasWidth >= minimumWidth * 2,
      canSplitY: panes.length < MAX_PANES && box.height * canvasHeight >= minimumHeight * 2,
    }
    return { pane, box, owner, renderEmpty: () => renderSlot('verboo.pane', owner) }
  }), [panes, boxes, canvasWidth, canvasHeight, minimumWidth, minimumHeight, renderSlot])
  return (
    <div className={css.workspace} data-verboo-panes="" data-pane-split={split || undefined}
      data-pane-window-header={hasWindowHeader || undefined}
      data-conversation-minimalist=""
      style={{
        '--verboo-conversation-max-width': `${CONVERSATION_WIDTHS[conversationWidth]}px`,
        '--verboo-open-conversation-max-width': `${conversationWidth === 'standard' ? 760 : CONVERSATION_WIDTHS[conversationWidth]}px`,
      } as CSSProperties}
      aria-label={t('paneWorkspace')}>
      {saveError && (
        <div className={css.saveNotice} role="alert">
          {t('paneSaveFailed')}
          <button type="button" onClick={props.savePanes}>
            {t('retry')}
          </button>
        </div>
      )}
      <div className={css.viewport} ref={observeSize}>
        <div className={css.canvas} style={split ? { minWidth: bounds.width, minHeight: bounds.height } : undefined}>
          {snapshot.restoring && <PaneLoading label={t('loading')} />}
          {!snapshot.restoring &&
            paneViews.map(({ pane, box, owner, renderEmpty }) => {
              return (
                <section
                  key={pane.id}
                  className={css.pane}
                  style={position(box)}
                  data-pane-id={pane.id}
                  data-pane-focused={pane.id === layout.focused || undefined}
                  onPointerDownCapture={(event) => {
                    const target = event.target
                    const inputClick = target instanceof Element && target.closest('[data-composer-card]') !== null
                      && (target.matches('[data-composer-card]') || target.closest('[data-input-scroll]') !== null)
                    if (pane.id !== layout.focused && inputClick && event.button === 0 && !event.defaultPrevented) {
                      // The first click selects this input; another click edits it.
                      event.preventDefault()
                      focusPaneInput(pane.id)
                    } else focusPane(pane.id)
                  }}
                  onFocusCapture={() => {
                    focusPane(pane.id)
                  }}
                >
                  <SessionProvider
                    session={snapshot.references.get(pane.id)}
                    empty={renderEmpty}
                  >
                    {renderSlot('verboo.pane', owner)}
                  </SessionProvider>
                </section>
              )
            })}
          {splits(layout.root).map(node => (
            <Divider
              key={node.id}
              node={node}
              box={boxAt(boxes, node.id)}
              width={canvasWidth}
              height={canvasHeight}
              minimumWidth={minimumWidth}
              minimumHeight={minimumHeight}
              resize={resizePane}
              save={props.savePanes}
              label={t('paneResize')}
            />
          ))}
        </div>
      </div>
    </div>
  )
}

/** Existing controller observations and commands needed by the conversation chooser. */
export type ChoicesProps = Pick<PaneProps,
  'pane' | 't' | 'useSessions' | 'useWorkspaces' | 'usePanes' | 'selectConversation' | 'createConversation'> & { inline?: boolean }

function ConversationChoice({
  paneId, sessionId, title, inline, busy, current, opened, selectConversation, t,
}: Pick<ChoicesProps, 'selectConversation' | 't'> & {
  paneId: PaneLeaf['id']
  sessionId: SessionId
  title: string
  inline: boolean
  busy: boolean
  current: boolean
  opened: boolean
}) {
  const select = useCallback(() => { selectConversation(paneId, sessionId) }, [selectConversation, paneId, sessionId])
  return <MenuItemButton role={inline ? 'button' : 'menuitem'} disabled={busy} current={current} onSelect={select}>
    <span className={css.choiceRow}>
      <span className={css.choiceTitle} data-conversation-choice={sessionId} title={title}>{title}</span>
      {opened && <>
        {current
          ? <Glyph name="check" size={13} className={css.choiceCurrent} />
          : <span className={css.choiceOpened} aria-hidden="true" />}
        <span className={css.srOnly}>{t('paneOpened')}</span>
      </>}
    </span>
  </MenuItemButton>
}

/** Conversation search is local to its pane; project and session data use the existing controller hooks. */
export function Choices(props: ChoicesProps) {
  const { pane, t, useSessions, useWorkspaces, usePanes, selectConversation, createConversation } = props
  const catalog = useSessions(s => s)
  const workspaces = useWorkspaces(s => s)
  const busy = usePanes(s => s.busy === pane.id)
  const failed = usePanes(s => s.failure === pane.id)
  const opened = usePanes(s => leaves(s.layout.root).flatMap(p => p.sessionId === null ? [] : [p.sessionId]))
  const [query, setQuery] = useState('')
  const inherited =
    pane.workspaceId ??
    workspaces.items.find(w => pane.sessionId !== null && w.sessionIds.includes(pane.sessionId))?.workspaceId
  const [project, setProject] = useState<WorkspaceId | undefined>(inherited)
  const selectedProject = workspaces.items.find(w => w.workspaceId === project)
    ?? workspaces.items.find(w => w.workspaceId === inherited)
    ?? workspaces.items[0]
  const input = useRef<HTMLInputElement>(null)
  const composition = useRef<ReturnType<typeof observeComposition> | null>(null)
  useEffect(() => {
    input.current?.focus()
    // Portaled menus first measure while hidden; focus after that layout commits.
    const frame = props.inline ? undefined : requestAnimationFrame(() => { input.current?.focus() })
    const observer = observeComposition(document)
    composition.current = observer
    return () => {
      composition.current = null
      observer.dispose()
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  }, [props.inline])
  const normalized = query.trim().toLocaleLowerCase()
  const candidates = catalog.ids
    .flatMap((id) => {
      const row = catalog.byId[id]
      return row === undefined ? [] : [row]
    })
    .filter(s => s.origin !== 'subagent' && !workspaces.archivedSessionIds.includes(s.id))
    .map(session => ({ session, project: workspaces.items.find(w => w.sessionIds.includes(session.id)) }))
    .filter(row => row.project?.workspaceId === selectedProject?.workspaceId && selectedProject !== undefined)
    .filter(row => row.session.displayTitle.toLocaleLowerCase().includes(normalized))
    .sort((a, b) => b.session.updatedAt - a.session.updatedAt)
    .slice(0, 30)
  const rows = (
    <>
      {candidates.map(({ session }) => (
        <ConversationChoice key={session.id} paneId={pane.id} sessionId={session.id} title={session.displayTitle}
          inline={props.inline === true} busy={busy} current={session.id === pane.sessionId}
          opened={opened.includes(session.id)} selectConversation={selectConversation} t={t} />
      ))}
      {candidates.length === 0 && (
        <p className={css.empty}>{t(catalog.phase === 'pending' ? 'loading' : 'paneNoResults')}</p>
      )}
    </>
  )
  return (
    <div className={css.choices} data-conversation-choices=""
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
          || composition.current?.guards(event.nativeEvent)) return
        const target = event.target
        if (target !== input.current && !(target instanceof Element && target.closest('[data-pane-recent]') !== null)) return
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-pane-recent] button:not(:disabled)'))
        if (buttons.length === 0) return
        if (event.key === 'Enter' && target === input.current) {
          event.preventDefault()
          buttons[0]?.click()
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          const index = buttons.findIndex(button => button === target)
          const next = index === -1 ? (event.key === 'ArrowDown' ? 0 : buttons.length - 1)
            : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
          buttons[next]?.focus()
          buttons[next]?.scrollIntoView({ block: 'nearest' })
        }
      }}>
      <div className={css.searchField}>
        <Glyph name="search" size={14} />
        <input
          ref={input}
          className={css.search}
          aria-label={t('paneSearch')}
          placeholder={t('paneSearch')}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
          }}
          disabled={busy}
        />
      </div>
      <div className={css.newConversation}>
        <div className={css.projectFilter}>
          <Glyph name="folder" size={14} />
          <select
            aria-label={t('paneProject')}
            title={selectedProject?.title}
            value={selectedProject?.workspaceId ?? ''}
            onChange={(event) => {
              const value = event.currentTarget.value
              setProject(workspaces.items.find(workspace => workspace.workspaceId === value)?.workspaceId)
            }}
            disabled={busy || selectedProject === undefined}
          >
            {selectedProject === undefined && <option value="">{t('paneProject')}</option>}
            {workspaces.items.map(w => (
              <option key={w.workspaceId} value={w.workspaceId}>
                {w.title}
              </option>
            ))}
          </select>
          <Glyph name="chevron-down" size={12} />
        </div>
        <button
          type="button"
          className={css.newButton}
          aria-label={t('newTask')}
          disabled={busy || selectedProject === undefined}
          onClick={selectedProject === undefined ? undefined
            : () => { void createConversation(pane.id, selectedProject.workspaceId) }}
        >
          <Glyph name="plus" size={14} />
          <span>{t('newTask')}</span>
        </button>
      </div>
      {failed && (
        <p role="alert" className={css.failure}>
          {t('paneCreateFailed')}
        </p>
      )}
      <div className={css.recent} data-pane-recent="" role="group" aria-label={t('paneRecent')}>
        {rows}
      </div>
    </div>
  )
}

/** Render split and close actions in the header responsible for each command. */
function PaneButtons({
  id,
  canSplitX,
  canSplitY,
  showSplit,
  showClose,
  splitPane,
  closePane,
  t,
}: {
  id: string
  canSplitX: boolean
  canSplitY: boolean
  showSplit: boolean
  showClose: boolean
  splitPane: PanesInjected['splitPane']
  closePane: PanesInjected['closePane']
  t: PaneProps['t']
}) {
  const shortcuts = paneShortcutKeys()
  return (
    <div className={css.actions} data-verboo-tour-split={showSplit || undefined}>
      {showSplit && (
        <>
          <Tooltip label={t('paneSplitRight')} shortcutKeys={shortcuts.right} portal>
            <button
              type="button"
              className={css.iconButton}
              aria-label={t('paneSplitRight')}
              disabled={!canSplitX}
              onClick={() => { splitPane(id, 'x') }}
            >
              <Glyph name="columns-2" size={16} />
            </button>
          </Tooltip>
          <Tooltip label={t('paneSplitDown')} shortcutKeys={shortcuts.down} portal>
            <button
              type="button"
              className={css.iconButton}
              aria-label={t('paneSplitDown')}
              disabled={!canSplitY}
              onClick={() => { splitPane(id, 'y') }}
            >
              <Glyph name="columns-2" size={16} className={css.horizontalIcon} />
            </button>
          </Tooltip>
        </>
      )}
      {showClose && (
        <Tooltip label={t('paneClose')} shortcutKeys={shortcuts.close} portal>
          <button
            type="button"
            className={css.iconButton}
            aria-label={t('paneClose')}
            onClick={() => {
              closePane(id)
            }}
          >
            <Glyph name="x" size={16} />
          </button>
        </Tooltip>
      )}
    </div>
  )
}

/** Add pane commands to the existing header without redeclaring its slots. */
export function PaneControls(
  props: PropsRuntime<'conversation.session.header.utilities'> & PropsLocale<'verboo'> & InjectFace<PanesInjected>,
) {
  const pane = props.usePanes(s => leaves(s.layout.root).find(p => p.sessionId === props.sessionId))
  const count = props.usePanes(s => leaves(s.layout.root).length)
  const showSplit = props.useWindowHeaderTarget(target => count === 1 || target === null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    if (!showSplit) return
    const area = pane && findPaneElement(pane.id)
    if (!area) return
    const update = () => {
      setSize(previous =>
        previous.width === area.clientWidth && previous.height === area.clientHeight
          ? previous
          : { width: area.clientWidth, height: area.clientHeight },
      )
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(area)
    return () => {
      observer.disconnect()
    }
  }, [pane?.id, showSplit])
  return pane === undefined ? null : (
    <PaneButtons
      id={pane.id}
      showSplit={showSplit}
      showClose={count > 1}
      canSplitX={count < MAX_PANES && size.width >= props.minimumWidth * 2}
      canSplitY={count < MAX_PANES && size.height >= props.minimumHeight * 2}
      splitPane={props.splitPane}
      closePane={props.closePane}
      t={props.t}
    />
  )
}

/** Reuse the shipped header, transcript and composer Factories under an explicit Session binding. */
export function Pane(props: PaneProps) {
  const {
    pane,
    sessionId,
    useSession,
    useConversation,
    useSessions,
    usePanes,
    renderFactorySlot,
    choosePane,
    splitPane,
    closePane,
    canSplitX,
    canSplitY,
    focusComposer,
    t,
  } = props
  const session = useSession(s => s)
  const conversation = useConversation(s => s)
  const summary = useSessions(s => (sessionId === undefined ? undefined : s.byId[sessionId]))
  const selecting = usePanes(s => s.choosing === pane.id)
  const count = usePanes(s => leaves(s.layout.root).length)
  const focused = usePanes(s => s.layout.focused === pane.id)
  const windowTarget = props.useWindowHeaderTarget(target => target)
  const headerTarget = count === 1 ? windowTarget : null
  const splitTarget = count > 1 ? windowTarget : null
  const focusRequest = usePanes(s => (s.focusRequest?.pane === pane.id ? s.focusRequest.sequence : 0))
  const appliedFocus = useRef(0)
  const root = useRef<HTMLDivElement>(null)
  const getChooserAnchor = useCallback(() =>
    (headerTarget ?? root.current)?.querySelector<HTMLElement>('[data-conversation-selector]') ?? null, [headerTarget])
  useEffect(() => {
    if (focusRequest === 0 || appliedFocus.current === focusRequest) return
    appliedFocus.current = focusRequest
    if (pane.sessionId === null) root.current?.querySelector<HTMLInputElement>('input')?.focus()
    else focusComposer(pane.id)
  }, [focusRequest, focusComposer, pane.id, pane.sessionId])
  const active =
    session !== undefined &&
    conversation !== undefined &&
    (conversation.activeTargets.size > 0 || (!session.blank && !session.awaitingFirstTurn) || session.running)
  const phase = active ? 'active' : session?.promptAttempted ? 'engaging' : 'blank'
  const settling =
    sessionId !== undefined && phase === 'blank' && session?.openState === 'loading' && summary?.blank !== true
  const hero =
    sessionId === undefined || (phase === 'blank' && (session?.openState === 'open' || summary?.blank === true))
  const loading = session === undefined || session.sessionId !== pane.sessionId
    || (session.openState !== 'open' && session.openState !== 'error')
  const header = pane.sessionId === null ? (
    <header className={css.header} data-verboo-empty-pane-header>
      <span className={css.title}>{t('paneChoose')}</span>
      <PaneButtons
        id={pane.id}
        showSplit={splitTarget === null}
        showClose={count > 1}
        canSplitX={canSplitX}
        canSplitY={canSplitY}
        splitPane={splitPane}
        closePane={closePane}
        t={t}
      />
    </header>
  ) : renderFactorySlot('conversation.header.content', {
    onChooseConversation: () => { choosePane(selecting ? null : pane.id) },
    chooserOpen: selecting,
    hideCorner: windowTarget !== null,
  })
  const closePaneMenu = useCallback(() => {
    choosePane(null)
  }, [choosePane])
  const returnPaneFocus = useCallback(() => props.paneFocusTarget(pane.id), [props.paneFocusTarget, pane])
  return (
    <div className={css.conversation} ref={root}>
      {splitTarget !== null && focused && createPortal(
        <PaneButtons id={pane.id} showSplit showClose={false} canSplitX={canSplitX} canSplitY={canSplitY}
          splitPane={splitPane} closePane={closePane} t={t} />,
        splitTarget,
      )}
      {headerTarget === null ? header : createPortal(header, headerTarget)}
      <Menu
        compact
        opaque
        nativeTab
        open={selecting && pane.sessionId !== null}
        onClose={closePaneMenu}
        portal
        anchorRef={{ current: getChooserAnchor() }}
        returnFocus={returnPaneFocus}
        listClassName={css.choiceMenu}
        anchor={null}
      >
        {selecting && pane.sessionId !== null && <Choices {...props} />}
      </Menu>
      {pane.sessionId === null ? (
        <div className={css.emptyPane}>
          <Choices {...props} inline />
        </div>
      ) : (
        renderFactorySlot('conversation.content', {
          variant: 'embedded',
          phase: settling ? 'settling' : hero ? 'hero' : 'active',
          hero,
          onWorkspaceSelected: (workspaceId, adopt) => props.createConversation(pane.id, workspaceId, adopt),
        })
      )}
      {pane.sessionId !== null && loading && <PaneLoading key={pane.sessionId} label={t('loading')} />}
    </div>
  )
}
