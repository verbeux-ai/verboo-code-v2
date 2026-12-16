/** Local transport tests with a native messaging fixture and no browser process. */
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { createConnection, createServer, Server, Socket } from 'node:net'
import { homedir, platform, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { BrowserExtensionBridge, bootstrapFilePath } from '../src/native-bridge.ts'

vi.mock(import('node:os'), async (original) => {
  const actual = await original()
  return { ...actual, homedir: vi.fn(), platform: vi.fn(actual.platform) }
})

vi.mock(import('node:net'), async (original) => {
  const actual = await original()
  return { ...actual, createServer: vi.fn(actual.createServer) as typeof actual.createServer }
})

interface Command {
  type: 'command'
  version: 1
  requestId: string
  operation: string
  taskId: string
  args: unknown
}

function commandFrame(value: unknown): value is Command {
  return typeof value === 'object' && value !== null && 'type' in value && value.type === 'command'
    && 'version' in value && value.version === 1 && 'requestId' in value && typeof value.requestId === 'string'
    && 'operation' in value && typeof value.operation === 'string' && 'taskId' in value && typeof value.taskId === 'string'
    && 'args' in value
}

const firstInstance = 'fixture-instance-one'
const otherInstance = 'fixture-instance-two'
const taskId = 'fixture-task'

function listener() {
  const server = vi.mocked(createServer).mock.results.findLast(result => result.type === 'return')?.value
  if (server === undefined) throw new Error('Expected the loopback listener')
  return server
}

function failWrite(socket: Socket, mode: 'exception' | 'callback', failure: Error) {
  vi.spyOn(socket, 'write').mockImplementationOnce((_message, encoding, callback) => {
    if (mode === 'exception') throw failure
    const complete = typeof encoding === 'function' ? encoding : callback
    queueMicrotask(() => { complete?.(failure) })
    return false
  })
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.mocked(createServer).mockClear()
  vi.mocked(platform).mockReset()
  vi.restoreAllMocks()
})

async function fixture(config = { connectionTimeoutMs: 1000, recoveryRetries: 1 }) {
  const directory = await mkdtemp(join(tmpdir(), 'verboo-native-bridge-'))
  vi.mocked(homedir).mockReturnValue(directory)
  vi.stubEnv('APPDATA', directory)
  const path = bootstrapFilePath()
  const ctx = new Context()
  const bridge = new BrowserExtensionBridge(ctx, config)
  const sockets = new Map<Socket, Promise<void>>()
  const transportErrors: Error[] = []
  let settledShutdown: Promise<void> | undefined
  const dispose = () => {
    const stopped = bridge.dispose()
    settledShutdown = stopped.catch(() => {})
    return stopped
  }
  onTestFinished(async () => {
    const closed = [...sockets.values()]
    for (const socket of sockets.keys()) socket.destroy()
    await Promise.all(closed)
    await (settledShutdown ?? bridge.dispose())
    await ctx.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
    expect(transportErrors).toEqual([])
  })

  async function connect() {
    const bootstrap: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (typeof bootstrap !== 'object' || bootstrap === null || !('version' in bootstrap) || bootstrap.version !== 1
      || !('port' in bootstrap) || typeof bootstrap.port !== 'number' || !Number.isInteger(bootstrap.port) || bootstrap.port <= 0
      || !('token' in bootstrap) || typeof bootstrap.token !== 'string' || !/^[a-f0-9]{64}$/.test(bootstrap.token)) {
      throw new Error('Invalid native transport fixture configuration')
    }
    const admitted = once(listener(), 'connection')
    const socket = createConnection(bootstrap.port, '127.0.0.1')
    const closed = new Promise<void>((resolve) => {
      socket.once('close', () => { sockets.delete(socket); resolve() })
    })
    sockets.set(socket, closed)
    socket.on('error', (error: NodeJS.ErrnoException) => {
      // Dropping an incomplete or interrupted request can reset the local stream.
      if (error.code !== 'ECONNRESET') transportErrors.push(error)
    })
    const received: unknown[] = []
    let remainder = ''
    socket.setEncoding('utf8').on('data', (chunk: string) => {
      const lines = (remainder + chunk).split('\n')
      remainder = lines.pop() ?? ''
      for (const line of lines) received.push(JSON.parse(line))
    })
    await once(socket, 'connect')
    const serverSocket: unknown = (await admitted)[0]
    if (!(serverSocket instanceof Socket)) throw new Error('Expected the accepted loopback connection')
    const send = (kind: 'event' | 'response', fields: Record<string, JsonValue>) => {
      socket.write(JSON.stringify({ version: 1, type: kind, ...fields }) + '\n')
    }
    const ready = (instanceId = firstInstance, version = 1, token = bootstrap.token, profileName?: string) => {
      const hello = JSON.stringify({ version, type: 'hello', token, origin: `chrome-extension://${'a'.repeat(32)}/` })
      const ready = JSON.stringify({ version: 1, type: 'event', event: 'extension.ready', instanceId, profileName })
      socket.write(`${hello}\n${ready}\n`)
    }
    const command = (operation: string, occurrence = 0) => vi.waitFor(() => {
      const matching = received.filter(commandFrame).filter(item => item.operation === operation)
      const next = matching[occurrence]
      if (next === undefined) throw new Error(`Waiting for fixture operation ${operation}`)
      return next
    })
    const respond = (request: Command, result: JsonValue) => {
      send('response', { requestId: request.requestId, ok: true, result })
    }
    const reject = (request: Command, error: Record<string, JsonValue>) => {
      send('response', { requestId: request.requestId, ok: false, error })
    }
    return { socket, serverSocket, closed, send, ready, command, respond, reject, received }
  }
  return { bridge, path, connect, directory, dispose }
}

it('serializes startup and shutdown before publishing a second bootstrap', async () => {
  const { bridge, path } = await fixture()
  const starting = bridge.start()
  await expect(bridge.start()).rejects.toThrow('already running')
  const stopping = bridge.dispose()
  expect(bridge.dispose()).toBe(stopping)
  await starting
  await stopping
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(bridge.start()).rejects.toThrow('already been disposed')
  await expect(bridge.startTask(taskId, {}, new AbortController().signal)).rejects.toThrow('shutting down')
})

it('closes an accepted peer whose native application was still starting', async () => {
  const { bridge, path, connect } = await fixture()
  await bridge.start()
  await expect(bridge.start()).rejects.toThrow('already running')
  const peer = await connect()
  const closing = peer.closed
  await bridge.dispose()
  await closing
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
}, 3000)

it('waits for the owning profile and keeps a single request identity across reconnection', async () => {
  const { bridge, connect } = await fixture()
  await bridge.start()
  const caller = new AbortController()
  const starting = bridge.startTask(taskId, { title: 'Read preview' }, caller.signal)
  const first = await connect()
  first.ready()
  const start = await first.command('task.start')
  expect(start).toMatchObject({ taskId, args: { title: 'Read preview' } })
  first.respond(start, { status: 'ready' })
  await expect(starting).resolves.toEqual({ status: 'ready' })
  await vi.waitFor(() => { expect(first.received).toContainEqual({ version: 1, type: 'ack', requestId: start.requestId }) })

  const listing = bridge.command(taskId, 'tabs.list', {})
  const original = await first.command('tabs.list')
  first.socket.destroy()
  const other = await connect()
  other.ready(otherInstance)
  const replacement = await connect()
  replacement.ready()
  const replay = await replacement.command('tabs.list')
  expect(replay).toEqual(original)
  expect(other.received).toEqual([])
  replacement.respond(replay, { tabs: [] })
  await expect(listing).resolves.toEqual({ tabs: [] })

  const finishing = bridge.finishTask(taskId)
  const finish = await replacement.command('task.finish')
  replacement.respond(finish, { status: 'finished' })
  await expect(finishing).resolves.toEqual({ status: 'finished' })
  expect(() => bridge.command(taskId, 'tabs.list', {})).toThrow('not attached')
})

it('treats cancellation after dispatch as uncertain and acknowledges its late receipt once', async () => {
  const { bridge, connect } = await fixture()
  await bridge.start()
  const peer = await connect()
  peer.ready()
  const starting = bridge.startTask(taskId, {}, new AbortController().signal)
  const start = await peer.command('task.start')
  peer.respond(start, null)
  await starting
  const controller = new AbortController()
  const listing = bridge.command(taskId, 'tabs.list', {}, controller.signal)
  const listed = await peer.command('tabs.list')
  const rejected = expect(listing).rejects.toMatchObject({ name: 'BrowserCommandError', outcomeUnknown: true })
  controller.abort()
  await rejected
  peer.respond(listed, [])
  await vi.waitFor(() => {
    expect(peer.received.filter(item => item !== null && typeof item === 'object' && 'requestId' in item && item.requestId === listed.requestId))
      .toEqual([listed, { version: 1, type: 'ack', requestId: listed.requestId }])
  })
})

it('bounds an absent connection and propagates caller cancellation while waiting', async () => {
  const { bridge } = await fixture({ connectionTimeoutMs: 60, recoveryRetries: 0 })
  await bridge.start()
  await expect(bridge.startTask(taskId, {}, new AbortController().signal)).rejects.toMatchObject({ outcomeUnknown: false })
  const controller = new AbortController()
  const waiting = bridge.startTask(taskId, {}, controller.signal)
  const error = new Error('fixture wait cancelled')
  const rejected = expect(waiting).rejects.toBe(error)
  controller.abort(error)
  await rejected
})

it('preserves the bootstrap written by a newer Host', async () => {
  const { bridge, path } = await fixture()
  await bridge.start()
  const replacement = JSON.stringify({ version: 1, port: 1234, token: 'abc123' })
  await writeFile(path, replacement)
  await bridge.dispose()
  expect(await readFile(path, 'utf8')).toBe(replacement)
})

it('distinguishes a rejected start from an unconfirmed start and releases ownership on cleanup', async () => {
  const { bridge, connect } = await fixture()
  await bridge.start()
  const peer = await connect()
  peer.ready()
  const signal = new AbortController().signal
  const first = bridge.startTask(taskId, {}, signal)
  const refused = expect(first).rejects.toMatchObject({ code: 'fixture-rejected', outcomeUnknown: false })
  peer.reject(await peer.command('task.start'), { message: 'Request refused', code: 'fixture-rejected', outcomeUnknown: false })
  await refused
  expect(() => bridge.command(taskId, 'tabs.list', {})).toThrow('not attached')

  const next = bridge.startTask(taskId, {}, signal)
  const uncertain = expect(next).rejects.toMatchObject({ outcomeUnknown: true })
  peer.reject(await peer.command('task.start', 1), {})
  await uncertain
  const cleanup = bridge.cleanupTask(taskId)
  const finish = await peer.command('task.finish')
  peer.respond(finish, null)
  await cleanup
  expect(() => bridge.command(taskId, 'tabs.list', {})).toThrow('not attached')
})

it('shares the user attention wait and reports a failed handoff without sending a second request', async () => {
  const { bridge, connect } = await fixture()
  await bridge.start()
  const peer = await connect()
  peer.ready()
  const starting = bridge.startTask(taskId, {}, new AbortController().signal)
  peer.respond(await peer.command('task.start'), { status: 'ready' })
  await starting
  const first = bridge.raiseAttention(taskId, 'preview-tab', 'login')
  const controller = new AbortController()
  const second = bridge.raiseAttention(taskId, 'preview-tab', 'login', controller.signal)
  const request = await peer.command('attention.raise')
  const canceled = expect(second).rejects.toMatchObject({ name: 'AbortError' })
  controller.abort()
  await canceled
  peer.respond(request, { status: 'waiting' })
  peer.send('event', { event: 'attention.raised', taskId, tabRef: 'preview-tab' })
  peer.send('event', { event: 'attention.resolved', taskId, tabRef: 'old-tab' })
  peer.send('event', { event: 'attention.resolved', taskId, tabRef: 'preview-tab' })
  await expect(first).resolves.toEqual({ taskId, tabRef: 'preview-tab', reason: 'login', status: 'resolved' })
  expect(peer.received.filter(commandFrame).filter(item => item.operation === 'attention.raise')).toHaveLength(1)

  const stopped = bridge.raiseAttention(taskId, 'preview-tab', 'login')
  const rejection = expect(stopped).rejects.toMatchObject({ outcomeUnknown: false })
  peer.respond(await peer.command('attention.raise', 1), { status: 'waiting' })
  peer.send('event', { event: 'attention.cancelled', taskId, tabRef: 'preview-tab' })
  await rejection
  await expect(stopped).rejects.toThrow('before the challenge cleared')

  const resumed = bridge.raiseAttention(taskId, 'preview-tab', 'login')
  peer.respond(await peer.command('attention.raise', 2), { status: 'resolved' })
  await expect(resumed).resolves.toEqual({ status: 'resolved' })
})

it('keeps a sent command uncertain when its original native profile does not reconnect', async () => {
  const { bridge, connect } = await fixture({ connectionTimeoutMs: 350, recoveryRetries: 1 })
  await bridge.start()
  const peer = await connect()
  peer.ready()
  const starting = bridge.startTask(taskId, {}, new AbortController().signal)
  peer.respond(await peer.command('task.start'), null)
  await starting
  const listing = bridge.command(taskId, 'tabs.list', {})
  const unavailable = expect(listing).rejects.toMatchObject({ outcomeUnknown: true, retryable: false })
  await peer.command('tabs.list')
  peer.socket.destroy()
  const replacement = await connect()
  replacement.ready(otherInstance)
  await unavailable
  expect(replacement.received).toEqual([])
})

it.each([
  ['darwin', ['Library', 'Application Support']],
  ['linux', ['.config']],
  ['win32', []],
] as const)('uses the native bootstrap directory for %s', async (system, folders) => {
  vi.mocked(platform).mockReturnValue(system)
  const { bridge, directory, path } = await fixture()
  expect(path).toBe(join(directory, ...folders, 'Verboo Code', 'browser-extension', 'bridge.json'))
  await bridge.start()
  expect((await stat(path)).isFile()).toBe(true)
  await rm(path)
  await bridge.dispose()
  if (system === 'win32') {
    vi.stubEnv('APPDATA', undefined)
    expect(bootstrapFilePath()).toBe(join(directory, 'AppData', 'Roaming', 'Verboo Code', 'browser-extension', 'bridge.json'))
  }
})

it('releases the listener and its temporary bootstrap after publication fails', async () => {
  const { bridge, path } = await fixture()
  await mkdir(path, { recursive: true })
  await expect(bridge.start()).rejects.toThrow()
  expect(await readdir(dirname(path))).toEqual(['bridge.json'])
  await rm(path, { recursive: true })
  await bridge.start()
  await bridge.dispose()
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each(['incompatible-version', 'incomplete-instance', 'replaced-instance', 'partial-payload', 'event-version', 'unknown-message'] as const)(
  'closes a native connection with %s independently of the Host', async (fault) => {
    const { bridge, connect } = await fixture()
    await bridge.start()
    const peer = await connect()
    const closed = peer.closed
    if (fault === 'incompatible-version') peer.ready(firstInstance, 0)
    else if (fault === 'incomplete-instance') peer.ready('incomplete')
    else {
      peer.ready()
      if (fault === 'replaced-instance') peer.send('event', { event: 'extension.ready', instanceId: otherInstance })
      if (fault === 'partial-payload') peer.socket.write('{"type":\n')
      if (fault === 'event-version') peer.send('event', { version: 0, event: 'extension.telemetry' })
      if (fault === 'unknown-message') peer.send('response', { result: null })
    }
    await closed
    const replacement = await connect()
    replacement.ready()
    const start = bridge.startTask(taskId, {}, new AbortController().signal)
    replacement.respond(await replacement.command('task.start'), { tabs: 0, names: ['Preview'] })
    await expect(start).resolves.toEqual({ tabs: 0, names: ['Preview'] })
  },
)

it('starts and reconciles a task in the explicitly selected Chrome profile', async () => {
  const { bridge, connect } = await fixture()
  await bridge.start()
  const personal = await connect()
  const work = await connect()
  const workId = 'fixture-instance-work'
  personal.ready(firstInstance)
  work.ready(workId, 1, undefined, 'Work')
  const signal = new AbortController().signal
  await vi.waitFor(async () => {
    expect(await bridge.profiles(signal)).toEqual([
      { instanceId: firstInstance },
      { instanceId: workId, name: 'Work' },
    ])
  })
  const started = bridge.startTask(taskId, {}, signal, workId)
  work.respond(await work.command('task.start'), { tabRef: 'tab-1' })
  await expect(started).resolves.toEqual({ tabRef: 'tab-1' })
  const reconciled = bridge.startTask(taskId, {}, signal)
  work.respond(await work.command('task.start', 1), { tabRef: 'tab-1', resumed: true })
  await expect(reconciled).resolves.toEqual({ tabRef: 'tab-1', resumed: true })
  expect(personal.received.filter(commandFrame)).toEqual([])
})

it('bounds requests admitted concurrently and releases all caller cancellations', async () => {
  const { bridge, connect } = await fixture()
  await bridge.start()
  const peer = await connect()
  peer.ready()
  const starting = bridge.startTask(taskId, {}, new AbortController().signal)
  peer.respond(await peer.command('task.start'), null)
  await starting
  await expect(bridge.command(taskId, 'tabs.list', { label: 'x'.repeat(1024 * 1024) })).rejects.toThrow('size limit')
  const controller = new AbortController()
  const calls = Array.from({ length: 65 }, () => bridge.command(taskId, 'tabs.list', {}, controller.signal))
  const settled = Promise.allSettled(calls)
  await peer.command('tabs.list', 63)
  await expect(calls[64]).rejects.toThrow('too many browser commands')
  await expect(bridge.command(taskId, 'tabs.list', {})).rejects.toThrow('too many browser commands')
  controller.abort()
  const results = await settled
  expect(results.slice(0, 64)).toMatchObject(Array.from({ length: 64 }, () => ({
    status: 'rejected', reason: { outcomeUnknown: true },
  })))
  const listing = bridge.command(taskId, 'tabs.list', {})
  peer.respond(await peer.command('tabs.list', 64), [])
  await expect(listing).resolves.toEqual([])
})

it('finishes a waiting browser handoff only when its owning native profile can still observe it', async () => {
  const { bridge, connect } = await fixture()
  await bridge.start()
  const peer = await connect()
  peer.ready()
  const starting = bridge.startTask(taskId, {}, new AbortController().signal)
  peer.respond(await peer.command('task.start'), { status: 'ready' })
  await starting
  const controller = new AbortController()
  const prompt = bridge.raiseAttention(taskId, 'preview-tab', 'login', controller.signal)
  const request = await peer.command('attention.raise')
  peer.respond(request, { status: 'waiting' })
  await vi.waitFor(() => { expect(peer.received).toContainEqual({ version: 1, type: 'ack', requestId: request.requestId }) })
  const failed = expect(prompt).rejects.toThrow('disconnected while waiting')
  peer.socket.destroy()
  await failed
})

it('settles a connection waiter promptly when its Host closes', async () => {
  const { bridge } = await fixture()
  await bridge.start()
  const waiting = bridge.startTask(taskId, {}, new AbortController().signal)
  const stopping = expect(waiting).rejects.toThrow('shutting down')
  await bridge.dispose()
  await stopping
})

it.each(['exception', 'callback'] as const)('preserves the accepted receipt when the acknowledgement fails by %s', async (mode) => {
  const { bridge, connect } = await fixture()
  await bridge.start()
  const peer = await connect()
  peer.ready()
  const startup = bridge.startTask(taskId, {}, new AbortController().signal)
  peer.respond(await peer.command('task.start'), { status: 'ready' })
  await startup
  const listing = bridge.command(taskId, 'tabs.list', {})
  const request = await peer.command('tabs.list')
  const closed = peer.closed
  const failure = new Error('Fixture acknowledgement unavailable')
  failWrite(peer.serverSocket, mode, failure)
  peer.respond(request, { tabs: [] })
  await expect(listing).resolves.toEqual({ tabs: [] })
  await closed
})

it('releases a native connection that times out before it is ready', async () => {
  const { bridge, connect } = await fixture()
  await bridge.start()
  const peer = await connect()
  const closed = peer.closed
  peer.serverSocket.emit('timeout')
  await closed
  expect(peer.received).toEqual([])
  await bridge.dispose()
})

it.each([false, true])('bounds one native message under either stream framing (%s)', async (terminated) => {
  const { bridge, connect } = await fixture()
  await bridge.start()
  const peer = await connect()
  // Use the same delivery callback for both coalesced and fragmented input.
  const frame = Buffer.alloc(1024 * 1024 + 2, ' ')
  if (terminated) frame[frame.length - 1] = 10
  const closed = peer.closed
  peer.serverSocket.emit('data', frame)
  await closed
  expect(peer.received).toEqual([])
})

it('closes a native connection that still uses a previous Host token', async () => {
  const { bridge, connect } = await fixture()
  await bridge.start()
  const inactive = await connect()
  const closed = inactive.closed
  inactive.ready(firstInstance, 1, '0'.repeat(64))
  await closed
  const active = await connect()
  active.ready()
  const started = bridge.startTask(taskId, {}, new AbortController().signal)
  active.respond(await active.command('task.start'), { status: 'ready' })
  await expect(started).resolves.toEqual({ status: 'ready' })
})

it('reports a missing native profile before a command has been dispatched', async () => {
  const { bridge, connect } = await fixture({ connectionTimeoutMs: 200, recoveryRetries: 0 })
  await bridge.start()
  const peer = await connect()
  peer.ready()
  const startup = bridge.startTask(taskId, {}, new AbortController().signal)
  const start = await peer.command('task.start')
  peer.respond(start, null)
  await startup
  await vi.waitFor(() => { expect(peer.received).toContainEqual({ version: 1, type: 'ack', requestId: start.requestId }) })
  const close = once(peer.serverSocket, 'close')
  peer.socket.end()
  await close
  await expect(bridge.command(taskId, 'tabs.list', {})).rejects.toMatchObject({ outcomeUnknown: false })
  const notAdmitted = new AbortController()
  const canceled = expect(bridge.command(taskId, 'tabs.list', {}, notAdmitted.signal)).rejects.toThrow('connection wait canceled')
  notAdmitted.abort('fixture canceled without an Error')
  await canceled
})

it('rejects commands in flight when the running loopback server fails', async () => {
  const { bridge, connect } = await fixture()
  await bridge.start()
  const peer = await connect()
  peer.ready()
  const startup = bridge.startTask(taskId, {}, new AbortController().signal)
  peer.respond(await peer.command('task.start'), null)
  await startup
  const listing = bridge.command(taskId, 'tabs.list', {})
  await peer.command('tabs.list')
  const error = new Error('Fixture loopback transport unavailable')
  const failed = expect(listing).rejects.toBe(error)
  const closed = peer.closed
  listener().emit('error', error)
  await failed
  await closed
})

it('settles shutdown after a startup error while leaving the existing path alone', async () => {
  const { bridge, path } = await fixture()
  await mkdir(path, { recursive: true })
  const starting = bridge.start()
  const failed = expect(starting).rejects.toThrow()
  const stopped = bridge.dispose()
  await failed
  await stopped
  expect((await stat(path)).isDirectory()).toBe(true)
  expect(await readdir(dirname(path))).toEqual(['bridge.json'])
})

it('rejects startup without a bound address and can start again after recovery', async () => {
  const { bridge, path } = await fixture()
  const address = vi.spyOn(Server.prototype, 'address').mockReturnValueOnce(null)
  await expect(bridge.start()).rejects.toThrow('did not bind a TCP port')
  address.mockRestore()
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
  await bridge.start()
  expect((await stat(path)).isFile()).toBe(true)
})

it('returns the original listener error when the socket could not be bound', async () => {
  const { bridge, path } = await fixture()
  const failure = new Error('Fixture listener unavailable')
  const bind = vi.spyOn(Server.prototype, 'listen').mockImplementationOnce(function (this: Server) {
    queueMicrotask(() => { this.emit('error', failure) })
    return this
  })
  await expect(bridge.start()).rejects.toBe(failure)
  bind.mockRestore()
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
  await bridge.start()
  expect((await stat(path)).isFile()).toBe(true)
})

it('removes its own bootstrap after the operating system has already closed the listener', async () => {
  const { bridge, path, dispose } = await fixture()
  await bridge.start()
  await new Promise<void>((resolve, reject) => {
    listener().close((error) => {
      if (error !== undefined) reject(error)
      else resolve()
    })
  })
  await expect(dispose()).rejects.toMatchObject({ code: 'ERR_SERVER_NOT_RUNNING' })
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('reports an unrecognized bootstrap without removing that ownership evidence', async () => {
  const { bridge, path, dispose } = await fixture()
  await bridge.start()
  const unrecognized = 'fixture contents from a later application'
  await writeFile(path, unrecognized)
  await expect(dispose()).rejects.toThrow(SyntaxError)
  expect(await readFile(path, 'utf8')).toBe(unrecognized)
})

it.each(['exception', 'callback'] as const)('bounds a command whose socket write fails by %s', async (mode) => {
  const { bridge, connect } = await fixture({ connectionTimeoutMs: 500, recoveryRetries: 0 })
  await bridge.start()
  const peer = await connect()
  peer.ready()
  const startup = bridge.startTask(taskId, {}, new AbortController().signal)
  peer.respond(await peer.command('task.start'), null)
  await startup
  const failure = new Error('Fixture command transport unavailable')
  const closing = peer.closed
  failWrite(peer.serverSocket, mode, failure)
  peer.serverSocket.emit('error', failure)
  await expect(bridge.command(taskId, 'tabs.list', {})).rejects.toMatchObject({ outcomeUnknown: true, cause: failure })
  await closing
  expect(peer.received.filter(commandFrame).map(item => item.operation)).toEqual(['task.start'])
})

it.each(['missing-result', 'nested-result'] as const)('treats a malformed successful response as uncertain (%s)', async (mode) => {
  const { bridge, connect } = await fixture()
  await bridge.start()
  const peer = await connect()
  peer.ready()
  const started = bridge.startTask(taskId, {}, new AbortController().signal)
  const rejected = expect(started).rejects.toMatchObject({ outcomeUnknown: true })
  const request = await peer.command('task.start')
  let value: JsonValue = null
  for (let level = 0; level < 66; level++) value = [value]
  peer.send('response', { requestId: request.requestId, ok: true, ...(mode === 'nested-result' ? { result: value } : {}) })
  await rejected
  const cleanup = bridge.cleanupTask(taskId)
  peer.respond(await peer.command('task.finish'), null)
  await cleanup
})

it('keeps an observation unsent if its native connection disappears at admission', async () => {
  const { bridge, connect } = await fixture({ connectionTimeoutMs: 500, recoveryRetries: 0 })
  await bridge.start()
  const peer = await connect()
  peer.ready()
  const starting = bridge.startTask(taskId, {}, new AbortController().signal)
  const start = await peer.command('task.start')
  peer.respond(start, null)
  await starting
  await vi.waitFor(() => { expect(peer.received).toContainEqual({ version: 1, type: 'ack', requestId: start.requestId }) })
  const listing = bridge.command(taskId, 'tabs.list', {})
  const rejected = expect(listing).rejects.toThrow('before the browser command was sent')
  const closing = peer.closed
  peer.serverSocket.destroy()
  await rejected
  await closing
  expect(peer.received.filter(commandFrame).map(item => item.operation)).toEqual(['task.start'])
})

it.each(['completed', 'disappeared', 'owner-ended'] as const)('settles attention when its user or owner is %s', async (mode) => {
  const { bridge, connect } = await fixture()
  await bridge.start()
  const peer = await connect()
  peer.ready()
  const starting = bridge.startTask(taskId, {}, new AbortController().signal)
  peer.respond(await peer.command('task.start'), null)
  await starting
  const controller = new AbortController()
  const attention = bridge.raiseAttention(taskId, 'preview-tab', 'login', controller.signal)
  const request = await peer.command('attention.raise')
  peer.respond(request, { status: 'waiting' })
  await vi.waitFor(() => { expect(peer.received).toContainEqual({ version: 1, type: 'ack', requestId: request.requestId }) })
  peer.send('event', { event: 'extension.telemetry' })
  peer.send('event', { event: 'attention.resolved', taskId })
  if (mode === 'completed') {
    peer.send('event', { event: 'attention.resolved', taskId, tabRef: 'preview-tab' })
    await expect(attention).resolves.toMatchObject({ status: 'resolved' })
  } else if (mode === 'disappeared') {
    const disappeared = expect(attention).rejects.toThrow('no longer accessible')
    peer.send('event', { event: 'attention.unavailable', taskId, tabRef: 'preview-tab' })
    await disappeared
  } else {
    const ended = expect(attention).rejects.toThrow('owner was disposed')
    bridge.forgetTask(taskId)
    await ended
  }
})

it('keeps two profile requests independent when one native connection is replaced', async () => {
  const { bridge, connect } = await fixture()
  await bridge.start()
  const signal = new AbortController().signal
  const boot = async (id: string, instanceId: string) => {
    const peer = await connect()
    peer.ready(instanceId)
    const pending = bridge.startTask(id, {}, signal)
    const start = await peer.command('task.start')
    peer.respond(start, null)
    await pending
    await vi.waitFor(() => { expect(peer.received).toContainEqual({ version: 1, type: 'ack', requestId: start.requestId }) })
    return peer
  }
  const former = await boot(taskId, firstInstance)
  const firstClosed = once(former.serverSocket, 'close')
  former.socket.end()
  await firstClosed
  const secondTask = 'another-conversation'
  const other = await boot(secondTask, otherInstance)
  const replacement = await connect()
  replacement.ready(firstInstance)
  const firstPending = bridge.raiseAttention(taskId, 'tab-a', 'login', signal)
  const original = await replacement.command('attention.raise')
  const otherPending = bridge.raiseAttention(secondTask, 'tab-b', 'login', signal)
  const otherAttention = await other.command('attention.raise')
  other.respond(otherAttention, { status: 'waiting' })
  const listing = bridge.command(secondTask, 'tabs.list', {})
  const otherListing = await other.command('tabs.list')
  other.respond(original, { status: 'resolved' })
  other.send('event', { event: 'attention.resolved', taskId, tabRef: 'tab-a' })
  replacement.socket.destroy()

  const reconnected = await connect()
  reconnected.ready(firstInstance)
  const retried = await reconnected.command('attention.raise')
  expect(retried).toEqual(original)
  reconnected.respond(retried, { status: 'resolved' })
  await expect(firstPending).resolves.toEqual({ status: 'resolved' })
  bridge.forgetTask(taskId)
  other.respond(otherListing, { tabs: [] })
  other.send('event', { event: 'attention.resolved', taskId: secondTask, tabRef: 'tab-b' })
  await expect(otherPending).resolves.toMatchObject({ taskId: secondTask, tabRef: 'tab-b', status: 'resolved' })
  await expect(listing).resolves.toEqual({ tabs: [] })
})

it('releases the user attention wait when the native handoff is refused', async () => {
  const { bridge, connect } = await fixture()
  await bridge.start()
  const peer = await connect()
  peer.ready()
  const started = bridge.startTask(taskId, {}, new AbortController().signal)
  peer.respond(await peer.command('task.start'), null)
  await started
  const blocked = bridge.raiseAttention(taskId, 'tab', 'login')
  const rejected = expect(blocked).rejects.toThrow('Fixture handoff refused')
  peer.reject(await peer.command('attention.raise'), { message: 'Fixture handoff refused', outcomeUnknown: false })
  await rejected
  const reopened = bridge.raiseAttention(taskId, 'tab', 'login')
  peer.respond(await peer.command('attention.raise', 1), { status: 'resolved' })
  await expect(reopened).resolves.toEqual({ status: 'resolved' })
})
