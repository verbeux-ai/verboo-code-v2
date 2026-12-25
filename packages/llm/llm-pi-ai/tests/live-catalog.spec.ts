/** A live catalog serves the provider's own list and never loses the installed one. */
import { Context } from '@deepseek-ai/cordis'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { Api, Model } from '@earendil-works/pi-ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchProviderJson, LiveCatalogAdapter, LiveModelCatalog, resolveProfiles } from '../src/index.ts'
import type { LiveModelCatalogOptions } from '../src/index.ts'
import { memoryAuth } from './auth-double.ts'

const ROUTE = 'openai-codex'
const HOUR = 3_600_000

const contexts: Context[] = []
beforeEach(() => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }) })
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const profiles = () => resolveProfiles({ [ROUTE]: { apiKeyEnv: 'FIXTURE_TOKEN' } })
const installed = profiles().get(ROUTE)?.piProvider?.getModels() ?? []
const [first] = installed
if (first === undefined) throw new Error('the installed catalog lists no Codex model')

/** One listed model the installed catalog does not carry. */
const released = (id = 'gpt-next'): Model<Api> => ({ ...first, id, name: `Released ${id}` })

/** A mounted catalog whose account and answers a test controls. */
function mounted(read: LiveModelCatalogOptions['read'], options: Partial<LiveModelCatalogOptions> = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  const account = { id: 'acct-1' as string | undefined }
  const changed = vi.fn()
  const failed = vi.fn()
  const reader = vi.fn(read)
  const catalog = new LiveModelCatalog({
    profiles: profiles(), scope: async () => account.id, read: reader,
    timeoutMs: 1_000, refreshIntervalMs: HOUR, onFailure: failed, ...options,
  })
  catalog.mount(ctx, changed)
  return { ctx, catalog, account, changed, failed, reader }
}

const ids = (models: readonly { id: string }[]) => models.map(model => model.id)

describe('serving the provider list', () => {
  it('offers exactly the models the provider lists, in its order', async () => {
    const { catalog, changed } = mounted(async (_scope, known) => [released(), ...known.slice(0, 1)])
    expect(ids(await catalog.offered())).toEqual(['gpt-next', first.id])
    expect(changed).toHaveBeenCalledOnce()
  })

  it('offers a model the provider lists twice once', async () => {
    const { catalog } = mounted(async () => [released(), released('gpt-other'), released()])
    expect(ids(await catalog.offered())).toEqual(['gpt-next', 'gpt-other'])
  })

  it('keeps an installed model callable after the provider stops listing it', async () => {
    const { catalog } = mounted(async () => [released()])
    await catalog.offered()
    expect(ids(catalog.profiles().get(ROUTE)?.piProvider?.getModels() ?? [])).toEqual(['gpt-next', ...ids(installed)])
  })

  it('reads the list once for the calls that arrive before the first answer', async () => {
    const answer = Promise.withResolvers<readonly Model<Api>[]>()
    const { catalog, reader } = mounted(() => answer.promise)
    const calls = [catalog.offered(), catalog.offered(), catalog.refresh()] as const
    answer.resolve([released()])
    await Promise.all(calls)
    await catalog.offered()
    expect(reader).toHaveBeenCalledOnce()
  })

  it('offers the installed catalog without contacting the provider while no account is connected', async () => {
    const { catalog, account, reader } = mounted(async () => [released()])
    account.id = undefined
    expect(await catalog.offered()).toEqual(installed)
    await expect(catalog.refresh()).resolves.toBe(false)
    expect(reader).not.toHaveBeenCalled()
  })

  it.each([
    ['refuses', async () => { throw new LlmError('refused', 'DISCOVERY_FAILED') }],
    ['lists nothing', async () => []],
  ])('offers the installed catalog when the first read %s, and asks again next time', async (_name, answer) => {
    const { catalog, reader, failed, changed } = mounted(answer)
    expect(await catalog.offered()).toEqual(installed)
    expect(failed).toHaveBeenCalledOnce()
    expect(changed).not.toHaveBeenCalled()
    reader.mockResolvedValue([released()])
    expect(ids(await catalog.offered())).toEqual(['gpt-next'])
  })

  it('ends a read at its deadline', async () => {
    const { catalog, failed } = mounted((_scope, _installed, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(signal.reason as Error) })
    }), { timeoutMs: 5 })
    expect(await catalog.offered()).toEqual(installed)
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ name: 'TimeoutError' }))
  })
})

describe('staying current', () => {
  it('picks up a model released while the application is open', async () => {
    const { catalog, reader, changed } = mounted(async () => [released('gpt-a')])
    await catalog.offered()
    const before = catalog.profiles()
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(reader).toHaveBeenCalledTimes(2)
    expect(changed).toHaveBeenCalledOnce()
    expect(catalog.profiles()).toBe(before)
    reader.mockResolvedValue([released('gpt-b'), released('gpt-a')])
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(changed).toHaveBeenCalledTimes(2)
    expect(ids(await catalog.offered())).toEqual(['gpt-b', 'gpt-a'])
  })

  it('keeps the last list when a later read fails', async () => {
    const { catalog, reader } = mounted(async () => [released()])
    await catalog.offered()
    reader.mockRejectedValue(new TypeError('fetch failed'))
    await expect(catalog.refresh()).resolves.toBe(false)
    expect(ids(await catalog.offered())).toEqual(['gpt-next'])
  })

  it('never serves one account the list of another', async () => {
    const answers = new Map([['acct-1', Promise.withResolvers<readonly Model<Api>[]>()], ['acct-2', Promise.withResolvers<readonly Model<Api>[]>()]])
    const { catalog, account } = mounted(scope => answers.get(scope)!.promise)
    const older = catalog.refresh()
    await Promise.resolve()
    account.id = 'acct-2'
    const newer = catalog.refresh()
    await Promise.resolve()
    answers.get('acct-1')!.resolve([released('gpt-one')])
    await expect(older).resolves.toBe(false)
    const joined = catalog.refresh()
    answers.get('acct-2')!.resolve([released('gpt-two')])
    await expect(Promise.all([newer, joined])).resolves.toEqual([true, true])
    expect(ids(await catalog.offered())).toEqual(['gpt-two'])
    account.id = 'acct-3'
    answers.set('acct-3', Promise.withResolvers())
    answers.get('acct-3')!.reject(new Error('offline'))
    expect(await catalog.offered()).toEqual(installed)
  })

  it('stops reading and stays silent once its plugin is disposed', async () => {
    const answer = Promise.withResolvers<readonly Model<Api>[]>()
    const { ctx, catalog, reader, changed, failed } = mounted(() => answer.promise)
    const pending = catalog.refresh()
    await vi.waitFor(() => { expect(reader).toHaveBeenCalledOnce() })
    await ctx.fiber.dispose()
    answer.resolve([released()])
    await expect(pending).resolves.toBe(false)
    await vi.advanceTimersByTimeAsync(HOUR * 2)
    await expect(catalog.refresh()).resolves.toBe(false)
    expect(reader).toHaveBeenCalledOnce()
    expect(changed).not.toHaveBeenCalled()
    expect(failed).not.toHaveBeenCalled()
  })

  it('does not report a read its own disposal interrupted', async () => {
    const { ctx, catalog, reader, failed } = mounted((_scope, _installed, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(signal.reason as Error) })
    }))
    const pending = catalog.refresh()
    await vi.waitFor(() => { expect(reader).toHaveBeenCalledOnce() })
    await ctx.fiber.dispose()
    await expect(pending).resolves.toBe(false)
    expect(failed).not.toHaveBeenCalled()
  })

  it('serves an adopted list before it is mounted', () => {
    const catalog = new LiveModelCatalog({
      profiles: profiles(), scope: async () => undefined, read: async () => [], timeoutMs: 1, refreshIntervalMs: HOUR, onFailure: () => {},
    })
    catalog.adopt('acct-1', [released()])
    expect(ids(catalog.profiles().get(ROUTE)?.piProvider?.getModels() ?? [])).toContain('gpt-next')
  })

  it('needs one route of the installed catalog', () => {
    expect(() => new LiveModelCatalog({
      profiles: new Map(), scope: async () => undefined, read: async () => [], timeoutMs: 1, refreshIntervalMs: HOUR, onFailure: () => {},
    })).toThrow('one route of the installed catalog')
  })
})

describe('calling a listed model', () => {
  const adapter = (catalog: LiveModelCatalog) => new LiveCatalogAdapter(catalog, {
    resolveApiKey: async () => 'fixture-token',
    auth: memoryAuth(),
  })

  it('resolves, prepares, and streams a model only the provider list describes, right after a restart', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 500 }))
    const calls: ((route: LiveCatalogAdapter) => Promise<unknown>)[] = [
      route => route.resolveModel(ROUTE, 'gpt-next'),
      route => route.prepareCall(ROUTE, 'gpt-next'),
      async (route) => { for await (const chunk of route.stream({ provider: ROUTE, model: 'gpt-next', messages: [] })) void chunk },
    ]
    for (const call of calls) {
      const { catalog, reader } = mounted(async () => [released()])
      await expect(call(adapter(catalog))).resolves.not.toThrow()
      expect(reader).toHaveBeenCalledOnce()
    }
  })

  it('resolves an installed model without waiting for the provider', async () => {
    const { catalog, reader } = mounted(() => new Promise(() => {}))
    await expect(adapter(catalog).resolveModel(ROUTE, first.id)).resolves.toMatchObject({ id: first.id })
    expect(reader).not.toHaveBeenCalled()
  })

  it('reports a model neither source describes', async () => {
    const { catalog } = mounted(async () => [released()])
    await expect(adapter(catalog).resolveModel(ROUTE, 'gpt-unknown')).rejects.toMatchObject({ code: 'UNKNOWN_MODEL' })
  })

  it.each([
    ['before', (caller: AbortController) => { caller.abort() }],
    ['during', (caller: AbortController) => { setTimeout(() => { caller.abort() }, 1) }],
  ])('stops waiting when the caller cancels %s the read', async (_name, cancel) => {
    const { catalog } = mounted(() => new Promise(() => {}))
    const caller = new AbortController()
    cancel(caller)
    await expect(adapter(catalog).resolveModel(ROUTE, 'gpt-next', caller.signal)).rejects.toMatchObject({ code: 'UNKNOWN_MODEL' })
  })

  it('lists the offered models in provider order', async () => {
    const { catalog } = mounted(async (_scope, known) => [released(), ...known.slice(0, 1)])
    expect(ids(await adapter(catalog).listModels(ROUTE))).toEqual(['gpt-next', first.id])
  })
})

describe('reading a provider document', () => {
  const signal = new AbortController().signal

  it('sends the credential only to the chosen address', async () => {
    const sent = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ models: [] }))
    await expect(fetchProviderJson('https://provider.example/models', { authorization: 'Bearer fixture' }, signal)).resolves.toEqual({ models: [] })
    expect(sent).toHaveBeenCalledWith('https://provider.example/models', {
      headers: { accept: 'application/json', authorization: 'Bearer fixture' }, redirect: 'error', signal,
    })
  })

  it.each([
    new Response('{}', { status: 403 }),
    new Response(null, { status: 403 }),
  ])('reports the status of a refusal', async (response) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response)
    await expect(fetchProviderJson('https://provider.example/models', {}, signal))
      .rejects.toMatchObject({ message: 'https://provider.example/models answered 403', failure: { status: 403 } })
  })
})
