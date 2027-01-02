/** The way to the engine of a customer server, over real TLS 1.3 connections of this computer. */
import { once } from 'node:events'
import type { ServerResponse } from 'node:http'
import { Readable, type Duplex } from 'node:stream'
import { text } from 'node:stream/consumers'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { WebSocket } from 'ws'
import { CloudLink, CloudUnreachable } from '../src/cloud-link.ts'
import type { ServerConnection } from '../src/vps-connection.ts'
import { answer, replaceCertificate, serveCloud, type CloudRoutes } from './server-fixture.ts'

const signal = new AbortController().signal
const rejected = { error: 'session_rejected' }
const unreachable = (state: CloudUnreachable['state'] = 'server_unreachable') => new CloudUnreachable(state)
const first = 'Bearer fixture-session-of-login-1'
const second = 'Bearer fixture-session-of-login-2'
const entering = 'POST /v1/cloud/session Bearer fixture.ticket'

afterEach(() => { vi.useRealTimers() })

async function fixture(routes: Partial<CloudRoutes> = {}, change: Partial<ServerConnection> = {}) {
  const cloud = await serveCloud(routes)
  const connection = vi.fn(async (_signal: AbortSignal) => ({ ...cloud.server, ...change }))
  const link = new CloudLink(connection)
  onTestFinished(() => { link.close() })
  return { ...cloud, connection, link }
}

/** Refuse the first requests of a server that lost its sessions. */
function forgetful(times: number, then: (response: ServerResponse) => void) {
  let left = times
  return (_request: unknown, response: ServerResponse) => {
    if (left-- > 0) answer(response, 401, rejected)
    else then(response)
  }
}

function refuseUpgrade(socket: Duplex, status: number, body: string): boolean {
  socket.end(`HTTP/1.1 ${String(status)} Refused\r\ncontent-length: ${String(body.length)}\r\nconnection: close\r\n\r\n${body}`)
  return true
}

/** One accepted WebSocket with the messages it received. */
async function streaming(routes: Partial<CloudRoutes> = {}) {
  const accepted = Promise.withResolvers<{ socket: WebSocket; carrier: Duplex }>()
  const f = await fixture({ stream: (socket, carrier) => { accepted.resolve({ socket, carrier }) }, ...routes })
  const streams = await f.link.streams()
  const { socket, carrier } = await accepted.promise
  const received: Record<string, unknown>[] = []
  const changed = vi.fn()
  socket.on('message', (data: Buffer) => {
    received.push(JSON.parse(data.toString('utf8')) as Record<string, unknown>)
    changed()
  })
  const say = (message: object) => { socket.send(JSON.stringify(message)) }
  /** Wait for the opening message of the stream that was asked for last. */
  const opened = async () => {
    const at = () => received.filter(({ type }) => type === 'open').at(-1)
    await vi.waitFor(() => { expect(at()).toBeDefined() })
    return at()?.['streamId'] as string
  }
  return { ...f, streams, socket, carrier, received, say, opened }
}

describe('calls to the engine', () => {
  it('enter once with a ticket and share the session', async () => {
    const bodies: unknown[] = []
    const f = await fixture({ engine: async (request, response) => {
      bodies.push(JSON.parse(await text(request)))
      answer(response, 200, { result: { ok: true, value: request.url } })
    } })
    expect(await Promise.all([f.link.call('session/state', { args: { a: 'olá' } }, signal), f.link.call('job/list', {}, signal)])).toEqual([
      { ok: true, value: '/v1/cloud/app/api/session/state' }, { ok: true, value: '/v1/cloud/app/api/job/list' },
    ])
    expect(f.requests.toSorted()).toEqual([
      `POST /v1/cloud/app/api/job/list ${first}`, `POST /v1/cloud/app/api/session/state ${first}`, entering,
    ])
    expect(bodies).toContainEqual({
      type: 'client-request', rpcId: expect.any(String) as string, method: 'session/state', payload: { args: { a: 'olá' } },
    })
    expect(await f.link.access(false)).toEqual({
      address: f.server.address, fingerprint: f.server.fingerprint, token: 'fixture-session-of-login-1',
    })
  })

  it('return the refusals of the engine and the files of its answers', async () => {
    const refused = { ok: false, error: { code: 'session/not-found', message: 'gone', details: { id: 'a' } } }
    const multipart = async (response: ServerResponse, metadata: object, files: Record<string, string> = {}) => {
      const form = new FormData()
      form.set('metadata', JSON.stringify(metadata))
      for (const [name, value] of Object.entries(files)) form.set(name, new Blob([value]))
      const encoded = new Response(form)
      response.writeHead(200, { 'content-type': encoded.headers.get('content-type') ?? '' }).end(Buffer.from(await encoded.arrayBuffer()))
    }
    const f = await fixture({ engine: (request, response) => {
      if (request.url?.endsWith('refused') === true) {
        answer(response, 200, { result: refused })
        return
      }
      if (request.url?.endsWith('parts') === true) return multipart(response, { result: refused })
      return multipart(response, { result: { ok: true, value: { data: null } }, attachments: [{ path: ['data', 0], part: 'one' }] }, { one: 'bytes' })
    } })
    expect(await f.link.call('a/refused', {}, signal)).toEqual(refused)
    expect(await f.link.call('a/parts', {}, signal)).toEqual(refused)
    expect(await f.link.call('a/file', {}, signal)).toEqual({
      ok: true, value: { data: null }, attachments: [{ path: ['data', 0], bytes: new Uint8Array(Buffer.from('bytes')) }],
    })
  })

  it.each<[string, (response: ServerResponse) => void]>([
    ['another status', (response) => { answer(response, 500, 'broken') }],
    ['no type and no JSON', (response) => { response.writeHead(200).end('<html>') }],
    ['another shape', (response) => { answer(response, 200, { ok: true }) }],
    ['half of an answer', (response) => { response.writeHead(200, { 'content-length': '100' }).write('{', () => { response.destroy() }) }],
    ['parts without their description', (response) => {
      response.writeHead(200, { 'content-type': 'multipart/form-data; boundary=x' }).end('--x--\r\n')
    }],
    ['nothing at all', (response) => { response.destroy() }],
    ['its own refusal of a login', (response) => { answer(response, 401, { error: 'engine_login', message: 'x'.repeat(200) }) }],
    ['a short refusal of its own', (response) => { answer(response, 401, { error: 'engine_login' }) }],
    ['half of a refusal', (response) => { response.writeHead(401, { 'content-length': '40' }).write('{', () => { response.destroy() }) }],
  ])('do not trust %s', async (_case, reply) => {
    const f = await fixture({ engine: (_request, response) => { reply(response) } })
    await expect(f.link.call('session/state', {}, signal)).rejects.toEqual(unreachable())
    expect(f.requests.filter(request => request === entering)).toHaveLength(1)
  })

  it('enter again when the server lost the session, but only once', async () => {
    const f = await fixture({ engine: forgetful(1, (response) => { answer(response, 200, { result: { ok: true } }) }) })
    expect(await f.link.call('session/state', {}, signal)).toEqual({ ok: true, value: undefined })
    expect(f.requests).toEqual([
      entering, `POST /v1/cloud/app/api/session/state ${first}`, entering, `POST /v1/cloud/app/api/session/state ${second}`,
    ])
    const lost = await fixture({ engine: forgetful(Infinity, () => undefined) })
    await expect(lost.link.call('session/state', {}, signal)).rejects.toEqual(unreachable())
    expect(lost.requests).toHaveLength(4)
  })

  it('share the new session when the server refused several at once', async () => {
    const both = Promise.withResolvers<undefined>()
    let refused = 0
    const f = await fixture({ engine: async (request, response) => {
      if (request.headers.authorization === first) {
        if (++refused === 2) both.resolve(undefined)
        await both.promise
        answer(response, 401, rejected)
      } else answer(response, 200, { result: { ok: true, value: 'done' } })
    } })
    expect(await Promise.all([f.link.call('job/list', {}, signal), f.link.call('job/list', {}, signal)]))
      .toEqual([{ ok: true, value: 'done' }, { ok: true, value: 'done' }])
    expect(f.requests.filter(request => request === entering)).toHaveLength(2)
  })

  it('end with their caller', async () => {
    const f = await fixture({ engine: () => undefined })
    const caller = new AbortController()
    const waiting = f.link.call('session/state', {}, caller.signal)
    await vi.waitFor(() => { expect(f.requests).toHaveLength(2) })
    caller.abort()
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('send nothing to a machine that took the place of the server', async () => {
    const f = await fixture()
    await f.link.access(false)
    replaceCertificate(f.https)
    expect(await f.link.state(signal)).toBe('server_unverified')
    await expect(f.link.call('session/state', {}, signal)).rejects.toEqual(unreachable())
    expect(f.requests).toEqual([entering])
  })
})

describe('the session of a server', () => {
  it.each<[CloudUnreachable['state'], Partial<CloudRoutes>, Partial<ServerConnection>?]>([
    ['server_suspended', { session: (_request, response) => { answer(response, 403, { error: 'server_suspended' }) } }],
    ['unavailable', { session: (_request, response) => { answer(response, 404, 'not found') } }],
    ['server_unreachable', { session: (_request, response) => { answer(response, 200, { session: 'short' }) } }],
    ['server_unreachable', { session: (_request, response) => { response.destroy() } }],
    ['server_unverified', {}, { fingerprint: '0'.repeat(64) }],
  ])('tells %s to everyone who asks within five seconds', async (state, routes, change) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const f = await fixture(routes, change)
    expect(await f.link.state(signal)).toBe(state)
    await expect(f.link.call('session/state', {}, signal)).rejects.toEqual(unreachable(state))
    await expect(f.link.streams()).rejects.toEqual(unreachable(state))
    await expect(f.link.fetch(new Request('http://localhost/api/file'))).rejects.toEqual(unreachable(state))
    await expect(f.link.access(false)).rejects.toEqual(unreachable(state))
    expect(f.connection).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(5_000)
    await f.link.state(signal)
    expect(f.connection).toHaveBeenCalledTimes(2)
  })

  it('is asked for again later when the account refuses the ticket', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const f = await fixture()
    f.connection.mockRejectedValueOnce(new Error('signed out'))
    await expect(f.link.state(signal)).rejects.toThrow('signed out')
    await expect(f.link.call('session/state', {}, signal)).rejects.toThrow('signed out')
    vi.advanceTimersByTime(5_000)
    expect(await f.link.state(signal)).toBe('ready')
  })

  it('is replaced before it ends, when refused, and with another login', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const f = await fixture()
    const token = async (refused = false) => (await f.link.access(refused)).token.at(-1)
    expect(await token()).toBe('1')
    vi.advanceTimersByTime(11 * 60 * 60_000 - 1)
    expect(await token()).toBe('1')
    vi.advanceTimersByTime(1)
    expect(await token()).toBe('2')
    expect(await token(true)).toBe('3')
    f.link.reset()
    expect(await token()).toBe('4')
  })

  it.each<[string, Partial<CloudRoutes>, number]>([
    ['starting', { status: (_request, response) => { answer(response, 200, { state: 'starting' }) } }, 2],
    ['ready', { status: forgetful(1, (response) => { answer(response, 200, { state: 'ready' }) }) }, 4],
    ['server_unreachable', { status: forgetful(2, () => undefined) }, 4],
    ['server_suspended', { status: (_request, response) => { answer(response, 403, {}) } }, 2],
    ['server_unreachable', { status: (_request, response) => { answer(response, 200, { state: 'a-later-state' }) } }, 2],
    ['server_unreachable', { status: (_request, response) => { response.destroy() } }, 2],
  ])('reads %s from the server', async (state, routes, requests) => {
    const f = await fixture(routes)
    expect(await f.link.state(signal)).toBe(state)
    expect(f.requests).toHaveLength(requests)
  })
})

describe('requests of exact routes', () => {
  it('carry the body, and answer without what could run as a page of this computer', async () => {
    const seen: string[] = []
    const f = await fixture({ engine: async (request, response) => {
      seen.push(`${String(request.headers['content-type'])} ${await text(request)}`)
      response.writeHead(206, {
        'content-type': 'image/png', 'content-range': 'bytes 0-3/9', 'set-cookie': 'a=b', 'content-security-policy': 'default-src *',
      }).end('oito')
    } })
    const answered = await f.link.fetch(new Request('http://localhost/api/file?path=%2Froot%2Fa.png'))
    expect([answered.status, await answered.text(), Object.fromEntries(answered.headers)]).toEqual([206, 'oito', {
      'content-type': 'image/png', 'content-range': 'bytes 0-3/9', 'x-content-type-options': 'nosniff',
      'content-security-policy': 'sandbox', 'cache-control': 'no-store',
    }])
    await f.link.fetch(new Request('http://localhost/api/upload', { method: 'POST', body: 'olá', headers: { 'content-type': 'text/csv' } }))
    expect(f.requests).toEqual([
      entering, `GET /v1/cloud/app/api/file?path=%2Froot%2Fa.png ${first}`, `POST /v1/cloud/app/api/upload ${first}`,
    ])
    expect(seen).toEqual(['application/octet-stream ', 'text/csv olá'])
  })

  it('are not sent again when the server lost the session, but the next one enters with a new session', async () => {
    const f = await fixture({ engine: forgetful(1, (response) => { response.end('image') }) })
    const media = () => f.link.fetch(new Request('http://localhost/api/media'))
    expect((await media()).status).toBe(401)
    expect(await (await media()).text()).toBe('image')
    expect(f.requests).toEqual([entering, `GET /v1/cloud/app/api/media ${first}`, entering, `GET /v1/cloud/app/api/media ${second}`])
  })

  it('end with their caller, their body or their connection', async () => {
    const f = await fixture({ engine: (request, response) => { if (request.url?.endsWith('drops') === true) response.destroy() } })
    const caller = new AbortController()
    const aborted = f.link.fetch(new Request('http://localhost/api/waits', { signal: caller.signal }))
    await vi.waitFor(() => { expect(f.requests).toHaveLength(2) })
    caller.abort()
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' })
    await expect(f.link.fetch(new Request('http://localhost/api/drops'))).rejects.toEqual(unreachable())
    const body = new ReadableStream({ pull: () => Promise.reject(new Error('the page went away')) })
    await expect(f.link.fetch(new Request('http://localhost/api/upload', { method: 'POST', body, duplex: 'half' } as RequestInit))).rejects.toEqual(unreachable())
  })
})

describe('streams of the engine', () => {
  it('share one connection and end with the engine', async () => {
    const f = await streaming()
    expect(f.requests).toEqual([entering, `GET /v1/cloud/app/api/remote.mux ${first}`])
    const one = f.streams.open('session/follow', { args: { id: 'a' } }, signal)
    const item = one.next()
    const streamId = await f.opened()
    expect(f.received).toEqual([{ type: 'open', streamId, endpoint: 'session/follow', payload: { args: { id: 'a' } } }])
    f.say({ type: 'item', streamId: 'another', value: 0 })
    f.say({ type: 'item', streamId, value: { text: 'olá' } })
    expect(await item).toEqual({ done: false, value: { text: 'olá' } })
    f.say({ type: 'end', streamId })
    expect(await one.next()).toEqual({ done: true, value: undefined })

    const refused = f.streams.open('session/follow', {}, signal).next()
    const failure = { code: 'session/not-found', message: 'gone', details: { id: 'a' } }
    f.received.length = 0
    f.say({ type: 'error', streamId: await f.opened(), error: failure })
    await expect(refused).rejects.toSatisfy(error => error instanceof RemoteError && error.code === 'session/not-found' && error.message === 'gone')
    expect(f.received.map(({ type }) => type)).toEqual(['open'])
  })

  it('send what the caller writes until either side ends', async () => {
    const f = await streaming()
    const written = f.streams.open('terminal/attach', {}, signal, (async function* () { yield await Promise.resolve('ls') })()).next()
    const streamId = await f.opened()
    await vi.waitFor(() => { expect(f.received.slice(1)).toEqual([{ type: 'item', streamId, value: 'ls' }, { type: 'end', streamId }]) })
    f.say({ type: 'end', streamId })
    await written

    for (const ends of ['item', 'nothing', 'failure'] as const) {
      f.received.length = 0
      const more = Promise.withResolvers<undefined>()
      const consumed = Promise.withResolvers<undefined>()
      const uplink = (async function* () {
        try {
          await more.promise
          if (ends === 'item') yield 'late'
          if (ends === 'failure') throw new Error('the page went away')
        } finally {
          consumed.resolve(undefined)
        }
      })()
      const stream = f.streams.open('terminal/attach', {}, signal, uplink).next()
      f.say({ type: 'end', streamId: await f.opened() })
      await stream
      more.resolve(undefined)
      await consumed.promise
      expect(f.received.map(({ type }) => type)).toEqual(['open'])
    }
  })

  it('are cancelled there when the caller leaves', async () => {
    const f = await streaming()
    const caller = new AbortController()
    const waiting = f.streams.open('session/follow', {}, caller.signal).next()
    const streamId = await f.opened()
    caller.abort()
    expect(await waiting).toEqual({ done: true, value: undefined })
    await vi.waitFor(() => { expect(f.received.at(-1)).toEqual({ type: 'cancel', streamId }) })
    await expect(f.streams.open('session/follow', {}, caller.signal).next()).rejects.toMatchObject({ name: 'AbortError' })
    expect(f.received).toHaveLength(2)

    const writer = new AbortController()
    const uplink = (async function* () {
      writer.abort()
      yield await Promise.resolve('late')
    })()
    expect(await f.streams.open('terminal/attach', {}, writer.signal, uplink).next()).toEqual({ done: true, value: undefined })
    await vi.waitFor(() => { expect(f.received.slice(2).map(({ type }) => type)).toEqual(['open', 'cancel']) })
  })

  it.each<[string, (f: Awaited<ReturnType<typeof streaming>>) => void]>([
    ['the server drops it', (f) => { f.socket.terminate() }],
    ['a message is malformed', (f) => { f.socket.send('{') }],
    ['a frame is malformed', (f) => { f.carrier.write(Buffer.from([0xf1, 0x00])) }],
    ['this computer gives it up', (f) => { f.streams.close() }],
  ])('fail together with waiting calls when %s', async (_case, breaks) => {
    const f = await streaming({ engine: () => undefined })
    const stream = f.streams.open('session/follow', {}, signal).next()
    await f.opened()
    const call = f.link.call('session/wait', {}, signal)
    await vi.waitFor(() => { expect(f.requests).toHaveLength(3) })
    expect(f.streams.alive).toBe(true)
    breaks(f)
    await expect(stream).rejects.toEqual(unreachable())
    await expect(call).rejects.toEqual(unreachable())
    await f.streams.closed
    expect(f.streams.alive).toBe(false)
    await expect(f.streams.open('session/follow', {}, signal).next()).rejects.toEqual(unreachable())
  })

  it('fail when the server is silent for twelve seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const f = await streaming()
    vi.advanceTimersByTime(11_999)
    f.socket.ping()
    await once(f.socket, 'pong')
    vi.advanceTimersByTime(11_999)
    expect(f.streams.alive).toBe(true)
    vi.advanceTimersByTime(1)
    await f.streams.closed
  })

  it('open again with a new session, and not at all when refused', async () => {
    let refusals = 0
    const f = await fixture({ refuse: socket => refusals++ === 0 && refuseUpgrade(socket, 401, JSON.stringify(rejected)) })
    expect((await f.link.streams()).alive).toBe(true)
    expect(f.requests).toEqual([
      entering, `GET /v1/cloud/app/api/remote.mux ${first}`, entering, `GET /v1/cloud/app/api/remote.mux ${second}`,
    ])
    const closed = Promise.withResolvers<undefined>()
    const refused = await fixture({ refuse: (socket) => {
      socket.once('close', () => { closed.resolve(undefined) })
      return socket.write('HTTP/1.1 503 Refused\r\ncontent-length: 9\r\n\r\n')
    } })
    await expect(refused.link.streams()).rejects.toEqual(unreachable())
    await closed.promise
    const dropped = await fixture({ refuse: (socket) => {
      socket.destroy()
      return true
    } })
    await expect(dropped.link.streams()).rejects.toEqual(unreachable())
  })
})

describe('the ChatGPT account', () => {
  const access = { accessToken: 'token', accountId: 'acc-1', planType: 'plus', expiresAt: Date.UTC(2026, 11, 30) }

  it('is given and taken back as the server reads it, also after it lost its sessions', async () => {
    const bodies: string[] = []
    const refuse = forgetful(1, (response) => { response.writeHead(204).end() })
    const f = await fixture({ account: async (request, response) => {
      bodies.push(await text(request))
      refuse(request, response)
    } })
    await f.link.account('this-computer', access)
    await f.link.account('this-computer', { accessToken: 'other', accountId: 'acc-2', expiresAt: 0 })
    await f.link.account('this-computer', null)
    expect(f.requests).toEqual([
      entering, `PUT /v1/cloud/chatgpt/this-computer ${first}`, entering, `PUT /v1/cloud/chatgpt/this-computer ${second}`,
      `PUT /v1/cloud/chatgpt/this-computer ${second}`, `DELETE /v1/cloud/chatgpt/this-computer ${second}`,
    ])
    const sent = '{"token":"token","account":"acc-1","plan":"plus","expiresAt":"2026-12-30T00:00:00.000Z"}'
    expect(bodies).toEqual([sent, sent, '{"token":"other","account":"acc-2","expiresAt":"1970-01-01T00:00:00.000Z"}', ''])
  })

  it('does not matter to a server from before it, and is reported when another one refuses it', async () => {
    const f = await fixture({ account: (_request, response) => { answer(response, 404, 'page not found') } })
    await f.link.account('this-computer', access)
    const refusing = await fixture({ account: (_request, response) => { answer(response, 400, { error: 'account_invalid' }) } })
    const refused = refusing.link.account('this-computer', access)
    await expect(refused).rejects.toThrow('the server answered 400 about the ChatGPT account')
    await expect(refused).rejects.not.toBeInstanceOf(CloudUnreachable)
  })

  it('waits for a server that does not answer', async () => {
    const suspended = await fixture({ account: (_request, response) => { answer(response, 403, { error: 'suspended' }) } })
    await expect(suspended.link.account('this-computer', access)).rejects.toEqual(unreachable('server_suspended'))
    const gone = await fixture({ account: (_request, response) => { response.destroy() } })
    await expect(gone.link.account('this-computer', null)).rejects.toEqual(unreachable())
  })
})

it('the server learns the language of this computer with the session, and again when it changes', async () => {
  const told: string[] = []
  const f = await fixture({
    session: (request, response) => {
      const parts: Buffer[] = []
      request.on('data', (part: Buffer) => { parts.push(part) })
      request.on('end', () => {
        told.push(Buffer.concat(parts).toString('utf8'))
        answer(response, 200, { session: `fixture-session-of-login-${String(told.length)}` })
      })
    },
  })
  let device = ''
  const link = new CloudLink(f.connection, () => device)
  onTestFinished(() => { link.close() })
  const { signal } = new AbortController()
  await link.state(signal)
  device = '{"languages":["pt-BR"],"timeZone":"America/Sao_Paulo"}'
  await link.state(signal)
  await link.state(signal)
  expect(told).toEqual(['', device])
})

describe('what this computer lends', () => {
  const servers = [{ name: 'docs', url: 'https://docs.example/mcp' }]
  const bundle = (text: string) => ({ revision: 'r1', archive: Readable.from([text]) })

  it('replaces the MCP servers and the skills, and tells which skills are there', async () => {
    const received: string[] = []
    const f = await fixture({ engine: async (request, response) => {
      received.push(`${String(request.method)} ${String(request.url)} ${await text(request)}`)
      if (request.url === '/v1/cloud/mcp/this-computer') answer(response, 200, { servers: [] })
      else if (request.method === 'GET') answer(response, 200, { skills: { 'this-computer': 'r1' } })
      else response.writeHead(204).end()
    } })
    await f.link.mcp('this-computer', servers as never)
    await f.link.skills('this-computer', bundle('archive'))
    await f.link.skills('this-computer', null)
    expect(await f.link.skillsOf('this-computer')).toBe('r1')
    expect(await f.link.skillsOf('other-computer')).toBe('')
    expect(received).toEqual([
      `PUT /v1/cloud/mcp/this-computer ${JSON.stringify({ servers })}`, 'PUT /v1/cloud/skills/this-computer?revision=r1 archive',
      'DELETE /v1/cloud/skills/this-computer ', 'GET /v1/cloud/skills ', 'GET /v1/cloud/skills ',
    ])
  })

  it('does not matter to a server from before it', async () => {
    const f = await fixture({ engine: (_request, response) => { answer(response, 404, 'page not found') } })
    await f.link.mcp('this-computer', [])
    await f.link.skills('this-computer', bundle('archive'))
    expect(await f.link.skillsOf('this-computer')).toBeUndefined()
    expect(await f.link.away()).toBeUndefined()
  })

  it('is reported when the server refuses it, and waits for one that does not answer', async () => {
    const f = await fixture({ engine: (_request, response) => { answer(response, 502, {}) } })
    await expect(f.link.mcp('this-computer', [])).rejects.toThrow('the server answered 502 about the MCP servers')
    await expect(f.link.skills('this-computer', null)).rejects.toThrow('the server answered 502 about the skills')
    await expect(f.link.away()).rejects.toThrow('the server answered 502 about the absence')
    const lost = await fixture({ engine: (_request, response) => { answer(response, 401, rejected) } })
    await expect(lost.link.skills('this-computer', bundle('archive'))).rejects.toEqual(unreachable())
    const suspended = await fixture({ engine: (_request, response) => { answer(response, 403, {}) } })
    await expect(suspended.link.mcp('this-computer', [])).rejects.toEqual(unreachable('server_suspended'))
  })
})

describe('the browser of the server', () => {
  it('says whether it can be used', async () => {
    const state = async (status: number, body: unknown) => {
      const f = await fixture({ engine: (_request, response) => { answer(response, status, body) } })
      return f.link.browserState(signal)
    }
    expect(await state(200, { state: 'unavailable' })).toBe('unavailable')
    expect(await state(403, {})).toBe('lost')
    const old = await fixture({ session: (_request, response) => { answer(response, 404, 'page not found') } })
    expect(await old.link.browserState(signal)).toBe('unavailable')
  })

  it('opens a connection of its own with everything that came with the answer', async () => {
    const f = await fixture({ refuse: (socket) => {
      socket.on('error', () => undefined)
      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: verboo-browser\r\n\r\nfirst')
      return true
    } })
    const socket = await f.link.upgrade('/v1/cloud/browser/talk/watch', 'verboo-browser', signal)
    onTestFinished(() => { socket.destroy() })
    const [part] = await once(socket, 'data') as [Buffer]
    expect(part.toString('utf8')).toBe('first')
  })

  it('cannot be reached without the server, and says so', async () => {
    const open = (link: CloudLink) => link.upgrade('/v1/cloud/browser/talk/watch', 'verboo-browser', signal)
    const suspended = await fixture({ session: (_request, response) => { answer(response, 403, { error: 'suspended' }) } })
    await expect(open(suspended.link)).rejects.toEqual(unreachable('server_suspended'))
    const old = await fixture({ session: (_request, response) => { answer(response, 404, 'page not found') } })
    await expect(open(old.link)).rejects.toEqual(unreachable())
    const dropped = await fixture({ refuse: (socket) => { socket.destroy(); return true } })
    await expect(open(dropped.link)).rejects.toEqual(unreachable())
    const moved = await fixture()
    await moved.link.state(signal)
    await new Promise<void>((resolve) => { moved.https.close(() => { resolve() }); moved.https.closeAllConnections() })
    await expect(open(moved.link)).rejects.toEqual(unreachable())
  })

  it('takes what goes to its vault', async () => {
    const seen: string[] = []
    const f = await fixture({ engine: async (request, response) => {
      seen.push(`${String(request.method)} ${String(request.url)} ${await text(request)}`)
      answer(response, 200, { items: [] })
    } })
    expect(await f.link.vault('POST', '', '{"items":[]}', signal)).toEqual({ status: 200, text: '{"items":[]}' })
    expect(seen).toEqual(['POST /v1/cloud/vault {"items":[]}'])
  })
})
