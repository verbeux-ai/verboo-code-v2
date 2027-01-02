/** One request to a customer server over a connection pinned to its own certificate. */
import { createHash } from 'node:crypto'
import { request, type RequestOptions } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { connect, type TLSSocket } from 'node:tls'
import { create } from 'tar'
import { z } from 'zod'
import type { ServerCommand, ServerRunError, ServerRunResult, ServerUpload } from './types.ts'

const CONNECT_MS = 15_000
/** Time the server gets to answer after a command's own limit elapsed. */
const ANSWER_MS = 30_000
/** The server stops unpacking after fifteen minutes. */
const UPLOAD_MS = 15 * 60_000 + ANSWER_MS
const KEEP_ALIVE_MS = 30_000
/** Two 64 KiB output tails, at most six bytes per escaped character. */
const MAX_ANSWER_BYTES = 1024 * 1024

/** Refusals the server states before running anything. A retry shortly after suits the first group. */
const refusal = z.object({
  error: z.enum(['server_busy', 'too_many_requests', 'ticket_rejected', 'server_suspended', 'server_stopped', 'invalid_request', 'command_not_run']),
}).transform(({ error }) => error === 'too_many_requests' || error === 'ticket_rejected' ? 'server_busy' : error)
const run = z.object({
  exitCode: z.number(), stdout: z.string(), stderr: z.string(), truncated: z.boolean(), timedOut: z.boolean(),
})
/** Where one server answers, how to recognize it, and a ticket it accepts once. */
export const serverConnection = z.object({
  data: z.object({
    address: z.string().regex(/^\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}$/),
    fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    ticket: z.string().regex(/^[\w.-]+$/),
  }),
}).transform(value => value.data)
/** The server's answer to a connection request, once validated. */
export type ServerConnection = z.infer<typeof serverConnection>

/** Address of a server and the hash of its own certificate. */
export type ServerIdentity = Pick<ServerConnection, 'address' | 'fingerprint'>

/**
 * Hand over a connection only after the peer proved to be the expected server.
 * @param server - address and expected certificate.
 * @param signal - caller cancellation until the connection is ready.
 * @returns the verified connection, or why there is none.
 */
export function openConnection(server: ServerIdentity, signal: AbortSignal): Promise<TLSSocket | ServerRunError> {
  const [host, port] = server.address.split(':') as [string, string]
  const limit = AbortSignal.any([signal, AbortSignal.timeout(CONNECT_MS)])
  return new Promise((resolve) => {
    // The server signs its own certificate, so no authority can vouch for it.
    // The account API supplies the exact certificate hash, checked below before
    // anything is sent.
    const socket = connect({ host, port: Number(port), minVersion: 'TLSv1.3', rejectUnauthorized: false })
    const stop = () => { settle(signal.aborted ? 'cancelled' : 'server_unreachable') }
    const settle = (result: TLSSocket | ServerRunError) => {
      limit.removeEventListener('abort', stop)
      if (typeof result === 'string') socket.destroy()
      resolve(result)
    }
    // Stays attached: an unhandled error of a closed socket would end the Host.
    socket.on('error', stop)
    socket.once('secureConnect', () => {
      const hash = createHash('sha256').update(socket.getPeerCertificate().raw).digest('hex')
      socket.setKeepAlive(true, KEEP_ALIVE_MS)
      settle(hash === server.fingerprint ? socket : 'server_unverified')
    })
    if (limit.aborted) stop()
    else limit.addEventListener('abort', stop, { once: true })
  })
}

/** Send one request and read its complete answer. */
function exchange(
  socket: TLSSocket, options: RequestOptions, body: Readable, maxBytes: number,
): Promise<{ status: number | undefined; text: string }> {
  return new Promise((resolve, reject) => {
    const sending = request({ ...options, createConnection: () => socket })
    sending.on('error', reject)
    sending.once('response', (response) => {
      const parts: Buffer[] = []
      let size = 0
      response.on('error', reject)
      response.on('data', (part: Buffer) => {
        size += part.length
        parts.push(part)
        if (size > maxBytes) response.destroy(new Error('answer too large'))
      })
      response.once('end', () => { resolve({ status: response.statusCode, text: Buffer.concat(parts).toString('utf8') }) })
    })
    // The request reports the same failure, and a refusal that arrives while the
    // body is still being sent is the answer rather than a failure.
    pipeline(body, sending).catch(() => undefined)
  })
}

/**
 * Send one request over a connection of its own.
 * @param server - verified identity.
 * @param request - method, path, credential, body, time to answer and largest answer, which is 1 MiB when absent.
 * @param signal - caller cancellation.
 * @returns the complete answer, or a fixed reason.
 */
export async function askServer(
  server: ServerIdentity,
  request: { method: 'DELETE' | 'GET' | 'PATCH' | 'POST' | 'PUT'; path: string; bearer: string; body: Readable; limitMs: number; maxBytes?: number },
  signal: AbortSignal,
): Promise<{ status: number | undefined; text: string } | ServerRunError> {
  const socket = await openConnection(server, signal)
  if (typeof socket === 'string') return socket
  try {
    return await exchange(socket, {
      method: request.method, path: request.path, signal: AbortSignal.any([signal, AbortSignal.timeout(request.limitMs)]),
      headers: { authorization: `Bearer ${request.bearer}`, host: server.address },
    }, request.body, request.maxBytes ?? MAX_ANSWER_BYTES)
  } catch {
    return signal.aborted ? 'cancelled' : 'connection_lost'
  } finally {
    socket.destroy()
  }
}

async function send(
  server: ServerConnection, target: { method: 'POST' | 'PUT'; path: string }, body: Readable, limitMs: number, signal: AbortSignal,
): Promise<ServerRunResult> {
  const answer = await askServer(server, { ...target, bearer: server.ticket, body, limitMs }, signal)
  if (typeof answer === 'string') return { ok: false, code: answer }
  try {
    const value: unknown = JSON.parse(answer.text)
    return answer.status === 200 ? { ok: true, data: run.parse(value) } : { ok: false, code: refusal.parse(value) }
  } catch {
    // Once a request left, anything but a recognized answer leaves its outcome unknown.
    return { ok: false, code: 'connection_lost' }
  }
}

/**
 * Run one command as the administrator of the customer's environment.
 * @param server - verified identity and single-use ticket.
 * @param command - script, folder and time limit.
 * @param signal - caller cancellation, which also ends the command.
 * @returns exit code and output tails, or a fixed reason.
 */
export function runCommand(server: ServerConnection, command: ServerCommand, signal: AbortSignal): Promise<ServerRunResult> {
  return send(server, { method: 'POST', path: '/v1/exec' }, Readable.from([JSON.stringify(command)]),
    command.timeoutSeconds * 1000 + ANSWER_MS, signal)
}

/**
 * Pack local files and unpack them on the server, replacing files with the same name.
 * @param server - verified identity and single-use ticket.
 * @param upload - local folder, files inside it and server folder.
 * @param signal - caller cancellation.
 * @returns result of the unpacking, or a fixed reason.
 */
export async function sendFiles(server: ServerConnection, upload: ServerUpload, signal: AbortSignal): Promise<ServerRunResult> {
  // The prefix keeps a file named "@something" from being read as an archive.
  const archive = create({ cwd: upload.root, gzip: true, portable: true, noDirRecurse: true }, upload.files.map(file => `./${file}`))
  const local = { unreadable: false }
  archive.on('error', () => { local.unreadable = true })
  const result = await send(server, { method: 'PUT', path: `/v1/files?directory=${encodeURIComponent(upload.directory)}` },
    Readable.from(archive), UPLOAD_MS, signal)
  return !result.ok && local.unreadable ? { ok: false, code: 'files_unreadable' } : result
}
