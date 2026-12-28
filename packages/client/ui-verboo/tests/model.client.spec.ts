import { describe, expect, it, vi } from 'vitest'
import type {
  AccountView,
  AccountCredentialRevision,
  AccountUserId,
} from '@deepseek-ai/dsh-deepseek-account/types'
import type {
  Connections,
  ConnectionId,
  Plans,
  PlanId,
} from '@deepseek-ai/dsh-api-verboo-product/types'
import { ProductModel } from '../src/client/model.ts'
import type { ProductApi } from '../src/client/model.ts'

const connectionId = 'ca_work' as ConnectionId
const planId = '00000000-0000-4000-8000-000000000001' as PlanId
const view = (revision: string): AccountView => ({
  status: 'credential-stored',
  credentialRevision: revision as AccountCredentialRevision,
  attempt: null,
  links: {
    usageUrl: 'https://code.verboo.ai/pt/dashboard',
    topUpUrl: 'https://code.verboo.ai/pt/plans',
  },
})
const signedOut: AccountView = {
  status: 'signed-out',
  attempt: null,
  links: view('a').links,
}
const emptyPlans: Plans = { subscriptions: [], catalog: [] }
const emptyConnections: Connections = {
  available: true,
  toolkits: [{ slug: 'github', name: 'GitHub', available: true }],
  accounts: [],
}
function fixture() {
  const api: ProductApi = {
    profile: vi.fn(async () => ({
      id: '00000000-0000-4000-8000-000000000002' as AccountUserId,
      name: 'Example',
      contact: null,
    })),
    start: vi.fn(async () => signedOut),
    cancel: vi.fn(async () => signedOut),
    signOut: vi.fn(async () => signedOut),
    plans: vi.fn(async () => ({ ok: true as const, data: emptyPlans })),
    connections: vi.fn(async () => ({
      ok: true as const,
      data: emptyConnections,
    })),
    servers: vi.fn(async () => ({ ok: true as const, data: { enabled: true, canBuy: false, waiting: 0, servers: [] } })),
    connect: vi.fn(async () => ({
      ok: true as const,
      data: {
        id: connectionId,
        url: 'https://connect.composio.dev/link/example',
        expiresAt: new Date(Date.now() + 300000).toISOString(),
      },
    })),
    disconnect: vi.fn(async () => ({ ok: true as const, data: null })),
    billing: vi.fn(async () => ({
      ok: true as const,
      data: 'https://code.verboo.ai/pt/plans',
    })),
    open: vi.fn(async () => {}),
    initializeModel: vi.fn(async () => true),
    mcpServers: vi.fn(async () => ({ ok: true as const, data: [] })),
    saveMcpServer: vi.fn(async () => ({
      ok: true as const,
      data: {
        name: 'docs',
        transport: 'streamable-http' as const,
        auth: 'headers' as const,
        oauthSignedIn: false,
        url: 'https://mcp.example.com/mcp',
        headerNames: [],
        command: '',
        args: [],
        envNames: [],
        enabled: true,
        credentialRefs: [],
        createdAt: '2026-11-05T12:00:00Z',
        updatedAt: '2026-11-05T12:00:00Z',
        status: { state: 'connected' as const, toolCount: 0, lastError: '', missing: [] },
      },
    })),
    deleteMcpServer: vi.fn(async () => ({ ok: true as const, data: null })),
    setMcpEnabled: vi.fn(async () => ({
      ok: true as const,
      data: {
        name: 'docs',
        transport: 'streamable-http' as const,
        auth: 'headers' as const,
        oauthSignedIn: false,
        url: 'https://mcp.example.com/mcp',
        headerNames: [],
        command: '',
        args: [],
        envNames: [],
        enabled: false,
        credentialRefs: [],
        createdAt: '2026-11-05T12:00:00Z',
        updatedAt: '2026-11-05T12:00:00Z',
        status: { state: 'disabled' as const, toolCount: 0, lastError: '', missing: [] },
      },
    })),
    signInMcpServer: vi.fn(async () => ({ ok: true as const, data: '' })),
    setMcpToken: vi.fn(async () => ({ ok: true as const, data: undefined as never })),
    signOutMcpServer: vi.fn(async () => ({ ok: true as const, data: undefined as never })),
    probeMcpServer: vi.fn(async () => ({
      ok: true as const,
      data: {
        ok: true,
        stage: null,
        message: null,
        serverName: 'fixture',
        serverVersion: '1.0.0',
        toolNames: [],
        truncated: false,
        durationMs: 5,
      },
    })),
  }
  return { api, model: new ProductModel(api, 30000) }
}
const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

describe('account-bound product presenter', () => {
  it('keeps the last servers through a failed read and drops them with the account', async () => {
    const { api, model } = fixture()
    model.adopt(view('a'))
    await model.loadServers()
    expect(model.state.getSnapshot()).toMatchObject({ servers: { enabled: true }, serversFailed: false })
    vi.mocked(api.servers).mockRejectedValueOnce(new Error('offline'))
    await model.loadServers()
    expect(model.state.getSnapshot()).toMatchObject({ servers: { enabled: true }, serversFailed: true })
    const late = Promise.withResolvers<Awaited<ReturnType<ProductApi['servers']>>>()
    vi.mocked(api.servers).mockReturnValueOnce(late.promise)
    const read = model.loadServers()
    model.adopt(view('b'))
    late.resolve({ ok: true, data: { enabled: true, canBuy: true, waiting: 0, servers: [] } })
    await read
    await settle()
    expect(model.state.getSnapshot()).toMatchObject({ servers: { canBuy: false }, serversFailed: false })
  })

  it('joins a server read in flight only when asked to, and never the one of another account', async () => {
    const { api, model } = fixture()
    model.adopt(view('a'))
    await model.loadServers()
    vi.mocked(api.servers).mockClear()
    type Answer = Awaited<ReturnType<ProductApi['servers']>>
    const answers = Array.from({ length: 3 }, () => Promise.withResolvers<Answer>())
    for (const { promise } of answers) vi.mocked(api.servers).mockReturnValueOnce(promise)
    const answer = (index: number, waiting: number) => {
      answers[index]?.resolve({ ok: true, data: { enabled: true, canBuy: false, waiting, servers: [] } })
      return settle()
    }
    const shown = () => model.state.getSnapshot().servers?.waiting
    void model.loadServers(true)
    void model.loadServers(true)
    expect(api.servers).toHaveBeenCalledTimes(1)
    void model.loadServers()
    expect(api.servers).toHaveBeenCalledTimes(2)
    await answer(1, 2)
    await answer(0, 1)
    expect(shown()).toBe(2)
    void model.loadServers()
    model.adopt(view('b'))
    void model.loadServers(true)
    expect(api.servers).toHaveBeenCalledTimes(4)
    await settle()
    await answer(2, 3)
    expect(shown()).not.toBe(3)
  })

  it('does not repeat account and catalog reads for an unchanged account observation', async () => {
    const { api, model } = fixture()
    model.adopt(view('a'))
    await model.refreshProfile()
    await settle()
    expect(api.profile).toHaveBeenCalledOnce()
    expect(api.plans).toHaveBeenCalledOnce()
    expect(api.connections).toHaveBeenCalledOnce()
    model.adopt(view('a'))
    await settle()
    expect(api.profile).toHaveBeenCalledOnce()
    expect(api.plans).toHaveBeenCalledOnce()
    expect(api.connections).toHaveBeenCalledOnce()
    model.adopt(view('b'))
    await model.refreshProfile()
    expect(api.profile).toHaveBeenCalledTimes(2)
  })

  it('discards a previous account’s late plan and connection responses', async () => {
    const { api, model } = fixture()
    const plans =
      Promise.withResolvers<Awaited<ReturnType<ProductApi['plans']>>>()
    const connections =
      Promise.withResolvers<Awaited<ReturnType<ProductApi['connections']>>>()
    api.plans = vi.fn(() => plans.promise)
    api.connections = vi.fn(() => connections.promise)
    model.adopt(view('a'))
    await model.refreshProfile()
    model.reportActionFailure()
    model.adopt(signedOut)
    plans.resolve({
      ok: true as const,
      data: {
        ...emptyPlans,
        catalog: [
          {
            id: planId,
            name: 'Old private plan',
            description: '',
            priceCents: 100,
            currency: 'USD',
            interval: 'month',
          },
        ],
      },
    })
    connections.resolve({
      ok: true as const,
      data: {
        ...emptyConnections,
        accounts: [
          {
            id: connectionId,
            label: 'Private account',
            toolkit: 'github',
            status: 'connected',
          },
        ],
      },
    })
    await settle()
    expect(model.state.getSnapshot()).toMatchObject({
      profile: null,
      plans: null,
      connections: null,
      actionFailed: null,
    })
  })
  it('allows one read in flight and retains the last valid data on failure', async () => {
    const { api, model } = fixture()
    await model.loadPlans()
    const pending =
      Promise.withResolvers<Awaited<ReturnType<ProductApi['plans']>>>()
    api.plans = vi.fn(() => pending.promise)
    const first = model.loadPlans()
    expect(model.loadPlans()).toBe(first)
    expect(api.plans).toHaveBeenCalledOnce()
    pending.resolve({ ok: false, code: 'request_failed' })
    await first
    expect(model.state.getSnapshot()).toMatchObject({
      plans: emptyPlans,
      plansFailed: true,
      plansFailureReason: 'request_failed',
      loadingPlans: false,
    })
  })
  it('retains connection data and clears the safe failure reason after retry', async () => {
    const { api, model } = fixture()
    await model.loadConnections()
    api.connections = vi.fn(async () => ({ ok: false as const, code: 'signed_out' as const }))
    await model.loadConnections()
    expect(model.state.getSnapshot()).toMatchObject({
      connections: emptyConnections,
      connectionsFailed: true,
      connectionsFailureReason: 'signed_out',
    })
    api.connections = vi.fn(async () => ({ ok: true as const, data: emptyConnections }))
    await model.loadConnections()
    expect(model.state.getSnapshot()).toMatchObject({ connectionsFailed: false, connectionsFailureReason: undefined })
  })
  it('does not expose an exception as a cause for a failed plans read', async () => {
    const { api, model } = fixture()
    api.plans = vi.fn(async () => { throw new Error('private diagnostic') })
    await model.loadPlans()
    expect(model.state.getSnapshot()).toMatchObject({ plansFailed: true, plansFailureReason: 'unexpected' })
  })
  it('does not overwrite a newly signed-in account with a late sign-out reply', async () => {
    const { api, model } = fixture()
    model.adopt(view('a'))
    await model.refreshProfile()
    const pending = Promise.withResolvers<AccountView>()
    api.signOut = () => pending.promise
    const signout = model.signOut()
    model.adopt(view('b'))
    pending.resolve(signedOut)
    await signout
    expect(model.state.getSnapshot().view?.credentialRevision).toBe('b')
  })
  it('keeps a failed disconnect visible and returns an actionable failure', async () => {
    const { api, model } = fixture()
    const data: Connections = {
      ...emptyConnections,
      accounts: [
        {
          id: connectionId,
          label: 'Work',
          toolkit: 'github',
          status: 'connected',
        },
      ],
    }
    api.connections = async () => ({ ok: true as const, data })
    await model.loadConnections()
    api.disconnect = async () => ({ ok: false, code: 'request_failed' })
    expect(await model.disconnect(connectionId)).toBe(false)
    expect(model.state.getSnapshot().connections?.accounts).toHaveLength(1)
    expect(model.state.getSnapshot().feedback).toBeNull()
    api.disconnect = async () => ({ ok: true as const, data: null })
    api.connections = async () => ({
      ok: true as const,
      data: emptyConnections,
    })
    expect(await model.disconnect(connectionId)).toBe(true)
    expect(model.state.getSnapshot().connections?.accounts).toHaveLength(0)
    expect(model.state.getSnapshot().feedback).toBe('disconnectSuccess')
    api.connections = async () => ({ ok: true as const, data })
    await model.loadConnections()
    api.disconnect = async () => ({ ok: false, code: 'request_failed' })
    expect(await model.disconnect(connectionId)).toBe(false)
    expect(model.state.getSnapshot()).toMatchObject({
      feedback: null,
      actionFailed: 'disconnect',
    })
  })
  it('reconciles a created authorization even when opening the browser fails, and reopens without another POST', async () => {
    const { api, model } = fixture()
    api.open = vi.fn(async () => {
      throw new Error('browser closed')
    })
    api.connections = async () => ({
      ok: true as const,
      data: {
        ...emptyConnections,
        accounts: [
          {
            id: connectionId,
            label: 'Work',
            toolkit: 'github',
            status: 'pending',
          },
        ],
      },
    })
    expect(await model.connect('github', 'Work')).toBe(true)
    expect(model.state.getSnapshot()).toMatchObject({
      navigationFailed: true,
      handoff: 'connection',
      authorizationIds: [connectionId],
    })
    api.open = vi.fn(async () => {})
    await model.reopenConnection(connectionId)
    expect(api.connect).toHaveBeenCalledOnce()
    expect(api.open).toHaveBeenCalledOnce()
  })
  it('ends polling after its deadline and only confirms the exact authorization target', async () => {
    const { api, model } = fixture()
    const confirmed = vi.fn()
    api.observeConnectionAuthorization = () => confirmed
    await model.connect('github', 'Work')
    expect(confirmed).not.toHaveBeenCalled()
    expect(model.shouldPoll(Date.now())).toBe(true)
    api.connections = async () => ({
      ok: true as const,
      data: {
        ...emptyConnections,
        accounts: [
          {
            id: 'ca_other' as ConnectionId,
            label: 'Personal',
            toolkit: 'github',
            status: 'connected',
          },
        ],
      },
    })
    await model.loadConnections()
    expect(model.state.getSnapshot().handoff).toBe('connection')
    expect(confirmed).not.toHaveBeenCalled()
    api.connections = async () => ({
      ok: true as const,
      data: {
        ...emptyConnections,
        accounts: [
          {
            id: connectionId,
            label: 'Work',
            toolkit: 'github',
            status: 'connected',
          },
        ],
      },
    })
    await model.loadConnections()
    expect(model.state.getSnapshot().handoff).toBeNull()
    expect(model.state.getSnapshot().feedback).toBe('connectionSuccess')
    await model.loadConnections()
    expect(confirmed).toHaveBeenCalledExactlyOnceWith('github')
    await model.billing(planId, true)
    expect(model.shouldPoll(Date.now() + 30001)).toBe(false)
  })
  it('does not observe an already connected account or a late confirmation after changing account', async () => {
    const { api, model } = fixture()
    const confirmed = vi.fn()
    api.observeConnectionAuthorization = () => confirmed
    const connected: Connections = {
      ...emptyConnections, accounts: [{ id: connectionId, toolkit: 'github', label: 'Work', status: 'connected' }],
    }
    api.connections = async () => ({ ok: true as const, data: connected })
    await model.loadConnections()
    await model.connect('github', 'Work')
    expect(confirmed).not.toHaveBeenCalled()
    model.reset()
    api.connections = async () => ({ ok: true as const, data: emptyConnections })
    await model.connect('github', 'Work')
    const pending = Promise.withResolvers<{ ok: true; data: Connections }>()
    api.connections = () => pending.promise
    const refresh = model.loadConnections()
    model.reset()
    pending.resolve({ ok: true, data: connected })
    await refresh
    expect(confirmed).not.toHaveBeenCalled()
  })
  it('stops observing an expired authorization before the account list confirms it', async () => {
    const { api, model } = fixture()
    const confirmed = vi.fn()
    api.observeConnectionAuthorization = () => confirmed
    await model.connect('github', 'Work')
    const links = model['authorizations'] as Map<string, { observeConnected: (accounts: Connections['accounts']) => boolean }>
    const stale = links.get('github\0Work')?.observeConnected
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 310000)
    try {
      api.connections = async () => ({ ok: true, data: { ...emptyConnections,
        accounts: [{ id: connectionId, toolkit: 'github', label: 'Work', status: 'connected' }] } })
      await model.loadConnections()
      model.reset()
      expect(stale?.([])).toBe(true)
      expect(confirmed).not.toHaveBeenCalled()
    } finally { now.mockRestore() }
  })
  it('reconciles separate pending links after the UI handoff and only accepts a unique label match without an ID', async () => {
    const { api, model } = fixture()
    const confirmed = vi.fn()
    api.observeConnectionAuthorization = () => confirmed
    api.connect = async () => ({
      ok: true, data: { id: null, url: 'https://connect.composio.dev/link/example',
        expiresAt: new Date(Date.now() + 300000).toISOString() },
    })
    await model.loadConnections()
    await model.connect('github', 'Work')
    await model.connect('gmail', 'Personal')
    expect(model.shouldPoll(Date.now() + 30001)).toBe(false)
    const gmail = { id: 'ca_mail' as ConnectionId, label: 'Personal', toolkit: 'gmail', status: 'connected' as const }
    const github = { id: connectionId, label: 'Work', toolkit: 'github', status: 'connected' as const }
    api.connections = async () => ({
      ok: true, data: { ...emptyConnections, accounts: [github, { ...github, id: 'ca_second' as ConnectionId }, gmail] },
    })
    await model.loadConnections()
    expect(confirmed).toHaveBeenCalledExactlyOnceWith('gmail')
    api.connections = async () => ({ ok: true, data: { ...emptyConnections, accounts: [github, gmail] } })
    await model.loadConnections()
    await model.loadConnections()
    expect(confirmed.mock.calls).toEqual([['gmail'], ['github']])
  })
  it('does not infer a purchase from browser navigation or another plan’s update', async () => {
    const { api, model } = fixture()
    await model.loadPlans()
    await model.billing(planId, true)
    expect(model.state.getSnapshot().plans?.subscriptions).toEqual([])
    api.plans = async () => ({
      ok: true as const,
      data: {
        ...emptyPlans,
        subscriptions: [
          {
            id: 'other',
            planId: '00000000-0000-4000-8000-000000000003' as PlanId,
            name: 'Other',
            status: 'active',
            renewsAt: null,
            cancelAtEnd: false,
            canUpgrade: true,
            billing: null,
          },
        ],
      },
    })
    await model.loadPlans()
    expect(model.state.getSnapshot().handoff).toBe('billing')
    await model.billing(null, false)
    expect(model.state.getSnapshot().handoff).toBeNull()
  })
  it('keeps model setup failures separate from account verification and joins retries', async () => {
    const { api, model } = fixture()
    const pending = Promise.withResolvers<boolean>()
    api.initializeModel = vi.fn(() => pending.promise)
    const first = model.initializeModel()
    expect(model.initializeModel()).toBe(first)
    pending.resolve(false)
    await first
    expect(api.initializeModel).toHaveBeenCalledOnce()
    expect(model.state.getSnapshot()).toMatchObject({
      accountFailed: false,
      modelFailed: true,
      initializingModel: false,
    })
  })
})
