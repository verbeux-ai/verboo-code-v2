/** A customer server on this computer: TLS 1.3 with a certificate of its own. */
import { X509Certificate } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer, type Server as HttpsServer } from 'node:https'
import type { AddressInfo, Server, Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { generate } from 'selfsigned'
import { onTestFinished, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import type { ServerConnection } from '../src/vps-connection.ts'

const certificate = () => generate([{ name: 'commonName', value: 'fixture' }], { keySize: 2048, algorithm: 'sha256' })
const { cert, private: key } = certificate()
const fingerprint = new X509Certificate(cert).fingerprint256.replaceAll(':', '').toLowerCase()

/**
 * Listen on this computer until the test finishes.
 * @param server - server to start on a free port.
 * @returns where it answers, with a ticket.
 */
export async function listen(server: Server): Promise<ServerConnection> {
  const sockets = new Set<Socket>()
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => { sockets.delete(socket) })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  onTestFinished(() => new Promise<void>((resolve) => {
    server.close(() => { resolve() })
    for (const socket of sockets) socket.destroy()
  }))
  return { address: `127.0.0.1:${String((server.address() as AddressInfo).port)}`, fingerprint, ticket: 'fixture.ticket' }
}

/**
 * Answer requests over TLS until the test finishes.
 * @param handler - answers each request.
 * @returns the requests seen, the server, and where it answers.
 */
export async function serve(handler: (request: IncomingMessage, response: ServerResponse) => unknown) {
  const seen = vi.fn(handler)
  const https: HttpsServer = createServer({ cert, key, minVersion: 'TLSv1.3' }, (request, response) => { void seen(request, response) })
  return { seen, https, server: await listen(https) }
}

/**
 * Send one complete JSON answer with its length, as the server itself does.
 * @param response - answer to finish.
 * @param status - HTTP status.
 * @param body - text, or a value to encode.
 */
export function answer(response: ServerResponse, status: number, body: unknown): void {
  const encoded = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
  response.writeHead(status, { 'content-type': 'application/json', 'content-length': encoded.length }).end(encoded)
}

/**
 * Give a server another certificate from its next connection on, as another machine at the same address has.
 * @param https - server to replace.
 */
export function replaceCertificate(https: HttpsServer): void {
  const other = certificate()
  https.setSecureContext({ cert: other.cert, key: other.private })
}

/** What a server does for each part of the cloud mode. */
export interface CloudRoutes {
  session: (request: IncomingMessage, response: ServerResponse) => unknown
  status: (request: IncomingMessage, response: ServerResponse) => unknown
  /** ChatGPT account that a computer lends. */
  account: (request: IncomingMessage, response: ServerResponse) => unknown
  /** Every route of the engine except the WebSocket. */
  engine: (request: IncomingMessage, response: ServerResponse) => unknown
  /** Refuse the WebSocket by answering on its connection. */
  refuse: (socket: Duplex) => boolean
  stream: (socket: WebSocket, carrier: Duplex) => void
}

/**
 * Serve the cloud mode of a customer server, which gives a new session to each ticket.
 * @param routes - replacements for a server that works.
 * @returns the server, and every request as method, path and credential.
 */
export async function serveCloud(routes: Partial<CloudRoutes> = {}) {
  const requests: string[] = []
  const note = ({ method, url, headers }: IncomingMessage) => { requests.push(`${String(method)} ${String(url)} ${String(headers.authorization)}`) }
  let sessions = 0
  const all: CloudRoutes = {
    session: (_request, response) => { answer(response, 200, { session: `fixture-session-of-login-${String(++sessions)}` }) },
    status: (_request, response) => { answer(response, 200, { state: 'ready' }) },
    account: (_request, response) => { response.writeHead(204).end() },
    engine: (_request, response) => { answer(response, 200, { result: { ok: true, value: 'done' } }) },
    refuse: () => false,
    stream: () => undefined,
    ...routes,
  }
  const { https, server } = await serve((request, response) => {
    note(request)
    if (request.url === '/v1/cloud/session') return all.session(request, response)
    if (request.url?.startsWith('/v1/cloud/chatgpt/') === true) return all.account(request, response)
    return request.url === '/v1/cloud/status' ? all.status(request, response) : all.engine(request, response)
  })
  const sockets = new WebSocketServer({ noServer: true })
  https.on('upgrade', (request, socket, head) => {
    note(request)
    if (!all.refuse(socket)) sockets.handleUpgrade(request, socket, head, (one) => { all.stream(one, socket) })
  })
  return { https, server, requests }
}
