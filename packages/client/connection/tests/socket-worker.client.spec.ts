import { afterEach, expect, it, vi } from 'vitest'
import { openBrowserSocket, runSocketWorker } from '../src/client/socket-worker.ts'

const url = 'wss://example.test/api/remote.mux'
class FakeWebSocket extends EventTarget {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  readyState = FakeWebSocket.CONNECTING
  send = vi.fn<(text: string) => void>()
  close = vi.fn<(code?: number, reason?: string) => void>()
  constructor(readonly url: string) {
    super()
    if (url === 'invalid') throw new TypeError('invalid WebSocket URL')
    natives.push(this)
  }
  open(): void {
    this.readyState = FakeWebSocket.OPEN
    this.dispatchEvent(new Event('open'))
  }
}

class FakeWorker extends EventTarget {
  postMessage = vi.fn<(command: object) => void>()
  terminate = vi.fn()
  constructor() {
    super()
    workers.push(this)
  }
  notice(data: object): void {
    this.dispatchEvent(new MessageEvent('message', { data }))
  }
}

const natives: FakeWebSocket[] = []
const workers: FakeWorker[] = []
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  natives.length = 0
  workers.length = 0
})

function workerFixture() {
  vi.stubGlobal('document', {})
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.stubGlobal('Worker', FakeWorker)
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  return { revoke }
}

it('uses the native API in environments without a browser worker', () => {
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.stubGlobal('document', undefined)
  expect(openBrowserSocket(url)).toBe(natives[0])
  vi.stubGlobal('document', {})
  vi.stubGlobal('Worker', undefined)
  expect(openBrowserSocket(url)).toBe(natives[1])
})

it('releases the blob and uses the native API when policy rejects construction', () => {
  const { revoke } = workerFixture()
  vi.stubGlobal('Worker', function rejectWorker() {
    throw new DOMException('Worker rejected', 'SecurityError')
  })
  expect(openBrowserSocket(url)).toBe(natives[0])
  expect(revoke).toHaveBeenCalledOnce()
})

it('relays worker frames and closes only the owned transport', () => {
  const { revoke } = workerFixture()
  const socket = openBrowserSocket(url)
  const [worker] = workers
  const opened = vi.fn()
  const message = vi.fn()
  const closed = vi.fn()
  socket.addEventListener('open', opened)
  socket.addEventListener('message', message)
  socket.addEventListener('close', closed)
  expect(() => { socket.send('premature') }).toThrow('still connecting')
  expect(revoke).not.toHaveBeenCalled()
  worker!.notice({ type: 'worker-ready' })
  worker!.notice({ type: 'worker-ready' })
  expect(revoke).toHaveBeenCalledOnce()
  expect(worker!.postMessage.mock.calls).toEqual([[{ type: 'connect', url }]])
  worker!.notice({ type: 'open' })
  worker!.notice({ type: 'worker-ready' })
  worker!.notice({ type: 'open' })
  expect(opened).toHaveBeenCalledOnce()
  worker!.notice({ type: 'message', data: '{"ok":true}' })
  expect(message).toHaveBeenCalledWith(expect.objectContaining({ data: '{"ok":true}' }))
  socket.removeEventListener('message', message)
  worker!.notice({ type: 'message', data: 'ignored' })
  expect(message).toHaveBeenCalledOnce()
  socket.send('payload')
  expect(worker!.postMessage).toHaveBeenLastCalledWith({ type: 'send', text: 'payload' })
  socket.close(1000, 'done')
  socket.close()
  socket.send('late')
  expect(worker!.postMessage.mock.calls).toHaveLength(3)
  expect(worker!.postMessage).toHaveBeenLastCalledWith({ type: 'close', code: 1000, reason: 'done' })
  worker!.notice({ type: 'close' })
  worker!.notice({ type: 'message', data: 'late' })
  expect(socket.readyState).toBe(FakeWebSocket.CLOSED)
  expect(closed).toHaveBeenCalledOnce()
  expect(worker!.terminate).toHaveBeenCalledOnce()
})

it('ends an unstarted worker without opening a WebSocket', async () => {
  const { revoke } = workerFixture()
  const socket = openBrowserSocket(url)
  const [worker] = workers
  socket.close()
  worker!.notice({ type: 'worker-ready' })
  worker!.notice({ type: 'close' })
  await Promise.resolve()
  expect(worker!.postMessage).not.toHaveBeenCalled()
  expect(worker!.terminate).toHaveBeenCalledOnce()
  expect(revoke).toHaveBeenCalledOnce()
  expect(socket.readyState).toBe(FakeWebSocket.CLOSED)
  expect(natives).toHaveLength(0)
})

it('falls back before the worker starts a socket and relays native events', () => {
  const { revoke } = workerFixture()
  const socket = openBrowserSocket(url)
  const [worker] = workers
  const listener = vi.fn()
  socket.addEventListener('message', listener)
  socket.addEventListener('error', listener)
  worker!.dispatchEvent(new Event('error'))
  expect(revoke).toHaveBeenCalledOnce()
  worker!.notice({ type: 'open' })
  const [native] = natives
  native!.open()
  native!.dispatchEvent(new MessageEvent('message', { data: 'fallback' }))
  native!.dispatchEvent(new Event('error'))
  expect(listener).toHaveBeenCalledTimes(2)
  expect(socket.readyState).toBe(FakeWebSocket.OPEN)
  socket.send('native payload')
  expect(native!.send).toHaveBeenCalledWith('native payload')
  socket.close()
  expect(native!.close).toHaveBeenCalledWith(undefined, undefined)
  native!.dispatchEvent(new Event('close'))
  worker!.dispatchEvent(new Event('error'))
  expect(socket.readyState).toBe(FakeWebSocket.CLOSED)
  expect(natives).toHaveLength(1)
})

it('reports a worker failure after the handshake to the caller without a second connection', () => {
  workerFixture()
  const socket = openBrowserSocket(url)
  const [worker] = workers
  const errors = vi.fn()
  socket.addEventListener('error', errors)
  worker!.notice({ type: 'worker-ready' })
  socket.close()
  expect(worker!.postMessage).toHaveBeenLastCalledWith({ type: 'close' })
  worker!.dispatchEvent(new Event('error'))
  worker!.dispatchEvent(new Event('error'))
  expect(errors).toHaveBeenCalledOnce()
  expect(worker!.terminate).toHaveBeenCalledOnce()
  expect(natives).toHaveLength(0)
})

it('runs the worker-side dispatcher with the browser socket event surface', () => {
  vi.stubGlobal('WebSocket', FakeWebSocket)
  const worker = {
    onmessage: null as ((event: { data: object }) => void) | null,
    postMessage: vi.fn<(notice: object) => void>(),
  }
  vi.stubGlobal('self', worker)
  runSocketWorker()
  expect(worker.postMessage).toHaveBeenCalledWith({ type: 'worker-ready' })
  const send = (data: object) => { worker.onmessage!({ data }) }
  send({ type: 'send', text: 'too early' })
  send({ type: 'close' })
  send({ type: 'connect', url: 'invalid' })
  expect(worker.postMessage.mock.calls.slice(-2)).toEqual([[{ type: 'error' }], [{ type: 'close' }]])
  send({ type: 'connect', url })
  const [socket] = natives
  send({ type: 'send', text: 'still connecting' })
  expect(socket!.send).not.toHaveBeenCalled()
  socket!.open()
  send({ type: 'send', text: 'ready' })
  expect(socket!.send).toHaveBeenCalledWith('ready')
  socket!.dispatchEvent(new MessageEvent('message', { data: 'reply' }))
  socket!.dispatchEvent(new Event('error'))
  send({ type: 'close', code: 1000, reason: 'done' })
  expect(socket!.close).toHaveBeenCalledWith(1000, 'done')
  socket!.dispatchEvent(new Event('close'))
  expect(worker.postMessage.mock.calls.slice(-4)).toEqual([
    [{ type: 'open' }], [{ type: 'message', data: 'reply' }], [{ type: 'error' }], [{ type: 'close' }],
  ])
})
