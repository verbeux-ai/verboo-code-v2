import type { ModelCatalog } from '@deepseek-ai/dsh-api-remotes/client'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { describe, expect, it, vi } from 'vitest'
import { compactMenuModels, modelPrices, modelRouteHints, ModelCatalogDirectory } from '../src/client/catalog.ts'

const catalog = (model: string): ModelCatalog => ({
  default: { provider: 'fixture', model },
  routableProviders: ['fixture'],
  groups: [{ id: 'fixture', name: 'Fixture', models: [{ id: model, name: model }] }],
  failures: [],
})

function directory(models: () => Promise<unknown>): ModelCatalogDirectory {
  // The providing plugin's context, scripted down to the one method it calls.
  return new ModelCatalogDirectory({ remote: { session: { modelCatalog: models } } } as never)
}

describe('modelPrices', () => {
  const t = ((key: string, values?: Record<string, string>) => `${key} ${values?.['input']} ${values?.['output']}`) as TranslateNS<'model'>

  it('formats prices below one cent in the display language and leaves plan models without a price', () => {
    const model = { tokenPrices: { inputUsdPerMillion: '0.14', cachedInputUsdPerMillion: '0.0028', outputUsdPerMillion: '2.0125' } }
    expect(modelPrices(model, t, 'en')).toBe('option.prices $0.14 $2.0125')
    expect(modelPrices(model, t, 'pt-BR')).toMatch(/^option\.prices US\$\s0,14 US\$\s2,0125$/)
    expect(modelPrices({}, t, 'en')).toBeUndefined()
  })
})

describe('ModelCatalogDirectory', () => {
  it('reuses a successful read for ten minutes and shares the first refresh after expiry', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    try {
      const updated = Promise.withResolvers<unknown>()
      const models = vi.fn()
        .mockResolvedValueOnce({ ok: true, value: catalog('cached') })
        .mockReturnValueOnce(updated.promise)
      const subject = directory(models)
      await subject.load()
      now.mockReturnValue(600_999)
      await expect(subject.load()).resolves.toEqual(catalog('cached'))
      expect(models).toHaveBeenCalledTimes(1)

      now.mockReturnValue(601_000)
      const refreshed = subject.load()
      expect(subject.load()).toBe(refreshed)
      updated.resolve({ ok: true, value: catalog('updated') })
      await expect(refreshed).resolves.toEqual(catalog('updated'))
      expect(models).toHaveBeenCalledTimes(2)
    } finally {
      now.mockRestore()
    }
  })

  it('allows an explicit retry before the cache expires', async () => {
    const models = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: catalog('cached') })
      .mockResolvedValueOnce({ ok: true, value: catalog('updated') })
    const subject = directory(models)
    await subject.load()
    await expect(subject.load(true)).resolves.toEqual(catalog('updated'))
    expect(models).toHaveBeenCalledTimes(2)
  })

  it('retains the last advertised effort while a model is missing and clears it on a Host reset', async () => {
    const reasoning = { efforts: [{ id: 'low', name: 'Low' }], defaultEffort: 'low' }
    const initial = catalog('initial')
    const models = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: {
        ...initial,
        groups: [{ id: 'fixture', name: 'Fixture', models: [{ id: 'initial', name: 'Initial', reasoning }] }],
      } })
      .mockResolvedValue({ ok: true, value: catalog('replacement') })
    const subject = directory(models)
    const selection = { provider: 'fixture', model: 'initial' }
    await subject.load()
    expect(subject.reasoningFor(selection)).toEqual(reasoning)
    await subject.load(true)
    expect(subject.reasoningFor(selection)).toEqual(reasoning)
    subject.resetGeneration()
    expect(subject.reasoningFor(selection)).toBeUndefined()
    await subject.load()
  })

  it('shares one failing request, exposes the RPC error, and permits a retry', async () => {
    const models = vi.fn()
      .mockResolvedValueOnce({
        ok: false, error: new RemoteError('gateway/internal', 'catalog offline', {}),
      })
      .mockResolvedValueOnce({ ok: true, value: catalog('recovered') })
    const subject = directory(models)

    const first = subject.load()
    expect(subject.load()).toBe(first)
    await expect(first).rejects.toThrow('gateway/internal: catalog offline')
    expect(subject.store.getSnapshot()).toMatchObject({ status: 'error', error: 'gateway/internal: catalog offline' })
    await expect(subject.load()).resolves.toEqual(catalog('recovered'))
    expect(models).toHaveBeenCalledTimes(2)
  })

  it('does not publish a successful result from an invalidated generation', async () => {
    const first = Promise.withResolvers<unknown>()
    const second = Promise.withResolvers<unknown>()
    const models = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const subject = directory(models)

    const stale = subject.load()
    subject.resetGeneration()
    first.resolve({ ok: true, value: catalog('stale') })
    await expect(stale).resolves.toEqual(catalog('stale'))
    expect(subject.store.getSnapshot()).toMatchObject({ value: null, status: 'loading' })
    second.resolve({ ok: true, value: catalog('fresh') })
    await vi.waitFor(() => {
      expect(subject.store.getSnapshot()).toMatchObject({ value: catalog('fresh'), status: 'ready' })
    })
  })

  it('does not publish a failure from an invalidated generation', async () => {
    const first = Promise.withResolvers<unknown>()
    const second = Promise.withResolvers<unknown>()
    const models = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const subject = directory(models)

    const stale = subject.load()
    subject.resetGeneration()
    first.reject(new Error('stale failure'))
    await expect(stale).rejects.toThrow('stale failure')
    expect(subject.store.getSnapshot()).toMatchObject({ value: null, status: 'loading', error: null })
    second.resolve({ ok: true, value: catalog('fresh') })
    await vi.waitFor(() => {
      expect(subject.store.getSnapshot()).toMatchObject({ value: catalog('fresh'), status: 'ready' })
    })
  })

  it('contains refresh failures while retaining old data and clears it on a failed Host reset', async () => {
    const models = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: catalog('old') })
      .mockRejectedValueOnce('refresh failed')
      .mockRejectedValueOnce(new Error('reset failed'))
    const subject = directory(models)
    await subject.load()

    subject.refresh()
    await vi.waitFor(() => {
      expect(subject.store.getSnapshot()).toEqual({
        value: catalog('old'), status: 'error', error: 'refresh failed',
      })
    })

    subject.resetGeneration()
    await vi.waitFor(() => {
      expect(subject.store.getSnapshot()).toEqual({
        value: null, status: 'error', error: 'reset failed',
      })
    })
  })
})

describe('catalog model labels', () => {
  const basic = { id: 'basic/flash', name: 'Flash' }
  const pro = { id: 'pro/flash', name: 'Flash' }
  const withoutPlan = { id: 'other-flash', name: 'Flash' }
  const proPreferred = { id: 'pro/flash-preview', name: 'Flash' }
  const unnamed = { id: 'pro/unknown', name: 'Verboo' }
  const account = { id: 'deepseek-account', name: 'Verboo', models: [basic, pro, withoutPlan, proPreferred, unnamed] }

  it('uses a route hint only when the full directory has duplicate display names', () => {
    const hints = modelRouteHints(account)
    expect(hints.get(pro.id)).toBe('pro')
    expect(hints.get(withoutPlan.id)).toBeUndefined()
    expect(hints.get(unnamed.id)).toBeUndefined()
    expect(modelRouteHints({ ...account, id: 'other-provider' }).get(pro.id)).toBe(pro.id)
  })

  it('keeps one model name per plan and retains the selected route within that plan', () => {
    expect(compactMenuModels(account, null)).toEqual([basic, pro, withoutPlan, unnamed])
    const standalone = { provider: account.id, model: withoutPlan.id }
    expect(compactMenuModels(account, standalone)).toEqual([basic, pro, withoutPlan, unnamed])
    const preferred = { provider: account.id, model: proPreferred.id }
    expect(compactMenuModels(account, preferred)).toEqual([basic, proPreferred, withoutPlan, unnamed])
    const retired = { provider: account.id, model: 'pro/retired' }
    expect(compactMenuModels(account, retired)).toEqual([basic, pro, withoutPlan, unnamed])
    const external = { ...account, id: 'other-provider' }
    expect(compactMenuModels(external, null)).toBe(external.models)
  })
})
