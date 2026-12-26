/**
 * Deployment configuration of the Claude route.
 *
 * @module @deepseek-ai/dsh-llm-anthropic-api-key/config
 */
import Schema from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'

/** Configuration accepted by this plugin. The API key is never configuration. */
export interface Config {
  /** Origin of the Anthropic API, without the `/v1` segment. */
  baseURL?: string
  /** Allow a cleartext loopback origin for local integration fixtures. */
  allowLoopbackHttp?: boolean
  /** Deadline in milliseconds of one model-list read, which also verifies a key while connecting. */
  modelListTimeoutMs?: number
  /** Milliseconds between model-list reads while the application is open. */
  modelListRefreshIntervalMs?: number
  /** Newest generations offered of each Claude model line. */
  generationsPerLine?: number
}

/** Runtime schema for {@link Config}. */
export const Config = Schema.object({
  baseURL: Schema.string().default('https://api.anthropic.com'),
  allowLoopbackHttp: Schema.boolean().default(false),
  modelListTimeoutMs: Schema.number().min(1).max(MAX_TIMER_DELAY_MS).default(10_000),
  modelListRefreshIntervalMs: Schema.number().min(60_000).max(MAX_TIMER_DELAY_MS).default(3_600_000),
  generationsPerLine: Schema.natural().min(1).default(2),
})

/** Validated configuration with every default resolved. */
export type ResolvedConfig = Readonly<Required<Omit<Config, 'allowLoopbackHttp'>>>

/**
 * Resolve the defaults and refuse an origin that would expose the key.
 * @param config - parsed or plain plugin configuration.
 * @returns the resolved configuration.
 * @throws Error when `baseURL` is not an HTTPS origin, or a permitted loopback HTTP origin.
 */
export function resolveConfig(config: Config = {}): ResolvedConfig {
  const { baseURL, allowLoopbackHttp, ...rest } = Config(config)
  const url = URL.parse(baseURL)
  const loopback = url !== null && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (url === null || url.username || url.password || url.search || url.hash
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback && allowLoopbackHttp))) {
    throw new Error('llm-anthropic-api-key: baseURL must be an HTTPS URL without credentials, query, or fragment')
  }
  return { ...rest, baseURL: url.href.replace(/\/+$/, '') }
}
