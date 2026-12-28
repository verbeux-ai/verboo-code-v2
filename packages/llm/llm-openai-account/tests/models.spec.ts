/** What the route takes from the backend's model list, and what it never assumes. */
import { resolveProfiles } from '@deepseek-ai/dsh-llm-pi-ai'
import { describe, expect, it } from 'vitest'
import { BASE_URL, CATALOG_PROVIDER } from '../src/config.ts'
import { listedModels } from '../src/models.ts'

const installed = resolveProfiles({ [CATALOG_PROVIDER]: {} }).get(CATALOG_PROVIDER)?.piProvider?.getModels() ?? []

const entry = (fields: Record<string, unknown> = {}) => ({
  slug: 'gpt-9-nova', display_name: 'GPT-9 Nova', visibility: 'list', priority: 1, context_window: 400_000,
  input_modalities: ['text', 'image', 'audio'], supported_reasoning_levels: [], ...fields,
})
const read = (...models: unknown[]) => listedModels({ models }, installed, BASE_URL)

describe('a model the installed catalog lacks', () => {
  it('is described only by what the backend states', () => {
    expect(read(entry({ supported_reasoning_levels: ['none', 'low', 'xhigh', 'persistent'].map(effort => ({ effort })) }))).toEqual([{
      id: 'gpt-9-nova', name: 'GPT-9 Nova', api: 'openai-codex-responses', provider: 'openai-codex', baseUrl: 'https://chatgpt.com/backend-api',
      input: ['text', 'image'], contextWindow: 400_000, maxTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      reasoning: true, thinkingLevelMap: { off: 'none', minimal: null, low: 'low', medium: null, high: null, xhigh: 'xhigh', max: null },
    }])
  })

  it('takes no effort when the backend names none, and text and images when it names no modality', () => {
    expect(read(entry({ input_modalities: undefined, supported_reasoning_levels: undefined })))
      .toMatchObject([{ reasoning: false, input: ['text', 'image'] }])
  })

  it('stays out of the list while its capacity is unknown', () => {
    expect(read(entry({ context_window: null }))).toEqual([])
  })
})

it('keeps the wire facts of an installed model and updates what the backend states', () => {
  const known = installed.find(model => model.id === 'gpt-6-sol')
  expect(read(entry({ slug: 'gpt-6-sol', display_name: 'GPT-6-Sol', input_modalities: ['text'] })))
    .toEqual([{ ...known, name: 'GPT-6-Sol', contextWindow: 400_000, input: ['text'] }])
  expect(read(entry({ slug: 'gpt-6-sol', context_window: undefined }))).toMatchObject([{ contextWindow: known?.contextWindow }])
})

it('skips an entry it cannot read without losing the others', () => {
  expect(read(null, { slug: 'gpt-broken' }, entry({ priority: 'first' }), entry()).map(model => model.id)).toEqual(['gpt-9-nova'])
})

it('refuses a document that is not a model list', () => {
  expect(() => listedModels({ data: [] }, installed, BASE_URL)).toThrow()
})
