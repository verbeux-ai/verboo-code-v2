/** Physical WebSocket selection and Host mount resolution. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  openConnectionWebSocket,
  type ConnectionWebSocket,
  type ConnectionWebSocketFactory,
} from '../src/client/socket.ts'

function socketProbe(): ConnectionWebSocket {
  return {
    readyState: 0,
    send: vi.fn(),
    close: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }
}

afterEach(() => { vi.unstubAllGlobals() })

describe('Connection WebSocket carrier', () => {
  it('requires an explicit Host base outside a document before opening a socket', () => {
    const factory = vi.fn<ConnectionWebSocketFactory>()

    expect(typeof document).toBe('undefined')
    expect(() => openConnectionWebSocket('/api/remote.mux', factory))
      .toThrow('connection: WebSocket carrier requires streamBaseUrl outside a document')
    expect(factory).not.toHaveBeenCalled()
  })

  it.each([
    ['http://host.example/tools/dsh/', 'ws://host.example/tools/dsh/api/remote.mux'],
    ['https://host.example/tools/dsh/', 'wss://host.example/tools/dsh/api/remote.mux'],
  ])('resolves the channel beneath the explicit Host base %s', (base, expected) => {
    const socket = socketProbe()
    const factory = vi.fn<ConnectionWebSocketFactory>().mockReturnValue(socket)

    expect(openConnectionWebSocket('/api/remote.mux', factory, base)).toBe(socket)
    expect(factory).toHaveBeenCalledExactlyOnceWith(expected)
  })

  it('uses the browser WebSocket and document base when no carrier is supplied', () => {
    const socket = socketProbe()
    const browserSocket = vi.fn(function (_url: string) { return socket })
    vi.stubGlobal('document', { baseURI: 'https://browser.example/mounted/' } satisfies Pick<Document, 'baseURI'>)
    vi.stubGlobal('WebSocket', browserSocket)
    try {
      expect(openConnectionWebSocket('/api/remote.mux')).toBe(socket)
      expect(browserSocket).toHaveBeenCalledExactlyOnceWith('wss://browser.example/mounted/api/remote.mux')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('falls back once when the Worker script fails before opening a transport', () => {
    const worker = Object.assign(new EventTarget(), { terminate: vi.fn(), postMessage: vi.fn() })
    const native = Object.assign(new EventTarget(), { send: vi.fn(), close: vi.fn() })
    const browserSocket = vi.fn(function () { return native })
    Object.assign(browserSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 })
    vi.stubGlobal('document', { baseURI: 'https://browser.example/mounted/' })
    vi.stubGlobal('WebSocket', browserSocket)
    vi.stubGlobal('Worker', function () { return worker })

    const socket = openConnectionWebSocket('/api/remote.mux')
    const onOpen = vi.fn()
    const onClose = vi.fn()
    socket.addEventListener('open', onOpen)
    socket.addEventListener('close', onClose)
    worker.dispatchEvent(new Event('error'))
    worker.dispatchEvent(new Event('error'))
    expect(worker.postMessage).not.toHaveBeenCalled()
    expect(browserSocket).toHaveBeenCalledExactlyOnceWith('wss://browser.example/mounted/api/remote.mux')
    native.dispatchEvent(new Event('open'))
    socket.send('frame')
    socket.close(1000)
    native.dispatchEvent(new Event('close'))
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(native.send).toHaveBeenCalledExactlyOnceWith('frame')
    expect(native.close).toHaveBeenCalledExactlyOnceWith(1000, undefined)
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
