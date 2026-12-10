/** Own the browser socket on a separate thread so rendering cannot delay transport reads. */
import type { ConnectionWebSocket } from './socket.ts'

type SocketCommand =
  | { readonly type: 'connect'; readonly url: string }
  | { readonly type: 'send'; readonly text: string }
  | { readonly type: 'close'; readonly code?: number; readonly reason?: string }

type SocketNotice =
  | { readonly type: 'worker-ready' | 'open' | 'error' | 'close' }
  | { readonly type: 'message'; readonly data: unknown }

/** Serialized into a dedicated Worker. It has no imports or shared state. */
export function runSocketWorker(): void {
  const scope: {
    onmessage: ((event: MessageEvent<SocketCommand>) => void) | null
    postMessage(notice: SocketNotice): void
  } = self
  let socket: WebSocket | undefined
  scope.onmessage = ({ data }) => {
    switch (data.type) {
      case 'connect': {
        try {
          socket = new WebSocket(data.url)
          socket.addEventListener('open', () => { scope.postMessage({ type: 'open' }) })
          socket.addEventListener('close', () => { scope.postMessage({ type: 'close' }) })
          socket.addEventListener('error', () => { scope.postMessage({ type: 'error' }) })
          socket.addEventListener('message', (event) => {
            scope.postMessage({ type: 'message', data: event.data })
          })
        } catch {
          scope.postMessage({ type: 'error' })
          scope.postMessage({ type: 'close' })
        }
        break
      }
      case 'send':
        if (socket?.readyState === WebSocket.OPEN) socket.send(data.text)
        break
      case 'close':
        socket?.close(data.code, data.reason)
        break
    }
  }
  scope.postMessage({ type: 'worker-ready' })
}

/**
 * Connect the browser transport through a worker when the environment supports it.
 * @param url - WebSocket address of the Host.
 * @returns A connection socket with the browser WebSocket event interface.
 */
export function openBrowserSocket(url: string): ConnectionWebSocket {
  if (typeof document === 'undefined' || typeof Worker !== 'function') return new WebSocket(url)
  let source: string | undefined = URL.createObjectURL(new Blob([`(${runSocketWorker.toString()})()`], { type: 'text/javascript' }))
  const releaseSource = () => {
    if (source === undefined) return
    URL.revokeObjectURL(source)
    source = undefined
  }
  let worker: Worker
  try {
    worker = new Worker(source, { name: 'dsh-connection' })
  } catch {
    releaseSource()
    return new WebSocket(url)
  }

  const events = new EventTarget()
  let state: number = WebSocket.CONNECTING
  let workerConnecting = false
  let native: WebSocket | undefined
  function finish() {
    if (state === WebSocket.CLOSED) return
    state = WebSocket.CLOSED
    releaseSource()
    worker.terminate()
    events.dispatchEvent(new Event('close'))
  }
  function notice(data: SocketNotice) {
    if (state === WebSocket.CLOSED) return
    if (data.type === 'worker-ready') {
      if (state !== WebSocket.CONNECTING || workerConnecting) return
      // WebKit can still be loading the blob after Worker construction returns.
      releaseSource()
      workerConnecting = true
      post({ type: 'connect', url })
      return
    }
    if (data.type === 'close') { finish(); return }
    if (data.type === 'open') {
      if (state !== WebSocket.CONNECTING) return
      state = WebSocket.OPEN
    }
    events.dispatchEvent(data.type === 'message'
      ? new MessageEvent('message', { data: data.data })
      : new Event(data.type))
  }
  const post = (command: SocketCommand): void => { worker.postMessage(command) }
  worker.addEventListener('message', ({ data }: MessageEvent<SocketNotice>) => {
    if (native === undefined) notice(data)
  })
  worker.addEventListener('error', () => {
    if (state === WebSocket.CLOSED || native !== undefined) return
    if (state === WebSocket.CONNECTING && !workerConnecting) {
      // A policy can reject the script asynchronously. No transport was
      // started in the Worker before its handshake.
      worker.terminate()
      releaseSource()
      native = new WebSocket(url)
      native.addEventListener('open', () => { notice({ type: 'open' }) })
      native.addEventListener('error', () => { notice({ type: 'error' }) })
      native.addEventListener('close', () => { notice({ type: 'close' }) })
      native.addEventListener('message', (event) => { notice({ type: 'message', data: event.data }) })
      return
    }
    notice({ type: 'error' })
    finish()
  })
  return {
    get readyState() { return state },
    send(text) {
      if (state === WebSocket.CONNECTING) throw new DOMException('WebSocket is still connecting', 'InvalidStateError')
      if (state !== WebSocket.OPEN) return
      if (native !== undefined) native.send(text)
      else post({ type: 'send', text })
    },
    close(code, reason) {
      if (state >= WebSocket.CLOSING) return
      state = WebSocket.CLOSING
      if (native !== undefined) native.close(code, reason)
      else if (workerConnecting) {
        post({ type: 'close', ...code === undefined ? {} : { code }, ...reason === undefined ? {} : { reason } })
      } else queueMicrotask(finish)
    },
    addEventListener: events.addEventListener.bind(events) as ConnectionWebSocket['addEventListener'],
    removeEventListener: events.removeEventListener.bind(events) as ConnectionWebSocket['removeEventListener'],
  }
}
