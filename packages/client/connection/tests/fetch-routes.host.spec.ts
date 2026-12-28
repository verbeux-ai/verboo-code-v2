import { Context } from '@deepseek-ai/cordis'
import type { PeerScope, Principal } from '@deepseek-ai/dsh-typert-protocol'
import { describe, expect, it, vi } from 'vitest'
import type { BrowserAuth } from '../src/browser-auth.ts'
import { HostConnectionService } from '../src/rpc-host.ts'

async function mounted(): Promise<{
  readonly connection: HostConnectionService
  readonly dispose: () => Promise<void>
}> {
  const ctx = new Context()
  const fiber = ctx.plugin((pluginCtx) => {
    new HostConnectionService(pluginCtx, [], {} as BrowserAuth)
  })
  await fiber.await()
  return {
    connection: ctx.get('connection') as HostConnectionService,
    dispose: () => fiber.dispose(),
  }
}

const GUEST: Principal = { kind: 'test-guest', guest: 'connection' }

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** Test-only non-owner caller shared by the access specs. */
    'test-guest': { readonly kind: 'test-guest'; readonly guest: string }
  }
}

describe('Connection exact Fetch routes', () => {
  it('dispatches owned methods and returns 404 for unclaimed requests', async () => {
    const { connection, dispose: disposeFiber } = await mounted()
    const route = vi.fn(async (request: Request) =>
      Response.json({ query: new URL(request.url).searchParams.get('sessionId') }))
    const dispose = connection.fetch.register({
      path: '/api/session.export',
      methods: ['GET', 'HEAD', 'POST'],
      requestBody: 'streaming',
      fetch: route,
    })
    const shared = connection.createSharedFetchHandler('/api')

    const response = await shared.fetch(new Request(
      'http://host/api/session.export?sessionId=session-1',
    ), connection.browserPeer)
    expect(shared.requestBodyMode({
      method: 'POST', url: new URL('http://host/api/session.export'),
    })).toBe('streaming')
    expect(shared.requestBodyMode({
      method: 'DELETE', url: new URL('http://host/api/session.export'),
    })).toBe('buffered')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ query: 'session-1' })
    expect(route).toHaveBeenCalledOnce()
    const post = await shared.fetch(new Request('http://host/api/session.export', { method: 'POST' }), connection.browserPeer)
    expect(post.status).toBe(200)
    expect(route).toHaveBeenCalledTimes(2)

    await dispose()
    const withdrawn = await shared.fetch(new Request('http://host/api/session.export'), connection.browserPeer)
    expect(withdrawn.status).toBe(404)
    await disposeFiber()
  })

  it('rejects invalid and duplicate registrations', async () => {
    const { connection, dispose: disposeFiber } = await mounted()
    const fetch = async (): Promise<Response> => new Response()

    expect(() => connection.fetch.register({ path: '/outside', methods: ['GET'], requestBody: 'buffered', fetch }))
      .toThrow('invalid exact Fetch route')
    expect(() => connection.fetch.register({ path: '/api/session.export', methods: [], requestBody: 'buffered', fetch }))
      .toThrow('declares no methods')
    expect(() => connection.fetch.register({
      path: '/api/session.export', methods: ['GET', 'GET'], fetch,
      requestBody: 'buffered',
    })).toThrow('repeats a method')
    const dispose = connection.fetch.register({
      path: '/api/session.export', methods: ['GET'], fetch,
      requestBody: 'buffered',
    })
    expect(() => connection.fetch.register({
      path: '/api/session.export', methods: ['HEAD'], fetch,
      requestBody: 'buffered',
    })).toThrow('already registered')
    await dispose()
    expect(() => connection.fetch.register({
      path: '/api/session.export', methods: ['HEAD'], fetch,
      requestBody: 'buffered',
    })).not.toThrow()
    await disposeFiber()
  })

  it('lets one relay answer, pass on, or change the requests of exact routes until it is disposed', async () => {
    const { connection, dispose: disposeFiber } = await mounted()
    const route = vi.fn(async (request: Request) => new Response(`route ${new URL(request.url).search}`))
    connection.fetch.register({ path: '/api/session.export', methods: ['GET'], requestBody: 'buffered', fetch: route })
    const shared = connection.createSharedFetchHandler('/api')
    const answer = async (search: string): Promise<string> =>
      (await shared.fetch(new Request(`http://host/api/session.export${search}`), connection.browserPeer)).text()
    const relay = vi.fn(async (request: Request, next: (request?: Request) => Promise<Response>) => {
      const { search } = new URL(request.url)
      if (search === '?elsewhere') return new Response('relay')
      return search === '?changed' ? next(new Request('http://host/api/session.export?other')) : next()
    })

    const dispose = connection.fetch.relay(relay)
    expect(() => connection.fetch.relay(relay)).toThrow('already have a relay')
    expect(await answer('?elsewhere')).toBe('relay')
    expect(route).not.toHaveBeenCalled()
    expect(await answer('?here')).toBe('route ?here')
    expect(await answer('?changed')).toBe('route ?other')
    expect(relay).toHaveBeenCalledTimes(3)

    const guest = connection.createPeer({ principal: GUEST })
    expect((await shared.fetch(new Request('http://host/api/session.export?elsewhere'), guest)).status).toBe(403)
    expect((await shared.fetch(new Request('http://host/api/unknown'), connection.browserPeer)).status).toBe(404)
    expect(relay).toHaveBeenCalledTimes(3)

    await dispose()
    expect(await answer('?elsewhere')).toBe('route ?elsewhere')
    await disposeFiber()
  })

  it('withdraws a relay with the plugin that registered it', async () => {
    const ctx = new Context()
    const provider = ctx.plugin((pluginCtx) => { new HostConnectionService(pluginCtx, [], {} as BrowserAuth) })
    await provider.await()
    const connection = ctx.get('connection') as HostConnectionService
    connection.fetch.register({
      path: '/api/session.export', methods: ['GET'], requestBody: 'buffered', fetch: () => Promise.resolve(new Response('route')),
    })
    const shared = connection.createSharedFetchHandler('/api')
    const answer = async () => (await shared.fetch(new Request('http://host/api/session.export'), connection.browserPeer)).text()
    const consumer = ctx.plugin({
      inject: ['connection'],
      apply: (consumerCtx: Context) => { consumerCtx.connection.fetch.relay(() => Promise.resolve(new Response('relay'))) },
    })
    await consumer.await()
    expect(await answer()).toBe('relay')
    await consumer.dispose()
    expect(await answer()).toBe('route')
    await provider.dispose()
  })

  it('refuses exact routes to non-owner Peers while the RPC interceptor still receives them', async () => {
    const { connection, dispose: disposeFiber } = await mounted()
    const route = vi.fn(async () => new Response('route'))
    const disposeRoute = connection.fetch.register({
      path: '/api/session.export', methods: ['GET'], requestBody: 'buffered', fetch: route,
    })
    const peers: PeerScope[] = []
    const disposeInterceptor = connection.rpc.intercept('/api', () => true, async (_endpoint, _payload, _signal, peer) => {
      peers.push(peer)
      return { ok: true, value: null }
    })
    const guest = connection.createPeer({ principal: GUEST })
    const shared = connection.createSharedFetchHandler('/api')

    const refused = await shared.fetch(new Request('http://host/api/session.export'), guest)
    expect(refused.status).toBe(403)
    expect(route).not.toHaveBeenCalled()
    expect((await shared.fetch(new Request('http://host/api/session.export'), connection.browserPeer)).status).toBe(200)

    const rpc = await shared.fetch(new Request('http://host/api/goals/get', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'rpc-1', method: 'goals/get', payload: { args: {} } }),
    }), guest)
    expect(rpc.status).toBe(200)
    expect(peers).toEqual([guest])
    await disposeInterceptor()
    await disposeRoute()
    await disposeFiber()
  })
})

describe('Connection in-process Peers', () => {
  it('creates independent Peers that keep their principal and leave with the reading Context', async () => {
    const { connection, dispose } = await mounted()
    const first = connection.createPeer({ principal: GUEST })
    const second = connection.createPeer({ principal: GUEST })
    const owner = connection.createPeer({ principal: { kind: 'owner' } })
    expect(new Set([first.id, second.id, owner.id, connection.browserPeer.id]).size).toBe(4)
    expect(first.principal).toBe(GUEST)
    expect(owner.principal).toEqual({ kind: 'owner' })
    expect(first.ctx).not.toBe(second.ctx)

    const released = vi.fn()
    first.ctx.effect(() => released, 'first Peer registration')
    await first.dispose()
    expect(released).toHaveBeenCalledOnce()
    expect(() => first.ctx.effect(() => () => {})).toThrow()
    // Disposing one Peer leaves the others usable.
    expect(() => second.ctx.effect(() => () => {})()).not.toThrow()

    await dispose()
  })

  it('disposes a created Peer with the plugin that read the Connection', async () => {
    const ctx = new Context()
    const provider = ctx.plugin((pluginCtx) => { new HostConnectionService(pluginCtx, [], {} as BrowserAuth) })
    await provider.await()
    let created: PeerScope | undefined
    const consumer = ctx.plugin({
      inject: ['connection'],
      apply: (consumerCtx: Context) => { created = consumerCtx.connection.createPeer({ principal: GUEST }) },
    })
    await consumer.await()
    const lingering = vi.fn()
    created!.ctx.effect(() => lingering, 'consumer Peer registration')
    await consumer.dispose()
    expect(lingering).toHaveBeenCalledOnce()
    expect(() => created!.ctx.effect(() => () => {})).toThrow()
    await provider.dispose()
  })
})
