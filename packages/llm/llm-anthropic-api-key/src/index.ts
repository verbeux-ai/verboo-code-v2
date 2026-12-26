/**
 * The Claude provider route.
 *
 * Registers the `anthropic` route on `ctx.llm` and owns the one credential it
 * uses: an API key the user creates in the Claude Console, verified against
 * Anthropic's model list before it is stored and kept in the operating-system
 * credential store. The same list, read again while the application is open,
 * decides which models are offered; without a key the route lists none.
 *
 * Anthropic does not permit other applications to offer Claude.ai sign-in or
 * to route requests through subscription credentials
 * (https://code.claude.com/docs/en/legal-and-compliance), so this route takes
 * API keys only and refuses a subscription token.
 *
 * ```yaml
 * - id: llm-anthropic-api-key
 *   name: '@deepseek-ai/dsh-llm-anthropic-api-key'
 * ```
 *
 * @module @deepseek-ai/dsh-llm-anthropic-api-key
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-fs'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { LlmError, normalizeApiKey, resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'
import { LiveCatalogAdapter, LiveModelCatalog, resolveProfiles } from '@deepseek-ai/dsh-llm-pi-ai'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { Config, resolveConfig } from './config.ts'
import type { ResolvedConfig } from './config.ts'
import { ApiKeyStore } from './key-store.ts'
import { DISPLAY_NAME, PROVIDER, readModels } from './models.ts'
import type { ClaudeConnectFailure, ClaudeConnectionStatus, ClaudeConnectResult } from './types.ts'

export { Config } from './config.ts'
export { ApiKeyStore } from './key-store.ts'
export type { SecretEntry } from './key-store.ts'
export type { ClaudeConnectFailure, ClaudeConnectionStatus, ClaudeConnectResult } from './types.ts'

/** Refusal shown when a conversation uses Claude and no key is stored. */
export const CONNECT_MESSAGE = 'Connect Claude with an Anthropic API key in Connections → Providers to use this model.'

/** Marker of a Claude subscription token, which pi-ai would send under Claude Code's identity. */
const SUBSCRIPTION_TOKEN = 'sk-ant-oat'

/**
 * The credential plane pi-ai reads when a request carries no explicit key.
 * This route always passes its own key, so nothing is stored or looked up
 * here: an `ANTHROPIC_API_KEY` in the environment never connects the route.
 */
const NO_AMBIENT_AUTH = {
  /* v8 ignore start -- pi-ai consults these only for a request with no explicit key, and this route refuses to send one. */
  credentials: {
    read: (): Promise<undefined> => Promise.resolve(undefined),
    list: (): Promise<readonly never[]> => Promise.resolve([]),
    modify: (): Promise<undefined> => Promise.resolve(undefined),
    delete: (): Promise<void> => Promise.resolve(),
  },
  authContext: {
    env: (): Promise<undefined> => Promise.resolve(undefined),
    fileExists: (): Promise<boolean> => Promise.resolve(false),
  },
  /* v8 ignore stop */
}

/** The Claude route and the connection that authenticates it. */
export class AnthropicApiKeyRoute extends TypertRemoteService {
  static inject = ['llm']
  static Config = Config

  private readonly config: ResolvedConfig
  /** Absent when the deployment has no operating-system credential store. */
  private readonly store: ApiKeyStore | undefined
  private readonly catalog: LiveModelCatalog

  /**
   * @param ctx - owning Cordis context.
   * @param config - deployment configuration.
   * @param store - key storage for fixtures; the operating-system store when omitted.
   */
  constructor(ctx: Context, config: Config = {}, store?: ApiKeyStore) {
    // Typert resolves the gateway service key from source, so it must be a
    // string literal at the call site rather than a module constant.
    super(ctx, 'llmAnthropicApiKey')
    this.config = resolveConfig(config)
    this.store = store ?? (process.env.DSH_DISABLE_OS_KEYRING === '1' ? undefined
      : new ApiKeyStore(launchEnvironmentOf(ctx).get('DSH_HOME')?.value ?? join(homedir(), '.verboo-code')))
    this.catalog = new LiveModelCatalog({
      // Medium is the effort Anthropic recommends starting from, and each token is billed to the user.
      profiles: resolveProfiles({ [PROVIDER]: { displayName: DISPLAY_NAME, baseURL: this.config.baseURL, reasoning: 'medium' } }),
      scope: () => this.stored(),
      read: (apiKey, installed, signal) => {
        const { baseURL, generationsPerLine: perLine } = this.config
        return readModels({ baseURL, apiKey, perLine, installed, signal })
      },
      timeoutMs: this.config.modelListTimeoutMs,
      refreshIntervalMs: this.config.modelListRefreshIntervalMs,
      onFailure: (error) => {
        ctx.logger.warn(`llm-anthropic-api-key: the Claude model list could not be read (${error instanceof Error ? error.message : 'unknown failure'}); the previous list stays in use`)
      },
    })
    const registration = ctx.llm.registerAdapter([PROVIDER], new LiveCatalogAdapter(this.catalog, {
      resolveApiKey: async () => {
        const apiKey = await this.stored()
        if (apiKey === undefined) throw new LlmError(CONNECT_MESSAGE, 'MISSING_CREDENTIAL')
        return apiKey
      },
      auth: NO_AMBIENT_AUTH,
      resolveAttachments: () => ctx.get('attachments'),
      resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(
        attachments, hostPath => ctx.get('fs')?.processPathFromHostPath(hostPath), ref,
      ),
      onReplayDegrade: ({ model, reason }) => {
        ctx.logger.warn(`llm-anthropic-api-key: sending a stored "${model}" message as provider-neutral content (${reason})`)
      },
    }))
    this.catalog.mount(ctx, () => { registration.replace([PROVIDER]) })
  }

  /** The stored key, or `undefined` when none can be used; an unreadable store serves no request. */
  private async stored(): Promise<string | undefined> {
    try {
      const apiKey = await this.store?.read()
      return apiKey?.includes(SUBSCRIPTION_TOKEN) === true ? undefined : apiKey
    } catch (_error) {
      // The cause can name the entry, so only the fact is logged.
      this.ctx.logger.warn('llm-anthropic-api-key: the system credential store could not be read; Claude is disconnected')
      return undefined
    }
  }

  /**
   * Report whether a key is stored.
   * @returns the connection state, without any part of the key.
   */
  @Remote('status')
  async status(): Promise<ClaudeConnectionStatus> {
    return { connected: await this.stored() !== undefined }
  }

  /**
   * Verify one API key against Anthropic's model list and store it.
   *
   * The check is a free read; it runs no inference and never bills the key.
   * @param apiKey - the key the user pasted.
   * @param signal - caller cancellation; an aborted attempt stores nothing.
   * @returns the outcome; a failure keeps the previously stored key.
   */
  @Remote('connect')
  async connect(apiKey: string, signal: AbortSignal): Promise<ClaudeConnectResult> {
    const refused = (reason: ClaudeConnectFailure): ClaudeConnectResult => ({ connected: false, reason })
    const key = normalizeApiKey(apiKey)
    if (!key.ok) return refused('malformed')
    if (key.value.includes(SUBSCRIPTION_TOKEN)) return refused('subscription-token')
    if (this.store === undefined) return refused('store-unavailable')
    let models: Awaited<ReturnType<LiveModelCatalog['inspect']>>
    try {
      models = await this.catalog.inspect(key.value, signal)
    } catch (error) {
      signal.throwIfAborted()
      const status = error instanceof LlmError ? error.failure.status : undefined
      return refused(status === 401 || status === 403 ? 'rejected' : 'unverified')
    }
    if (models.length === 0) return refused('no-models')
    signal.throwIfAborted()
    try {
      await this.store.write(key.value)
    } catch (_error) {
      return refused('store-unavailable') // The dialog names the store; its cause can carry entry details.
    }
    this.catalog.adopt(key.value, models)
    return { connected: true }
  }

  /**
   * Remove the stored key from this computer. The key itself stays valid until
   * the user revokes it in the Claude Console.
   * @throws when a stored key could not be removed.
   */
  @Remote('disconnect')
  async disconnect(): Promise<void> {
    await this.store?.remove()
  }
}

export default AnthropicApiKeyRoute

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The Claude route and its API-key connection; absent in compositions without this plugin. */
    llmAnthropicApiKey: AnthropicApiKeyRoute
  }
}
