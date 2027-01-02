/**
 * The way from this computer to the Verboo Code engine of one customer server.
 *
 * Everything leaves over connections pinned to the server's certificate. The
 * server session stays in the memory of this Host and reaches no page.
 */
import { randomUUID } from 'node:crypto'
import { Agent, request as httpRequest, type ClientRequestArgs, type IncomingMessage, type RequestOptions } from 'node:http'
import { Readable, type Duplex } from 'node:stream'
import { buffer, text } from 'node:stream/consumers'
import type { ReadableStream as NodeStream } from 'node:stream/web'
import { parseRemoteStreamServerMessage, type RemoteStreamServerMessage } from '@deepseek-ai/dsh-api-gateway/stream-protocol'
import type { LentMcpServer } from '@deepseek-ai/dsh-api-verboo-mcp/types'
import type { ConnectionRpcAttachment, ConnectionRpcHandlerResult } from '@deepseek-ai/dsh-client-connection'
import { Deque } from '@deepseek-ai/dsh-deque'
import type { LentOpenAiAccess } from '@deepseek-ai/dsh-openai-account'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { WebSocket } from 'ws'
import { z } from 'zod'
import { askServer, openConnection, type ServerConnection, type ServerIdentity } from './vps-connection.ts'
import type { CloudEngineState } from './types.ts'

const ANSWER_MS = 15_000
/** Two thousand items of the vault, each with its last use. */
const VAULT_BYTES = 8 * 1024 * 1024
/** Longest upload of the skills. */
const SKILLS_MS = 5 * 60_000
/** The server ends a session after twelve hours. */
const SESSION_MS = 11 * 60 * 60_000
/** A refused session is asked for again no sooner than this. */
const RETRY_MS = 5_000
/** The engine pings every two seconds, so a silence this long means that the connection is gone. */
const SILENCE_MS = 12_000
/** Longest refusal the server itself writes. */
const REFUSAL_BYTES = 128

const opened = z.object({ session: z.string().regex(/^[\w-]{20,}$/) })
const observed = z.object({
  state: z.enum(['ready', 'starting', 'preparing', 'reinstalling', 'server_stopped', 'unavailable']),
})
const answered = z.object({
  result: z.union([
    z.object({ ok: z.literal(true), value: z.unknown().optional() }),
    z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string(), details: z.object({}).loose() }) }),
  ]),
  attachments: z.array(z.object({ path: z.array(z.union([z.string(), z.number()])), part: z.string() })).optional(),
})

type Refusal = Exclude<CloudEngineState, 'ready' | 'starting' | 'preparing' | 'reinstalling' | 'server_stopped'>
interface Session extends ServerIdentity { readonly token: string }
interface Attempt {
  /** Until when the outcome answers for the next request. */
  until: number
  /** What the server was told about this computer. */
  readonly device: string
  session?: Session
  outcome: Promise<Session | Refusal>
}

/** The server cannot be reached now; what it runs continues there. */
export class CloudUnreachable extends Error {
  /**
   * @param state - why the server does not answer.
   * @param place - which server it is, once whoever asked it knows.
   */
  constructor(readonly state: Exclude<CloudEngineState, 'ready'>, readonly place?: string) {
    super(`cloud engine: ${state}`)
  }
}

/** Read a 401 short enough to be the server ending the session. The engine may answer 401 for reasons of its own. */
async function endsSession(answer: IncomingMessage): Promise<boolean> {
  return answer.statusCode === 401 && Number(answer.headers['content-length']) <= REFUSAL_BYTES
    && (await text(answer)).includes('"session_rejected"')
}

/** Keep connections to the server open between requests, each one verified before it is used. */
class ServerAgent extends Agent {
  constructor(private readonly identity: () => ServerIdentity, private readonly lifetime: AbortSignal) {
    super({ keepAlive: true, maxFreeSockets: 8 })
  }

  override createConnection(_options: ClientRequestArgs, done?: (error: Error | null, stream: Duplex) => void): undefined {
    void openConnection(this.identity(), this.lifetime).then((socket) => {
      const settle = done as (error: Error | null, stream?: Duplex) => void
      if (typeof socket === 'string') settle(new Error(socket))
      else settle(null, socket)
    })
  }
}

/** Items of one logical stream until its end or failure. */
class Inbox {
  private readonly items = new Deque<unknown>()
  private wake: () => void = () => undefined
  private ended: { error?: Error | undefined } | undefined

  push(item: unknown): void {
    this.items.pushBack(item)
    this.wake()
  }

  end(error?: Error): void {
    this.ended ??= { error }
    this.wake()
  }

  async *read(): AsyncGenerator {
    for (;;) {
      if (this.items.size > 0) yield this.items.popFront()
      else if (this.ended === undefined) await new Promise<void>((resolve) => { this.wake = resolve })
      else if (this.ended.error === undefined) return
      else throw this.ended.error
    }
  }
}

/** One live connection that carries every stream of the engine. */
export class CloudStreams {
  private readonly streams = new Map<string, Inbox>()
  /** Settles when the connection is gone. */
  readonly closed: Promise<void>
  private quiet: NodeJS.Timeout | undefined
  private heard = Date.now()

  constructor(private readonly socket: WebSocket) {
    const alive = () => {
      this.heard = Date.now()
      clearTimeout(this.quiet)
      this.quiet = setTimeout(() => { socket.terminate() }, SILENCE_MS)
      this.quiet.unref()
    }
    alive()
    socket.on('ping', alive)
    socket.on('error', () => { socket.terminate() })
    socket.on('message', (data: Buffer) => {
      alive()
      try {
        this.receive(parseRemoteStreamServerMessage(data.toString('utf8')))
      } catch {
        socket.terminate()
      }
    })
    this.closed = new Promise((resolve) => {
      socket.once('close', () => {
        clearTimeout(this.quiet)
        for (const inbox of this.streams.values()) inbox.end(new CloudUnreachable('server_unreachable'))
        resolve()
      })
    })
  }

  /** Whether the connection can still carry streams. */
  get alive(): boolean {
    return this.socket.readyState === WebSocket.OPEN
  }

  /** Time since the last sign of the engine, in milliseconds. Unlike a timer, it counts while this computer sleeps. */
  get silence(): number {
    return Date.now() - this.heard
  }

  /**
   * Open one stream of the engine.
   * @param endpoint - Remote stream method.
   * @param payload - its named arguments.
   * @param signal - ends the stream.
   * @param uplink - items this side sends.
   * @returns the items of the engine.
   */
  async *open(endpoint: string, payload: unknown, signal: AbortSignal, uplink?: AsyncIterable<unknown>): AsyncGenerator {
    const streamId = randomUUID()
    const inbox = new Inbox()
    const stop = () => { inbox.end() }
    if (!this.alive) throw new CloudUnreachable('server_unreachable')
    signal.throwIfAborted()
    signal.addEventListener('abort', stop, { once: true })
    this.streams.set(streamId, inbox)
    this.send({ type: 'open', streamId, endpoint, payload })
    if (uplink !== undefined) void this.pump(streamId, uplink)
    try {
      yield* inbox.read()
    } finally {
      signal.removeEventListener('abort', stop)
      if (this.streams.delete(streamId)) this.send({ type: 'cancel', streamId })
    }
  }

  /** Give the connection up. */
  close(): void {
    this.socket.terminate()
  }

  private async pump(streamId: string, uplink: AsyncIterable<unknown>): Promise<void> {
    try {
      for await (const value of uplink) {
        if (!this.streams.has(streamId)) return
        this.send({ type: 'item', streamId, value })
      }
      if (this.streams.has(streamId)) this.send({ type: 'end', streamId })
    } catch {
      // The reader of this stream reports why its caller went away.
    }
  }

  private send(message: object): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message))
  }

  private receive(message: RemoteStreamServerMessage): void {
    const inbox = this.streams.get(message.streamId)
    if (inbox === undefined) return
    if (message.type === 'item') {
      inbox.push(message.value)
      return
    }
    this.streams.delete(message.streamId)
    if (message.type === 'error') {
      const { code, message: reason, details } = message.error
      inbox.end(new RemoteError(code as never, reason, details as never))
    } else inbox.end()
  }
}

/** One customer server, reached with the authorization of the signed-in account. */
export class CloudLink {
  private readonly lifetime = new AbortController()
  private readonly agent: Agent
  /** The server of the latest session. */
  private identity: ServerIdentity | undefined
  private attempt: Attempt | undefined

  /**
   * @param connection - authorizes one request to the server.
   * @param device - language and time of this computer as JSON, or empty while no window told them.
   */
  constructor(
    private readonly connection: (signal: AbortSignal) => Promise<ServerConnection>,
    private readonly device: () => string = () => '',
  ) {
    this.agent = new ServerAgent(() => this.identity as ServerIdentity, this.lifetime.signal)
  }

  /**
   * Read what the engine is doing.
   * @param signal - caller cancellation.
   * @returns the engine state, or why the server did not tell.
   */
  async state(signal: AbortSignal): Promise<CloudEngineState> {
    const answer = await this.base({ method: 'GET', path: '/v1/cloud/status' }, signal)
    if (typeof answer === 'string') return answer
    try {
      return observed.parse(JSON.parse(answer.text)).state
    } catch {
      return 'server_unreachable'
    }
  }

  /**
   * Let the server use a ChatGPT account, or take back what this computer gave it.
   * @param from - names this computer, because another one may have given an access too.
   * @param access - access that ends by itself, or null.
   * @throws CloudUnreachable when the server did not answer; it may still have done what it received.
   */
  async account(from: string, access: LentOpenAiAccess | null): Promise<void> {
    const answer = await this.base({
      path: `/v1/cloud/chatgpt/${from}`, ...access === null ? { method: 'DELETE' } : {
        method: 'PUT', body: JSON.stringify({
          token: access.accessToken, account: access.accountId, plan: access.planType, expiresAt: new Date(access.expiresAt).toISOString(),
        }),
      },
    }, this.lifetime.signal)
    if (typeof answer === 'string') throw new CloudUnreachable(answer)
    // A server from before this feature does not know the path, and has no access either.
    if (answer.status !== 204 && answer.status !== 404) throw new Error(`the server answered ${String(answer.status)} about the ChatGPT account`)
  }

  /**
   * Read whether the browser of the server can be used.
   * @param signal - caller cancellation.
   * @returns `unavailable` for a server from before this feature, and `lost` when it did not answer.
   */
  async browserState(signal: AbortSignal): Promise<'preparing' | 'unavailable' | 'lost'> {
    const answer = await this.base({ method: 'GET', path: '/v1/cloud/browser' }, signal)
    if (typeof answer === 'string') return answer === 'unavailable' ? 'unavailable' : 'lost'
    if (answer.status === 404) return 'unavailable'
    try {
      // Ready by now means that the browser started after it refused, so the next attempt succeeds.
      return z.object({ state: z.enum(['ready', 'preparing', 'unavailable']) }).parse(JSON.parse(answer.text)).state === 'unavailable'
        ? 'unavailable' : 'preparing'
    } catch {
      return 'lost'
    }
  }

  /**
   * Open a connection of its own to the base system and change its protocol.
   * @param path - route that accepts the protocol.
   * @param protocol - protocol after the change.
   * @param signal - gives up before the change. The caller ends the connection afterwards.
   * @returns the connection.
   * @throws CloudUnreachable with `unavailable` when the server answered without the change.
   */
  async upgrade(path: string, protocol: string, signal: AbortSignal): Promise<Duplex> {
    for (let again = true; ; again = false) {
      const session = await this.session()
      if (typeof session === 'string') throw new CloudUnreachable(session === 'unavailable' ? 'server_unreachable' : session)
      const socket = await openConnection(session, signal)
      if (typeof socket === 'string') throw new CloudUnreachable('server_unreachable')
      const answer = await new Promise<Duplex | number>((resolve, reject) => {
        const sending = httpRequest({
          createConnection: () => socket, method: 'GET', path, signal,
          headers: { authorization: `Bearer ${session.token}`, host: session.address, connection: 'Upgrade', upgrade: protocol },
        })
        sending.once('upgrade', (_answer, stream: Duplex, head: Buffer) => {
          if (head.length > 0) stream.unshift(head)
          resolve(stream)
        })
        sending.once('response', (refusal) => {
          refusal.destroy()
          resolve(refusal.statusCode as number)
        })
        sending.once('error', reject)
        sending.end()
      }).catch(() => {
        socket.destroy()
        throw new CloudUnreachable('server_unreachable')
      })
      if (typeof answer !== 'number') return answer
      socket.destroy()
      if (answer !== 401 || !again) throw new CloudUnreachable('unavailable')
      this.forget(session)
    }
  }

  /**
   * Ask the vault of the server. Secrets go only this way and never come back.
   * @param method - what to do with the items.
   * @param path - item or route below the vault, with its leading slash, or an empty text.
   * @param body - JSON text.
   * @param signal - caller cancellation.
   * @returns the status and the answer.
   * @throws CloudUnreachable when the server did not answer; it may still have done what it received.
   */
  async vault(
    method: 'DELETE' | 'GET' | 'PATCH' | 'POST', path: string, body: string | undefined, signal: AbortSignal,
  ): Promise<{ status: number | undefined; text: string }> {
    return await this.ask(method, `/v1/cloud/vault${path}`, body, signal)
  }

  /**
   * Ask the base system of the server.
   * @param method - HTTP method.
   * @param path - whole route.
   * @param body - JSON text.
   * @param signal - caller cancellation.
   * @returns the status and the answer.
   * @throws CloudUnreachable when the server did not answer; it may still have done what it received.
   */
  async ask(
    method: 'DELETE' | 'GET' | 'PATCH' | 'POST' | 'PUT', path: string, body: string | undefined, signal: AbortSignal,
  ): Promise<{ status: number | undefined; text: string }> {
    const answer = await this.base({ method, path, maxBytes: VAULT_BYTES, ...body === undefined ? {} : { body } }, signal)
    if (typeof answer === 'string') throw new CloudUnreachable(answer)
    return answer
  }

  /**
   * Replace the MCP servers that this computer lends.
   * @param from - names this computer, because another one may lend some too.
   * @param servers - definitions with their secrets, or none to take back the previous ones.
   * @throws CloudUnreachable when the server did not answer; it may still have done what it received.
   */
  async mcp(from: string, servers: readonly LentMcpServer[]): Promise<void> {
    const { status } = await this.ask('PUT', `/v1/cloud/mcp/${from}`, JSON.stringify({ servers }), this.lifetime.signal)
    // A server from before this feature does not know the path, and has none either.
    if (status !== 200 && status !== 404) throw new Error(`the server answered ${String(status)} about the MCP servers`)
  }

  /**
   * Read which skills of this computer the server has.
   * @param from - names this computer.
   * @returns the revision that it received last, empty for none, or undefined for a server from before this feature.
   * @throws CloudUnreachable when the server did not answer.
   */
  async skillsOf(from: string): Promise<string | undefined> {
    const { status, text } = await this.ask('GET', '/v1/cloud/skills', undefined, this.lifetime.signal)
    if (status === 404) return undefined
    return z.object({ skills: z.record(z.string(), z.string()) }).parse(JSON.parse(text)).skills[from] ?? ''
  }

  /**
   * Replace the skills that this computer lends.
   * @param from - names this computer, because another one may lend some too.
   * @param bundle - compressed archive and the name of its content, or null to take back the previous one.
   * @throws CloudUnreachable when the server did not answer; it may still have done what it received.
   */
  async skills(from: string, bundle: { readonly revision: string; readonly archive: Readable } | null): Promise<void> {
    const path = `/v1/cloud/skills/${from}`
    let status: number | undefined
    if (bundle === null) ({ status } = await this.ask('DELETE', path, undefined, this.lifetime.signal))
    else {
      const answer = await this.transfer(`${path}?revision=${bundle.revision}`, bundle.archive,
        AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(SKILLS_MS)]))
      answer.resume()
      status = answer.statusCode
    }
    if (status === 401) throw new CloudUnreachable('server_unreachable')
    if (status !== 204 && status !== 404) throw new Error(`the server answered ${String(status)} about the skills`)
  }

  /**
   * Read what conversations did while no application was connected. The server tells it once.
   * @returns JSON text, or undefined for a server from before this feature.
   * @throws CloudUnreachable when the server did not answer.
   */
  async away(): Promise<string | undefined> {
    const answer = await this.ask('POST', '/v1/cloud/away', '{}', this.lifetime.signal)
    if (answer.status === 404) return undefined
    if (answer.status !== 200) throw new Error(`the server answered ${String(answer.status)} about the absence`)
    return answer.text
  }

  /**
   * Move one file to or from the browser of the server without keeping it in memory.
   * @param path - route of the file.
   * @param body - content that the server receives, or undefined to read the file.
   * @param signal - caller cancellation.
   * @returns the answer. The caller reads it or destroys it.
   * @throws CloudUnreachable when the server did not answer.
   */
  async transfer(path: string, body: Readable | undefined, signal: AbortSignal): Promise<IncomingMessage> {
    const session = await this.session()
    if (typeof session === 'string') throw new CloudUnreachable(session)
    const [host, port] = session.address.split(':') as [string, string]
    const answer = await this.exchange({
      agent: this.agent, host, port, path, method: body === undefined ? 'GET' : 'PUT', signal,
      headers: { authorization: `Bearer ${session.token}` },
    }, body)
    if (answer.statusCode === 401) this.forget(session)
    return answer
  }

  private exchange(options: RequestOptions, body: Readable | undefined): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      const sending = httpRequest(options)
      sending.once('response', resolve)
      const failed = (error: unknown) => {
        sending.destroy()
        reject(error instanceof Error && error.name === 'AbortError' ? error : new CloudUnreachable('server_unreachable'))
      }
      sending.once('error', failed)
      if (body === undefined) sending.end()
      else body.once('error', failed).pipe(sending)
    })
  }

  /** Ask the system that runs the engine, and once more when it ended the session. */
  private async base(
    { method, path, body = '', maxBytes }: { method: 'DELETE' | 'GET' | 'PATCH' | 'POST' | 'PUT'; path: string; body?: string; maxBytes?: number },
    signal: AbortSignal,
  ): Promise<{ status: number | undefined; text: string } | Refusal> {
    for (let again = true; ; again = false) {
      const session = await this.session()
      if (typeof session === 'string') return session
      const request = {
        method, path, bearer: session.token, body: Readable.from([body]), limitMs: ANSWER_MS, ...maxBytes === undefined ? {} : { maxBytes },
      }
      const answer = await askServer(session, request, signal)
      if (typeof answer === 'string') return answer === 'server_unverified' ? answer : 'server_unreachable'
      if (answer.status === 403) return 'server_suspended'
      if (answer.status !== 401 || !again) return answer
      this.forget(session)
    }
  }

  /**
   * Call one method of the engine.
   * @param endpoint - Remote method.
   * @param payload - its named arguments.
   * @param signal - caller cancellation.
   * @returns the engine's own answer.
   * @throws CloudUnreachable when the engine did not answer; what it received may still take effect.
   */
  async call(endpoint: string, payload: unknown, signal: AbortSignal): Promise<ConnectionRpcHandlerResult> {
    const body = JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: endpoint, payload })
    const { answer } = await this.reach(session => new Promise<{ answer: IncomingMessage }>((resolve, reject) => {
      const sending = httpRequest({
        ...this.target(session, `/api/${endpoint}`), method: 'POST', signal,
        headers: {
          'authorization': `Bearer ${session.token}`,
          'content-type': 'application/json', 'content-length': Buffer.byteLength(body),
        },
      })
      sending.once('response', (response) => { resolve({ answer: response }) })
      sending.on('error', reject)
      sending.end(body)
    }))
    if (answer.statusCode !== 200) {
      answer.destroy()
      throw new CloudUnreachable('server_unreachable')
    }
    return this.decode(answer)
  }

  /**
   * Open the connection that carries streams.
   * @returns the connection, alive until `closed` settles.
   * @throws CloudUnreachable when the engine did not accept it.
   */
  async streams(): Promise<CloudStreams> {
    type Reply = { answer?: IncomingMessage; socket?: WebSocket }
    const { socket, answer } = await this.reach(session => new Promise<Reply>((resolve, reject) => {
      const { host, port, path } = this.target(session, '/api/remote.mux')
      const connecting = new WebSocket(`ws://${host}:${port}${path}`, {
        agent: this.agent, headers: { authorization: `Bearer ${session.token}` }, perMessageDeflate: false, handshakeTimeout: ANSWER_MS,
      })
      connecting.once('open', () => { resolve({ socket: connecting }) })
      connecting.once('unexpected-response', (_request, answer) => { resolve({ answer }) })
      connecting.on('error', reject)
    }))
    if (socket === undefined) {
      answer?.destroy()
      throw new CloudUnreachable('server_unreachable')
    }
    const streams = new CloudStreams(socket)
    // Only this connection notices silence, so calls that still wait for an answer end with it.
    void streams.closed.then(() => { this.agent.destroy() })
    return streams
  }

  /**
   * Let a program of this computer open connections of its own.
   * @param rejected - the server refused the session of the last answer.
   * @returns the server and its session.
   * @throws CloudUnreachable when the server did not give one.
   */
  async access(rejected: boolean): Promise<Session> {
    if (rejected) this.attempt = undefined
    const session = await this.session()
    if (typeof session === 'string') throw new CloudUnreachable(session)
    return session
  }

  /** End every connection. The server keeps working. */
  close(): void {
    this.lifetime.abort()
    this.agent.destroy()
  }

  /** Forget the server session, so that the next call enters with the login of now. */
  reset(): void {
    this.attempt = undefined
    this.agent.destroy()
  }

  /**
   * Send one request of an exact route. Its body is read once, so it is never sent again.
   * @param request - admitted request of this computer's page.
   * @returns the answer, which can never run as a page of this computer.
   */
  async fetch(request: Request): Promise<Response> {
    const { pathname, search } = new URL(request.url)
    const session = await this.session()
    if (typeof session === 'string') throw new CloudUnreachable(session)
    const answer = await this.exchange({
      ...this.target(session, pathname + search), method: request.method, signal: request.signal,
      headers: { 'authorization': `Bearer ${session.token}`, 'content-type': request.headers.get('content-type') ?? 'application/octet-stream' },
    }, request.body === null ? undefined : Readable.fromWeb(request.body as NodeStream))
    if (answer.statusCode === 401) this.forget(session)
    const headers = new Headers({ 'x-content-type-options': 'nosniff', 'content-security-policy': 'sandbox', 'cache-control': 'no-store' })
    for (const name of ['content-type', 'content-length', 'content-disposition', 'content-range', 'accept-ranges']) {
      const value = answer.headers[name]
      if (typeof value === 'string') headers.set(name, value)
    }
    return new Response(Readable.toWeb(answer) as ReadableStream, { status: answer.statusCode as number, headers })
  }

  private target(session: Session, path: string): { agent: Agent; host: string; port: string; path: string } {
    const [host, port] = session.address.split(':') as [string, string]
    return { agent: this.agent, host, port, path: `/v1/cloud/app${path}` }
  }

  /** Send once with the current session, and once more when the server ended that session. */
  private async reach<Reply extends { answer?: IncomingMessage }>(send: (session: Session) => Promise<Reply>): Promise<Reply> {
    for (let again = true; ; again = false) {
      const session = await this.session()
      if (typeof session === 'string') throw new CloudUnreachable(session)
      let reply: Reply
      try {
        reply = await send(session)
      } catch (error) {
        throw error instanceof Error && error.name === 'AbortError' ? error : new CloudUnreachable('server_unreachable')
      }
      if (reply.answer === undefined || reply.answer.statusCode !== 401 || !await endsSession(reply.answer).catch(() => false)) return reply
      this.forget(session)
      if (!again) throw new CloudUnreachable('server_unreachable')
    }
  }

  private async decode(answer: IncomingMessage): Promise<ConnectionRpcHandlerResult> {
    try {
      const type = answer.headers['content-type'] ?? ''
      const body = new Uint8Array(await buffer(answer))
      if (!type.startsWith('multipart/form-data')) {
        return answered.parse(JSON.parse(Buffer.from(body).toString('utf8'))).result as ConnectionRpcHandlerResult
      }
      const parts = await new Response(body, { headers: { 'content-type': type } }).formData()
      const { result, attachments = [] } = answered.parse(JSON.parse(z.string().parse(parts.get('metadata'))))
      if (!result.ok) return result
      const read = async ({ path, part }: { path: (string | number)[]; part: string }): Promise<ConnectionRpcAttachment> =>
        ({ path, bytes: new Uint8Array(await (parts.get(part) as Blob).arrayBuffer()) })
      return { ok: true, value: result.value, attachments: await Promise.all(attachments.map(read)) }
    } catch {
      throw new CloudUnreachable('server_unreachable')
    }
  }

  private session(): Promise<Session | Refusal> {
    const device = this.device()
    // The server learns the language with the session, so another language needs another session.
    if (this.attempt === undefined || Date.now() >= this.attempt.until || this.attempt.device !== device) {
      const attempt: Attempt = { until: Infinity, device, outcome: this.enter(device) }
      this.attempt = attempt
      attempt.outcome.then((session) => {
        if (typeof session === 'string') attempt.until = Date.now() + RETRY_MS
        else {
          attempt.session = session
          attempt.until = Date.now() + SESSION_MS
        }
      }, () => { attempt.until = Date.now() + RETRY_MS })
    }
    return this.attempt.outcome
  }

  private forget(session: Session): void {
    if (this.attempt?.session === session) this.attempt = undefined
  }

  private async enter(device: string): Promise<Session | Refusal> {
    const { signal } = this.lifetime
    const { address, fingerprint, ticket } = await this.connection(signal)
    const answer = await askServer({ address, fingerprint }, {
      method: 'POST', path: '/v1/cloud/session', bearer: ticket, body: Readable.from([device]), limitMs: ANSWER_MS,
    }, signal)
    if (typeof answer === 'string') return answer === 'server_unverified' ? answer : 'server_unreachable'
    if (answer.status === 403) return 'server_suspended'
    // A server from before this feature does not know the path.
    if (answer.status === 404) return 'unavailable'
    try {
      const session = { address, fingerprint, token: opened.parse(JSON.parse(answer.text)).session }
      this.identity = session
      return session
    } catch {
      return 'server_unreachable'
    }
  }
}
