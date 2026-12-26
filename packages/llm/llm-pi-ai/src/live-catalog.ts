/**
 * A provider's own model list, read while its route is mounted.
 *
 * The installed pi-ai catalog describes how to call a model, but it is fixed
 * when the application is built. A route that can ask its provider which
 * models exist lists the answer instead, so a model the provider adds or
 * retires reaches the selector without an application update.
 *
 * @module @deepseek-ai/dsh-llm-pi-ai/live-catalog
 */
import type { Context } from '@deepseek-ai/cordis'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, PreparedAdapterCall, StreamChunk } from '@deepseek-ai/dsh-llm'
import { deepEqualJson } from '@deepseek-ai/dsh-util-values'
import type { Api, Model, Provider } from '@earendil-works/pi-ai'
import { PiAiAdapter } from './adapter.ts'
import type { PiAiAdapterOptions } from './adapter.ts'
import type { ResolvedPiAiProviderProfile } from './config.ts'
import { readBounded } from './discovery.ts'

/** What one live catalog reads and how often. */
export interface LiveModelCatalogOptions {
  /** The one route this catalog serves, resolved over its installed catalog provider. */
  readonly profiles: ReadonlyMap<string, ResolvedPiAiProviderProfile>
  /**
   * Identify the account or key whose list applies. Must not reject.
   * @returns the identity, or `undefined` while the route has no credential.
   */
  readonly scope: () => Promise<string | undefined>
  /**
   * Read the provider's list.
   * @param scope - identity the read belongs to.
   * @param installed - catalog entries available to describe the listed models.
   * @param signal - deadline and route disposal.
   * @returns descriptors in offer order; an empty list counts as a failed read.
   */
  readonly read: (scope: string, installed: readonly Model<Api>[], signal: AbortSignal) => Promise<readonly Model<Api>[]>
  /** Deadline in milliseconds of one read. */
  readonly timeoutMs: number
  /** Milliseconds between reads while the route is mounted. */
  readonly refreshIntervalMs: number
  /** Observe a failed read; the previous list stays in use. */
  readonly onFailure: (error: unknown) => void
}

/** The list one account or key was last given. */
interface LiveList {
  readonly scope: string
  readonly models: readonly Model<Api>[]
}

/**
 * Read one JSON document from a provider endpoint.
 *
 * A redirect is refused, because it would forward the account or key headers
 * to an address the route did not choose.
 * @param url - endpoint address; it can appear in a diagnostic, so it must carry no secret.
 * @param headers - request headers, including the credential.
 * @param signal - deadline and cancellation.
 * @returns the parsed document, not yet validated.
 * @throws LlmError with the response status when the endpoint refuses, or when the body is too large.
 */
export async function fetchProviderJson(url: string, headers: Readonly<Record<string, string>>, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { headers: { accept: 'application/json', ...headers }, redirect: 'error', signal })
  if (!response.ok) {
    await response.body?.cancel()
    throw new LlmError(`${url} answered ${response.status}`, 'DISCOVERY_FAILED', { status: response.status })
  }
  const body: unknown = JSON.parse(await readBounded(response, url))
  return body
}

/** Wait for `work`, or stop waiting once the caller cancels. */
async function settledOrAborted(work: Promise<unknown>, signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted) return
  const aborted = Promise.withResolvers<undefined>()
  const stop = (): void => { aborted.resolve(undefined) }
  signal?.addEventListener('abort', stop, { once: true })
  try {
    await Promise.race([work, aborted.promise])
  } finally {
    signal?.removeEventListener('abort', stop)
  }
}

/**
 * Holds the models one route serves: the provider's current list, and behind
 * it every installed entry, so a conversation keeps working on a model the
 * provider stopped listing. Until the first successful read the installed
 * catalog is also what the route offers.
 */
export class LiveModelCatalog {
  private readonly lifetime = new AbortController()
  private readonly profile: ResolvedPiAiProviderProfile
  private readonly provider: Provider
  private readonly installed: readonly Model<Api>[]
  private published: ReadonlyMap<string, ResolvedPiAiProviderProfile>
  private live: LiveList | undefined
  private reading: { readonly scope: string; readonly result: Promise<boolean> } | undefined
  private onChange: (() => void) | undefined

  /**
   * @param options - route profile, provider reader, and timing.
   * @throws Error when the profiles name no route of the installed catalog.
   */
  constructor(private readonly options: LiveModelCatalogOptions) {
    const [profile] = options.profiles.values()
    if (profile?.piProvider === undefined) throw new Error('llm-pi-ai: a live model list needs one route of the installed catalog')
    this.profile = profile
    this.provider = profile.piProvider
    this.installed = this.provider.getModels()
    this.published = options.profiles
  }

  /**
   * Read the list again at the configured interval until the plugin is
   * disposed. Call it after registering the adapter, so disposal stops the
   * reads before it withdraws the route.
   * @param ctx - context that owns the timer.
   * @param onChange - called after a read changed the served models.
   */
  mount(ctx: Context, onChange: () => void): void {
    ctx.effect(() => {
      this.onChange = onChange
      const timer = setInterval(() => { void this.refresh() }, this.options.refreshIntervalMs)
      timer.unref()
      return () => {
        clearInterval(timer)
        this.lifetime.abort()
      }
    }, 'llm-pi-ai: live model list')
  }

  /**
   * The profiles the pi-ai adapter serves.
   * @returns a map replaced, never mutated, when the served models change.
   */
  profiles(): ReadonlyMap<string, ResolvedPiAiProviderProfile> {
    return this.published
  }

  /**
   * Resolve the models to offer now, waiting for the first read of an account.
   * @returns the provider's list, or the installed catalog while none was read.
   */
  async offered(): Promise<readonly Model<Api>[]> {
    const scope = await this.options.scope()
    if (scope === undefined) return this.installed
    if (this.live?.scope !== scope) await this.refresh()
    return this.live?.scope === scope ? this.live.models : this.installed
  }

  /**
   * Make a model the installed catalog lacks callable after a restart, when
   * only the provider's list describes it.
   * @param model - requested model id.
   * @param signal - caller cancellation; ends the wait, not the shared read.
   */
  async prepare(model: string, signal?: AbortSignal): Promise<void> {
    const served = this.live?.models ?? []
    if ([...served, ...this.installed].some(entry => entry.id === model)) return
    await settledOrAborted(this.offered(), signal)
  }

  /**
   * Read the provider's list now. Concurrent calls for one account share a read.
   * @returns whether the current account's list was read; a failure keeps the previous list.
   */
  async refresh(): Promise<boolean> {
    const scope = await this.options.scope()
    if (scope === undefined || this.lifetime.signal.aborted) return false
    if (this.reading?.scope === scope) return this.reading.result
    const result = this.read(scope).finally(() => {
      if (this.reading?.result === result) this.reading = undefined
    })
    this.reading = { scope, result }
    return result
  }

  private async read(scope: string): Promise<boolean> {
    let models: readonly Model<Api>[]
    try {
      models = await this.inspect(scope, this.lifetime.signal)
      if (models.length === 0) throw new Error('the provider listed no usable model')
    } catch (error) {
      if (!this.lifetime.signal.aborted) this.options.onFailure(error)
      return false
    }
    // The account can change while its list is in flight; that list is not the new account's.
    const current = await this.options.scope()
    if (current !== scope || this.lifetime.signal.aborted) return false
    this.adopt(scope, models)
    return true
  }

  /**
   * Read the list of an account or key without serving it, as when verifying
   * a key that is not stored yet.
   * @param scope - identity to read the list with.
   * @param signal - caller cancellation, combined with the configured deadline.
   * @returns descriptors in offer order, each model once, possibly none.
   * @throws what the provider reader throws.
   */
  async inspect(scope: string, signal: AbortSignal): Promise<readonly Model<Api>[]> {
    const models = await this.options.read(scope, this.installed, AbortSignal.any([signal, AbortSignal.timeout(this.options.timeoutMs)]))
    // The LLM runtime refuses a whole list over one repeated id.
    return [...new Map(models.map(model => [model.id, model])).values()]
  }

  /**
   * Serve a list read with {@link inspect}.
   * @param scope - identity the list belongs to.
   * @param models - descriptors in offer order.
   */
  adopt(scope: string, models: readonly Model<Api>[]): void {
    const previous = this.live
    this.live = { scope, models }
    if (previous?.scope === scope && deepEqualJson(previous.models, models)) return
    const listed = new Set(models.map(model => model.id))
    const served = [...models, ...this.installed.filter(model => !listed.has(model.id))]
    const piProvider = { ...this.provider, getModels: () => served }
    this.published = new Map([[this.profile.provider, { ...this.profile, piProvider }]])
    this.onChange?.()
  }
}

/** A pi-ai adapter that lists and serves the models of one {@link LiveModelCatalog}. */
export class LiveCatalogAdapter extends PiAiAdapter {
  /**
   * @param catalog - models this adapter serves.
   * @param options - adapter hooks; the catalog supplies the profiles.
   */
  constructor(private readonly catalog: LiveModelCatalog, options: Omit<PiAiAdapterOptions, 'profiles'>) {
    super({ ...options, profiles: () => catalog.profiles() })
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const offered = new Set((await this.catalog.offered()).map(model => model.id))
    return (await super.listModels(provider)).filter(model => offered.has(model.id))
  }

  override async resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    await this.catalog.prepare(model, signal)
    return super.resolveModel(provider, model, signal)
  }

  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    await this.catalog.prepare(model, signal)
    return super.prepareCall(provider, model, signal)
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    await this.catalog.prepare(options.model, options.signal)
    yield* super.stream(options)
  }
}
