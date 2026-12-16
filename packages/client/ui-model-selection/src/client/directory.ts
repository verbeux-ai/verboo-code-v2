/**
 * Per-session model directory: the ONE state both selection entries share.
 * The /model popup and composer seat combine one shared Host catalog with the
 * Session's durable selection projection, then submit through the same
 * selectModel call. A switch made in either entry updates this shared state.
 */
import type { SubagentAddress } from '@deepseek-ai/dsh-subagent/client'
import type { ModelSelectionProjection } from '@deepseek-ai/dsh-agent/types'
import type { TrackProductEvent } from '@deepseek-ai/dsh-client-product-analytics/client'
import type {
  ModelCatalogFailure, ModelProviderGroup,
} from '@deepseek-ai/dsh-api-settings-controller/types'
import type {
  ModelSelection, SessionSelectModelValue,
} from '@deepseek-ai/dsh-api-session-controller/types'
import type { SessionId } from '@deepseek-ai/dsh-api-remotes/client'
import type { RemoteResult, TypertClientRemote } from '@deepseek-ai/dsh-typert-protocol'
import type { ObservableSnapshot, SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ModelCatalogDirectory } from './catalog.ts'

/** Begin a local observation without passing model names or session data. */
export type BeginModelSwitchObservation = () => ((outcome: 'completed' | 'failed') => void) | undefined
/** Capture an explicit selection before the Host accepts it; no Session data is passed. */
export type BeginModelChoiceObservation = (selection: { provider: string; name: string; effort?: string }) => (() => void) | undefined
type ModelChoiceOrigin = 'inherited' | 'model_selected' | 'effort_selected'

/** Directory snapshot both entries render from. */
export interface ModelDirectoryState {
  /** Saved selection, retained even when its provider or model leaves the catalog. */
  current: ModelSelection | null
  /** Saved effort caption retained when the selected model is unavailable. */
  retainedEffort?: string
  /** Whether the current selection is present in the available catalog; null while unresolved. */
  routable: boolean | null
  /** Successfully loaded provider groups (last good load). */
  groups: readonly ModelProviderGroup[]
  /** Provider-local failures from the last load; usable groups stay usable. */
  failures: readonly ModelCatalogFailure[]
  /** Lifecycle of the in-flight operation. */
  status: 'idle' | 'loading' | 'ready' | 'selecting' | 'error'
  /** Selection submitted by the latest `select` until it settles; null otherwise. */
  pending: ModelSelection | null
  /** Whole-request or selection failure text; null when none. */
  error: string | null
}

/** One session's shared directory controller; disposed with the session scope. */
export class ModelDirectory {
  /** The shared snapshot both entries render from (uSES-safe store). */
  readonly store: SnapshotStore<ModelDirectoryState> = createSnapshotStore<ModelDirectoryState>({
    current: null, routable: null, groups: [], failures: [], status: 'idle', pending: null, error: null,
  })

  /** Discard writes superseded before dispatch and ignore obsolete settlements. */
  private generation = 0
  private selectionTail: Promise<void> = Promise.resolve()
  /** A Host-accepted selection can arrive before its Session projection. */
  private acknowledged: { selection: ModelSelection; previous: ModelSelection | null } | undefined
  private productChoice: { selection: ModelSelection; origin: ModelChoiceOrigin } | undefined
  private disposed = false
  private readonly unsubscribeCatalog: () => void
  private readonly unsubscribeSelection: () => void

  /**
   * @param sessions - the session wire face (captured from the plugin's root connection).
   * @param sessionId - the owning session.
   * @param available - whether this session may use Agent-bound model RPCs.
   * @param catalog - Host-generation catalog shared by every Session.
   * @param projected - durable model selection projected from Session history.
   * @param isBlank - whether this Session has no first message yet.
   * @param track - desktop-only callback after a successful user selection.
   * @param beginSwitchObservation - optional product-owned observation started before the selection RPC.
   * @param beginChoiceObservation - optional observer capturing the selected model and effective effort.
   */
  constructor(
    private readonly sessions: Pick<TypertClientRemote['session'], 'selectModel'>,
    private readonly sessionId: SessionId,
    private readonly available: () => boolean,
    private readonly catalog: ModelCatalogDirectory,
    private readonly projected: ObservableSnapshot<unknown>,
    private readonly isBlank: () => boolean,
    private readonly track?: TrackProductEvent,
    private readonly beginSwitchObservation?: BeginModelSwitchObservation,
    private readonly beginChoiceObservation?: BeginModelChoiceObservation,
  ) {
    this.unsubscribeCatalog = catalog.store.subscribe(() => { this.syncInputs() })
    this.unsubscribeSelection = projected.subscribe(() => { this.syncInputs() })
    this.syncInputs()
  }

  /**
   * Ensure the Host generation's shared available catalog is loaded.
   * @param retry - whether the user explicitly requested a fresh catalog.
   * @returns the fresh directory value.
   */
  async load(retry: boolean = false): Promise<ModelDirectoryState> {
    this.assertAvailable()
    await this.catalog.load(retry)
    this.syncInputs()
    return this.store.getSnapshot()
  }

  /**
   * Select the complete model and effort. While a write is in flight, only
   * the latest queued choice is sent next.
   * @param selection - provider, provider-owned model id, and optional adapter-owned effort.
   * @param intent - the control used to make the explicit selection.
   * @returns the selection outcome, or undefined when superseded or disconnected.
   */
  async select(
    selection: ModelSelection,
    intent: 'model_selected' | 'effort_selected' = 'model_selected',
  ): Promise<RemoteResult<void> | undefined> {
    if (this.disposed) return undefined
    this.assertAvailable()
    const { current, pending } = this.store.getSnapshot()
    if (pending === null && sameSelection(current, selection) && (intent === 'effort_selected' || current === selection)) {
      this.productChoice = { selection, origin: intent }
      return { ok: true, value: undefined }
    }
    const generation = ++this.generation
    const write = this.selectionTail.then(() => this.writeSelection(selection, intent, generation))
    this.selectionTail = write.then(() => undefined, () => undefined)
    this.store.update((s) => { s.status = 'selecting'; s.pending = selection; s.error = null })
    return write
  }

  private async writeSelection(
    selection: ModelSelection,
    intent: 'model_selected' | 'effort_selected',
    generation: number,
  ): Promise<RemoteResult<void> | undefined> {
    if (generation !== this.generation) return undefined
    const previous = this.store.getSnapshot().current
    const switching = previous !== null && (previous.provider !== selection.provider || previous.model !== selection.model)
    let observation: ReturnType<BeginModelSwitchObservation>
    try { observation = switching ? this.beginSwitchObservation?.() : undefined } catch (_error) {
      // Observation never blocks selection.
    }
    const observe = (outcome: 'completed' | 'failed'): void => {
      try { observation?.(outcome) } catch (_error) { /* Observation never blocks selection. */ }
    }
    const previousEffort = previous?.reasoningEffort ?? (previous === null ? undefined : this.catalog.reasoningFor(previous)?.defaultEffort)
    const nextEffort = selection.reasoningEffort ?? this.catalog.reasoningFor(selection)?.defaultEffort
    let choice: (() => void) | undefined
    try { choice = this.beginChoiceObservation?.({ provider: selection.provider, name: selection.model,
      ...(nextEffort === undefined ? {} : { effort: nextEffort }) }) } catch (_error) { /* Optional observation cannot block selection. */ }
    let result: RemoteResult<SessionSelectModelValue>
    try {
      result = await this.sessions.selectModel({
        sessionId: this.sessionId,
        provider: selection.provider,
        model: selection.model,
        ...selection.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: selection.reasoningEffort },
      })
    } catch (error) {
      if (generation !== this.generation) return undefined
      observe('failed')
      this.store.update((s) => {
        s.status = 'error'
        s.pending = null
        s.error = error instanceof Error ? error.message : String(error)
      })
      throw error
    }
    if (generation !== this.generation) return undefined
    if (!result.ok) {
      observe('failed')
      this.store.update((s) => {
        s.status = 'error'
        s.pending = null
        s.error = `${result.error.code}: ${result.error.message}`
      })
      return result
    }
    observe('completed')
    const accepted = result.value.selected
    const projected = modelSelectionProjection(this.projected.getSnapshot())?.next ?? null
    this.acknowledged = sameSelection(projected, accepted) ? undefined : { selection: accepted, previous: projected }
    this.productChoice = { selection: accepted, origin: intent }
    this.syncInputs(true)
    try { choice?.() } catch (_error) { /* Optional observation cannot block selection. */ }
    if (previous !== null) {
      const from = `${previous.provider}/${previous.model}`
      const to = `${selection.provider}/${selection.model}`
      if (from !== to) this.track?.('model_switch', { ...this.isBlank() ? {} : { session_id: this.sessionId }, switch_from: from, switch_to: to })
      if (from === to && previousEffort !== nextEffort) this.track?.('thinking_level_switch', {
        ...this.isBlank() ? {} : { session_id: this.sessionId }, model_name: to, switch_from: previousEffort ?? 'default', switch_to: nextEffort ?? 'default',
      })
    }
    return { ok: true, value: undefined }
  }

  /**
   * Snapshot model routing and the locally observed choice.
   * @returns Routing and choice details, or undefined while selection is pending or unavailable.
   */
  productMessageModel(): { provider: string; name: string; effort?: string; origin?: ModelChoiceOrigin } | undefined {
    const current = this.store.getSnapshot().current
    if (current === null || this.store.getSnapshot().pending !== null) return undefined
    const choice = this.productChoice
    const sameChoice = choice?.selection.provider === current.provider && choice.selection.model === current.model &&
      choice.selection.reasoningEffort === current.reasoningEffort
    const origin = sameChoice ? choice.origin : this.isBlank() && modelSelectionProjection(this.projected.getSnapshot())?.next === null
      ? 'inherited' : undefined
    if (origin === 'inherited') this.productChoice = { selection: current, origin }
    return { provider: current.provider, name: current.model,
      ...(current.reasoningEffort === undefined ? {} : { effort: current.reasoningEffort }),
      ...(origin === undefined ? {} : { origin }),
    }
  }

  /**
   * Invalidate an in-flight selection response from the previous Host generation.
   */
  resetConnected(): void {
    if (this.disposed) return
    ++this.generation
    this.selectionTail = Promise.resolve()
    this.acknowledged = undefined
    this.store.update((state) => {
      if (state.status === 'selecting') state.status = 'idle'
      state.pending = null
      state.error = null
    })
    this.syncInputs()
  }

  /** Scope teardown: late settlements lose write access to the store. */
  dispose(): void {
    this.disposed = true
    ++this.generation
    this.unsubscribeSelection()
    this.unsubscribeCatalog()
  }

  private assertAvailable(): void {
    if (!this.available()) {
      throw new Error('model selection is unavailable for addressed subagent sessions')
    }
  }

  private syncInputs(settled = false): void {
    if (this.disposed) return
    const catalog = this.catalog.store.getSnapshot()
    const projected = modelSelectionProjection(this.projected.getSnapshot())
    if (this.acknowledged !== undefined && !sameSelection(this.acknowledged.previous, projected?.next ?? null)) {
      this.acknowledged = undefined
    }
    const intended = this.acknowledged?.selection ?? projected?.next ?? catalog.value?.default
    const previous = this.store.getSnapshot()
    const pending = settled ? null : previous.pending
    const reasoning = intended === undefined ? undefined : this.catalog.reasoningFor(intended)
    const effort = intended?.reasoningEffort ?? reasoning?.defaultEffort
    const retainedEffort = effort === undefined ? undefined
      : reasoning?.efforts.find(level => level.id === effort)?.name ?? effort
    if (catalog.status !== 'ready' || catalog.value === null || projected === undefined) {
      this.store.set({
        current: catalog.value === null ? null : this.acknowledged?.selection ?? previous.current,
        ...retainedEffort === undefined ? {} : { retainedEffort },
        routable: null,
        groups: catalog.value?.groups ?? [],
        failures: catalog.value?.failures ?? [],
        status: catalog.status === 'error' ? 'error' : 'loading',
        pending,
        error: catalog.error,
      })
      return
    }
    const selection = intended ?? catalog.value.default
    const routable = catalog.value.groups.some(group => group.id === selection.provider
      && group.models.some(model => model.id === selection.model))
    this.store.set({
      current: selection,
      ...retainedEffort === undefined ? {} : { retainedEffort },
      routable,
      groups: catalog.value.groups,
      failures: catalog.value.failures,
      status: pending !== null
        ? 'selecting'
        : 'ready',
      pending,
      error: null,
    })
  }
}

function sameSelection(left: ModelSelection | null, right: ModelSelection | null): boolean {
  return left === right || (left !== null && right !== null
    && left.provider === right.provider && left.model === right.model && left.reasoningEffort === right.reasoningEffort)
}

function modelSelectionProjection(value: unknown): ModelSelectionProjection | undefined {
  return value === undefined ? undefined : value as ModelSelectionProjection
}

export function modelSelectable(address: SubagentAddress | undefined): boolean {
  return address === undefined || address.mode === 'continuable'
}
