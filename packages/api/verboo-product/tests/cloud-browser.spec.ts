/** The view of the browser on a server survives its connection and keeps only what the screen still needs. */
import type { Duplex } from 'node:stream'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { BrowserMessages, encodeInput, watchBrowser } from '../src/cloud-browser.ts'
import { CloudLink } from '../src/cloud-link.ts'
import type { ServerBrowserFrame, ServerBrowserInput } from '../src/types.ts'
import { answer, serve } from './server-fixture.ts'

const id = 'talk-1' as SessionId
const tabs = { type: 'state', tabs: [{ id: 'a', url: 'http://localhost:3000/', title: 'Shop' }], active: 'a', back: false, forward: true, attached: true, working: false, uses: 0, user: false, downloads: [] }

const message = (kind: string, body: Buffer): Buffer => {
  const head = Buffer.alloc(5)
  head.write(kind)
  head.writeUInt32BE(body.length, 1)
  return Buffer.concat([head, body])
}
const json = (value: unknown): Buffer => message('J', Buffer.from(JSON.stringify(value)))
const picture = (number: number, image: string): Buffer => {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(number, 0)
  head.writeUInt16BE(800, 4)
  head.writeUInt16BE(600, 6)
  return message('F', Buffer.concat([head, Buffer.from(image)]))
}

async function *nothing(): AsyncGenerator<ServerBrowserInput> { await new Promise(() => undefined) }

async function fixture(options: {
  refuse?: number[]
  state?: () => [number, unknown]
  onUpgrade?: (socket: Duplex, count: number) => void
} = {}) {
  let sessions = 0
  let upgrades = 0
  const refusals = [...options.refuse ?? []]
  const seen: string[] = []
  const { https, server } = await serve((request, response) => {
    seen.push(`${String(request.method)} ${String(request.url)}`)
    if (request.url === '/v1/cloud/session') { answer(response, 200, { session: `fixture-session-of-login-${String(++sessions)}` }); return }
    const [status, body] = options.state?.() ?? [200, { state: 'preparing' }]
    answer(response, status, body)
  })
  https.on('upgrade', (request, socket) => {
    seen.push(`${String(request.headers.upgrade)} ${String(request.url)} ${String(request.headers.authorization)}`)
    const refusal = refusals.shift()
    if (refusal !== undefined) {
      socket.end(`HTTP/1.1 ${String(refusal)} No\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`)
      return
    }
    socket.on('error', () => undefined)
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: verboo-browser\r\n\r\n')
    options.onUpgrade?.(socket, ++upgrades)
  })
  const link = new CloudLink(() => Promise.resolve(server))
  const stop = new AbortController()
  onTestFinished(() => { stop.abort(); link.close() })
  const view = (input: AsyncIterable<ServerBrowserInput> = nothing(), place: () => { link: CloudLink } | undefined = () => ({ link })) =>
    watchBrowser(id, place, input, stop.signal)
  return { link, seen, stop, view }
}

const next = async (view: AsyncGenerator<ServerBrowserFrame>): Promise<ServerBrowserFrame | undefined> => {
  const item = await view.next()
  return item.done === true ? undefined : item.value
}

it('shows the tabs and pictures of a conversation and passes on what the user does', async () => {
  const received: Buffer[] = []
  const f = await fixture({ onUpgrade: (socket) => {
    socket.on('data', (part: Buffer) => { received.push(part) })
    socket.write(Buffer.concat([json(tabs), picture(7, 'image')]))
  } })
  const typed = Promise.withResolvers<ServerBrowserInput>()
  const view = f.view((async function *() { yield await typed.promise })())
  expect(await next(view)).toEqual({ type: 'connection', state: 'open' })
  expect(await next(view)).toEqual({ ...tabs, tabs: [{ ...tabs.tabs[0], loading: false }] })
  expect(await next(view)).toEqual({ type: 'picture', number: 7, width: 800, height: 600, data: Buffer.from('image').toString('base64') })
  typed.resolve({ type: 'text', text: 'olá' })
  await vi.waitFor(() => { expect(Buffer.concat(received)).toEqual(json({ type: 'text', text: 'olá' })) })
  expect(f.seen).toContain('verboo-browser /v1/cloud/browser/talk-1/watch Bearer fixture-session-of-login-1')
  f.stop.abort()
  expect(await next(view)).toBeUndefined()
})

it('comes back after the connection ends, and enters again when the server ended the session', async () => {
  const f = await fixture({ refuse: [401], onUpgrade: (socket, count) => {
    socket.write(json(tabs))
    if (count === 1) socket.end()
  } })
  const view = f.view()
  const states: string[] = []
  while (states.length < 5) {
    const frame = await next(view)
    states.push(frame?.type === 'connection' ? frame.state : String(frame?.type))
  }
  expect(states).toEqual(['open', 'state', 'lost', 'open', 'state'])
  expect(f.seen.filter(one => one.startsWith('verboo-browser')).map(one => one.split(' ').at(-1))).toEqual([
    'fixture-session-of-login-1', 'fixture-session-of-login-2', 'fixture-session-of-login-2',
  ])
  await view.return(undefined)
})

it('says why there is no browser yet', async () => {
  const answers: [number, unknown][] = [[200, { state: 'preparing' }], [200, { state: 'ready' }], [200, 'strange'], [404, {}]]
  const f = await fixture({ refuse: [502, 502, 502, 502], state: () => answers.shift()! })
  const states: unknown[] = []
  for await (const frame of f.view()) states.push(frame)
  expect(states).toEqual(['preparing', 'preparing', 'lost', 'unavailable'].map(state => ({ type: 'connection', state })))
}, 15_000)

it('ends for a conversation that is not on a server', async () => {
  const f = await fixture()
  expect(await next(f.view(nothing(), () => undefined))).toEqual({ type: 'connection', state: 'local' })
  const strange = watchBrowser('../x' as SessionId, () => ({ link: f.link }), nothing(), f.stop.signal)
  expect(await next(strange)).toEqual({ type: 'connection', state: 'unavailable' })
  expect(await next(strange)).toBeUndefined()
  expect(f.seen).toEqual([])
})

it('joins a message that arrives in pieces, and leaves out what it does not know', () => {
  const split = new BrowserMessages()
  const all = Buffer.concat([json({ type: 'cursor', cursor: 'pointer' }), json({ type: 'later' }), message('X', Buffer.from('?')), message('F', Buffer.alloc(3)), json({ type: 'copied', text: 'a' })])
  const out = [...all].flatMap(byte => split.take(Buffer.from([byte])))
  expect(out).toEqual([{ type: 'cursor', cursor: 'pointer' }, { type: 'copied', text: 'a' }])
  const head = Buffer.alloc(5)
  head.writeUInt32BE(9 * 1024 * 1024, 1)
  expect(() => split.take(head)).toThrow('too much at once')
  expect(encodeInput({ type: 'ack' })).toEqual(json({ type: 'ack' }))
})

it('keeps the address of a link only when this computer may open it', () => {
  const at = { type: 'context', x: 1, y: 2, editable: false, selected: false }
  const links = ['https://shop.example/a', 'javascript:alert(1)', undefined].map(link => json({ ...at, link }))
  expect([...new BrowserMessages().take(Buffer.concat(links))]).toEqual([{ ...at, link: 'https://shop.example/a' }, at, at])
})

it('tries again while the server does not answer, and ends with its reader at any moment', async () => {
  const unanswered = new CloudLink(() => Promise.resolve({ address: '127.0.0.1:1', fingerprint: '', ticket: 'fixture' }))
  const stop = new AbortController()
  onTestFinished(() => { stop.abort(); unanswered.close() })
  const view = watchBrowser(id, () => ({ link: unanswered }), nothing(), stop.signal)
  expect(await next(view)).toEqual({ type: 'connection', state: 'lost' })
  expect(await next(view)).toEqual({ type: 'connection', state: 'lost' })
  stop.abort()
  expect(await next(view)).toBeUndefined()

  const leaving = new AbortController()
  const gone = {
    upgrade: () => { leaving.abort(); return Promise.reject(new Error('The view ended.')) }, browserState: () => Promise.resolve('lost' as const),
  } as never as CloudLink
  expect(await next(watchBrowser(id, () => ({ link: gone }), nothing(), leaving.signal))).toBeUndefined()
  const local = watchBrowser(id, () => undefined, nothing(), new AbortController().signal)
  await next(local)
  expect(await next(local)).toBeUndefined()
})

it('drops what the user does while there is no connection, and after the view ended', async () => {
  const received: Buffer[] = []
  const f = await fixture({ onUpgrade: (socket) => { socket.on('data', (part: Buffer) => { received.push(part) }) } })
  const first = Promise.withResolvers<ServerBrowserInput>()
  const last = Promise.withResolvers<ServerBrowserInput>()
  let asked = 0
  const view = f.view((async function *() {
    yield { type: 'text', text: 'before' }
    asked++
    yield await first.promise
    asked++
    yield await last.promise
    asked++
  })())
  expect(await next(view)).toEqual({ type: 'connection', state: 'open' })
  first.resolve({ type: 'text', text: 'during' })
  await vi.waitFor(() => { expect(Buffer.concat(received)).toEqual(json({ type: 'text', text: 'during' })) })
  f.stop.abort()
  last.resolve({ type: 'text', text: 'after' })
  expect(await next(view)).toBeUndefined()
  expect(Buffer.concat(received)).toEqual(json({ type: 'text', text: 'during' }))
  expect(asked).toBe(2)
})
