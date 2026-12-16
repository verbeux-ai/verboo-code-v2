import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import type { PreviewAction, PreviewSnapshot, ProjectPreviewServices, Verification } from '../tauri/preview.ts'
import { ProjectProfile } from './ProjectProfile.tsx'
import css from './Browser.module.css'

interface Props {
  readonly services: ProjectPreviewServices
  readonly tabId: string
  readonly visible: boolean
  readonly currentUrl: string | undefined
  readonly browserBusy: boolean
  readonly navigate: (url: string) => void
  readonly t: TranslateNS<'sidebarBrowser'>
}

interface State {
  readonly snapshot?: PreviewSnapshot
  readonly pending?: 'start' | 'stop' | 'verify' | undefined
  readonly verification?: Verification | undefined
  readonly failed?: boolean
}

const EMPTY = {}

/** Find the workspace that owns a conversation, if it has one. */
export function useProjectBrowserWorkspace(services: ProjectPreviewServices | undefined, sessionId: string): string | undefined {
  const workspaceList = services?.workspaceList
  const subscribe = useCallback((listener: () => void) => workspaceList?.subscribe(listener) ?? (() => {}), [workspaceList])
  const getSnapshot = useCallback(() => workspaceList?.getSnapshot().items
    .find(item => item.sessionIds.some(id => id === sessionId))?.path, [workspaceList, sessionId])
  return useSyncExternalStore(subscribe, getSnapshot)
}

/** Own preview lifecycle in the current browser tab and bind it to completed turns. */
export function ProjectPreview({ workspace, ...props }: Props & { readonly workspace: string }) {
  const { services } = props
  return <Fragment key={workspace}>
    <PreviewControls {...props} workspace={workspace} />
    {services.profile !== undefined && <ProjectProfile
      services={services.profile} workspace={workspace} tabId={props.tabId}
      visible={props.visible} hasPage={props.currentUrl !== undefined} busy={props.browserBusy} t={props.t} />}
  </Fragment>
}

function PreviewControls({ services, tabId, visible, currentUrl, navigate, t, workspace }: Props & { workspace: string }) {
  const [expanded, setExpanded] = useState(false)
  const [state, setState] = useState<State>(EMPTY)
  const stateRef = useRef<State>(EMPTY)
  const active = useRef<AbortController | undefined>(undefined)
  const page = useRef({ currentUrl, navigate })
  page.current = { currentUrl, navigate }
  const update = (next: State): void => { stateRef.current = next; setState(next) }

  async function run(action: PreviewAction, open: boolean, reload = false): Promise<void> {
    active.current?.abort()
    const work = new AbortController()
    active.current = work
    const pending = action.type === 'inspect' ? undefined : action.type === 'check' ? 'verify' : action.type
    update({ ...stateRef.current, pending, verification: undefined, failed: false })
    try {
      let snapshot = await services.run(workspace, action)
      work.signal.throwIfAborted()
      while (open && snapshot.status === 'starting') {
        update({ snapshot })
        await new Promise<void>((resolve) => { setTimeout(resolve, 350) })
        work.signal.throwIfAborted()
        snapshot = await services.run(workspace, { type: 'inspect' })
        work.signal.throwIfAborted()
      }
      if (open && snapshot.url !== null && (snapshot.status === 'ready' || snapshot.status === 'http-error')) {
        if (page.current.currentUrl !== snapshot.url) page.current.navigate(snapshot.url)
      }
      if (snapshot.status !== 'ready' || (!open && action.type !== 'check')) {
        update({ snapshot })
        return
      }
      update({ snapshot, pending: 'verify' })
      const verification = await services.verify(tabId, snapshot, work.signal, reload)
      if (!work.signal.aborted) update({ snapshot, verification })
    } catch (_error) {
      if (!work.signal.aborted) update({ ...stateRef.current, pending: undefined, failed: true })
    } finally {
      if (active.current === work) active.current = undefined
    }
  }

  useEffect(() => {
    if (!visible || !expanded) return
    void run({ type: 'inspect' }, false)
    const unsubscribe = services.onTurnComplete(() => {
      const { snapshot } = stateRef.current
      if (active.current === undefined && snapshot?.url && page.current.currentUrl === snapshot.url) {
        void run({ type: 'check' }, false, true)
      }
    })
    return () => { active.current?.abort(); active.current = undefined; unsubscribe() }
  // The effect is scoped to this workspace, tab and open panel. Refs read the latest navigation and result.
  }, [workspace, services, tabId, visible, expanded])

  const snapshot = state.snapshot
  const status = snapshot?.status
  const hasServer = snapshot?.url != null
  const opening = state.pending === 'start' || status === 'starting'
  const checking = state.pending === 'verify'
  const statusKey = state.failed ? 'preview.unavailable' : opening ? 'preview.starting' : checking ? 'preview.checking'
    : state.verification === undefined ? status === undefined ? undefined : `preview.${status}` as const
      : `preview.${state.verification}` as const
  const command = snapshot?.command
  const canStart = command != null && !hasServer
  const busy = state.pending !== undefined
  const startServer = useCallback(() => { if (command != null) void run({ type: 'start', command }, true) }, [run, command])
  const checkServer = useCallback(() => { void run({ type: 'check' }, currentUrl !== snapshot?.url) }, [run, currentUrl, snapshot?.url])
  const stopServer = useCallback(() => { void run({ type: 'stop' }, false) }, [run])
  const inspectConfig = useCallback(() => { void run({ type: 'inspect' }, false) }, [run])
  return <section className={css.preview} aria-label={t('preview.title')}>
    <button type="button" className={`${css.tool} ${css.previewToggle}`} aria-expanded={expanded}
      onClick={() => { setExpanded(open => !open) }}>{t('preview.title')}</button>
    {expanded && <div className={css.previewContent}>
      {snapshot?.command && <code className={css.previewCommand}>{snapshot.command}</code>}
      {statusKey && <span role="status" className={css.previewStatus} key={statusKey}>
        {t(statusKey, { code: String(snapshot?.httpStatus ?? '') })}
      </span>}
      {(canStart || hasServer) && <div className={css.previewActions}>
        {canStart && <Button size="sm" variant="primary" disabled={busy}
          onClick={startServer}>{t('preview.start')}</Button>}
        {hasServer && <>
          {(!opening || state.pending === undefined) && <Button size="sm" variant="outline" disabled={busy}
            onClick={checkServer}>
            {t(currentUrl === snapshot.url ? 'preview.verify' : 'preview.open')}
          </Button>}
          <Button size="sm" variant="ghost" disabled={state.pending === 'stop'}
            onClick={stopServer}>{t('preview.stop')}</Button>
        </>}
      </div>}
      {status === 'stopped' && <Button size="sm" variant="outline" onClick={inspectConfig}>
        {t('preview.reload-config')}
      </Button>}
    </div>}
  </section>
}
