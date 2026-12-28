/**
 * The model list the ChatGPT backend serves to the signed-in account.
 *
 * `GET {baseURL}/codex/models` is the list the official Codex client shows.
 * It depends on the account and on the Codex release named in
 * `client_version`: the backend leaves out every model that needs a newer
 * release (https://learn.chatgpt.com/docs/model-catalogs). The current release
 * is therefore read from the npm registry instead of being fixed here.
 *
 * @module @deepseek-ai/dsh-llm-openai-account/models
 */
import { z } from 'zod'
import { attributionHeaders } from '@deepseek-ai/dsh-llm'
import { fetchProviderJson } from '@deepseek-ai/dsh-llm-pi-ai'
import type { Api, Model } from '@earendil-works/pi-ai'
import { CATALOG_PROVIDER, MODELS_PATH } from './config.ts'

/** Published manifest of the newest Codex CLI release. */
export const CODEX_RELEASE_URL = 'https://registry.npmjs.org/@openai/codex/latest'

/** Efforts the feed names with the words the shared adapter uses; it also lists modes this route does not run. */
const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

const releaseSchema = z.object({ version: z.string() }).loose()

const entrySchema = z.object({
  slug: z.string().min(1),
  display_name: z.string().min(1),
  visibility: z.string(),
  priority: z.number(),
  context_window: z.number().int().positive().nullish(),
  // An omitted list means text and images in the Codex client.
  input_modalities: z.array(z.string()).default(['text', 'image']),
  supported_reasoning_levels: z.array(z.object({ effort: z.string() }).loose()).default([]),
}).loose()

const listSchema = z.object({ models: z.array(z.unknown()) }).loose()

/** One listed model, as far as this route reads it. */
type ListedModel = z.infer<typeof entrySchema>

/**
 * Compare two `major.minor.patch` releases.
 * @param left - one release.
 * @param right - the other release.
 * @returns the newer of the two.
 */
function newer(left: string, right: string): string {
  return left.localeCompare(right, 'en', { numeric: true }) >= 0 ? left : right
}

/**
 * Resolve the Codex release to request the list for.
 * @param known - newest release known so far, used when the registry cannot be read.
 * @param signal - deadline and cancellation.
 * @returns the newest known release without a prerelease suffix.
 */
export async function codexRelease(known: string, signal: AbortSignal): Promise<string> {
  try {
    const { version } = releaseSchema.parse(await fetchProviderJson(CODEX_RELEASE_URL, {}, signal))
    return newer(/^\d+\.\d+\.\d+/.exec(version)?.[0] ?? known, known)
  } catch (_error) {
    return known // The registry only refines the request; the list is still readable with an older release.
  }
}

/** Describe a model from what the backend states, over its installed entry when there is one. */
function describe(entry: ListedModel, installed: Model<Api> | undefined, baseUrl: string): Model<Api> | undefined {
  const contextWindow = entry.context_window ?? installed?.contextWindow
  // Without a capacity the harness cannot decide when to compact, so the model stays out of the list.
  if (contextWindow === undefined) return undefined
  const stated = {
    name: entry.display_name,
    contextWindow,
    input: (['text', 'image'] as const).filter(modality => entry.input_modalities.includes(modality)),
  }
  if (installed !== undefined) return { ...installed, ...stated }
  const efforts = new Set(entry.supported_reasoning_levels.map(level => level.effort))
  return {
    ...stated,
    id: entry.slug,
    api: 'openai-codex-responses',
    provider: CATALOG_PROVIDER,
    baseUrl,
    reasoning: efforts.size > 0,
    // Every level is stated, because an absent one counts as supported.
    thinkingLevelMap: {
      off: efforts.has('none') ? 'none' : null,
      ...Object.fromEntries(EFFORTS.map(effort => [effort, efforts.has(effort) ? effort : null])),
    },
    // The backend states neither; zero leaves the output cap out of the request, and the plan has no token price.
    maxTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }
}

/**
 * Turn the backend's document into the models to offer.
 * @param body - parsed response body.
 * @param installed - catalog entries that describe the models they name.
 * @param baseUrl - where requests for the other models go.
 * @returns descriptors of the models the backend shows in its own selector, in its order.
 * @throws Error when the document is not a model list.
 */
export function listedModels(body: unknown, installed: readonly Model<Api>[], baseUrl: string): readonly Model<Api>[] {
  const known = new Map(installed.map(model => [model.id, model]))
  return listSchema.parse(body).models
    // One entry this build cannot read must not hide the rest.
    .flatMap(entry => entrySchema.safeParse(entry).data ?? [])
    .filter(entry => entry.visibility === 'list')
    .toSorted((left, right) => left.priority - right.priority)
    .flatMap(entry => describe(entry, known.get(entry.slug), baseUrl) ?? [])
}

/** Everything one list read needs from the caller. */
export interface ModelListRequest {
  /** Backend, or the proxy that signs its requests. */
  readonly baseURL: string
  /** Currently valid access token of the account. */
  readonly accessToken: string
  /** ChatGPT account identifier the backend selects the list by. */
  readonly accountId: string
  /** Codex release to request the list for, as `major.minor.patch`. */
  readonly clientVersion: string
  /** Catalog entries that describe the models they name. */
  readonly installed: readonly Model<Api>[]
  /** Deadline and cancellation. */
  readonly signal: AbortSignal
}

/**
 * Read the account's model list.
 * @param request - account credential, Codex release, and installed catalog.
 * @returns the models to offer.
 * @throws when the backend refuses, times out, or answers something else.
 */
export async function readModels(request: ModelListRequest): Promise<readonly Model<Api>[]> {
  const url = `${request.baseURL}${MODELS_PATH}?client_version=${encodeURIComponent(request.clientVersion)}`
  return listedModels(await fetchProviderJson(url, {
    ...attributionHeaders(),
    authorization: `Bearer ${request.accessToken}`,
    'chatgpt-account-id': request.accountId,
  }, request.signal), request.installed, request.baseURL)
}
