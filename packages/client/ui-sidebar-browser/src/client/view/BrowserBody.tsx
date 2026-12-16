/** Common browser chrome; a presentation adapter attaches the page inside its content container. */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import {
  Button,
  IconChevronLeftOutlineRegular,
  IconDownloadOutlineRegular,
  IconChevronRightOutlineRegular,
  IconLinkOutlineRegular,
  IconQuestionOutlineRegular,
  IconRefreshOutlineRegular, Tooltip,
  IconRightUpOutlineRegular,
  IconSettingsOutlineRegular,
  MenuSurface,
  SHIELD_OUTLINE_PATH,
  ICON_REGULAR_STROKE,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { BrowserInjected } from '../browser/BrowserController.ts'
import { emptyBrowserFrame } from '../browser/BrowserFrame.ts'
import { currentBrowserTarget } from '../browser/BrowserPersistence.ts'
import { searchBrowserVisits } from '../browser/visits.ts'
import type { BrowserStore } from '../browser/store.ts'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { changeRequestLimit } from '../browser/changeRequests.ts'
import { BrowserAreaQuestion } from './BrowserAreaQuestion.tsx'
import { BrowserChangeRequest } from './BrowserChangeRequest.tsx'
import type { PickedElement } from '../tauri/picker.ts'
import { ProjectPreview, useProjectBrowserWorkspace } from './ProjectPreview.tsx'
import { BrowserDownloads } from './BrowserDownloads.tsx'
import { BrowserDiagnostics } from './BrowserDiagnostics.tsx'
import css from './Browser.module.css'

const EMPTY_FRAME = emptyBrowserFrame()

function SandboxPolicyIcon({ sandboxed }: { readonly sandboxed: boolean }): ReactNode {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d={SHIELD_OUTLINE_PATH} stroke="currentColor" strokeWidth={ICON_REGULAR_STROKE} strokeLinejoin="round" />
      {sandboxed
        ? <path d="M12.1654 5.7552L8.9447 9.41475C8.73044 9.65816 8.53628 9.8804 8.35774 10.0423C8.1713 10.2114 7.94235 10.3717 7.64016 10.4254C7.48207 10.4535 7.32 10.4552 7.16151 10.4294C6.85843 10.3801 6.62728 10.2223 6.43836 10.0559C6.25752 9.89653 6.06037 9.67732 5.84264 9.43705L4.72925 8.20897L5.63557 7.38707L6.74897 8.61594C6.98603 8.87755 7.12974 9.03533 7.24673 9.13839C7.31033 9.19443 7.34485 9.21476 7.35823 9.22122C7.38068 9.22484 7.40352 9.22515 7.42593 9.22122C7.40522 9.22502 7.42893 9.23294 7.53583 9.136C7.65132 9.03126 7.79316 8.87139 8.02643 8.60638L11.2479 4.94763L12.1654 5.7552Z" fill="currentColor" />
        : <path d="M10.6074 4.40278L8.00975 6.99973L10.6074 9.59739L9.59736 10.6074L6.9997 8.00978L4.40274 10.6074L3.3927 9.59739L5.98966 6.99973L3.3927 4.40278L4.40274 3.39273L6.9997 5.98969L9.59736 3.39273L10.6074 4.40278Z" fill="currentColor" transform="translate(1.2 0.8)" />}
    </svg>
  )
}

/** Browser body props assembled by the tab seat. */
export type BrowserBodyProps = PropsRuntime<'sidebar.right.pane.tab'>
  & PropsStore<BrowserStore>
  & PropsLocale<'sidebarBrowser'>
  & InjectFace<BrowserInjected>

function useBrowserDraft(url: string | undefined, revision: number): readonly [string, (value: string) => void] {
  const [edit, setEdit] = useState<{ readonly revision: number; readonly value: string }>()
  return [edit?.revision === revision ? edit.value : url ?? '',
    (value) => { setEdit({ revision, value }) }]
}

/** Render provider-neutral navigation state and optional controls. */
export function BrowserBody(props: BrowserBodyProps): ReactNode {
  const { mount, loadUrl, restore, goBack, goForward, reload, setSandbox, useBrowserState, useStore, useTabInfo, t } = props
  const { tab } = useTabInfo()
  useEffect(() => tab.actions.bindCommands({ refresh: () => { reload(tab.id) } }), [tab.actions, tab.id, reload])
  const saved = useStore(state => state.byTab[tab.id])
  const changes = useStore(state => state.changes)
  const canQueueChange = !changes?.submitted
    && (changes?.items.length ?? 0) < changeRequestLimit
  const initial = useRef(saved)
  const initialUrl = useRef(tab.navigation.params?.url)
  const viewportId = useId()
  const projectControlsId = useId()
  const workspace = useProjectBrowserWorkspace(props.projectPreview, props.sessionId)
  const [projectControlsOpen, setProjectControlsOpen] = useState(false)
  const historyId = useId()
  const visits = useStore(state => state.visits)
  const [downloadsOpen, setDownloadsOpen] = useState(false)
  const [addressSearching, setAddressSearching] = useState(false)
  const [historyIndex, setHistoryIndex] = useState(-1)
  const [mountEpoch, setMountEpoch] = useState(0)
  const captureGeneration = useRef(0)
  const [selectionNotice, setSelectionNotice] = useState<{ revision: number; text: string }>()
  const state = useBrowserState(tab.id)
  const picker = useRef<AbortController | undefined>(undefined)
  const [area, setArea] = useState<{ readonly revision: number; readonly id: string; readonly image?: string }>()
  const [change, setChange] = useState<{
    readonly revision: number
    readonly element?: PickedElement
  }>()
  const revision = state?.addressRevision ?? 0
  const currentChange = tab.visible && picker.current && change?.revision === revision ? change : undefined
  const currentArea = tab.visible && picker.current && area?.revision === revision ? area : undefined
  const pickedElement = currentChange?.element
  useLayoutEffect(() => () => {
    captureGeneration.current++
    picker.current?.abort()
    picker.current = undefined
  }, [tab.id, tab.visible, revision])
  const running = props.useSession(session => session.running)
  const frame = state?.frame ?? EMPTY_FRAME
  const control = frame.agentControl
  const setManualControl = props.setManualControl
  const restoreTarget = state === undefined ? currentBrowserTarget(initial.current) : state.restoreTarget
  const target = frame.target ?? restoreTarget
  const [draft, setDraft] = useBrowserDraft(target?.url ?? initialUrl.current, state?.addressRevision ?? 0)

  useLayoutEffect(() => {
    const hide = mount({
      tabId: tab.id, signal: tab.signal, viewportId, applicationOrigin: window.location.origin,
      initial: initial.current, initialUrl: initialUrl.current,
      openTab: (url) => { tab.actions.openTab('browser', { params: { url }, revealIfOpened: false }) },
    })
    setMountEpoch(value => value + 1)
    return hide
  }, [mount, tab.id, tab.signal, tab.actions, viewportId, props.actions])

  const unknown = frame.address === 'unknown'
  const externalUrl = unknown ? undefined : target?.url
  // The toolbar's system-browser action goes through the product link service,
  // so one destination policy covers the page as well as every other link.
  const openExternal = props.openExternal
  const sandboxed = frame.sandboxEnabled
  const failure = state?.addressFailure
  const error = frame.error
  const history = addressSearching && visits !== undefined ? searchBrowserVisits(visits, draft, Date.now()) : []
  const visit = frame.address === 'observed' && !frame.loading ? frame.target : undefined
  const lastVisit = useRef<string | undefined>(undefined)
  const selectedVisit = history[historyIndex]
  const selectedVisitId = selectedVisit === undefined ? undefined : `${historyId}-${historyIndex}`
  useLayoutEffect(() => {
    if (selectedVisitId !== undefined) document.getElementById(selectedVisitId)?.scrollIntoView({ block: 'nearest' })
  }, [selectedVisitId])
  const recordHistory = props.captureSelection !== undefined
  useEffect(() => {
    if (!recordHistory || visit === undefined || lastVisit.current === visit.url + '\n' + visit.title) return
    lastVisit.current = visit.url + '\n' + visit.title
    props.actions.visit(visit, Date.now())
  }, [recordHistory, props.actions, visit])
  const openAddress = (url: string): void => {
    setAddressSearching(false)
    setHistoryIndex(-1)
    loadUrl(tab.id, url)
  }
  const submit = (event: FormEvent): void => {
    event.preventDefault()
    openAddress(selectedVisit?.url ?? draft)
  }
  const captureSelection = props.captureSelection
  const revealDownload = props.revealDownload
  const pickChangeTarget = props.pickChangeTarget
  const pickArea = props.pickArea
  const cancelChange = useCallback((): void => {
    picker.current?.abort()
  }, [])
  const startChange = (pick: NonNullable<BrowserInjected['pickChangeTarget']>): void => {
    if (picker.current || !canQueueChange) return
    const controller = new AbortController()
    picker.current = controller
    setSelectionNotice(undefined)
    setArea(undefined)
    setChange({ revision })
    void pick(tab.id, AbortSignal.any([controller.signal, tab.signal]), (element) => {
      if (picker.current === controller) setChange({ revision, element })
    }).catch(() => 'unavailable' as const).then((status) => {
      if (picker.current !== controller) return
      picker.current = undefined
      setChange(undefined)
      if (status !== 'cancelled') setSelectionNotice({ revision, text: status === 'sensitive' ? t('area.sensitive') : t(`selection.${status}`) })
    })
  }
  const cancelArea = useCallback((): void => {
    picker.current?.abort()
    picker.current = undefined
    setArea(undefined)
  }, [])
  const startArea = async (pick: NonNullable<BrowserInjected['pickArea']>): Promise<void> => {
    if (picker.current) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, tab.signal])
    const id = randomUUID()
    picker.current = controller
    setChange(undefined)
    setArea({ revision, id })
    setSelectionNotice(undefined)
    const result = await pick(tab.id, signal).catch(() => ({ status: 'unavailable' } as const))
    if (picker.current !== controller || signal.aborted) return
    if (result.status === 'captured') {
      setArea({ revision, id, image: result.image })
      return
    }
    cancelArea()
    if (result.status !== 'cancelled') setSelectionNotice({ revision, text: t(`area.${result.status}`) })
  }
  const submitArea = useCallback(async (question: string): Promise<'sent' | 'model' | 'failed'> => {
    const controller = picker.current
    if (!controller || !currentArea?.image || !props.submitAreaQuestion) return 'failed'
    const signal = AbortSignal.any([controller.signal, tab.signal])
    const result = await props.submitAreaQuestion(currentArea.id, question, currentArea.image, signal)
      .catch(() => 'failed' as const)
    if (result === 'sent' && picker.current === controller) cancelArea()
    return result
  }, [currentArea, props.submitAreaQuestion, tab.signal, cancelArea])
  const addChange = useCallback((element: PickedElement, instruction: string): boolean => {
    if (picker.current?.signal.aborted !== false || !canQueueChange) return false
    const { x: _placement, ...source } = element
    props.actions.addChange({ id: randomUUID(), instruction, element: source })
    cancelChange()
    return true
  }, [canQueueChange, props.actions, cancelChange])
  const inputActions = props.inputActions
  const selectingText = tab.visible && frame.address === 'observed' && !frame.loading
    && currentChange === undefined && currentArea === undefined
  useEffect(() => {
    if (!selectingText || captureSelection === undefined) return
    const active = new AbortController()
    const generation = captureGeneration.current
    const canRead = () => !active.signal.aborted && !tab.signal.aborted && !document.hidden
      && generation === captureGeneration.current
    let since = Date.now()
    let timer: number
    let pending = false
    const read = async (): Promise<void> => {
      if (!canRead()) return
      const after = since
      try {
        const result = await captureSelection(tab.id, after)
        if (!canRead() || since !== after) return
        if (result.status === 'selected') {
          const source = t('selection.source', { title: result.title || result.url, url: result.url, time: result.capturedAt })
          setSelectionNotice(inputActions.insertQuote(`${source}\n\n${result.text}`, { focus: false })
            ? undefined : { revision, text: t('selection.draft-unavailable') })
        } else if (result.status === 'sensitive' || result.status === 'too-large') {
          setSelectionNotice({ revision, text: t(`selection.${result.status}`) })
        }
      } catch (_error) { /* The guest can go away between reads. */ }
    }
    const schedule = (): void => {
      window.clearTimeout(timer)
      if (!canRead() || pending) return
      timer = window.setTimeout(() => {
        pending = true
        void read().finally(() => { pending = false; schedule() })
      }, 350)
    }
    const onVisibility = (): void => {
      since = Date.now()
      schedule()
    }
    document.addEventListener('visibilitychange', onVisibility)
    schedule()
    return () => {
      active.abort()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [captureSelection, inputActions, revision, selectingText, tab.id, tab.signal, t])

  const revealCurrentDownload = useCallback((id: number) =>
    revealDownload?.(tab.id, id) ?? Promise.resolve(false), [revealDownload, tab.id])
  const navigatePreview = useCallback((url: string) => { loadUrl(tab.id, url) }, [loadUrl, tab.id])
  const addDiagnostics = useCallback((quote: string) => inputActions.insertQuote(quote), [inputActions])
  const addPickedChange = useCallback((instruction: string) =>
    pickedElement !== undefined && addChange(pickedElement, instruction), [pickedElement, addChange])
  const toggleControl = useCallback(() => { setManualControl?.(tab.id, control?.mode === 'agent') }, [setManualControl, tab.id, control?.mode])
  const restoreTab = useCallback(() => { restore(tab.id) }, [restore, tab.id])

  return (
    <div className={css.root} onKeyDown={(event) => {
      if (event.key !== 'Escape') return
      if (currentChange) { event.stopPropagation(); cancelChange() }
      if (currentArea) { event.stopPropagation(); cancelArea() }
    }}>
      <form className={css.toolbar} onSubmit={submit}>
        <button type="button" className={css.tool} aria-label={t('back')} title={t('back')} disabled={!frame.canGoBack} onClick={() => { goBack(tab.id) }}><IconChevronLeftOutlineRegular /></button>
        <button type="button" className={css.tool} aria-label={t('forward')} title={t('forward')} disabled={!frame.canGoForward} onClick={() => { goForward(tab.id) }}><IconChevronRightOutlineRegular /></button>
        <Tooltip label={t('reload')} shortcutKeys={tab.refreshShortcut?.keys} side="bottom" delayMs={500}>
          <button type="button" className={css.tool} aria-label={t('reload')} aria-keyshortcuts={tab.refreshShortcut?.aria} disabled={target === undefined || mountEpoch === 0} onClick={() => { reload(tab.id) }}><IconRefreshOutlineRegular /></button>
        </Tooltip>
        <div className={css.addressBox}>
          <input
            className={[css.address, unknown ? css.addressUnknown : ''].join(' ')}
            value={draft}
            aria-label={t('address.placeholder')}
            placeholder={t('address.placeholder')}
            spellCheck={false}
            role={recordHistory ? 'combobox' : undefined}
            aria-expanded={recordHistory ? history.length > 0 : undefined}
            aria-controls={history.length > 0 ? historyId : undefined}
            aria-activedescendant={selectedVisitId}
            aria-autocomplete={recordHistory ? 'list' : undefined}
            onBlur={() => { setAddressSearching(false) }}
            onChange={(event) => {
              setDraft(event.currentTarget.value)
              setAddressSearching(true)
              setHistoryIndex(-1)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && addressSearching) {
                event.preventDefault()
                event.stopPropagation()
                setAddressSearching(false)
                setHistoryIndex(-1)
              }
              if (history.length === 0) return
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                const direction = event.key === 'ArrowDown' ? 1 : -1
                const start = historyIndex < 0 && direction === -1 ? 0 : historyIndex
                setHistoryIndex((start + direction + history.length) % history.length)
              }
            }}
          />
          {unknown && <span className={css.addressChanged}>{t('address.changed')}</span>}
          <button type="submit" className={[css.tool, css.addressGo].join(' ')} aria-label={t('go')} title={t('go')}
            onMouseDown={(event) => { event.preventDefault() }}><IconLinkOutlineRegular /></button>
        </div>
        <button type="button" className={css.tool} aria-label={t('external')} title={t('external')} disabled={externalUrl === undefined}
          onClick={externalUrl === undefined ? undefined : () => { openExternal(externalUrl) }}
        ><IconRightUpOutlineRegular size={14} /></button>
        {pickChangeTarget !== undefined && frame.address === 'observed' && <button type="button"
          className={`${css.tool} ${css.selection} ${css.changeButton}`} title={t('change.request')} aria-pressed={currentChange !== undefined}
          disabled={currentArea !== undefined || (currentChange === undefined && !canQueueChange)}
          onClick={currentChange === undefined ? () => { startChange(pickChangeTarget) } : cancelChange}>
          {t('change.request')}
        </button>}
        {pickArea !== undefined && props.submitAreaQuestion !== undefined && frame.address === 'observed' &&
          <Tooltip label={t('area.ask')} side="bottom" delayMs={400}>
            <button type="button" className={`${css.tool} ${css.changeButton}`} aria-label={t('area.ask')}
              aria-pressed={currentArea !== undefined} disabled={currentChange !== undefined || frame.loading}
              onClick={currentArea === undefined ? () => { void startArea(pickArea) } : cancelArea}>
              <IconQuestionOutlineRegular size={16} />
            </button>
          </Tooltip>}
        {revealDownload !== undefined && <Tooltip label={t('downloads.title')} side="bottom" delayMs={400}>
          <button type="button" className={`${css.tool} ${css.changeButton}`} aria-label={t('downloads.title')}
            aria-pressed={downloadsOpen} onClick={() => { setDownloadsOpen(!downloadsOpen) }}>
            <IconDownloadOutlineRegular size={16} />
          </button>
        </Tooltip>}
        {workspace !== undefined && <Tooltip label={t('project.controls')} side="bottom" delayMs={400}>
          <button type="button" className={css.tool} aria-label={t('project.controls')}
            aria-controls={projectControlsId} aria-expanded={projectControlsOpen}
            onClick={() => { setProjectControlsOpen(open => !open) }}>
            <IconSettingsOutlineRegular size={16} />
          </button>
        </Tooltip>}
        {sandboxed !== undefined && <button
          type="button"
          className={[css.tool, sandboxed ? '' : css.sandboxOff].join(' ')}
          aria-label={t(sandboxed ? 'sandbox.disable' : 'sandbox.enable')}
          title={t(sandboxed ? 'sandbox.disable' : 'sandbox.enable')}
          aria-pressed={!sandboxed}
          onClick={() => { setSandbox(tab.id, !sandboxed) }}
        ><SandboxPolicyIcon sandboxed={sandboxed} /></button>}
      </form>
      {history.length > 0 && <MenuSurface compact role="listbox" id={historyId} aria-label={t('history.recent')} className={css.history}>
        {history.map((entry, index) => <div key={entry.url} role="option" tabIndex={-1} id={`${historyId}-${index}`}
          aria-selected={index === historyIndex} className={css.historyEntry} onPointerDown={(event) => { event.preventDefault() }}
          onClick={() => { openAddress(entry.url) }}>
          <span>{entry.title || entry.url}</span>
          {entry.title && <small>{entry.url}</small>}
        </div>)}
      </MenuSurface>}
      {downloadsOpen && revealDownload !== undefined && <BrowserDownloads entries={frame.downloads ?? []}
        reveal={revealCurrentDownload} t={t} />}
      {props.projectPreview !== undefined && workspace !== undefined && <div id={projectControlsId} hidden={!projectControlsOpen}>
        <ProjectPreview services={props.projectPreview} workspace={workspace}
          tabId={tab.id} visible={tab.visible} currentUrl={frame.target?.url} browserBusy={running}
          navigate={navigatePreview} t={t} />
      </div>}
      {props.readDiagnostics !== undefined && frame.address === 'observed' && frame.target !== undefined && <BrowserDiagnostics
        tabId={tab.id} visible={tab.visible} url={frame.target.url} t={t} read={props.readDiagnostics}
        add={addDiagnostics} />}
      {currentChange !== undefined && (pickedElement === undefined
        ? <div className={css.handoff}><span role="status">{t('change.pick')}</span>
          <Button size="sm" onClick={cancelChange}>{t('change.cancel')}</Button></div>
        : <div className={css.changeTray} style={{ '--verboo-pick-anchor': `${pickedElement.x}%` } as React.CSSProperties}>
          <BrowserChangeRequest key={pickedElement.capturedAt} element={pickedElement} t={t}
            onCancel={cancelChange}
            onAdd={addPickedChange} />
        </div>)}
      {currentArea && (currentArea.image === undefined
        ? <div className={css.handoff}><span role="status">{t('area.pick')}</span>
          <Button type="button" size="sm" onClick={cancelArea}>{t('change.cancel')}</Button></div>
        : <BrowserAreaQuestion key={currentArea.id} image={currentArea.image} t={t}
          onCancel={cancelArea} onSubmit={submitArea} />)}
      {control !== undefined && setManualControl !== undefined && (running || control.mode !== 'agent') && <div className={css.handoff}>
        <div role="status">
          <div>{t(`control.${control.mode}`)}</div>
          {control.mode !== 'agent' && <div className={css.handoffDetail}>{control.actionInFlight ? t('control.in-flight')
            : control.lastAction === undefined ? t('control.reobserve') : t(`control.last-${control.lastAction}`)}</div>}
        </div>
        <Button type="button" variant="outline" size="sm" disabled={control.mode === 'taking' || control.mode === 'resuming'}
          onClick={toggleControl}>
          {t(control.mode === 'agent' ? 'control.take' : 'control.resume')}
        </Button>
      </div>}
      {sandboxed === false && <div className={css.sandboxWarning} role="status">{t('sandbox.warning')}</div>}
      {error !== undefined && <div className={css.failure} role="status">{error.code !== undefined && error.description !== undefined
        ? t('load.failed.detail', { code: String(error.code), description: error.description })
        : t('load.failed')}</div>}
      {failure !== undefined && <div className={css.failure} role="alert">{t(`error.${failure}`)}</div>}
      {selectionNotice !== undefined && selectionNotice.revision === (state?.addressRevision ?? 0)
        && <div className={css.failure} role="status">{selectionNotice.text}</div>}
      <div className={css.content} aria-busy={frame.loading}>
        <div id={viewportId} className={css.viewport} data-browser-visible={tab.visible} data-browser-tab={tab.id} aria-label={t('type.label')} />
        {restoreTarget !== undefined && <section className={css.restore} aria-label={t('restore.previous')}>
          <p className={css.restoreLabel}>{t('restore.previous')}</p>
          <p className={css.restoreTitle}>{restoreTarget.title}</p>
          <p className={css.restoreUrl}>{restoreTarget.url}</p>
          <Button variant="primary" size="sm" disabled={mountEpoch === 0} onClick={restoreTab}>
            {t('restore.action')}
          </Button>
        </section>}
        {restoreTarget === undefined && (target === undefined || frame.loading) && error === undefined && <div className={css.placeholder}>
          <div className={css.start}>{t(target === undefined ? 'start' : 'loading')}</div>
        </div>}
      </div>
      {unknown && <p className={css.limit}>{t('address.unknown')}</p>}
    </div>
  )
}
