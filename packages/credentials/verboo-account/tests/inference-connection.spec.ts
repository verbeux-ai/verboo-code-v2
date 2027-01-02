/** Model requests travel over HTTP/1.1, through the user's proxy, on connections the route closes. */
import { createServer } from 'node:http'
import { createSecureServer } from 'node:http2'
import { connect, type AddressInfo, type Server, type Socket } from 'node:net'
import { setImmediate } from 'node:timers/promises'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { generate } from 'selfsigned'
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'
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

const environment = (values: Record<string, string> = {}) => createLaunchEnvironmentSnapshot([{ source: 'process', values }])

it('sends large requests over one reused HTTP/1.1 connection to a server that prefers HTTP/2', async () => {
  const server = await router()
  // The process-wide fetch is the comparison: it picks HTTP/2 on the same server.
  await (await fetch(server.url, { method: 'POST', body: 'x' })).text()
  expect(server.requests.pop()).toEqual({ version: '2.0', bytes: 1 })
  server.connections.opened = 0

  const connection = inferenceConnection(environment())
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
  const connection = inferenceConnection(environment({ HTTPS_PROXY: proxyUrl }))
  onTestFinished(connection.close)
  await connection.fetch('https://router.invalid/v1', { method: 'POST', body: 'x' }).catch(() => undefined)
  expect(tunnels).toEqual(['router.invalid:443'])
})

it('tells a request that never connected from one the router may have received', async () => {
  const connection = inferenceConnection(environment())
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
  const connection = inferenceConnection(environment())
  const response = await connection.fetch(server.url, { method: 'POST', body: 'x' })
  const closed = connection.close()
  expect(server.connections.closed).toBe(0)
  gate.resolve(undefined)
  expect(await response.text()).toBe('first last')
  await closed
  await expect.poll(() => server.connections.closed).toBe(1)
  await expect(connection.fetch(server.url, { method: 'POST', body: 'x' })).rejects.toThrow()

  await expect(inferenceConnection(environment()).close()).resolves.toBeUndefined()
})
