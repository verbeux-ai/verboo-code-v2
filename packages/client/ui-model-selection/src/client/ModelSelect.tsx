/**
 * ModelSelect: the composer's named model seat (`conversation.input.model`).
 * Two-level selection per figma 496:26454's MenuDropdown: the root menu is
 * the Model / Effort row pair (label + current value + a right chevron),
 * each drilling into its own list — the provider-grouped model list over
 * the shared directory, and the effort levels. The trigger (313:14108's
 * ToggleButton) shows both: model name + effort in the caption tone.
 * Model catalogs above four entries show search, which retains focus while
 * ↑/↓ cycle the highlighted result; Enter and Tab accept it. Smaller model
 * catalogs, root panes, and effort panes move focus between rows. Escape and Shift+Tab leave a drilled pane first and otherwise close
 * back to the trigger. A drilled pane focuses the current effort or model
 * search field. Provider headings paint their background only while pinned
 * by scrolling. Clearing a query restores the full list and search focus.
 * Selecting returns to the controls in the compact dialog. The regular menu
 * restores trigger focus without a ring until the trigger loses focus or the
 * menu reopens. Mobile devices restore button focus when opening or
 * drilling; model search takes focus only after explicit user input.
 * Model names match a case-insensitive ordered subsequence
 * within each provider group, ranked by
 * prefix, alignment score, then catalog order. Returning to the root pane
 * hands focus back to the cell that opened it. Data and submission ride the
 * same per-session ModelDirectory as the /model popup; exact-model reasoning
 * metadata and the selected effort come from the Host rather than a
 * client-owned vocabulary. A rejected selection announces through the shared
 * transient Toast anchored to the composer card; the in-menu strip with
 * Retry remains the catalog-load surface. Model changes put spinners on the
 * trigger and target row while they save. The effort rail and its caption
 * show the latest chosen level through the save.
 */
import { MenuGroup, MenuSurface, observeStickyMenuGroups, useAnchoredPosition } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type CSSProperties, type KeyboardEvent, type FocusEvent,
} from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import type { ModelReasoningEffort, ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import {
  IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular,
  IconCloseFillRegular, IconDataOutlineRegular, IconWarningOutlineRegular, Input, isMobileDevice, rankByName, StateDot, Tag, Toast,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ModelLabelOwner, ModelSelectInjected } from './slots.ts'
import css from './ModelSelect.module.css'
import { effortDescription, effortName } from './effort-levels.ts'
import { orderModelProviders } from './provider-order.ts'
import { compactMenuModels, modelRouteHints } from './catalog.ts'

/** Which pane the dropdown shows: the two-row root or one drilled-in list. */
type Pane = 'root' | 'model' | 'effort'

/** One dynamic effort row; undefined means preserve the provider default. */
interface EffortChoice {
  key: string
  effort: string | undefined
  label: string
}

/** Unplaced portal card: hidden but laid out at a fixed origin so offsetWidth/offsetHeight are real (Menu primitive's measure pass). */
const MEASURE_STYLE: CSSProperties = { visibility: 'hidden', left: 0, top: 0 }

/**
 * Render the composer model seat.
 * @param props - owner share (locked) + injected face (shared directory
 * store/verbs) + the standard locale seat.
 * @returns the trigger and, while open, the two-level menu.
 */
export function ModelSelect(
  { locked, compactComposer = false, onImageSupportChange, available, useModelMenuPresentation,
    directory, load, select, resolveText, t, renderSlot }:
  InjectFace<ModelSelectInjected>
    & Pick<PropsRuntime<'conversation.input.model'>, 'locked' | 'compactComposer' | 'onImageSupportChange'> & PropsLocale<'model'>
    & Omit<PropsRenderSlots<'conversation.input.model.label' | 'conversation.input.model.options'>, 'SessionProvider'>,
) {
  const compact = useModelMenuPresentation(presentation => presentation.compact)
  const state = useSyncExternalStore(
    fn => directory.subscribe(fn),
    () => directory.getSnapshot(),
  )
  const [open, setOpen] = useState(false)
  const [pane, setPane] = useState<Pane>('root')
  const [query, setQuery] = useState('')
  const [highlightedIndex, setHighlightedIndex] = useState<number | null>(null)
  const [selectionFocus, setSelectionFocus] = useState(false)
  // The native range previews a level until the gesture submits it.
  const [draggedEffort, setDraggedEffort] = useState<number | null>(null)
  const effortInputRef = useRef<HTMLInputElement>(null)
  // The in-menu error strip serves catalog loads (its Retry re-runs the
  // load); a rejected SELECTION announces through the transient toast
  // instead, so the strip renders only while the latest failure-capable
  // action was a load.
  const lastActionRef = useRef<'load' | 'select' | 'effort'>('load')
  const [toast, setToast] = useState<{ seq: number; text: string } | null>(null)
  const toastSeq = useRef(0)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const groupsRef = useRef<HTMLDivElement | null>(null)
  const menuPos = useAnchoredPosition({
    open: open && available,
    anchorRef: triggerRef,
    panelRef: menuRef,
    side: 'top',
    align: 'end',
    gap: compact ? 5 : 8,
    margin: 12,
    layoutKey: pane,
  })
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])
  const id = useId()

  const accountProviderName = t('provider.account')
  const groups = useMemo(() => orderModelProviders(state.groups).map(group => ({
    ...group,
    provider: {
      id: group.id,
      name: group.id === 'deepseek-account' ? accountProviderName : group.name,
    },
  })), [state.groups, accountProviderName])
  const choices = useMemo(() => groups.flatMap(group =>
    group.models.map(model => ({
      group,
      model,
      selection: {
        provider: group.id,
        model: model.id,
        ...model.reasoning?.defaultEffort === undefined
          ? {}
          : { reasoningEffort: model.reasoning.defaultEffort },
      } satisfies ModelSelection,
    }))), [groups])
  const menuGroups = useMemo(() => compact ? groups.map(group => ({
    ...group, models: compactMenuModels(group, state.current),
  })) : groups, [compact, groups, state.current])
  const routeHints = useMemo(() => new Map(menuGroups.map(group => [group.id, modelRouteHints(group)])), [menuGroups])
  const showSearch = menuGroups.reduce((count, group) => count + group.models.length, 0) > 4
  const filteredGroups = useMemo(() => menuGroups.map(group => ({
    ...group, models: rankByName(group.models, showSearch ? query.trim() : ''),
  })).filter(group => group.models.length > 0), [menuGroups, query, showSearch])
  const visibleModels = useMemo(() => filteredGroups.flatMap(group => group.models.map(model => ({
    provider: group.id, model: model.id,
  }))), [filteredGroups])
  const currentVisibleIndex = visibleModels.findIndex(model =>
    model.provider === state.current?.provider && model.model === state.current.model)
  const activeModelIndex = Math.min(highlightedIndex ?? Math.max(0, currentVisibleIndex), visibleModels.length - 1)
  const selectedIndex = state.current === null
    ? -1
    : choices.findIndex(c => c.selection.provider === state.current?.provider && c.selection.model === state.current.model)
  const currentChoice = choices[selectedIndex]
  const reasoning = currentChoice?.model.reasoning
  const { current, pending } = state
  const imageChoice = pending === null ? currentChoice : choices.find(choice =>
    choice.selection.provider === pending.provider && choice.selection.model === pending.model)
  const supportsImageInput = available ? imageChoice?.model.supportsImageInput : undefined
  useLayoutEffect(() => { onImageSupportChange?.(supportsImageInput) }, [onImageSupportChange, supportsImageInput])
  useLayoutEffect(() => () => { onImageSupportChange?.(undefined) }, [onImageSupportChange])
  const busy = pending !== null
  const pendingEffort = pending !== null && current !== null
    && pending.provider === current.provider && pending.model === current.model ? pending : null
  const changingModel = busy && pendingEffort === null
  const effectiveEffort = (pendingEffort ?? current)?.reasoningEffort ?? reasoning?.defaultEffort
  // The level in use, whichever way the Host named it; a saved id the catalog no
  // longer offers has no entry, so it keeps the Host's own spelling.
  const selectedEffort = reasoning?.efforts.find(level => level.id === effectiveEffort)
  const effortLabel = currentChoice === undefined
    ? undefined
    : reasoning === undefined
      ? state.retainedEffort
      : effectiveEffort === undefined
        ? t('effort.providerDefault')
        : selectedEffort === undefined
          ? effectiveEffort
          : effortName(selectedEffort, t)
  const effortChoices = useMemo<readonly EffortChoice[]>(() => reasoning === undefined
    ? []
    : [
      ...reasoning.defaultEffort === undefined
        ? [{ key: 'provider-default', effort: undefined, label: t('effort.providerDefault') }]
        : [],
      ...reasoning.efforts.map((effort: ModelReasoningEffort) => ({
        key: `effort:${effort.id}`,
        effort: effort.id,
        label: effortName(effort, t),
      })),
    ], [reasoning, t])
  const effortIndex = effortChoices.findIndex(choice => choice.effort === effectiveEffort)
  const selectedEffortDescription = selectedEffort === undefined ? undefined : effortDescription(selectedEffort, t)
  // A saved effort the catalog no longer offers leaves no position; the rail
  // then rests at its start while the header keeps the saved name.
  const shownEffort = draggedEffort ?? (effortIndex < 0 ? 0 : effortIndex)
  const shownEffortLabel = effortChoices[shownEffort]?.label ?? effortLabel
  /**
   * Where one level sits on the rail, as a percentage of its width.
   * @param index - position of the level in the offered order.
   * @returns the offset, or 0 when the model offers a single level.
   */
  const effortPercent = (index: number): number =>
    effortChoices.length > 1 ? (index / (effortChoices.length - 1)) * 100 : 0
  const reload = (retry = false): void => {
    lastActionRef.current = 'load'
    load(retry)
  }

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: MouseEvent): void => {
      // The portaled card is outside the trigger subtree; check both.
      if (rootRef.current?.contains(event.target as Node) === true) return
      if (menuRef.current?.contains(event.target as Node) === true) return
      setOpen(false)
    }
    document.addEventListener('mousedown', closeOutside)
    return () => { document.removeEventListener('mousedown', closeOutside) }
  }, [open])

  useLayoutEffect(() => {
    if (!showSearch) {
      setQuery('')
      setHighlightedIndex(null)
    }
  }, [showSearch])

  // Pane switches unmount the focused row; restore focus inside the menu so
  // keyboard navigation remains available.
  const paneFocus = useRef<'drill' | 'model' | 'effort' | null>(null)
  const previousShowSearch = useRef(showSearch)
  useEffect(() => {
    const changedSearchMode = previousShowSearch.current !== showSearch
    previousShowSearch.current = showSearch
    const intent = paneFocus.current ?? (changedSearchMode && pane === 'model' ? 'drill' : null)
    paneFocus.current = null
    if (!open || intent === null) return
    if (intent === 'drill') {
      if (pane === 'model' && showSearch && !isMobileDevice()) {
        searchRef.current?.focus()
        return
      }
      if (pane === 'effort' && effortInputRef.current !== null && !effortInputRef.current.disabled) {
        effortInputRef.current.focus()
        return
      }
      // The checked row is the value in use; a pane without one opens on its
      // first row.
      const checked = menuRef.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]:not([disabled])')
      const target = checked ?? itemRefs.current.find(item => item !== null && !item.disabled)
      // Rows a selection in flight disabled cannot take the keyboard; the
      // trigger does, so the card's keys still reach the menu.
      ;(target ?? triggerRef.current)?.focus()
      return
    }
    const cell = itemRefs.current[intent === 'effort' ? 1 : 0]
    ;(cell !== null && cell !== undefined && !cell.disabled ? cell : triggerRef.current)?.focus()
  }, [open, pane, showSearch])

  useEffect(() => {
    const viewport = groupsRef.current
    if (viewport === null) return
    return observeStickyMenuGroups(viewport)
  }, [available, open, pane, filteredGroups])

  useLayoutEffect(() => {
    if (open && pane === 'model' && activeModelIndex >= 0) {
      itemRefs.current[activeModelIndex]?.scrollIntoView({ block: 'nearest' })
    }
  }, [open, pane, activeModelIndex, visibleModels])

  if (!available) return null

  const show = (): void => {
    setSelectionFocus(false)
    setDraggedEffort(null)
    triggerRef.current?.focus()
    setQuery('')
    setHighlightedIndex(null)
    paneFocus.current = currentChoice === undefined ? 'drill' : null
    setPane(currentChoice === undefined ? 'model' : 'root')
    setOpen(true)
    reload()
  }

  const changeQuery = (next: string): void => {
    setQuery(next)
    setHighlightedIndex(0)
  }

  const close = (restoreFocus = false): void => {
    setOpen(false)
    setPane('root')
    setDraggedEffort(null)
    if (restoreFocus) queueMicrotask(() => { triggerRef.current?.focus() })
  }

  const closeAfterSelection = (): void => {
    setSelectionFocus(true)
    close(true)
  }

  const drill = (next: Pane): void => {
    setQuery('')
    setHighlightedIndex(null)
    paneFocus.current = 'drill'
    setPane(next)
  }

  /** Leave a drilled pane for the root one, handing the keyboard back to its cell. */
  const back = (from: Exclude<Pane, 'root'>): void => {
    paneFocus.current = from
    setPane('root')
  }

  const moveFocus = (offset: number): void => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>(
      'button[role="menuitem"]:not([disabled]), button[role="menuitemradio"]:not([disabled]), button[role="switch"]:not([disabled]), [data-model-menu-current], input[type="range"]:not([disabled])',
    ) ?? [])
    if (items.length === 0) return
    const active = items.findIndex(item => item === document.activeElement)
    // Focus outside the rows (the trigger, which keeps it while the menu
    // opens) enters at the end the step comes from: the first row forward,
    // the last row backward.
    const next = active === -1
      ? (offset > 0 ? 0 : items.length - 1)
      : (active + offset + items.length) % items.length
    items[next]?.focus()
  }

  const onRootKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      // Escape backs out of a drilled pane first, then closes.
      if (pane !== 'root' && currentChoice !== undefined) back(pane)
      else close(true)
      return
    }
    if (!open) return
    if (compact && pane === 'root' && event.key === 'Tab') {
      event.preventDefault()
      moveFocus(event.shiftKey ? -1 : 1)
      return
    }
    if (pane === 'model' && showSearch && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      if (!busy && visibleModels.length > 0) {
        const direction = event.key === 'ArrowDown' ? 1 : -1
        setHighlightedIndex((activeModelIndex + direction + visibleModels.length) % visibleModels.length)
        searchRef.current?.focus()
      }
      return
    }
    if (pane === 'model' && showSearch && event.target instanceof HTMLInputElement
      && (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey))) {
      if (event.key === 'Tab' && visibleModels.length === 0) return
      event.preventDefault()
      const highlighted = visibleModels[activeModelIndex]
      if (!busy && highlighted !== undefined) choose(highlighted)
      return
    }
    // Tab settles like Enter and Shift+Tab leaves like Escape, so the menu's
    // keys mean what they mean in the composer. Both are consumed: the card
    // keeps the browser's focus traversal out while it is open.
    if (event.key === 'Tab') {
      if (event.shiftKey) {
        event.preventDefault()
        if (pane !== 'root' && currentChoice !== undefined) back(pane)
        else close(true)
        return
      }
      // Settling activates the row the keyboard is on; with focus still on the
      // trigger, Tab enters the menu at the value in use instead. Any other
      // control inside the card (a retry button) keeps the browser's traversal,
      // so the keystroke stays unconsumed there.
      const focused = document.activeElement
      const rows = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>(
        'button[role="menuitem"]:not([disabled]), button[role="menuitemradio"]:not([disabled]), button[role="switch"]:not([disabled])',
      ) ?? [])
      if (focused instanceof HTMLButtonElement && rows.includes(focused)) {
        event.preventDefault()
        focused.click()
        return
      }
      if (focused !== triggerRef.current) return
      event.preventDefault()
      if (pane === 'model' && showSearch) {
        setHighlightedIndex(null)
        searchRef.current?.focus()
        return
      }
      const checked = menuRef.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]:not([disabled])')
      ;(checked ?? rows.find(item => !item.disabled))?.focus()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      // The range input steps its own value; the row walk would swallow that.
      if (event.target instanceof HTMLInputElement && event.target.type === 'range') return
      event.preventDefault()
      moveFocus(event.key === 'ArrowDown' ? 1 : -1)
    }
  }

  const onBlur = (event: FocusEvent<HTMLDivElement>): void => {
    // WebKit can report no focus destination when a panel replaces its rows.
    // Outside clicks are handled independently of focus.
    if (event.relatedTarget === null && (compact || event.target === effortInputRef.current)) return
    if (event.relatedTarget instanceof Node && (
      rootRef.current?.contains(event.relatedTarget) === true
      || menuRef.current?.contains(event.relatedTarget) === true
    )) return
    close()
  }

  const settleSelection = (
    result: Awaited<ReturnType<ModelSelectInjected['select']>>,
    action: 'select' | 'effort',
  ): void => {
    if (result === undefined) return
    if (result.ok) {
      if (action === 'select' && rootRef.current !== null) {
        if (compact) back('model')
        else closeAfterSelection()
      }
      return
    }
    const { error } = result
    toastSeq.current += 1
    setToast({
      seq: toastSeq.current,
      text: error.code === 'session/writer-held'
        ? t('error.sessionInUse')
        : t('error.action', { message: `${error.code}: ${error.message}` }),
    })
  }

  const submit = (selection: ModelSelection, action: 'select' | 'effort' = 'select'): void => {
    lastActionRef.current = action
    if (action === 'select') {
      // Disabled option rows cannot retain focus while a selection is pending.
      setSelectionFocus(true)
      triggerRef.current?.focus()
    }
    void select(selection, action === 'effort' ? 'effort_selected' : 'model_selected')
      .then((result) => { settleSelection(result, action) })
  }

  const choose = (selection: ModelSelection): void => {
    const current = state.current
    const sameModel = current?.provider === selection.provider && current.model === selection.model
    submit(sameModel ? current : selection)
  }

  const chooseEffort = (effort: string | undefined): void => {
    if (current === null || changingModel || locked) return
    if (pendingEffort !== null && pendingEffort.reasoningEffort === effort) return
    const selection: ModelSelection = {
      provider: current.provider,
      model: current.model,
      ...effort === undefined ? {} : { reasoningEffort: effort },
    }
    submit(selection, 'effort')
  }

  /**
   * Commit the level the pointer or keyboard left the slider on.
   * @param index - stop explicitly confirmed, or the position changed by the gesture.
   */
  const settleEffort = (index = draggedEffort): void => {
    const choice = index === null ? undefined : effortChoices[index]
    if (choice !== undefined) chooseEffort(choice.effort)
    setDraggedEffort(null)
  }

  const waiting = currentChoice === undefined && state.status === 'loading'
  const modelLabel = waiting
    ? t('trigger.loading')
    : currentChoice?.model.name
      ?? t('trigger.fallback')
  const activeRoute = compact && current !== null ? routeHints.get(current.provider)?.get(current.model) : undefined
  const modelWithRoute = activeRoute === undefined ? modelLabel : `${modelLabel} · ${activeRoute}`
  const triggerLabel = effortLabel === undefined ? modelWithRoute : `${modelWithRoute} · ${effortLabel}`
  const triggerAria = waiting
    ? t('trigger.loading')
    : currentChoice === undefined
      ? t('trigger.selectAria')
      : effortLabel === undefined
        ? t('trigger.aria', { model: modelWithRoute })
        : t('trigger.ariaEffort', { model: modelWithRoute, effort: effortLabel })
  const abbreviatedModelLabel = compactComposer ? modelLabel.replace(/^DeepSeek\s+(?=V\d)/iu, '') : modelLabel
  const renderModelLabel = (
    provider: ModelLabelOwner['provider'], model: ModelLabelOwner['model'],
    placement: ModelLabelOwner['placement'], selected: boolean,
  ) => (
    <span data-provider-id={provider.id} data-model-id={model.id}>
      {renderSlot('conversation.input.model.label', {
        provider, model, placement, selected,
      }, {
        fallback: model.badge === undefined || (compact && placement === 'option') ? model.name : (
          <span className={css.badgedName}>
            {placement === 'trigger' ? <><Tag className={css.badge} tone={model.badge.tone}>{resolveText(model.badge.text)}</Tag>{' '}</> : null}
            <span className={css.badgedNameText}>{model.name}</span>
            {placement === 'trigger' ? null : <>{' '}<Tag className={css.badge} tone={model.badge.tone}>{resolveText(model.badge.text)}</Tag></>}
          </span>
        ),
      })}
    </span>
  )
  let itemIndex = 0
  let modelIndex = 0
  const itemRef = () => {
    const at = itemIndex++
    return (node: HTMLButtonElement | null) => { itemRefs.current[at] = node }
  }

  const renderOptions = () => renderSlot('conversation.input.model.options', {
    compact,
    locked: locked || busy,
    dismiss: () => {
      close()
      triggerRef.current?.focus()
    },
    reportFailure: (message) => { setToast({ seq: ++toastSeq.current, text: message }) },
  })

  const effortRail = (
    <div className={css.effortSlider} data-model-effort={compact ? '' : undefined}>
      <div className={css.effortRail} aria-hidden="true"
        style={{ '--effort-progress': `${effortPercent(shownEffort)}%` } as CSSProperties}>
        <span className={css.effortFill} />
        {effortChoices.map((level, index) => (
          <span
            key={level.key}
            className={clsx(css.effortStop, index <= shownEffort && css.effortStopReached)}
            style={{ left: `${effortPercent(index)}%` }}
          />
        ))}
        {compact && <span className={css.effortThumb} data-model-effort-thumb />}
      </div>
      <input
        ref={effortInputRef}
        type="range"
        className={css.effortInput}
        min={0}
        max={Math.max(0, effortChoices.length - 1)}
        step={1}
        value={Math.max(0, shownEffort)}
        disabled={locked || changingModel}
        aria-label={t('effort.levelLabel')}
        aria-valuetext={shownEffortLabel}
        onChange={(event) => { setDraggedEffort(Number(event.target.value)) }}
        onPointerUp={(event) => { settleEffort(Number(event.currentTarget.value)) }}
        onPointerCancel={() => { setDraggedEffort(null) }}
        onKeyUp={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            settleEffort(Number(event.currentTarget.value))
          } else if (event.key.startsWith('Arrow') || event.key === 'Home' || event.key === 'End'
            || event.key === 'PageUp' || event.key === 'PageDown') settleEffort()
        }}
        onBlur={() => { settleEffort() }}
      />
    </div>
  )

  return (
    <div
      ref={rootRef}
      className={css.root}
      onKeyDown={onRootKeyDown}
      onBlur={onBlur}
      onMouseDown={(event) => {
        const target = event.target
        if (!(target instanceof Element)) return
        // WebKit blurs a focused row before click unless the button's mousedown keeps focus.
        const isButton = target.closest('button') !== null
        // The scale and padding are inside the effort menu. Keep the slider focused
        // there, while letting the native input handle its own clicks and drags.
        const isEffortDecoration = target.closest('[data-model-effort]') !== null
          && target !== effortInputRef.current
        if (isButton || isEffortDecoration) event.preventDefault()
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className={clsx(css.trigger, compact && css.compactTrigger)}
        aria-label={triggerAria}
        data-model-selection-trigger
        aria-haspopup={compact ? 'dialog' : 'menu'}
        aria-expanded={open}
        aria-controls={open ? `${id}-menu` : undefined}
        title={triggerLabel}
        aria-busy={busy}
        data-selection-focus={selectionFocus ? '' : undefined}
        onBlur={() => { setSelectionFocus(false) }}
        disabled={locked}
        onClick={() => {
          if (open) {
            close(true)
          } else {
            show()
          }
        }}
      >
        <IconDataOutlineRegular className={css.triggerIcon} size={16} />
        <span className={css.triggerLabel}>
          <span className={abbreviatedModelLabel === modelLabel ? undefined : css.fullModelName}>
            {currentChoice === undefined ? modelLabel : renderModelLabel(currentChoice.group.provider, currentChoice.model, 'trigger', true)}
          </span>
          {abbreviatedModelLabel !== modelLabel && (
            <span className={css.shortModelName} aria-hidden>{abbreviatedModelLabel}</span>
          )}
        </span>
        {activeRoute !== undefined && <span className={css.triggerEffort}>{activeRoute}</span>}
        {effortLabel !== undefined && <span className={css.triggerEffort}>{effortLabel}</span>}
        {changingModel
          ? <StateDot state="ongoing" />
          : <IconChevronDownOutlineRegular className={clsx(css.chevron, open && css.chevronOpen)} />}
      </button>

      {/* Portaled to body (Menu primitive's portal mode) so the sidebar and
          column overflow clips cannot crop the card; synthetic events still
          bubble through this React subtree, keeping onKeyDown/onBlur live. */}
      {open && createPortal(
        <MenuSurface
          ref={menuRef}
          id={`${id}-menu`}
          className={css.menu}
          style={menuPos ?? MEASURE_STYLE}
          role={compact ? 'dialog' : pane === 'model' ? 'group' : 'menu'}
          data-model-compact={compact ? '' : undefined}
          data-model-quick-controls={compact && pane === 'root' ? '' : undefined}
          aria-label={t('menu.aria')}
          aria-busy={state.status === 'loading' || busy}
        >
          {pane === 'root' && (
            <div className={compact ? css.compactControls : undefined}>
              {compact && renderOptions()}
              <button ref={itemRef()} type="button" role={compact ? undefined : 'menuitem'}
                data-model-menu-current={compact ? '' : undefined} className={css.cell} onClick={() => { drill('model') }}>
                {!compact && <span className={css.cellLabel}>{t('menu.model')}</span>}
                <span className={css.cellValue}>
                  {currentChoice === undefined ? modelLabel : renderModelLabel(currentChoice.group.provider, currentChoice.model, 'menu', true)}
                </span>
                {compact && shownEffortLabel !== undefined && <span className={css.quickEffort}>{shownEffortLabel}</span>}
                <IconChevronRightOutlineRegular className={css.cellChevron} />
              </button>
              {compact && effortChoices.length > 1 && effortRail}
              {!compact && reasoning !== undefined && (
                <button ref={itemRef()} type="button" role="menuitem" className={css.cell} onClick={() => { drill('effort') }}>
                  <span className={css.cellLabel}>{t('menu.effort')}</span>
                  <span className={css.cellValue}>{effortLabel}</span>
                  <IconChevronRightOutlineRegular className={css.cellChevron} />
                </button>
              )}
              {!compact && renderOptions()}
            </div>
          )}

          {pane === 'model' && (
            <>
              {(showSearch || (compact && currentChoice !== undefined)) && (
                <div className={compact ? css.modelListHeader : css.modelSearchHeader}>
                  {compact && currentChoice !== undefined && (
                    <button type="button" className={css.modelBack}
                      aria-label={t('menu.back')} title={t('menu.back')} onClick={() => { back('model') }}>
                      <IconChevronLeftOutlineRegular size={16} />
                    </button>
                  )}
                  {showSearch && (
                    <div className={css.searchRow}>
                      <Input
                        ref={searchRef}
                        className={clsx(css.search, query !== '' && css.searchWithQuery)}
                        type="text"
                        role="searchbox"
                        aria-label={t('search.placeholder')}
                        aria-controls={`${id}-models`}
                        aria-activedescendant={activeModelIndex < 0 ? undefined : `${id}-model-${activeModelIndex}`}
                        placeholder={t('search.placeholder')}
                        value={query}
                        readOnly={busy}
                        onChange={(event) => { changeQuery(event.target.value) }}
                      />
                      {query !== '' && (
                        <button
                          type="button"
                          className={css.searchClear}
                          aria-label={t('search.clear')}
                          disabled={busy}
                          onClick={() => {
                            changeQuery('')
                            searchRef.current?.focus()
                          }}
                        >
                          <IconCloseFillRegular />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
              {state.status === 'loading' && (
                <div className={css.status}>{t('status.loading')}</div>
              )}
              {state.error !== null && lastActionRef.current === 'load' && (
                <div className={css.error}>
                  <span>{t('error.action', { message: state.error })}</span>
                  <button type="button" className={css.retry} onClick={() => { reload(true) }}>{t('retry')}</button>
                </div>
              )}
              {state.failures.map(failure => (
                <div className={css.warning} key={failure.id}>
                  <span>{t('warning.groupLoad', { name: failure.id === 'deepseek-account' ? t('provider.account') : failure.name, message: failure.message })}</span>
                  <button type="button" className={css.retry} onClick={() => { reload(true) }}>{t('retry')}</button>
                </div>
              ))}
              <div
                ref={groupsRef}
                id={`${id}-models`}
                className={clsx(css.groups, 'scrollable')}
                role="menu"
                aria-label={t('menu.model')}
                hidden={filteredGroups.length === 0}
              >
                {filteredGroups.map((group) => {
                  const rows = group.models.map((model) => {
                    const index = modelIndex++
                    const selected = state.current?.provider === group.id && state.current.model === model.id
                    const route = routeHints.get(group.id)?.get(model.id)
                    return (
                      <button
                        ref={itemRef()}
                        type="button"
                        role="menuitemradio"
                        aria-checked={selected}
                        aria-label={route === undefined ? undefined : `${model.name} · ${route}`}
                        id={`${id}-model-${index}`}
                        tabIndex={showSearch ? -1 : 0}
                        onFocus={() => { setHighlightedIndex(index) }}
                        data-highlighted={index === activeModelIndex ? '' : undefined}
                        className={clsx(
                          css.option, css.modelOption, selected && css.selected, index === activeModelIndex && css.optionActive,
                        )}
                        onMouseMove={busy || index === activeModelIndex ? undefined : () => {
                          if (showSearch) setHighlightedIndex(index)
                          else itemRefs.current[index]?.focus()
                        }}
                        key={model.id}
                        title={route === undefined ? model.name : `${model.name} · ${route}`}
                        disabled={busy}
                        onClick={() => { choose({ provider: group.id, model: model.id }) }}
                      >
                        <span className={css.optionCopy}>
                          <span className={css.modelName}>{renderModelLabel(group.provider, model, 'option', selected)}</span>
                          {route !== undefined && <span className={css.routeHint}>{route}</span>}
                        </span>
                        <span className={css.check}>
                          {changingModel && pending.provider === group.id && pending.model === model.id
                            ? <StateDot state="ongoing" />
                            : selected ? <IconCheckOutlineRegular /> : null}
                        </span>
                      </button>
                    )
                  })
                  return compact && group.id === 'deepseek-account'
                    ? <Fragment key={group.id}>{rows}</Fragment>
                    : <MenuGroup key={group.id} label={group.provider.name}>{rows}</MenuGroup>
                })}
              </div>
              {state.status === 'ready' && filteredGroups.length === 0 && (
                <div className={css.empty} role="status">{t(choices.length === 0 ? 'empty.models' : 'search.empty')}</div>
              )}
            </>
          )}

          {pane === 'effort' && (
            <>
              {state.error !== null && lastActionRef.current === 'load' && (
                <div className={css.error}>
                  <span>{t('error.action', { message: state.error })}</span>
                  <button type="button" className={css.retry} onClick={() => { reload(true) }}>{t('action.reload')}</button>
                </div>
              )}
              {effortChoices.length === 0
                ? <div className={clsx(css.groups, 'scrollable')}><div className={css.empty}>{t('empty.efforts')}</div></div>
                : (
                  <div className={css.effort} data-model-effort>
                    <div className={css.effortHead}>
                      <span className={css.effortHeading}>{t('effort.levelLabel')}</span>
                      <span className={css.effortValue}>{shownEffortLabel}</span>
                    </div>
                    {effortRail}
                    <div
                      className={css.effortScale}
                      style={{ '--effort-slots': Math.max(1, effortChoices.length - 1) } as CSSProperties}
                      aria-hidden="true"
                    >
                      {effortChoices.map((level, index) => (
                        <span
                          key={level.key}
                          className={clsx(css.effortScaleLabel, index === shownEffort && css.effortScaleLabelActive)}
                          style={{ left: `${effortPercent(index)}%` }}
                        >
                          {level.label}
                        </span>
                      ))}
                    </div>
                    {selectedEffortDescription !== undefined
                      ? <p className={css.effortDescription}>{selectedEffortDescription}</p>
                      : null}
                  </div>
                )}
            </>
          )}
        </MenuSurface>,
        document.body,
      )}
      {toast !== null && (
        <Toast
          key={toast.seq}
          text={toast.text}
          icon={<IconWarningOutlineRegular />}
          anchor={rootRef.current?.closest<HTMLElement>('[data-composer-card]') ?? null}
          onDone={() => { setToast(null) }}
        />
      )}
    </div>
  )
}
