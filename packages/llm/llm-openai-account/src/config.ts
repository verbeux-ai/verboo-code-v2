/**
 * Configuration for the [OI] subscription route.
 *
 * The paths are protocol facts of the [OI] Codex backend, so they stay fixed;
 * a deployment varies the deadlines, how often the model list is read, the
 * oldest Codex release the list is requested for, and the proxy in front of
 * the backend when another process signs the requests.
 *
 * @module @deepseek-ai/dsh-llm-openai-account/config
 */

import Schema from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'

/** Provider route key this plugin registers on `ctx.llm`. */
export const PROVIDER = 'openai-account'

/**
 * pi-ai's installed catalog provider serving the Codex responses protocol.
 * Its entries carry the wire facts of the models they name, so this route
 * composes over it instead of restating them.
 */
export const CATALOG_PROVIDER = 'openai-codex'

/** Base URL of the [OI] Codex backend, where model, list, and usage requests go without a proxy. */
export const BASE_URL = 'https://chatgpt.com/backend-api'

/** Path of the subscription usage reading, relative to the base URL. */
export const USAGE_PATH = '/codex/usage'

/** Path of the account's model list, relative to the base URL. */
export const MODELS_PATH = '/codex/models'

/** Configuration accepted by this plugin. */
export interface Config {
  /** Backend, or the proxy beside this Host that takes its place and signs the requests. */
  machineBackendUrl?: string
  /** Accept a cleartext proxy on this machine. */
  allowLoopbackHttp?: boolean
  /** Deadline in milliseconds of one usage read; a read that exceeds it yields no reading. */
  usageTimeoutMs?: number
  /** Deadline in milliseconds of one model-list read, including the release lookup before it. */
  modelListTimeoutMs?: number
  /** Milliseconds between model-list reads while the application is open. */
  modelListRefreshIntervalMs?: number
  /** Codex release (`major.minor.patch`) to request the list for until a newer one is found. */
  minimumCodexRelease?: string
}

/** Runtime schema for {@link Config}. */
export const Config = Schema.object({
  machineBackendUrl: Schema.string().default(BASE_URL),
  allowLoopbackHttp: Schema.boolean().default(false),
  usageTimeoutMs: Schema.number().min(1).max(MAX_TIMER_DELAY_MS).default(10_000),
  modelListTimeoutMs: Schema.number().min(1).max(MAX_TIMER_DELAY_MS).default(10_000),
  modelListRefreshIntervalMs: Schema.number().min(60_000).max(MAX_TIMER_DELAY_MS).default(3_600_000),
  minimumCodexRelease: Schema.string().pattern(/^\d+\.\d+\.\d+$/).default('0.180.0'),
})

/** Validated configuration with every default resolved, and the base URL that every request uses. */
export type ResolvedConfig = Readonly<Required<Omit<Config, 'machineBackendUrl' | 'allowLoopbackHttp'>> & { baseURL: string }>

/**
 * Resolve the configured defaults.
 * @param config - parsed or plain plugin configuration.
 * @returns the resolved configuration.
 * @throws when a value is outside its documented range, or the proxy address could expose the account.
 */
export function resolveConfig(config: Config = {}): ResolvedConfig {
  const { machineBackendUrl, allowLoopbackHttp, ...resolved } = Config(config)
  const url = URL.parse(machineBackendUrl)
  const loopback = url?.protocol === 'http:' && url.hostname === '127.0.0.1' && allowLoopbackHttp
  if (url === null || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || url.protocol !== 'https:' && !loopback)
    throw new Error('[OI] subscription: machineBackendUrl is not an allowed address')
  return { ...resolved, baseURL: url.href.replace(/\/$/, '') }
}
