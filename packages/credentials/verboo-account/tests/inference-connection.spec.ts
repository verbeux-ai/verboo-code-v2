/** Model requests travel over HTTP/1.1, through the user's proxy, compressed when the router accepts it. */
import { createServer } from 'node:http'
import { createSecureServer } from 'node:http2'
import { connect, type AddressInfo, type Server, type Socket } from 'node:net'
import { setImmediate } from 'node:timers/promises'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import zlib from 'node:zlib'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { generate } from 'selfsigned'
import { Agent, fetch as undiciFetch } from 'undici'
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { classifyAccountFetchFailure, connectionInterrupted, connectUnavailable } from '../src/account-transport.ts'
import { inferenceConnection } from '../src/inference-connection.ts'

const { cert, private: key } = generate([{ name: 'commonName', value: 'localhost' }], {
  keySize: 2048, algorithm: 'sha256', extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }] }],
})
const trusted = getCACertificates('default')
beforeAll(() => { setDefaultCACertificates([...trusted, cert]) })
afterAll(() => { setDefaultCACertificates(trusted) })

/** Listen on this computer until the test finishes. */
async function listen(server: Server): Promise<number> {
  const sockets = new Set<Socket>()
  server.on('connection', (socket: Socket) => {
    sockets.add(socket)
    socket.once('close', () => { sockets.delete(socket) })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  onTestFinished(() => new Promise<void>((resolve) => {
    server.close(() => { resolve() })
    for (const socket of sockets) socket.destroy()
  }))
  return (server.address() as AddressInfo).port
}

/** A router that offers HTTP/2 first and HTTP/1.1 second, and holds its answers while `gate` is pending. */
async function router(gate: Promise<unknown> = Promise.resolve()) {
  const requests: { version: string; bytes: number }[] = []
  const connections = { opened: 0, closed: 0 }
  const server = createSecureServer({ cert, key, allowHTTP1: true }, (request, response) => {
    let bytes = 0
    request.on('data', (chunk: Buffer) => { bytes += chunk.length })
    request.on('end', () => {
      requests.push({ version: request.httpVersion, bytes })
      response.write('first ')
      void gate.then(() => { response.end('last') })
    })
  })
  server.on('secureConnection', (socket: Socket) => {
    connections.opened += 1
    socket.once('close', () => { connections.closed += 1 })
  })
  return { url: `https://localhost:${String(await listen(server))}/v1/chat/completions`, requests, connections }
}

const uncompressed = { enabled: false, onRefused: () => {} }
const environment = (values: Record<string, string> = {}) => createLaunchEnvironmentSnapshot([{ source: 'process', values }])

it('sends large requests over one reused HTTP/1.1 connection to a server that prefers HTTP/2', async () => {
  const server = await router()
  // A client that accepts both versions is the comparison: it picks HTTP/2 on the same server.
  const either = new Agent({ allowH2: true })
  onTestFinished(() => either.destroy())
  await (await undiciFetch(server.url, { method: 'POST', body: 'x', dispatcher: either })).text()
  expect(server.requests.pop()).toEqual({ version: '2.0', bytes: 1 })
  server.connections.opened = 0

  const connection = inferenceConnection(environment(), uncompressed)
  onTestFinished(connection.close)
  const body = 'x'.repeat(3_000_000)
  for (let turn = 0; turn < 2; turn += 1) {
    const response = await connection.fetch(server.url, { method: 'POST', body })
    expect(await response.text()).toBe('first last')
    // undici returns a connection to its pool one event-loop turn after the response ends.
    await setImmediate()
  }
  expect(server.requests).toEqual([{ version: '1.1', bytes: body.length }, { version: '1.1', bytes: body.length }])
  expect(server.connections.opened).toBe(1)
})

it('reaches the router through the proxy the user configured', async () => {
  const server = await router()
  const tunnels: string[] = []
  const proxy = createServer()
  proxy.on('connect', (request, socket) => {
    tunnels.push(request.url ?? '')
    const upstream = connect(Number(new URL(server.url).port), '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.pipe(socket).pipe(upstream)
    })
    for (const end of [socket, upstream]) end.on('error', () => { upstream.destroy(); socket.destroy() })
  })
  const proxyUrl = `http://127.0.0.1:${String(await listen(proxy))}`
  // Loopback names always bypass the proxy, so the request names a host that only the proxy can reach.
  const connection = inferenceConnection(environment({ HTTPS_PROXY: proxyUrl }), uncompressed)
  onTestFinished(connection.close)
  await connection.fetch('https://router.invalid/v1', { method: 'POST', body: 'x' }).catch(() => undefined)
  expect(tunnels).toEqual(['router.invalid:443'])
})

it('tells a request that never connected from one the router may have received', async () => {
  const connection = inferenceConnection(environment(), uncompressed)
  onTestFinished(connection.close)
  const send = async (port: number) => await connection.fetch(`http://127.0.0.1:${String(port)}/v1`, { method: 'POST', body: 'x' })
    .then(() => 'answered', (error: unknown) => classifyAccountFetchFailure(error).code)
  const unused = createServer()
  await new Promise<void>((resolve) => { unused.listen(0, '127.0.0.1', resolve) })
  const { port } = unused.address() as AddressInfo
  await new Promise<void>((resolve) => { unused.close(() => { resolve() }) })
  expect(await send(port)).toBe(connectUnavailable)
  expect(await send(await listen(createServer((request) => { request.socket.destroy() })))).toBe(connectionInterrupted)
})

it('closes after the response in progress ends, and without having sent anything', async () => {
  const gate = Promise.withResolvers<undefined>()
  const server = await router(gate.promise)
  const connection = inferenceConnection(environment(), uncompressed)
  const response = await connection.fetch(server.url, { method: 'POST', body: 'x' })
  const closed = connection.close()
  expect(server.connections.closed).toBe(0)
  gate.resolve(undefined)
  expect(await response.text()).toBe('first last')
  await closed
  await expect.poll(() => server.connections.closed).toBe(1)
  await expect(connection.fetch(server.url, { method: 'POST', body: 'x' })).rejects.toThrow()

  await expect(inferenceConnection(environment(), uncompressed).close()).resolves.toBeUndefined()
})

describe('request compression', () => {
  /** A router that reads zstd unless `refusal` answers the request first. */
  async function zstdRouter(refusal: (encoding: string | undefined) => { status: number; body: string } | undefined = () => undefined) {
    const requests: { encoding: string | undefined; sent: number; body: string; session: string | undefined }[] = []
    const server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      request.on('end', () => {
        const bytes = Buffer.concat(chunks)
        const encoding = request.headers['content-encoding']
        const body = (encoding === 'zstd' ? zlib.zstdDecompressSync(bytes) : bytes).toString('utf8')
        requests.push({ encoding, sent: bytes.length, body, session: request.headers['x-session']?.toString() })
        const refused = refusal(encoding)
        response.writeHead(refused?.status ?? 200, { 'content-type': 'application/json' }).end(refused?.body ?? 'answered')
      })
    })
    const url = `http://127.0.0.1:${String(await listen(server))}/v1/chat/completions`
    const onRefused = vi.fn()
    const connection = inferenceConnection(environment(), { enabled: true, onRefused })
    onTestFinished(connection.close)
    const ask = async (body: RequestInit['body'] = conversation, init: RequestInit = {}) => {
      const response = await connection.fetch(url, { method: 'POST', body: body ?? null, ...init })
      return [response.status, await response.text()] as const
    }
    return { requests, onRefused, ask, encodings: () => requests.map(request => request.encoding) }
  }

  const conversation = JSON.stringify({ messages: Array.from({ length: 10_000 }, (_, index) => `ação ${String(index)}`) })
  const invalidJson = { status: 400, body: '{"error":"invalid json body"}' }

  it('sends the same request in fewer bytes', async () => {
    const router = await zstdRouter()
    const headers = { 'x-session': 'kept', 'content-length': String(Buffer.byteLength(conversation)) }
    expect(await router.ask(conversation, { headers })).toEqual([200, 'answered'])
    expect(router.requests).toEqual([{ encoding: 'zstd', sent: expect.any(Number) as number, body: conversation, session: 'kept' }])
    expect(router.requests[0]!.sent).toBeLessThan(Buffer.byteLength(conversation) / 2)
  })

  it.each([
    ['a small body', () => '{"messages":[]}'],
    ['a body above the 8 MiB the router accepts before compression', () => 'x'.repeat(8 * 1024 * 1024 + 1)],
    ['a body that is not text', () => Buffer.from(conversation)],
  ])('sends %s as it is', async (_case, body) => {
    const router = await zstdRouter()
    expect(await router.ask(body())).toEqual([200, 'answered'])
    expect(router.encodings()).toEqual([undefined])
  })

  it.each([
    ['cannot read the body', invalidJson],
    ['does not support the encoding', { status: 415, body: '' }],
  ])('sends the request once more without compression when the router %s, then stops compressing', async (_case, answer) => {
    const router = await zstdRouter(encoding => encoding === undefined ? undefined : answer)
    expect(await Promise.all([router.ask(), router.ask()])).toEqual([[200, 'answered'], [200, 'answered']])
    expect(router.encodings().toSorted()).toEqual(['zstd', 'zstd', undefined, undefined])
    expect(await router.ask()).toEqual([200, 'answered'])
    expect(router.encodings().slice(4)).toEqual([undefined])
    expect(router.onRefused).toHaveBeenCalledOnce()
  })

  it('reports a refusal of the uncompressed request instead of sending a third one', async () => {
    const router = await zstdRouter(() => invalidJson)
    expect(await router.ask()).toEqual([400, invalidJson.body])
    expect(router.encodings()).toEqual(['zstd', undefined])
  })

  it.each([
    { status: 400, body: '{"error":"missing model field"}' }, { status: 413, body: '{"error":"request body too large"}' },
  ])('keeps compressing after a $status about something else', async (answer) => {
    const router = await zstdRouter(() => answer)
    for (let turn = 0; turn < 2; turn += 1) expect(await router.ask()).toEqual([answer.status, answer.body])
    expect(router.encodings()).toEqual(['zstd', 'zstd'])
    expect(router.onRefused).not.toHaveBeenCalled()
  })

  it.each([
    ['has no zstd', undefined],
    ['fails to compress', (_bytes: unknown, _options: unknown, done: (error: Error) => void) => { done(new Error('fixture')) }],
  ])('sends the request as it is when Node %s', async (_case, replacement) => {
    const original = zlib.zstdCompress
    Reflect.set(zlib, 'zstdCompress', replacement)
    onTestFinished(() => { Reflect.set(zlib, 'zstdCompress', original) })
    const router = await zstdRouter()
    expect(await router.ask()).toEqual([200, 'answered'])
    expect(router.encodings()).toEqual([undefined])
  })

  it('sends nothing when the user stops during compression', async () => {
    const router = await zstdRouter()
    const stop = new AbortController()
    const asked = router.ask(conversation, { signal: stop.signal })
    stop.abort()
    await expect(asked).rejects.toMatchObject({ name: 'AbortError' })
    expect(router.requests).toEqual([])
  })
})
