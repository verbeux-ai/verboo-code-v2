/** What the route takes from Anthropic's model list, and what it never assumes. */
import { resolveProfiles } from '@deepseek-ai/dsh-llm-pi-ai'
import { describe, expect, it } from 'vitest'
import { listedModels, PROVIDER } from '../src/models.ts'

const installed = resolveProfiles({ [PROVIDER]: {} }).get(PROVIDER)?.piProvider?.getModels() ?? []
const catalog = (id: string) => {
  const model = installed.find(entry => entry.id === id)
  if (model === undefined) throw new Error(`the installed catalog lacks ${id}`)
  return model
}

const yes = { supported: true }
const entry = (id: string, fields: Record<string, unknown> = {}) => ({ id, display_name: `Listed ${id}`, line: 'opus', ...fields })
const read = (...data: unknown[]) => listedModels({ data }, installed, 2)

describe('a model the installed catalog lacks', () => {
  const capabilities = {
    image_input: { supported: false },
    effort: { ...yes, low: yes, medium: null, high: yes, max: { supported: false } },
    thinking: { ...yes, types: { disabled: yes } },
  }

  it('takes its request surface from the newest listed relative of its line and the rest from the list', () => {
    const [next] = read(
      entry('claude-opus-9', { max_input_tokens: 2_000_000, max_tokens: 64_000, capabilities }),
      entry('claude-haiku-5-5', { line: 'haiku' }), entry('claude-opus-5-5'), entry('claude-opus-5'),
    )
    expect(next).toEqual({
      ...catalog('claude-opus-5-5'), id: 'claude-opus-9', name: 'Listed claude-opus-9', contextWindow: 2_000_000, maxTokens: 64_000,
      input: ['text'], reasoning: true, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      thinkingLevelMap: { minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
    })
  })

  it('uses the newest listed model as the relative of a new line', () => {
    expect(read(entry('claude-verse-1', { line: 'verse' }), entry('claude-sonnet-5-5', { line: 'sonnet' }))[0])
      .toMatchObject({ id: 'claude-verse-1', compat: catalog('claude-sonnet-5-5').compat, thinkingLevelMap: catalog('claude-sonnet-5-5').thinkingLevelMap })
  })

  it('stays out of the list when nothing listed can describe it', () => {
    expect(read(entry('claude-opus-9'))).toEqual([])
  })

  it('offers no way to turn required thinking off', () => {
    const [next] = read(entry('claude-opus-9', { capabilities: { ...capabilities, thinking: { ...yes, types: null } } }), entry('claude-opus-5-5'))
    expect(next?.thinkingLevelMap).toMatchObject({ off: null })
  })
})

it('keeps the request surface of an installed model and updates its limits', () => {
  const known = catalog('claude-opus-5-5')
  expect(read(entry('claude-opus-5-5', { max_input_tokens: 500_000, max_tokens: 0, capabilities: { image_input: yes } })))
    .toEqual([{ ...known, name: 'Listed claude-opus-5-5', contextWindow: 500_000 }])
})

it('leaves out models closed to new use and keeps a model outside every line', () => {
  expect(read(
    entry('claude-opus-5-5', { lifecycle: 'deprecated' }), entry('claude-opus-5', { lifecycle: 'active' }),
    entry('claude-sonnet-5', { line: null }), entry('claude-sonnet-5-5', { line: null }), entry('claude-haiku-5-5', { line: null }),
  ).map(model => model.id)).toEqual(['claude-opus-5', 'claude-sonnet-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'])
})

it('skips an entry it cannot read without losing the others', () => {
  expect(read(null, { id: 'claude-broken' }, entry('claude-opus-5-5')).map(model => model.id)).toEqual(['claude-opus-5-5'])
})

it('refuses a document that is not a model list', () => {
  expect(() => listedModels({ models: [] }, installed, 2)).toThrow()
})
