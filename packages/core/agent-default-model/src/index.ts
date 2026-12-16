/**
 * Default model selection for an Agent without a session-specific selection.
 *
 * @module @deepseek-ai/dsh-agent-default-model
 */
import type {} from '@deepseek-ai/dsh-settings'

import type { Volatile } from '@deepseek-ai/cordis'

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-config-editor'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Default model selection for Agents created without an explicit model. */
    agentDefaultModel: AgentDefaultModelConfig
  }
}

/** Default model selection supplied by plugin configuration. */
export interface Config {
  /** Select an available account route when the configured desktop model disappears. */
  resolveDesktopAccountModel?: boolean
  /** Remember the last selected model as the default; false retains the configured route. */
  rememberSelection: Volatile<boolean>
  /** Registered provider route. */
  provider: Volatile<string>
  /** Provider-owned model id. */
  model: Volatile<string>
  /** Adapter-owned reasoning effort; omission follows the provider default. */
  reasoningEffort: Volatile<string | undefined>
}

/** Project stored settings onto the Agent-facing selection type. */
function selection(settings: { provider: string; model: string; reasoningEffort?: string }): ModelSelection {
  return {
    provider: settings.provider,
    model: settings.model,
    ...settings.reasoningEffort === undefined
      ? {}
      : { reasoningEffort: brandString<ReasoningEffortId>(settings.reasoningEffort) },
  }
}

/**
 * Owns the default model selection independently of any Host or transport.
 * Each operation reads the owning Config references.
 */
export class AgentDefaultModelConfig extends Service {
  private saves: Promise<void> = Promise.resolve()
  private runtimeFallback: { configured: ModelSelection; selected: ModelSelection } | undefined

  static Config = z.object({
    resolveDesktopAccountModel: z.boolean(),
    rememberSelection: z.boolean().default(true).volatile(),
    provider: z.string().required().volatile(),
    model: z.string().required().volatile(),
    reasoningEffort: z.string().volatile(),
  })

  constructor(private readonly ownerContext: Context, private config: Config) {
    super(ownerContext, 'agentDefaultModel')

    ownerContext.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ownerContext.fiber)) })
  }

  /**
   * Read whether the profile enables live fallback for the configured account model.
   * @returns whether the catalog should resolve a missing account model at runtime.
   */
  useAvailableAccountModel(): boolean {
    return this.config.resolveDesktopAccountModel === true
  }

  /**
   * Read the configured model before applying any live catalog fallback.
   * @returns the configured provider, model, and optional reasoning effort.
   */
  configuredSelection(): ModelSelection {
    const reasoningEffort = this.config.reasoningEffort.get()
    return selection({
      provider: this.config.provider.get(), model: this.config.model.get(),
      ...reasoningEffort === undefined ? {} : { reasoningEffort },
    })
  }

  /**
   * Read the effective default for a conversation without a saved selection.
   * @returns The configured selection or its current fallback.
   */
  currentSelection(): ModelSelection {
    const configured = this.configuredSelection()
    const fallback = this.runtimeFallback
    return fallback?.configured.provider === configured.provider && fallback.configured.model === configured.model
      && fallback.configured.reasoningEffort === configured.reasoningEffort ? { ...fallback.selected } : configured
  }

  /**
   * Supply a catalog-verified fallback for this Host lifetime.
   * @param configured - route whose unavailability was checked.
   * @param selected - available replacement, or undefined to restore the configured default.
   */
  setRuntimeFallback(configured: ModelSelection, selected?: ModelSelection): void {
    this.runtimeFallback = selected === undefined ? undefined : { configured: { ...configured }, selected: { ...selected } }
  }

  /**
   * Save the complete default model selection. A deployment without a configuration
   * editor, or with rememberSelection disabled, keeps its composition entry. Saves commit in submission order; a failed
   * save rejects its caller without blocking later saves.
   * @param next - resolved selection accepted by an entry point.
   * @returns fulfillment after the optional profile write settles.
   */
  async saveSelection(next: ModelSelection): Promise<void> {
    if (!this.config.rememberSelection.get()) return
    const entry = this.ownerContext.fiber.entry
    if (entry === undefined) return
    const editor = this.ctx.get('configEditor')
    if (editor === undefined) return
    const config = {
      provider: next.provider, model: next.model,
      ...next.reasoningEffort === undefined ? {} : { reasoningEffort: String(next.reasoningEffort) },
    }
    const saved = this.saves.then(() => editor.edit(entry, () => config))
    this.saves = saved.catch(() => {})
    await saved
  }
}

export default AgentDefaultModelConfig
