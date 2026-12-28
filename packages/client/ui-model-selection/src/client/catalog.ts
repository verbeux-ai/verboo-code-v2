/** One Host-generation model catalog shared by every Session selector. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ModelCatalog, ModelCatalogModel, ModelSelection, ModelProviderGroup } from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'

const CATALOG_TTL_MS = 10 * 60_000

function planFromRoute(id: string): string | undefined {
  const separator = id.indexOf('/')
  return separator < 0 ? undefined : id.slice(0, separator)
}

/**
 * Disambiguate equal display names within one provider's model list.
 * @param group - available options to label.
 * @returns plan slugs or route IDs keyed by the ambiguous options.
 */
export function modelRouteHints(group: ModelProviderGroup): ReadonlyMap<string, string> {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  const hints = new Map<string, string>()
  for (const model of group.models) {
    if (seen.has(model.name)) duplicates.add(model.name)
    seen.add(model.name)
  }
  for (const model of group.models) {
    if (!duplicates.has(model.name)) continue
    const hint = group.id === 'deepseek-account' ? planFromRoute(model.id) : model.id
    if (hint !== undefined) hints.set(model.id, hint)
  }
  return hints
}

/**
 * Compact equal names within each plan while keeping different plans selectable.
 * @param group - provider catalog with the exact selectable routes.
 * @param current - the conversation's accepted model route, when set.
 * @returns entries in catalog order, preserving the accepted route within each plan.
 */
export function compactMenuModels(group: ModelProviderGroup, current: ModelSelection | null): readonly ModelCatalogModel[] {
  if (group.id !== 'deepseek-account') return group.models
  const selected = current?.provider === group.id ? current.model : undefined
  const byPlanAndName = new Map<string, ModelCatalogModel>()
  for (const model of group.models) {
    const name = model.name === group.name ? model.id : model.name
    const key = JSON.stringify([planFromRoute(model.id), name])
    if (!byPlanAndName.has(key) || model.id === selected) byPlanAndName.set(key, model)
  }
  return [...byPlanAndName.values()]
}

/**
 * Describe what a route billed per token costs.
 * @param model - catalog entry.
 * @param t - translate bound to the `model` namespace.
 * @param locale - BCP-47 tag that formats the amounts.
 * @returns input and output prices per million tokens, or undefined for a route without list prices.
 */
export function modelPrices(model: Pick<ModelCatalogModel, 'tokenPrices'>, t: TranslateNS<'model'>, locale: string): string | undefined {
  if (model.tokenPrices === undefined) return undefined
  // Prices below one cent are common, so amounts keep up to four decimals.
  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 })
  const { inputUsdPerMillion, outputUsdPerMillion } = model.tokenPrices
  return t('option.prices', { input: money.format(Number(inputUsdPerMillion)), output: money.format(Number(outputUsdPerMillion)) })
}

/** Observable lifecycle of the shared model catalog. */
export interface ModelCatalogState {
  value: ModelCatalog | null
  status: 'idle' | 'loading' | 'ready' | 'error'
  error: string | null
}

/** Shares a ten-minute catalog and one in-flight load for the current Host generation. */
export class ModelCatalogDirectory {
  /** Current shared catalog value and load lifecycle. */
  readonly store: SnapshotStore<ModelCatalogState> = createSnapshotStore({
    value: null,
    status: 'idle',
    error: null,
  })

  private readonly reasoning = new Map<string, ModelProviderGroup['models'][number]['reasoning']>()

  /**
   * Read the last advertised reasoning metadata, including unavailable models.
   * @param selection - provider and model whose effort is displayed.
   * @returns reasoning metadata observed during this Host generation.
   */
  reasoningFor(selection: ModelSelection): ModelProviderGroup['models'][number]['reasoning'] {
    return this.reasoning.get(JSON.stringify([selection.provider, selection.model]))
  }

  private generation = 0
  private inflight: Promise<ModelCatalog> | undefined
  private expiresAt = 0

  /**
   * @param ctx - the providing plugin's context, whose `remote.session`
   * namespace carries the Host-generation catalog.
   */
  constructor(private readonly ctx: ClientContext) {}

  /**
   * Return the current generation's fresh catalog or join its in-flight load.
   * @param retry - whether to bypass a cached response after an explicit retry.
   * @returns the loaded global catalog.
   */
  load(retry = false): Promise<ModelCatalog> {
    const state = this.store.getSnapshot()
    if (this.inflight !== undefined) return this.inflight
    if (!retry && state.status === 'ready' && state.value !== null && performance.now() < this.expiresAt)
      return Promise.resolve(state.value)
    const generation = this.generation
    this.store.update((draft) => {
      draft.status = 'loading'
      draft.error = null
    })
    const operation = this.ctx.remote.session.modelCatalog().then((response) => {
      if (!response.ok) {
        throw new Error(`${response.error.code}: ${response.error.message}`)
      }
      if (generation === this.generation) {
        for (const group of response.value.groups) {
          for (const model of group.models) {
            this.reasoning.set(JSON.stringify([group.id, model.id]), model.reasoning)
          }
        }
        this.expiresAt = performance.now() + CATALOG_TTL_MS
        this.store.set({ value: response.value, status: 'ready', error: null })
      }
      return response.value
    }).catch((error: unknown) => {
      if (generation === this.generation) {
        this.store.update((draft) => {
          draft.status = 'error'
          draft.error = error instanceof Error ? error.message : String(error)
        })
      }
      throw error
    }).finally(() => {
      if (generation === this.generation && this.inflight === operation) this.inflight = undefined
    })
    this.inflight = operation
    return operation
  }

  /**
   * Invalidate the loaded catalog; the next explicit menu read reloads it.
   * @param clear - whether values from the previous Host generation must be hidden.
   */
  private invalidate(clear = false): void {
    this.generation += 1
    this.inflight = undefined
    const value = clear ? null : this.store.getSnapshot().value
    this.store.set({ value, status: 'idle', error: null })
  }

  /** Invalidate and reload the catalog after a Host-side model input changes. */
  refresh(): void {
    this.invalidate()
    void this.load().catch(() => { /* the selector exposes the shared error */ })
  }

  /** Clear identity-specific values and load the current Host catalog. */
  resetGeneration(): void {
    this.reasoning.clear()
    this.invalidate(true)
    void this.load().catch(() => { /* the selector exposes the shared error */ })
  }
}
