/**
 * The model list Anthropic serves to the connected Claude Console workspace.
 *
 * `GET /v1/models` names the models the workspace can use, each with its
 * lifecycle, model line, limits, and capabilities, newest first
 * (https://platform.claude.com/docs/en/api/models/list). The route offers the
 * newest generations of every line, so a new Claude model reaches the selector
 * without an application update.
 *
 * @module @deepseek-ai/dsh-llm-anthropic-console/models
 */
import type { Api, Model } from '@earendil-works/pi-ai'
import { z } from 'zod'
import { attributionHeaders } from '@deepseek-ai/dsh-llm'
import { fetchProviderJson } from '@deepseek-ai/dsh-llm-pi-ai'

/** Provider route key, which is also the installed catalog's provider id. */
export const PROVIDER = 'anthropic'

/** Name shown for the route in selectors. */
export const DISPLAY_NAME = 'Claude'

/** API version whose documented list fields {@link entrySchema} reads. */
const API_VERSION = '2026-10-21'

/** Largest page the endpoint returns, which holds the whole list. */
const PAGE_LIMIT = 1000

/** Efforts the list states, with the words the shared adapter uses. */
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

const support = z.object({ supported: z.boolean() }).loose().nullish()

const entrySchema = z.object({
  id: z.string().min(1),
  display_name: z.string().min(1),
  lifecycle: z.string().default('active'),
  line: z.string().nullish(),
  max_input_tokens: z.number().int().positive().nullish().catch(undefined),
  max_tokens: z.number().int().positive().nullish().catch(undefined),
  capabilities: z.object({
    image_input: support,
    effort: z.object({ low: support, medium: support, high: support, xhigh: support, max: support }).loose().nullish(),
    thinking: z.object({
      supported: z.boolean(),
      types: z.object({ disabled: support }).loose().nullish(),
    }).loose().nullish(),
  }).loose().nullish(),
}).loose()

const listSchema = z.object({ data: z.array(z.unknown()) }).loose()

/** One listed model, as far as this route reads it. */
type ListedModel = z.infer<typeof entrySchema>

/**
 * Keep the newest active generations of each model line.
 *
 * More than one stays because an organization without 30-day data retention is
 * refused by the newest models and needs the generation before them.
 * @param entries - listed models, newest first.
 * @param perLine - generations to keep of one line.
 * @returns the kept models in list order; a model outside every line is kept.
 */
function newestOfEachLine(entries: readonly ListedModel[], perLine: number): readonly ListedModel[] {
  const kept = new Map<string, number>()
  return entries.filter(({ lifecycle, line }) => {
    if (lifecycle !== 'active') return false
    if (typeof line !== 'string') return true
    const count = (kept.get(line) ?? 0) + 1
    kept.set(line, count)
    return count <= perLine
  })
}

/** Limits and modalities the list states, which replace those of a descriptor. */
function stated(entry: ListedModel, base: Model<Api>): Model<Api> {
  const image = entry.capabilities?.image_input?.supported
  return {
    ...base,
    id: entry.id,
    name: entry.display_name,
    contextWindow: entry.max_input_tokens ?? base.contextWindow,
    maxTokens: entry.max_tokens ?? base.maxTokens,
    input: image === undefined ? base.input : image ? ['text', 'image'] : ['text'],
  }
}

/**
 * Describe a model the installed catalog lacks from a listed relative.
 *
 * The list does not state how a model takes system and tool changes in the
 * history, so those request fields follow the relative. Its efforts and
 * whether thinking can be turned off are stated and never inherited.
 */
function successor(entry: ListedModel, relative: Model<Api>): Model<Api> {
  const { effort, thinking } = entry.capabilities ?? {}
  return {
    ...stated(entry, relative),
    // Prices are not listed, and a relative's price would be a wrong statement.
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    ...thinking == null || effort == null ? {} : {
      reasoning: thinking.supported,
      // Every level but `off` is stated, because an absent one counts as supported.
      thinkingLevelMap: {
        ...thinking.types?.disabled?.supported === true ? {} : { off: null },
        minimal: null,
        ...Object.fromEntries(EFFORTS.map(level => [level, effort[level]?.supported === true ? level : null])),
      },
    },
  }
}

/**
 * Turn Anthropic's list into the models to offer.
 * @param body - parsed response body.
 * @param installed - catalog entries that describe the models they name.
 * @param perLine - generations to offer of one model line.
 * @returns descriptors in list order, newest first.
 * @throws Error when the document is not a model list.
 */
export function listedModels(body: unknown, installed: readonly Model<Api>[], perLine: number): readonly Model<Api>[] {
  // One entry this build cannot read must not hide the rest.
  const entries = listSchema.parse(body).data.flatMap(entry => entrySchema.safeParse(entry).data ?? [])
  const catalog = new Map(installed.map(model => [model.id, model]))
  const described = entries.flatMap((entry) => {
    const model = catalog.get(entry.id)
    return model === undefined ? [] : [{ line: entry.line, model }]
  })
  return newestOfEachLine(entries, perLine).flatMap((entry) => {
    const known = catalog.get(entry.id)
    if (known !== undefined) return [stated(entry, known)]
    // The newest described model of the same line, or of any line for a line that is new.
    const relative = (described.find(other => other.line === entry.line) ?? described[0])?.model
    return relative === undefined ? [] : [successor(entry, relative)]
  })
}

/** Everything one list read needs from the caller. */
export interface ModelListRequest {
  /** Validated API origin. */
  readonly baseURL: string
  /** Access token whose workspace is listed. */
  readonly accessToken: string
  /** Generations to offer of one model line. */
  readonly perLine: number
  /** Catalog entries that describe the models they name. */
  readonly installed: readonly Model<Api>[]
  /** Deadline and cancellation. */
  readonly signal: AbortSignal
}

/**
 * Read the models the workspace can use. The read is free and runs no inference.
 * @param request - API origin, access token, and installed catalog.
 * @returns the models to offer, empty when the workspace has none this build can describe.
 * @throws LlmError with the response status when Anthropic refuses the token; another error when the read fails.
 */
export async function readModels(request: ModelListRequest): Promise<readonly Model<Api>[]> {
  return listedModels(await fetchProviderJson(`${request.baseURL}/v1/models?limit=${PAGE_LIMIT}`, {
    ...attributionHeaders(),
    'anthropic-version': API_VERSION,
    authorization: `Bearer ${request.accessToken}`,
  }, request.signal), request.installed, request.perLine)
}
