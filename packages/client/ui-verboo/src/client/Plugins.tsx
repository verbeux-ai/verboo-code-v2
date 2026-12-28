/** The Plugins section of the existing Connections panel. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type {
  InstalledPlugin, PluginCatalogEntry, PluginErrorCode, PluginPreview, PluginResult, PluginScope, PluginSource,
} from '@deepseek-ai/dsh-api-verboo-product/plugin-types'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace } from '@deepseek-ai/dsh-client-ui-slots'
import type { PageProps } from './contracts.ts'
import type { Key } from './locales.ts'
import { ConnectionsPage, type McpCatalogPreset } from './Connections.tsx'
import { Busy, ConnectionsLayout, Notice } from './PageParts.tsx'
import { ProvidersPage } from './Providers.tsx'
import { Glyph } from './Glyph.tsx'
import css from './Product.module.css'
import layout from './Connections.module.css'
import styles from './Plugins.module.css'

export interface ConnectionsNavigation {
  tab: 'accounts' | 'providers' | 'plugins'
  projectId?: string
  importDraft?: PluginImportDraft
  mcpPreset?: McpCatalogPreset
  suggestedToolkit?: string
}

type PluginImportDraft = { kind: 'github' | 'npm'; value: string }

/**
 * Parse the optional source passed to /plugin install.
 * @param args - composer text after the command name.
 * @returns the source field to prefill, if the text is an installation command.
 */
export function pluginImportDraft(args: string): PluginImportDraft | undefined {
  const source = /^install[ \t]+(\S+)$/.exec(args)?.[1]
  if (source === undefined) return
  return source.startsWith('https://') ? { kind: 'github', value: source } : { kind: 'npm', value: source }
}

export interface PluginsInjected {
  hooks: {
    connectionsNavigation: HostObservable<ConnectionsNavigation>
    pluginWorkspaces: HostObservable<WorkspaceSnapshot>
  }
  showConnections(target: ConnectionsNavigation): void
  pickPluginFolder(): Promise<string | null>
  readPluginCatalog(): Promise<PluginCatalogEntry[]>
  listPlugins(): Promise<PluginResult<InstalledPlugin[]>>
  inspectPlugin(source: PluginSource, signal: AbortSignal): Promise<PluginResult<PluginPreview>>
  installPlugin(token: string, scope: PluginScope): Promise<PluginResult<InstalledPlugin>>
  removePlugin(id: string): Promise<PluginResult<boolean>>
}

const tabLabels: Record<ConnectionsNavigation['tab'], Key> = {
  accounts: 'connectionsAccountsMcp', providers: 'connectionsProviders', plugins: 'plugins',
}

type PanelProps = PageProps & InjectFace<PluginsInjected>

function formatSource({ source, version, revision }: Pick<PluginPreview, 'source' | 'version' | 'revision'>): string {
  const detail = version ?? revision?.slice(0, 12)
  return detail === undefined ? source : `${source} · ${detail}`
}

const errorLabels: Record<PluginErrorCode, Key> = {
  'invalid-source': 'pluginsInvalidSource',
  'source-unavailable': 'pluginsSourceUnavailable',
  'integrity-mismatch': 'pluginsIntegrityMismatch',
  'too-large': 'pluginsTooLarge',
  'no-skills': 'pluginsNoSkills',
  'duplicate-skill': 'pluginsDuplicateSkill',
  'preview-expired': 'pluginsPreviewExpired',
  'project-unavailable': 'pluginsProjectUnavailable',
  'plugin-limit': 'pluginsLimit',
  'already-installed': 'pluginsAlreadyInstalled',
  'storage-error': 'pluginsStorageError',
}

const catalogDescriptions: Partial<Record<string, Key>> = {
  'frontend-design': 'pluginsFrontendDesignDescription',
  superpowers: 'pluginsSuperpowersDescription',
  'code-review': 'pluginsCodeReviewDescription',
  context7: 'pluginsContext7Description',
  'skill-creator': 'pluginsSkillCreatorDescription',
  'code-simplifier': 'pluginsCodeSimplifierDescription',
  playwright: 'pluginsPlaywrightDescription',
  github: 'pluginsGitHubDescription',
  vercel: 'pluginsVercelDescription',
  'claude-md-management': 'pluginsClaudeMdDescription',
  'vercel-composition-patterns': 'pluginsVercelCompositionDescription',
  'vercel-web-guidelines': 'pluginsVercelWebDescription',
  'tanstack-router': 'pluginsTanStackDescription',
  slidev: 'pluginsSlidevDescription',
}

function ActionLabel({ pending, children }: { pending: boolean; children: ReactNode }) {
  return <span className={styles.actionLabel} data-pending={pending || undefined}>
    <span>{children}</span>
    {pending && <Glyph name="loader-circle" size={16} className={css.spin} />}
  </span>
}

export function ConnectionsPanel(props: PanelProps) {
  const { tab, projectId, mcpPreset, suggestedToolkit } = props.useConnectionsNavigation(value => value)
  const { t } = props
  const selectedTab = useRef<HTMLButtonElement>(null)
  const restoreTabFocus = useRef(false)
  useEffect(() => {
    if (!restoreTabFocus.current) return
    restoreTabFocus.current = false
    selectedTab.current?.focus({ preventScroll: true })
  }, [tab])
  const sections = (
    <nav className={layout.tabs} aria-label={t('connections')}>
      {(['accounts', 'providers', 'plugins'] as const).map(id => (
        <button
          key={id} type="button" aria-current={tab === id ? 'page' : undefined}
          ref={tab === id ? selectedTab : undefined}
          onClick={() => {
            if (tab === id) return
            restoreTabFocus.current = true
            props.showConnections({ tab: id, ...(projectId === undefined ? {} : { projectId }) })
          }}
        >
          {t(tabLabels[id])}
        </button>
      ))}
    </nav>
  )
  if (tab === 'providers') return <ProvidersPage {...props} sections={sections} />
  return tab === 'accounts'
    ? <ConnectionsPage {...props} sections={sections}
      {...(mcpPreset === undefined ? {} : { mcpPreset })}
      {...(suggestedToolkit === undefined ? {} : { suggestedToolkit })} />
    : <PluginsPage {...props} sections={sections} />
}

function PluginsPage(props: PanelProps & { sections: ReactNode }) {
  const { t, listPlugins, readPluginCatalog } = props
  const locale = props.usePreferences(state => state.locale)
  const projects = props.usePluginWorkspaces(state => state.items)
  const preferredProject = props.useConnectionsNavigation(state => state.projectId)
  const initialDraft = props.useConnectionsNavigation(state => state.importDraft)
  const [view, setView] = useState<'discover' | 'installed'>('discover')
  const [catalog, setCatalog] = useState<PluginCatalogEntry[]>([])
  const [installed, setInstalled] = useState<InstalledPlugin[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [sourceMenu, setSourceMenu] = useState(false)
  const [draft, setDraft] = useState<PluginImportDraft | undefined>(initialDraft)
  const [preview, setPreview] = useState<PluginPreview | null>(null)
  const [project, setProject] = useState('')
  const [scope, setScope] = useState<'project' | 'profile'>('project')
  const [pendingRemoval, setPendingRemoval] = useState<InstalledPlugin | null>(null)
  const [inspectionTarget, setInspectionTarget] = useState<PluginSource | 'folder' | null>(null)
  const [mutating, setMutating] = useState(false)
  const [error, setError] = useState<PluginErrorCode | null>(null)
  const [installedMessage, setInstalledMessage] = useState(false)
  const inspection = useRef<AbortController | null>(null)
  useEffect(() => () => { inspection.current?.abort() }, [])
  useEffect(() => {
    if (initialDraft !== undefined) setDraft(initialDraft)
  }, [initialDraft])
  useEffect(() => {
    let active = true
    void Promise.allSettled([readPluginCatalog(), listPlugins()]).then(([available, saved]) => {
      if (!active) return
      if (available.status === 'fulfilled') setCatalog(available.value)
      if (saved.status === 'fulfilled' && saved.value.ok) {
        setInstalled(saved.value.value)
        setLoadError(available.status === 'rejected')
      } else setLoadError(true)
      setLoading(false)
    })
    return () => { active = false }
  }, [readPluginCatalog, listPlugins, refresh])

  const inspect = async (source: PluginSource, controller: AbortController) => {
    const result = await props.inspectPlugin(source, controller.signal)
    if (controller.signal.aborted) return
    if (!result.ok) { setError(result.code); return }
    const preferred = projects.find(item => item.workspaceId === preferredProject)
    const defaultProject = projects.length === 1 ? projects[0] : undefined
    setProject((preferred ?? defaultProject)?.workspaceId ?? '')
    setScope(projects.length === 0 ? 'profile' : 'project')
    setDraft(undefined)
    setPreview(result.value)
  }
  const openSource = (kind: PluginImportDraft['kind']) => {
    setDraft({ kind, value: '' })
    setSourceMenu(false)
    setError(null)
    setInstalledMessage(false)
  }
  const start = async (source?: PluginSource) => {
    inspection.current?.abort()
    const controller = new AbortController()
    inspection.current = controller
    setInspectionTarget(source ?? 'folder')
    setError(null)
    setInstalledMessage(false)
    setSourceMenu(false)
    setPreview(null)
    try {
      if (source !== undefined) await inspect(source, controller)
      else {
        const path = await props.pickPluginFolder()
        if (path !== null && !controller.signal.aborted) await inspect({ kind: 'folder', path }, controller)
      }
    } catch {
      if (!controller.signal.aborted) setError('source-unavailable')
    } finally {
      if (!controller.signal.aborted) setInspectionTarget(null)
    }
  }
  const install = async (token: string, target: PluginScope) => {
    setMutating(true)
    setError(null)
    try {
      const result = await props.installPlugin(token, target)
      if (!result.ok) {
        setError(result.code)
        if (result.code === 'preview-expired') setPreview(null)
        return
      }
      setInstalled(rows => [...rows.filter(row => row.id !== result.value.id), result.value])
      setPreview(null)
      setView('installed')
      setInstalledMessage(true)
    } catch {
      setError('storage-error')
    } finally {
      setMutating(false)
    }
  }
  const remove = async (id: string) => {
    setMutating(true)
    try {
      const result = await props.removePlugin(id)
      if (!result.ok) { setError(result.code); return }
      setInstalled(rows => rows.filter(row => row.id !== id))
      setPendingRemoval(null)
    } catch {
      setError('storage-error')
    } finally {
      setMutating(false)
    }
  }
  const busy = inspectionTarget !== null || mutating
  const folderPending = inspectionTarget === 'folder'
  const sourcePending = folderPending ? undefined : inspectionTarget?.kind
  const formPending = sourcePending === 'github' || sourcePending === 'npm'
  const installTarget: PluginScope | null = scope === 'profile' ? { kind: 'profile' }
    : projects.some(item => item.workspaceId === project) ? { kind: 'project', workspaceId: project } : null
  return (
    <ConnectionsLayout title={t('connections')} section="plugins" tabs={props.sections} actions={
      <Button variant="primary" size="sm" className={layout.action}
        disabled={busy} aria-expanded={sourceMenu} aria-busy={folderPending || undefined}
        onClick={() => { setSourceMenu(open => !open) }}>
        <ActionLabel pending={folderPending}><Glyph name="plus" size={13} />{t('pluginsImport')}</ActionLabel>
      </Button>
    }>
      {sourceMenu && <div className={styles.sources}>
        <button className={css.secondary} type="button" onClick={() => { openSource('github') }}>
          <Glyph name="git-branch" size={15} />{t('pluginsGitHub')}
        </button>
        <button className={css.secondary} type="button" onClick={() => { openSource('npm') }}>
          <Glyph name="blocks" size={15} />{t('pluginsNpm')}
        </button>
        <button className={css.secondary} type="button" onClick={() => { setDraft(undefined); void start() }}>
          <Glyph name="folder" size={15} />{t('pluginsFolder')}
        </button>
      </div>}
      {draft !== undefined && <form className={styles.linkForm} onSubmit={(event) => {
        event.preventDefault()
        const value = draft.value.trim()
        void start(draft.kind === 'github' ? { kind: 'github', url: value } : { kind: 'npm', spec: value })
      }}>
        <label>
          {t(draft.kind === 'github' ? 'pluginsGitHub' : 'pluginsNpm')}
          <input type={draft.kind === 'github' ? 'url' : 'text'} required maxLength={512}
            placeholder={t(draft.kind === 'github' ? 'pluginsGitHubExample' : 'pluginsNpmExample')} value={draft.value}
            disabled={busy} onChange={(event) => { setDraft({ kind: draft.kind, value: event.currentTarget.value }) }} />
        </label>
        <button type="submit" className={css.primary} aria-busy={formPending || undefined} disabled={busy || draft.value.trim() === ''}>
          <ActionLabel pending={formPending}>{t('pluginsReview')}</ActionLabel>
        </button>
        <button type="button" className={css.secondary} disabled={busy} onClick={() => { setDraft(undefined) }}>{t('cancel')}</button>
      </form>}
      <nav className={layout.tabs} aria-label={t('plugins')}>
        {(['discover', 'installed'] as const).map(id => (
          <button key={id} type="button" aria-pressed={view === id} onClick={() => { setView(id) }}>
            {t(id === 'discover' ? 'pluginsDiscover' : 'pluginsInstalled')}
          </button>
        ))}
      </nav>
      {error !== null && pendingRemoval === null && preview === null && <Notice error text={t(errorLabels[error])} />}
      {loadError && <Notice error text={t('pluginsStorageError')} label={t('retry')} retry={() => {
        setLoading(true)
        setRefresh(value => value + 1)
      }} />}
      {view === 'installed' && installedMessage && <p className={styles.installedMessage} role="status">{t('pluginsInstalledNotice')}</p>}
      {loading && <Busy label={t('loading')} />}
      {view === 'discover' && <div className={styles.rows}>
        {catalog.some(entry => entry.installs !== undefined) && <p className={styles.rankSource}>{t('pluginsRankSource')}</p>}
        {catalog.map((entry) => {
          const pending = inspectionTarget !== null && inspectionTarget !== 'folder' && inspectionTarget.kind === 'catalog' && inspectionTarget.id === entry.id
          const description = catalogDescriptions[entry.id]
          const mcp = entry.mcp
          const metadata = [
            entry.installs === undefined ? undefined : t('pluginsInstallCount', { count: Intl.NumberFormat(locale).format(entry.installs) }),
            mcp === undefined ? undefined : 'MCP',
            entry.adapted ? t('pluginsAdapted') : undefined,
            entry.version,
          ].filter(Boolean).join(' · ')
          return <article className={styles.row} key={entry.id}>
            <span className={styles.mark}><Glyph name={mcp ? 'blocks' : 'sparkles'} size={18} /></span>
            <div className={styles.rowCopy}>
              <h2>{entry.title}</h2>
              {description !== undefined && <p>{t(description)}</p>}
              {metadata && <p className={styles.metadata}>{metadata}</p>}
            </div>
            <button type="button" className={css.secondary} disabled={busy} aria-busy={pending || undefined}
              onClick={() => {
                if (mcp === undefined) void start({ kind: 'catalog', id: entry.id })
                else props.showConnections({
                  tab: 'accounts', mcpPreset: { name: entry.id, configuration: mcp },
                  ...(preferredProject === undefined ? {} : { projectId: preferredProject }),
                })
              }}>
              <ActionLabel pending={pending}>{t(mcp === undefined ? 'pluginsReview' : 'pluginsConfigureMcp')}</ActionLabel>
            </button>
          </article>
        })}
      </div>}
      {view === 'installed' && <div className={styles.rows}>
        {!loading && !loadError && installed.length === 0 && <p className={styles.empty}>{t('pluginsEmpty')}</p>}
        {installed.map((row) => {
          const workspaceId = row.scope.kind === 'project' ? row.scope.workspaceId : undefined
          const title = projects.find(item => item.workspaceId === workspaceId)?.title
          const scopeLabel = workspaceId === undefined ? t('pluginsProfile') :
            title === undefined ? t('pluginsProjectUnavailable') : `${t('pluginsProject')} · ${title}`
          return <article key={row.id} className={styles.row}>
            <span className={styles.mark}><Glyph name="file-code-2" size={18} /></span>
            <div className={styles.rowCopy}>
              <h2>{row.title}</h2>
              <p>{scopeLabel}</p>
              <p>{formatSource(row)}</p>
              <ul className={styles.skillList} aria-label={t('pluginsSkills')}>{row.skills.map(skill => <li key={skill.name}><code>/{skill.name}</code></li>)}</ul>
            </div>
            <button type="button" className={css.secondary} disabled={busy} onClick={() => { setError(null); setInstalledMessage(false); setPendingRemoval(row) }}>
              {t('pluginsRemove')}
            </button>
          </article>
        })}
      </div>}
      {preview !== null && <Modal open
        onClose={() => { if (!busy) { setPreview(null); setError(null) } }}
        title={t('pluginsInstall')} closeLabel={t('close')}
        footer={<>
          <button type="button" className={css.secondary} disabled={busy} onClick={() => { setPreview(null); setError(null) }}>{t('cancel')}</button>
          <button type="button" className={css.primary} disabled={installTarget === null || busy}
            onClick={installTarget === null ? undefined : () => void install(preview.token, installTarget)}>{t('pluginsInstall')}</button>
        </>}
      >
        <div className={styles.details}>
          <h3>{preview.title}</h3>
          <p>{formatSource(preview)}</p>
          <ul className={styles.previewSkills} aria-label={t('pluginsSkills')}>
            {preview.skills.map(skill => <li key={skill.name}><code>/{skill.name}</code><span>{skill.description}</span></li>)}
          </ul>
          <p>{t('pluginsOnDemand')}</p>
          <fieldset className={styles.scope}>
            <legend>{t('pluginsInstallScope')}</legend>
            <label><input type="radio" name="plugin-scope" checked={scope === 'project'} disabled={busy || projects.length === 0}
              onChange={() => { setScope('project') }} />{t('pluginsProject')}</label>
            <label><input type="radio" name="plugin-scope" checked={scope === 'profile'} disabled={busy}
              onChange={() => { setScope('profile') }} />{t('pluginsProfile')}</label>
          </fieldset>
          {scope === 'project' && <label className={styles.project}>
            {t('pluginsProject')}
            <select value={project} onChange={(event) => { setProject(event.currentTarget.value) }} disabled={busy}>
              <option value="">{t('pluginsChooseProject')}</option>
              {projects.map(item => <option key={item.workspaceId} value={item.workspaceId}>{item.title}</option>)}
            </select>
          </label>}
          {scope === 'profile' && <p>{t('pluginsProfileDescription')}</p>}
          {busy && <Busy label={t('loading')} />}
          {error !== null && <Notice error text={t(errorLabels[error])} />}
        </div>
      </Modal>}
      {pendingRemoval !== null && <Modal open onClose={() => { if (!busy) { setPendingRemoval(null); setError(null) } }}
        title={t('pluginsRemove')} closeLabel={t('close')}
        footer={<>
          <button type="button" className={css.secondary} disabled={busy} onClick={() => { setPendingRemoval(null); setError(null) }}>{t('cancel')}</button>
          <button type="button" className={css.primary} disabled={busy} onClick={() => void remove(pendingRemoval.id)}>{t('pluginsRemove')}</button>
        </>}
      >
        <p>{pendingRemoval.title}</p>
        <p>{t('pluginsRemoveDescription')}</p>
        {error !== null && <Notice error text={t(errorLabels[error])} />}
      </Modal>}
    </ConnectionsLayout>
  )
}
