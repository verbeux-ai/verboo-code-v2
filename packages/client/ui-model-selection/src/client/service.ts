/**
 * ModelDirectoryResolver (`ctx.modelDirectories`): the root owner of per-session
 * {@link ModelDirectory} instances. Both selection entries (the /model popup
 * and the composer model seat) resolve their session's directory through
 * this service, which is what makes the dual entry one shared state.
 *
 * Per-session storage follows the client service pattern (InputTriggerService /
 * CommandUiRuntime): a lazy service-internal map whose entry is deleted by the
 * owning scope's disposer. The host `dsh-scope` ScopedLayers registry does
 * does not belong here: it derives scope from the host carrier mechanism
 * (object-keyed), while client scopes tag contexts with branded SessionId
 * strings, and it models global+shadow named registries — this is a
 * per-session singleton with no global layer to merge.
 */
import type {} from '@deepseek-ai/dsh-client-product-analytics/client'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { WeakMapWithValues } from '@deepseek-ai/dsh-util-values'
import { ModelCatalogDirectory } from './catalog.ts'
import { ModelDirectory, modelSelectable, type BeginModelChoiceObservation, type BeginModelSwitchObservation } from './directory.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    modelDirectories: ModelDirectoryResolver
  }
}

/** Live mutable state in one holder (service methods run behind the caller-ctx tracker). */
interface LiveState {
  /** Directories keyed by Client binding, removed by their scope disposer. */
  readonly directories: WeakMapWithValues<SessionBinding, ModelDirectory>
}

/** The `ctx.modelDirectories` session model-selection service. */
export class ModelDirectoryResolver extends Service {
  static inject = ['sessions', 'remote', 'remote.session', 'remote.models', 'remote.subagents']

  /** Menu presentation selected by the active product composition. */
  readonly menuPresentation: SnapshotStore<{ compact: boolean }> = createSnapshotStore({ compact: false })

  private readonly live: LiveState = { directories: new WeakMapWithValues() }
  private readonly catalog: ModelCatalogDirectory
  private switchObserver: { token: symbol; begin: BeginModelSwitchObservation } | undefined
  private choiceObserver: { token: symbol; begin: BeginModelChoiceObservation } | undefined

  /**
   * Place the model and reasoning controls together in the first panel.
   * @returns cleanup for this registration.
   */
  enableCompactMenu(): () => void {
    const presentation = { compact: true }
    this.menuPresentation.set(presentation)
    return () => {
      if (this.menuPresentation.getSnapshot() === presentation) this.menuPresentation.set({ compact: false })
    }
  }

  /**
   * Observe accepted model and effort choices without receiving Session data.
   * @param begin - capture permission and model dimensions before the selection RPC.
   * @returns cleanup for this observer registration.
   */
  observeModelChoices(begin: BeginModelChoiceObservation): () => void {
    const token = Symbol('model-choice-observer')
    this.choiceObserver = { token, begin }
    return () => { if (this.choiceObserver?.token === token) this.choiceObserver = undefined }
  }

  /**
   * Install a product-owned switch observer; its cleanup cannot remove a replacement.
   * @param begin - capture local permission before the switch starts, without receiving model or session data.
   * @returns cleanup for this observer registration.
   */
  observeModelSwitch(begin: BeginModelSwitchObservation): () => void {
    const token = Symbol('model-switch-observer')
    this.switchObserver = { token, begin }
    return () => { if (this.switchObserver?.token === token) this.switchObserver = undefined }
  }

  /**
   * @param ctx - owning root context (the service registers itself as `models`).
   */
  constructor(ctx: Context) {
    super(ctx, 'modelDirectories')
    this.catalog = new ModelCatalogDirectory(ctx)
    void this.catalog.load().catch(() => { /* selectors expose the shared error */ })
    ctx.on('connection/reset', () => {
      this.catalog.resetGeneration()
      for (const directory of this.live.directories.values) directory.resetConnected()
    })
    ctx.remote.$on('llm/adapters-updated', () => { this.catalog.refresh() })
    ctx.remote.$on('llm/models-updated', () => { this.catalog.refresh() })
    ctx.remote.$on('settings/document-updated', (namespace) => {
      if (!namespace.startsWith('ui-')) this.catalog.refresh()
    })
    ctx.remote.$on('credentials/record-updated', (key) => {
      if (key === 'verboo-account/default' || key === 'deepseek-account-platform/default' || key.startsWith('llm-')) {
        this.catalog.resetGeneration()
      }
    })
    ctx.remote.$on('credentials/reference-updated', () => { this.catalog.refresh() })
  }

  /** Refresh every selector after the Host resolves its available default model. */
  refreshCatalog(): void {
    this.catalog.refresh()
  }

  /**
   * Resolve the per-session shared directory (lazy; the scope disposer
   * removes and disposes it). Unknown sessions fail loud.
   * @param sessionId - the owning session.
   * @returns the resident directory both entries share.
   */
  directoryFor(sessionId: SessionId): ModelDirectory {
    const { live } = this
    const sessions = this.ctx.sessions
    const actx = sessions.scope(sessionId)
    if (actx === undefined) throw new Error(`ui-model-selection: session "${String(sessionId)}" resolved no scope`)
    const binding = sessions.binding(sessionId)
    if (binding === undefined) throw new Error(`ui-model-selection: session "${String(sessionId)}" resolved no binding`)
    const existing = live.directories.get(binding)
    if (existing !== undefined) return existing
    const directory = new ModelDirectory(
      { selectModel: ({ sessionId: _owner, ...selection }) => {
        const address = sessions.subagentAddress(sessionId)
        return address === undefined
          ? this.ctx.remote.session.selectModel({ sessionId, ...selection })
          : this.ctx.remote.subagents.selectModelByUser({
            childSessionId: sessionId, ...selection,
          })
      } },
      sessionId,
      () => modelSelectable(sessions.subagentAddress(sessionId)),
      this.catalog,
      binding.session.projections.faceOf('modelSelection'),
      () => binding.session.getSnapshot().blank,
      (name, attributes) => this.ctx.get('productAnalytics')?.track(name, attributes),
      () => this.switchObserver?.begin(),
      selection => this.choiceObserver?.begin(selection),
    )
    live.directories.set(binding, directory)
    actx.effect(() => {
      const session = binding.session
      let promptError = session.getSnapshot().promptError
      const unsubscribe = session.subscribe(() => {
        const next = session.getSnapshot().promptError
        if (next === promptError) return
        promptError = next
        if (next?.error.code !== 'session/model-unavailable') return
        const { provider, model } = next.error.details
        // A Host refusal invalidates an offer still visible in the shared catalog.
        const groups = this.catalog.store.getSnapshot().value?.groups
        if (groups?.some(group => group.id === provider && group.models.some(entry => entry.id === model))) {
          void this.catalog.load(true).catch(() => { /* selectors expose the shared error */ })
        }
      })
      return () => {
        unsubscribe()
        directory.dispose()
        live.directories.delete(binding)
      }
    }, 'ui-model-selection: session directory')
    return directory
  }
}
