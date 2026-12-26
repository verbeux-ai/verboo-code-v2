/**
 * ui-model-selection browser half on a real cordis Context with fake command/slots/
 * connection faces and real session scopes: the plugin mounts ModelDirectoryResolver
 * as `models`, the /model contribution and the conversation.input.model
 * seat both register, and BOTH entries resolve the SAME per-session
 * directory through the service — a selection submitted through the seat's
 * inject face is the current the popup's next options pass marks active
 * (and the reverse), the one-shared-state contract of the dual entry.
 * Scope disposal drops the directory (HMR safety).
 */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { createScope } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionSnapshot } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-api-session-controller/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import type { ModelSelection } from '@deepseek-ai/dsh-agent/types'
import type { ModelSelectionProjection } from '@deepseek-ai/dsh-agent/types'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm/brand'
import type { CommandContribution, PopupSelectSpec, SelectOption } from '@deepseek-ai/dsh-client-ui-commands/client'
import type { ModelSelectInjected } from '../src/client/slots.ts'
import { apply, inject } from '../src/client/index.ts'
import { zh } from '../src/client/locales.ts'

const sid = (k: string): SessionId => k as SessionId

const GROUPS = [{
  id: 'deepseek-official',
  name: 'DeepSeek',
  models: [
    {
      id: 'deepseek-v4-flash',
      name: 'DeepSeek-V4-Flash',
      description: 'Fast, efficient, and economical; suited to focused, routine, or parallel tasks.',
      reasoning: {
        efforts: [
          { id: 'off', name: 'Off' },
          { id: 'high', name: 'High' },
          { id: 'max', name: 'Max' },
        ],
        defaultEffort: 'high',
      },
    },
    {
      id: 'deepseek-v4-pro',
      name: 'DeepSeek-V4-Pro',
      description: 'Stronger agentic coding, knowledge, and difficult reasoning; suited to complex or quality-critical tasks at higher cost.',
      reasoning: {
        efforts: [
          { id: 'off', name: 'Off' },
          { id: 'high', name: 'High' },
          { id: 'max', name: 'Max' },
        ],
        defaultEffort: 'high',
      },
    },
  ],
}, {
  id: 'external',
  name: 'External Provider',
  models: [{
    id: 'deepseek-v4-flash',
    name: 'External Flash',
    description: 'Provider-authored description.',
  }],
}]

/** Boot the plugin over fake faces + a stateful fake host (current moves on selectModel). */
async function bench(locale: 'zh' | 'en' = 'zh') {
  const ctx = new Context()
  let defaultSelection: ModelSelection = { provider: 'deepseek-official', model: 'deepseek-v4-flash' }
  let selected = defaultSelection
  const calls = { models: 0, select: 0 }
  const projections = new Map<SessionId, SnapshotStore<ModelSelectionProjection | undefined>>()
  // Whether the Host advertises available models for the current route.
  let routable = true
  let catalogFailure = false
  let groups: readonly ModelProviderGroup[] = GROUPS
  let selectionFailure: RemoteError<'session/writer-held'> | undefined
  const sessionRemote = {
    modelCatalog: () => {
      calls.models += 1
      if (catalogFailure) return Promise.reject(new Error('catalog offline'))
      return Promise.resolve({
        ok: true as const,
        value: {
          default: defaultSelection,
          routableProviders: routable ? ['deepseek-official'] : [],
          groups: routable ? groups : [],
          failures: [],
        },
      })
    },
    selectModel: (payload: { sessionId: SessionId; provider: string; model: string; reasoningEffort?: string }) => {
      calls.select += 1
      if (selectionFailure !== undefined) return Promise.resolve({ ok: false as const, error: selectionFailure })
      selected = {
        provider: payload.provider,
        model: payload.model,
        ...payload.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: ReasoningEffortId(payload.reasoningEffort) },
      }
      projections.get(payload.sessionId)?.set({ lastUsed: null, next: selected })
      return Promise.resolve({ ok: true as const, value: { selected } })
    },
  }
  const remote = Object.assign(new TestRemote(ctx), { session: sessionRemote })
  ctx.reflect.provide('remote.session', sessionRemote)
  const blocks = new Map<SessionId, { reason: string } | undefined>()
  ctx.provide('conversation', {
    blocks: {
      set: (id: SessionId, block: { reason: string } | undefined) => { blocks.set(id, block) },
    },
  })
  let contribution: CommandContribution | undefined
  ctx.provide('commandUi', {
    register(c: CommandContribution) {
      contribution = c
      return () => { contribution = undefined }
    },
  })
  const seats = new Map<string, {
    inject: ((sessionId: SessionId) => ModelSelectInjected) | undefined
    locale: string | undefined
  }>()
  ctx.provide('slots', {
    inject(_name: string, callback: () => () => void) { return callback() },
    register(options: { name: string; locale?: string; inject?: (sessionId: SessionId) => ModelSelectInjected }) {
      seats.set(options.name, { inject: options.inject, locale: options.locale })
      return () => { seats.delete(options.name) }
    },
  })
  const localeRuntime = new LocaleRuntime(ctx)
  // There is no jsdom `window` in this lane, so browser-language detection
  // never runs. Each bench states the locale its assertions require.
  localeRuntime.setLocale(locale)
  ctx.provide('locale', localeRuntime)
  const scopes = new Map<SessionId, Context>()
  const bindings = new Map<SessionId, {
    sessionId: SessionId
    session: {
      sessionId: SessionId
      getSnapshot: () => Pick<SessionSnapshot, 'blank' | 'promptError'>
      subscribe: (listener: () => void) => () => void
      projections: { faceOf: () => SnapshotStore<ModelSelectionProjection | undefined> }
    }
    ctx: Context
  }>()
  const addressed = new Set<SessionId>()
  ctx.provide('sessions', {
    scope: (id: SessionId) => scopes.get(id),
    binding: (id: SessionId) => bindings.get(id),
    subagentAddress: (id: SessionId) => addressed.has(id)
      ? { parentSessionId: sid('parent'), childSessionId: id, mode: 'continuable' as const }
      : undefined,
  })
  const track = vi.fn()
  ctx.provide('productAnalytics', { enabled: true, track } as never)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  await ctx.plugin(function probe() {}).await()
  const mint = (key: string, blank = false) => {
    const id = sid(key)
    const handle = createScope(ctx, id)
    scopes.set(id, handle.ctx)
    const projection = createSnapshotStore<ModelSelectionProjection | undefined>({
      lastUsed: null,
      next: null,
    })
    projections.set(id, projection)
    const snapshot = createSnapshotStore<Pick<SessionSnapshot, 'blank' | 'promptError'>>({ blank, promptError: null })
    const binding = {
      sessionId: id,
      session: { sessionId: id, ...snapshot, projections: { faceOf: () => projection } },
      ctx: handle.ctx,
    }
    bindings.set(id, binding)
    handle.ctx.effect(() => () => {
      if (bindings.get(id) === binding) bindings.delete(id)
    })
    return { ...handle, projection, snapshot }
  }
  return {
    ctx, fiber, mint, calls, remote, track,
    contribution: () => contribution!,
    popup: (): PopupSelectSpec => {
      const ui = contribution!.ui
      if (ui.kind !== 'popupSelect') throw new Error('expected the popupSelect kind')
      return ui
    },
    seat: () => seats.get('conversation.input.model')!,
    hostCurrent: () => selected,
    rejectSelection: () => {
      selectionFailure = new RemoteError('session/writer-held', 'writer held', { sessionId: sid('owned') })
    },
    setHostCurrent: (selection: ModelSelection) => { defaultSelection = selection },
    setProjected: (id: SessionId, value: ModelSelectionProjection) => { projections.get(id)?.set(value) },
    address: (id: SessionId) => { addressed.add(id) },
    setGroups: (next: readonly ModelProviderGroup[]) => { groups = next },
    setCatalogFailure: (next: boolean) => { catalogFailure = next },
    setRoutable: (next: boolean) => { routable = next },
    blockOf: (key: string) => blocks.get(sid(key)),
  }
}

const projection = (id: string) => ({ sessionId: sid(id) })

describe('ui-model-selection dual entry', () => {
  it('carries writer contention to the model seat and localizes the command failure', async () => {
    const b = await bench()
    b.mint('owned')
    const input = projection('owned')
    const options = await b.popup().options(input, new AbortController().signal)
    b.rejectSelection()
    await expect(b.popup().onSelect(options[0]!, input)).rejects.toThrow(zh['error.sessionInUse'])
    expect(b.ctx.modelDirectories.directoryFor(sid('owned')).store.getSnapshot()).toMatchObject({
      status: 'error', pending: null, error: 'session/writer-held: writer held',
    })
  })

  it('registers the /model contribution and the composer model seat', async () => {
    const b = await bench()
    expect(b.contribution().name).toBe('model')
    expect(b.contribution().ui.kind).toBe('popupSelect')
    expect(b.seat().inject).toBeTypeOf('function')
    // Copy rides the standard locale seat.
    expect(b.seat().locale).toBe('model')
  })

  it.each([['zh', '新'], ['en', 'New']] as const)('resolves seat badge text for the active %s locale', async (locale, expected) => {
    const b = await bench(locale)
    b.mint('s1')
    const face = b.seat().inject!(sid('s1'))
    expect(face.resolveText({ en: 'New', zh: '新' })).toBe(expected)
    expect(face.resolveText('1017')).toBe('1017')
  })

  it.each(['zh', 'en'] as const)('shows names and providers without catalog descriptions (%s)', async (locale) => {
    const b = await bench(locale)
    b.mint('s1')
    const options = await b.popup().options(projection('s1'), new AbortController().signal)
    expect(options.map((o: SelectOption) => o.label)).toEqual([
      'DeepSeek-V4-Flash', 'DeepSeek-V4-Pro', 'External Flash',
    ])
    expect(options.map(option => option.group?.label)).toEqual(['DeepSeek', 'DeepSeek', 'External Provider'])
    expect(options.every(option => option.detail === undefined)).toBe(true)
    expect(b.popup().searchMode).toBe('fuzzy-label')
    expect(options[0]?.active).toBe(true)
    expect(options[1]?.active).toBeUndefined()
    expect(b.popup().searchLabels?.()).toEqual(locale === 'zh'
      ? { placeholder: '搜索模型…', empty: '暂无可用模型', noResults: '没有匹配的模型。' }
      : { placeholder: 'Search models…', empty: 'No models available.', noResults: 'No matching models.' })
  })

  it('orders popup provider groups account-first while retaining third-party catalog order', async () => {
    const b = await bench()
    try {
      b.setGroups([
        GROUPS[1]!, GROUPS[0]!, { ...GROUPS[0]!, id: 'deepseek-account', name: 'Verboo Code' },
        { ...GROUPS[1]!, id: 'last-provider', name: 'Last Provider' },
      ])
      b.remote.emit('llm/adapters-updated', [])
      b.mint('s1')
      const options = await b.popup().options(projection('s1'), new AbortController().signal)
      expect([...new Set(options.map(option => option.group?.name))])
        .toEqual(['deepseek-account', 'deepseek-official', 'external', 'last-provider'])
    } finally {
      await b.ctx.fiber.dispose()
    }
  })

  it('names credits as their own provider and shows what each model costs', async () => {
    const b = await bench('en')
    try {
      b.setGroups([GROUPS[0]!, { id: 'verboo-credits', name: 'Verboo credits', models: [{
        id: 'flash', name: 'Flash',
        tokenPrices: { inputUsdPerMillion: '0.14', cachedInputUsdPerMillion: '0.0028', outputUsdPerMillion: '0.28' },
      }] }])
      b.remote.emit('llm/adapters-updated', [])
      b.mint('s1')
      const [credits] = await b.popup().options(projection('s1'), new AbortController().signal)
      expect(credits).toMatchObject({ id: 'verboo-credits/flash', label: 'Flash', group: { name: 'verboo-credits', label: 'Credits' } })
      expect(credits!.detail).toContain('$0.14')
      expect(credits!.detail).toContain('$0.28')
    } finally {
      await b.ctx.fiber.dispose()
    }
  })

  it('shows each plan in the compact command popup and switches only after selection', async () => {
    const b = await bench('en')
    const provider = 'deepseek-account'
    try {
      b.ctx.effect(() => b.ctx.modelDirectories.enableCompactMenu())
      b.setGroups([{ id: provider, name: 'Verboo Code', models: [
        { id: 'testes/flash', name: 'Flash' },
        { id: 'testes/pro', name: 'Pro' },
        { id: 'max/pro', name: 'Pro' },
        { id: 'max/flash', name: 'Flash' },
        { id: 'unlimited/only', name: 'Other' },
      ] }])
      b.setHostCurrent({ provider, model: 'max/flash' })
      b.remote.emit('llm/adapters-updated', [])
      b.mint('s1')
      const options = await b.popup().options(projection('s1'), new AbortController().signal)
      expect(options).toEqual([
        { id: 'deepseek-account/testes/flash', label: 'Flash · testes' },
        { id: 'deepseek-account/testes/pro', label: 'Pro · testes' },
        { id: 'deepseek-account/max/pro', label: 'Pro · max' },
        { id: 'deepseek-account/max/flash', label: 'Flash · max', active: true },
        { id: 'deepseek-account/unlimited/only', label: 'Other' },
      ])
      const choice = options.find(option => option.id === 'deepseek-account/testes/flash')
      if (!choice) throw new Error('Expected the alternative plan')
      const select = vi.spyOn(b.remote.session, 'selectModel')
      expect(select).not.toHaveBeenCalled()
      await b.popup().onSelect(choice, projection('s1'))
      expect(select).toHaveBeenCalledExactlyOnceWith({ sessionId: sid('s1'), provider, model: 'testes/flash' })
    } finally {
      await b.ctx.fiber.dispose()
    }
  })

  it('a seat selection is the current the popup marks active next — one shared state', async () => {
    const b = await bench()
    b.mint('s1')
    const seatFace = b.seat().inject!(sid('s1'))
    // Switch through the SEAT entry; the directory holds the submission until it settles.
    const selection = { provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'max' }
    const settled = seatFace.select(selection)
    expect(seatFace.directory.getSnapshot()).toMatchObject({ status: 'selecting', pending: selection })
    expect(await settled).toEqual({ ok: true, value: undefined })
    expect(seatFace.directory.getSnapshot()).toMatchObject({ status: 'ready', pending: null })
    expect(b.hostCurrent()).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'max',
    })
    expect(seatFace.directory.getSnapshot().current).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'max',
    })
    // The POPUP's next options pass reflects it without a seat-side reload.
    const options = await b.popup().options(projection('s1'), new AbortController().signal)
    expect(options.find((o: SelectOption) => o.label === 'DeepSeek-V4-Pro')).toMatchObject({ active: true })
  })

  it('a popup selection lands on the seat store — the reverse direction of the same state', async () => {
    const b = await bench()
    b.mint('s1')
    const seatFace = b.seat().inject!(sid('s1'))
    const options = await b.popup().options(projection('s1'), new AbortController().signal)
    const pro = options.find((o: SelectOption) => o.label === 'DeepSeek-V4-Pro')!
    await b.popup().onSelect(pro, projection('s1'))
    expect(seatFace.directory.getSnapshot().current).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'high',
    })
  })

  it.each(['en', 'zh'] as const)('localizes account provider headings in the %s model popup', async (locale) => {
    const b = await bench(locale)
    try {
      b.setGroups([{ ...GROUPS[0]!, id: 'deepseek-account', name: 'Verboo Code' }])
      b.remote.emit('llm/adapters-updated', [])
      b.mint('s1')
      const options = await b.popup().options(projection('s1'), new AbortController().signal)
      expect(options[0]?.group?.label).toBe(locale === 'zh' ? 'Verboo 账号' : 'Verboo Code')
    } finally {
      await b.ctx.fiber.dispose()
    }
  })

  it('removes account models from the picker after sign-out', async () => {
    const b = await bench('en')
    try {
      b.setGroups([{ ...GROUPS[0]!, id: 'deepseek-account', name: 'Verboo Code' }, ...GROUPS])
      b.remote.emit('llm/adapters-updated', [])
      b.mint('s1')
      const before = await b.popup().options(projection('s1'), new AbortController().signal)
      expect(before.some(option => option.group?.label === 'Verboo Code')).toBe(true)
      b.setGroups(GROUPS)
      b.remote.emit('credentials/record-updated', ['verboo-account/default'])
      expect(b.ctx.modelDirectories.directoryFor(sid('s1')).store.getSnapshot().groups).toEqual([])
      await vi.waitFor(() => {
        expect(b.ctx.modelDirectories.directoryFor(sid('s1')).store.getSnapshot().groups).toEqual(GROUPS)
      })
      const after = await b.popup().options(projection('s1'), new AbortController().signal)
      expect(after.some(option => option.group?.label === 'Verboo Code')).toBe(false)
      expect(after.length).toBeGreaterThan(0)
    } finally {
      await b.ctx.fiber.dispose()
    }
  })

  it('both entries share one directory instance per session, isolated across sessions', async () => {
    const b = await bench()
    b.mint('a')
    b.mint('b')
    const faceA = b.seat().inject!(sid('a'))
    const faceA2 = b.seat().inject!(sid('a'))
    const faceB = b.seat().inject!(sid('b'))
    expect(faceA.directory).toBe(faceA2.directory)
    expect(faceA.directory).not.toBe(faceB.directory)
    // The service face resolves the same instance the seat inject handed out.
    expect(b.ctx.modelDirectories.directoryFor(sid('a')).store).toBe(faceA.directory)
    await Promise.all([
      b.popup().options(projection('a'), new AbortController().signal),
      b.popup().options(projection('b'), new AbortController().signal),
    ])
    expect(b.calls.models).toBe(1)
    b.remote.emit('settings/document-updated', ['ui-verboo', 1])
    b.remote.emit('credentials/record-updated', ['verboo-product-analytics/state'])
    b.remote.emit('credentials/record-updated', ['verboo-account/observations'])
    await b.ctx.modelDirectories.directoryFor(sid('b')).load()
    expect(b.calls.models).toBe(1)
  })

  it('drops a pending selection on connection reset and ignores its late settlement', async () => {
    const b = await bench()
    b.mint('s1')
    const face = b.seat().inject!(sid('s1'))
    await b.ctx.modelDirectories.directoryFor(sid('s1')).load()
    const late = face.select({ provider: 'deepseek-official', model: 'deepseek-v4-pro' })
    expect(face.directory.getSnapshot().pending).toEqual({ provider: 'deepseek-official', model: 'deepseek-v4-pro' })
    await Promise.resolve()
    b.ctx.emit('connection/reset')
    expect(face.directory.getSnapshot()).toMatchObject({ status: 'loading', pending: null })
    await late
    expect(face.directory.getSnapshot().pending).toBeNull()
  })

  it('sends the last queued effort and keeps the Host-confirmed value while the projection catches up', async () => {
    const b = await bench()
    const sessionId = sid('effort')
    const scope = b.mint('effort')
    try {
      const face = b.seat().inject!(sessionId)
      const directory = b.ctx.modelDirectories.directoryFor(sessionId)
      await directory.load()
      const { provider, model } = directory.store.getSnapshot().current!
      const initial: ModelSelection = { provider, model }
      const max = { ...initial, reasoningEffort: ReasoningEffortId('max') }
      const first = Promise.withResolvers<{ ok: true; value: { selected: ModelSelection } }>()
      const select = vi.spyOn(b.remote.session, 'selectModel')
        .mockImplementationOnce(() => first.promise)
        .mockResolvedValueOnce({ ok: true, value: { selected: initial } })
      const choosingMax = face.select(max, 'effort_selected')
      await vi.waitFor(() => { expect(select).toHaveBeenCalledOnce() })
      const choosingOff = face.select({ ...initial, reasoningEffort: 'off' }, 'effort_selected')
      const choosingInitial = face.select(initial, 'effort_selected')
      expect(face.directory.getSnapshot().pending).toEqual(initial)
      expect(select).toHaveBeenCalledOnce()

      b.setProjected(sessionId, { lastUsed: null, next: max })
      expect(face.directory.getSnapshot()).toMatchObject({ current: max, pending: initial })
      first.resolve({ ok: true, value: { selected: max } })
      expect(await choosingMax).toBeUndefined()
      expect(await choosingOff).toBeUndefined()
      expect(await choosingInitial).toEqual({ ok: true, value: undefined })
      expect(select.mock.calls.map(([request]) => request.reasoningEffort)).toEqual(['max', undefined])
      expect(face.directory.getSnapshot()).toMatchObject({ current: initial, pending: null })

      await directory.load()
      expect(face.directory.getSnapshot().current).toEqual(initial)
      b.setProjected(sessionId, { lastUsed: null, next: initial })
      expect(face.directory.getSnapshot().current).toEqual(initial)
      b.setProjected(sessionId, { lastUsed: null, next: max })
      expect(face.directory.getSnapshot().current).toEqual(max)
    } finally {
      await scope.fiber.dispose()
      await b.ctx.fiber.dispose()
    }
  })

  it('hides the effective selection until the reconnected catalog validates it', async () => {
    const b = await bench()
    b.mint('s1')
    const face = b.seat().inject!(sid('s1'))
    await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-pro' })
    b.setHostCurrent({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })

    b.ctx.emit('connection/reset')
    expect(face.directory.getSnapshot()).toMatchObject({
      current: null,
      status: 'loading',
    })
    face.load()
    expect(face.directory.getSnapshot()).toMatchObject({
      current: null,
      status: 'loading',
    })
  })

  it('replaces and removes badges in an open directory on model catalog notifications', async () => {
    const b = await bench()
    try {
      b.mint('s1')
      const face = b.seat().inject!(sid('s1'))
      for (const badge of [{ text: 'New', tone: 'info' as const }, { text: 'Updated', tone: 'success' as const }, undefined]) {
        b.setGroups(GROUPS.map(group => ({
          ...group, models: group.models.map(model => ({ ...model, ...(badge === undefined ? {} : { badge }) })),
        })))
        b.remote.emit('llm/models-updated', ['deepseek-official'])
        await vi.waitFor(() => {
          expect(face.directory.getSnapshot().status).toBe('ready')
          expect(face.directory.getSnapshot().groups[0]?.models[0]?.badge).toEqual(badge)
        })
      }
      expect(face.directory.getSnapshot().current?.model).toBe('deepseek-v4-flash')
    } finally {
      await b.ctx.fiber.dispose()
    }
  })

  it('retains the selected model while refreshing its catalog', async () => {
    const b = await bench()
    b.mint('s1')
    const face = b.seat().inject!(sid('s1'))
    face.load()
    expect(face.directory.getSnapshot().current?.model).toBe('deepseek-v4-flash')

    b.remote.emit('settings/document-updated', ['llm-deepseek', 1])
    b.setProjected(sid('s1'), {
      lastUsed: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      next: { provider: 'deepseek-official', model: 'deepseek-v4-pro' },
    })
    expect(face.directory.getSnapshot()).toMatchObject({
      current: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      groups: GROUPS,
      routable: null,
      status: 'loading',
    })

    await vi.waitFor(() => {
      expect(face.directory.getSnapshot()).toMatchObject({
        current: { provider: 'deepseek-official', model: 'deepseek-v4-pro' },
        status: 'ready',
      })
    })
  })

  it('retains the last catalog on refresh failure and recovers on retry', async () => {
    const b = await bench()
    try {
      b.mint('s1')
      const face = b.seat().inject!(sid('s1'))
      await b.ctx.modelDirectories.directoryFor(sid('s1')).load()
      b.setCatalogFailure(true)
      b.remote.emit('credentials/reference-updated', ['DEEPSEEK_API_KEY'])
      await vi.waitFor(() => {
        expect(face.directory.getSnapshot()).toMatchObject({
          current: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
          groups: GROUPS, routable: null, status: 'error', error: 'catalog offline',
        })
      })
      expect(b.blockOf('s1')).toBeUndefined()
      b.setCatalogFailure(false)
      await b.ctx.modelDirectories.directoryFor(sid('s1')).load()
      expect(face.directory.getSnapshot().routable).toBe(true)
      expect(b.blockOf('s1')).toBeUndefined()
    } finally {
      await b.ctx.fiber.dispose()
    }
  })

  it('scope disposal drops the directory; a reborn scope gets a fresh one', async () => {
    const b = await bench()
    const first = b.mint('s1')
    const face1 = b.seat().inject!(sid('s1'))
    await first.fiber.dispose()
    b.mint('s1')
    const face2 = b.seat().inject!(sid('s1'))
    expect(face2.directory).not.toBe(face1.directory)
  })

  it('retains saved effort for existing and new sessions after credentials disappear', async () => {
    const b = await bench()
    try {
      b.setHostCurrent({ provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: ReasoningEffortId('max') })
      b.mint('existing')
      const existing = b.ctx.modelDirectories.directoryFor(sid('existing'))
      await existing.load()
      b.setProjected(sid('existing'), { lastUsed: null,
        next: { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: ReasoningEffortId('high') } })
      b.setRoutable(false)
      b.remote.emit('settings/document-updated', ['llm-deepseek', 1])
      expect(existing.store.getSnapshot().retainedEffort).toBe('High')
      await vi.waitFor(() => {
        expect(existing.store.getSnapshot()).toMatchObject({ current: { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' }, routable: false, retainedEffort: 'High' })
      })
      b.mint('new')
      const fresh = b.ctx.modelDirectories.directoryFor(sid('new'))
      expect(fresh.store.getSnapshot()).toMatchObject({ current: { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'max' }, routable: false, retainedEffort: 'Max' })
    } finally {
      await b.ctx.fiber.dispose()
    }
  })

  it('keeps the composer usable when current catalog models disappear', async () => {
    const b = await bench()
    b.mint('s1')
    const face = b.seat().inject!(sid('s1'))

    expect(b.blockOf('s1')).toBeUndefined()
    face.load()
    await Promise.resolve()
    await Promise.resolve()
    expect(b.blockOf('s1')).toBeUndefined()
    expect(b.calls.models).toBe(1)

    b.setRoutable(false)
    b.remote.emit('settings/document-updated', ['llm-deepseek', 1])
    await Promise.resolve()
    await Promise.resolve()
    expect(b.blockOf('s1')).toBeUndefined()
    expect(b.calls.models).toBe(2)

    // Recovering clears it without a reload of the surface.
    b.setRoutable(true)
    b.remote.emit('llm/adapters-updated', [])
    await Promise.resolve()
    await Promise.resolve()
    expect(b.blockOf('s1')).toBeUndefined()
    expect(b.calls.models).toBe(3)
  })

  it('retains an unavailable durable selection without replacing or rewriting it', async () => {
    const b = await bench()
    b.mint('s1')
    const face = b.seat().inject!(sid('s1'))
    const intended = { provider: 'deepseek-official', model: 'unlisted' }
    b.setProjected(sid('s1'), { lastUsed: intended, next: intended })
    await vi.waitFor(() => { expect(face.directory.getSnapshot().status).toBe('ready') })
    expect(face.directory.getSnapshot().current).toEqual(intended)
    expect(b.blockOf('s1')).toBeUndefined()
    expect(b.calls.select).toBe(0)
  })

  it('refreshes the shared catalog once when a prompt rejects a model still offered by it', async () => {
    const b = await bench()
    try {
      const first = b.mint('s1')
      const second = b.mint('s2')
      const models = b.ctx.modelDirectories
      await models.directoryFor(sid('s1')).load()
      const otherDirectory = models.directoryFor(sid('s2'))
      const selection = b.hostCurrent()
      expect(otherDirectory.store.getSnapshot().routable).toBe(true)
      b.setGroups(GROUPS.filter(group => group.id !== selection.provider))

      const rejected = { op: 'send' as const, error: new RemoteError('session/model-unavailable', 'model unavailable', selection) }
      first.snapshot.set({ blank: false, promptError: rejected })
      second.snapshot.set({ blank: false, promptError: rejected })
      await vi.waitFor(() => { expect(otherDirectory.store.getSnapshot().routable).toBe(false) })
      first.snapshot.set({ blank: false, promptError: { ...rejected } })
      expect(b.calls.models).toBe(2)
      expect(b.calls.select).toBe(0)
    } finally {
      await b.ctx.fiber.dispose()
    }
  })

  it('an unknown session fails loud at the seat inject', async () => {
    const b = await bench()
    expect(() => b.seat().inject!(sid('ghost'))).toThrow(/resolved no scope/)
  })

  it('withholds both model entries from addressed subagent sessions without Agent-bound RPCs', async () => {
    const b = await bench()
    b.mint('child')
    b.address(sid('child'))

    expect(b.contribution().available(projection('child'))).toBe(false)
    await expect(b.popup().options(
      projection('child'),
      new AbortController().signal,
    )).rejects.toThrow(/unavailable for addressed subagent/)

    const face = b.seat().inject!(sid('child'))
    expect(face.available).toBe(false)
    face.load()
    await expect(face.select({ provider: 'deepseek', model: 'deepseek-v4-pro' })).resolves.toBeUndefined()
    await expect(b.ctx.modelDirectories.directoryFor(sid('child')).load())
      .rejects.toThrow(/unavailable for addressed subagent/)
    await expect(b.ctx.modelDirectories.directoryFor(sid('child')).select({
      provider: 'deepseek',
      model: 'deepseek-v4-pro',
    })).rejects.toThrow(/unavailable for addressed subagent/)
    b.ctx.emit('connection/reset')
    await Promise.resolve()
    expect(b.calls).toEqual({ models: 2, select: 0 })
  })
})


it.each([false, true])('reports accepted switches with blank=%s and no refused switch', async (blank) => {
  const b = await bench('en')
  const scope = b.mint('analytics', blank)
  try {
    const face = b.seat().inject!(sid('analytics'))
    await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: ReasoningEffortId('max') })
    expect(b.track).toHaveBeenCalledWith('model_switch', { ...blank ? {} : { session_id: 'analytics' }, switch_from: 'deepseek-official/deepseek-v4-flash', switch_to: 'deepseek-official/deepseek-v4-pro' })
    b.track.mockClear()
    await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'high' })
    expect(b.track).toHaveBeenCalledExactlyOnceWith('thinking_level_switch', {
      ...blank ? {} : { session_id: 'analytics' }, model_name: 'deepseek-official/deepseek-v4-pro', switch_from: 'max', switch_to: 'high',
    })
    b.track.mockClear()
    b.rejectSelection()
    await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })
    expect(b.track).not.toHaveBeenCalled()
  } finally { await scope.fiber.dispose(); await b.ctx.fiber.dispose() }
})

it('observes explicit model switches without passing model or session data and without blocking selection', async () => {
  const b = await bench('en')
  const scope = b.mint('analytics')
  try {
    const finish = vi.fn()
    const begin = vi.fn(() => finish)
    const stop = b.ctx.modelDirectories.observeModelSwitch(begin)
    const face = b.seat().inject!(sid('analytics'))
    await b.ctx.modelDirectories.directoryFor(sid('analytics')).load()
    await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-pro' })
    expect(begin).toHaveBeenCalledExactlyOnceWith()
    expect(finish).toHaveBeenCalledExactlyOnceWith('completed')
    begin.mockClear(); finish.mockClear()
    await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'high' })
    expect(begin).not.toHaveBeenCalled()
    b.rejectSelection()
    await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })
    expect(begin).toHaveBeenCalledExactlyOnceWith()
    expect(finish).toHaveBeenCalledExactlyOnceWith('failed')
    stop()
    begin.mockClear()
    await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })
    expect(begin).not.toHaveBeenCalled()
  } finally { await scope.fiber.dispose(); await b.ctx.fiber.dispose() }
})

it('reports accepted model and effort choices and ignores failed selections', async () => {
  const b = await bench('en')
  const scope = b.mint('analytics')
  try {
    const accepted = vi.fn()
    const begin = vi.fn(() => accepted)
    const stop = b.ctx.modelDirectories.observeModelChoices(begin)
    const face = b.seat().inject!(sid('analytics'))
    await b.ctx.modelDirectories.directoryFor(sid('analytics')).load()
    await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'high' })
    expect(begin).toHaveBeenCalledExactlyOnceWith({ provider: 'deepseek-official', name: 'deepseek-v4-pro', effort: 'high' })
    expect(accepted).toHaveBeenCalledOnce()
    begin.mockClear(); accepted.mockClear()
    b.rejectSelection()
    await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })
    expect(begin).toHaveBeenCalledOnce()
    expect(accepted).not.toHaveBeenCalled()
    stop()
  } finally { await scope.fiber.dispose(); await b.ctx.fiber.dispose() }
})

it('distinguishes inherited effort from an explicit choice of that same default', async () => {
  const b = await bench('en')
  const scope = b.mint('analytics', true)
  try {
    const directory = b.ctx.modelDirectories.directoryFor(sid('analytics'))
    await directory.load()
    const initial = directory.store.getSnapshot().current
    expect(initial).not.toBeNull()
    expect(directory.productMessageModel()).toMatchObject({ origin: 'inherited' })
    const face = b.seat().inject!(sid('analytics'))
    await face.select(initial!, 'model_selected')
    expect(directory.productMessageModel()).toMatchObject({ origin: 'model_selected' })
    await face.select(initial!, 'effort_selected')
    expect(directory.productMessageModel()).toMatchObject({ origin: 'effort_selected' })
    await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-pro' }, 'model_selected')
    expect(directory.productMessageModel()).toMatchObject({ name: 'deepseek-v4-pro', origin: 'model_selected' })
    b.rejectSelection()
    await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })
    expect(directory.productMessageModel()).toMatchObject({ name: 'deepseek-v4-pro', origin: 'model_selected' })
  } finally { await scope.fiber.dispose(); await b.ctx.fiber.dispose() }
})

it('keeps selection working when an observer fails and respects replacement cleanup', async () => {
  const b = await bench('en')
  const scope = b.mint('analytics')
  try {
    const firstCleanup = b.ctx.modelDirectories.observeModelSwitch(() => { throw new Error('unavailable') })
    const face = b.seat().inject!(sid('analytics'))
    await b.ctx.modelDirectories.directoryFor(sid('analytics')).load()
    expect(await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-pro' })).toEqual({ ok: true, value: undefined })
    const finish = vi.fn(() => { throw new Error('unavailable') })
    const begin = vi.fn(() => finish)
    b.ctx.modelDirectories.observeModelSwitch(begin)
    firstCleanup()
    expect(await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })).toEqual({ ok: true, value: undefined })
    expect(begin).toHaveBeenCalledExactlyOnceWith()
    expect(finish).toHaveBeenCalledExactlyOnceWith('completed')
  } finally { await scope.fiber.dispose(); await b.ctx.fiber.dispose() }
})
