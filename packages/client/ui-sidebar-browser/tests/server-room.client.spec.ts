// @vitest-environment jsdom
/** The browser of a conversation is followed only while its window shows it. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ServerBrowserFrame, ServerBrowserInput, ServerBrowserState } from '@deepseek-ai/dsh-api-verboo-product/types'
import { copyLater } from '../src/client/server/clipboard.ts'
import { decodePicture, ServerRooms, type PageImage } from '../src/client/server/room.ts'

const A = 'a' as SessionId
const B = 'b' as SessionId
const size = { width: 400, height: 300, scale: 2 }

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const tab = (id: string, more: object = {}) => ({ id, url: `https://${id}.example/`, title: id, loading: false, ...more })
const state = (more: Partial<ServerBrowserState> = {}): ServerBrowserState => ({
  type: 'state', tabs: [tab('one')], active: 'one', back: false, forward: false, attached: false, working: false, uses: 0, user: false, downloads: [], ...more,
})

function fixture() {
  const onServer = createSnapshotStore(true)
  const sent: ServerBrowserInput[] = []
  const open = new Map<SessionId, (frame: ServerBrowserFrame) => void>()
  const closed: string[] = []
  const images: { close: ReturnType<typeof vi.fn>; name: string }[] = []
  const reveal = vi.fn()
  const decode = vi.fn(async (name: string) => {
    if (name === 'damaged') throw new Error('damaged')
    const image = { close: vi.fn(), name, width: 1, height: 1 }
    images.push(image)
    return image
  })
  const provider = {
    onServer: () => onServer,
    open: vi.fn((id: SessionId, receive: (frame: ServerBrowserFrame) => void) => {
      open.set(id, receive)
      return { send: (input: ServerBrowserInput) => { sent.push(input) }, close: () => { closed.push(id); open.delete(id) } }
    }),
    save: vi.fn(async () => ({ ok: true as const, path: '/file' })),
    upload: vi.fn(async () => null),
  }
  const rooms = new ServerRooms({ reveal, decode })
  const onScreen = createSnapshotStore<SessionId | undefined>(A)
  return { rooms, provider, onServer, onScreen, sent, open, closed, images, reveal, decode, types: () => sent.map(one => one.type) }
}

describe('a room', () => {
  it('connects only for the conversation on screen that works on a server', () => {
    const f = fixture()
    const stop = f.rooms.follow(f.onScreen)
    expect(f.rooms.of(A)).toBe(f.rooms.of(A))
    expect(f.rooms.of(A).view.getSnapshot().server).toBe(false)
    f.rooms.provide(f.provider)
    expect([...f.open.keys()]).toEqual([A])
    f.onScreen.set(B)
    expect([...f.open.keys()]).toEqual([B])
    expect(f.closed).toEqual([A])
    f.onScreen.set(undefined)
    expect(f.open.size).toBe(0)
    f.onScreen.set(A)
    f.open.get(A)?.({ type: 'connection', state: 'open' })
    f.open.get(A)?.(state())
    f.onServer.set(false)
    expect(f.rooms.of(A).view.getSnapshot()).toMatchObject({ server: false, page: undefined, connection: 'connecting' })
    f.onServer.set(true)
    expect(f.provider.open).toHaveBeenCalledTimes(4)
    f.rooms.provide(undefined)
    expect(f.rooms.of(A).view.getSnapshot().server).toBe(false)
    stop()
    f.onScreen.set(B)
    expect(f.open.size).toBe(0)
  })

  it('asks for pictures while something shows the page, with its latest size', () => {
    const f = fixture()
    f.rooms.provide(f.provider)
    f.rooms.follow(f.onScreen)
    const room = f.rooms.of(A)
    const [one, two] = [{ draw: vi.fn() }, { draw: vi.fn() }]
    room.show(one, size)
    f.open.get(A)?.({ type: 'connection', state: 'open' })
    expect(f.sent.at(-1)).toMatchObject({ type: 'view', on: true, ...size })
    room.show(two, { ...size, width: 500 })
    expect(f.sent.at(-1)).toMatchObject({ on: true, width: 500 })
    room.hide(two)
    expect(f.sent.at(-1)).toMatchObject({ on: true, width: 400 })
    room.hide(one)
    expect(f.sent.at(-1)).toMatchObject({ on: false })
    const before = f.sent.length
    room.hide(one)
    expect(f.sent).toHaveLength(before)
  })

  it('draws pictures in order, confirms each one and releases the previous one', async () => {
    const f = fixture()
    f.rooms.provide(f.provider)
    f.rooms.follow(f.onScreen)
    const room = f.rooms.of(A)
    const drawn: PageImage[] = []
    const screen = { draw: (image: PageImage) => { drawn.push(image) } }
    const picture = (data: string) => { f.open.get(A)?.({ type: 'picture', number: 1, width: 400, height: 300, data }) }
    const acks = () => f.types().filter(type => type === 'ack').length
    f.open.get(A)?.(state())
    picture('unseen')
    await vi.waitFor(() => { expect(acks()).toBe(1) })
    expect(f.decode).not.toHaveBeenCalled()
    room.show(screen, size)
    for (const name of ['first', 'damaged', 'second']) picture(name)
    await vi.waitFor(() => { expect(acks()).toBe(4) })
    expect(f.images.map(one => [one.name, one.close.mock.calls.length])).toEqual([['first', 1], ['second', 0]])
    expect(drawn).toHaveLength(2)
    expect(room.view.getSnapshot().painted).toBe(true)
    // A place that opens later shows the page at once.
    const late = { draw: vi.fn() }
    room.show(late, size)
    expect(late.draw).toHaveBeenCalledOnce()
    f.open.get(A)?.(state({ tabs: [tab('one'), tab('two')], active: 'two' }))
    expect(room.view.getSnapshot().painted).toBe(false)
    expect(f.images[1]?.close).toHaveBeenCalledOnce()
  })

  it('opens the tab when the assistant begins or needs the user, and not again', () => {
    const f = fixture()
    f.rooms.provide(f.provider)
    f.rooms.follow(f.onScreen)
    const receive = (frame: ServerBrowserFrame) => { f.open.get(A)?.(frame) }
    receive(state({ attached: true }))
    expect(f.reveal).not.toHaveBeenCalled()
    receive(state({ attached: false }))
    receive(state({ attached: true }))
    receive(state({ attached: true, working: true }))
    expect(f.reveal).toHaveBeenCalledTimes(1)
    const ask = { id: 'x', reason: 'captcha', message: '' }
    receive(state({ attached: true, ask }))
    receive(state({ attached: true, ask, working: true }))
    expect(f.reveal).toHaveBeenCalledTimes(2)
    // A new window finds the assistant at work in a page that it opened before.
    const later = fixture()
    later.rooms.provide(later.provider)
    later.rooms.follow(later.onScreen)
    later.open.get(A)?.(state({ attached: true, uses: 4 }))
    expect(later.reveal).not.toHaveBeenCalled()
    later.open.get(A)?.(state({ attached: true, uses: 5 }))
    later.open.get(A)?.(state({ attached: true, working: true }))
    expect(later.reveal).toHaveBeenCalledTimes(1)
  })

  it('opens each requested address once, and selects it when it is already there', () => {
    const f = fixture()
    f.rooms.provide(f.provider)
    f.rooms.follow(f.onScreen)
    const room = f.rooms.of(A)
    room.want('r1', 'https://new.example/')
    expect(f.types()).not.toContain('tab.new')
    f.open.get(A)?.(state())
    expect(f.sent.at(-1)).toEqual({ type: 'tab.new', url: 'https://new.example/' })
    room.want('r1', 'https://new.example/')
    room.want('r2', 'https://one.example/')
    expect(f.sent.at(-1)).toEqual({ type: 'tab.select', tab: 'one' })
    expect(f.types().filter(type => type === 'tab.new')).toHaveLength(1)
    room.newTab()
    expect(f.sent.at(-1)).toEqual({ type: 'tab.new' })
  })

  it('keeps what the page opened until it is answered or the page changes', () => {
    const f = fixture()
    f.rooms.provide(f.provider)
    f.rooms.follow(f.onScreen)
    const room = f.rooms.of(A)
    const receive = (frame: ServerBrowserFrame) => { f.open.get(A)?.(frame) }
    const menu: ServerBrowserFrame = { type: 'context', x: 1, y: 1, editable: false, selected: false }
    const popup = () => room.view.getSnapshot().popup
    receive(state())
    receive(menu)
    receive(state({ working: true }))
    expect(popup()).toEqual(menu)
    room.dismiss()
    room.dismiss()
    expect(popup()).toBeUndefined()
    receive(menu)
    receive(state({ tabs: [tab('one', { url: 'https://else.example/' })] }))
    expect(popup()).toBeUndefined()
    receive(menu)
    room.send({ type: 'choose', index: 1 })
    expect(popup()).toBeUndefined()
    receive(menu)
    receive({ type: 'connection', state: 'lost' })
    expect(room.view.getSnapshot()).toMatchObject({ popup: undefined, connection: 'lost', page: { active: 'one' } })
    receive({ type: 'connection', state: 'local' })
    expect(room.view.getSnapshot().connection).toBe('lost')
    receive({ type: 'cursor', cursor: 'pointer' })
    expect(room.view.getSnapshot().cursor).toBe('pointer')
  })

  it('returns what the page copied, or nothing when it does not answer', async () => {
    const f = fixture()
    f.rooms.provide(f.provider)
    const stop = f.rooms.follow(f.onScreen)
    const room = f.rooms.of(A)
    const copied = room.copy(true)
    expect(f.sent.at(-1)).toEqual({ type: 'copy', cut: true })
    f.open.get(A)?.({ type: 'copied', text: 'words' })
    expect(await copied).toBe('words')
    f.open.get(A)?.({ type: 'copied', text: 'late' })
    vi.useFakeTimers()
    const silent = room.copy(false)
    vi.advanceTimersByTime(3000)
    expect(await silent).toBe('')
    const closed = room.copy(false)
    stop()
    expect(await closed).toBe('')
  })

  it('moves files through the service of the product', async () => {
    const f = fixture()
    const room = f.rooms.of(A)
    const download = { id: 'd', name: 'a.pdf', status: 'complete', size: 1, received: 1 } as const
    const { signal } = new AbortController()
    expect(await room.save(download)).toEqual({ ok: false, code: 'server-unreachable' })
    expect(await room.upload([], signal)).toBe('failed')
    f.rooms.provide(f.provider)
    expect(await room.save(download)).toEqual({ ok: true, path: '/file' })
    expect(await room.upload([], signal)).toBeNull()
    expect(f.provider.save).toHaveBeenCalledWith(A, download)
  })
})

it('decodes the picture of a page', async () => {
  const made = vi.fn(async (blob: Blob) => ({ size: blob.size, type: blob.type }))
  vi.stubGlobal('createImageBitmap', made)
  expect(await decodePicture(btoa('abc'))).toEqual({ size: 3, type: 'image/jpeg' })
})

describe('the clipboard', () => {
  const engine = (write?: (items: readonly { content: Promise<Blob> }[]) => Promise<void>) => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('ClipboardItem', class { readonly content: Promise<Blob>; constructor(types: Record<string, Promise<Blob>>) { this.content = types['text/plain']! } })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText, ...(write === undefined ? {} : { write }) } })
    return writeText
  }
  afterEach(() => { Reflect.deleteProperty(navigator, 'clipboard') })

  it('takes a text that the page sends later', async () => {
    const taken: string[] = []
    const writeText = engine(async (items) => { taken.push(await (await items[0]!.content).text()) })
    expect(await copyLater(Promise.resolve('words'))).toBe(true)
    expect(taken).toEqual(['words'])
    expect(await copyLater(Promise.resolve(''))).toBe(false)
    expect(writeText).not.toHaveBeenCalled()
  })

  it('writes the text itself where a later one is not accepted', async () => {
    const writeText = engine()
    expect(await copyLater(Promise.resolve('words'))).toBe(true)
    expect(writeText).toHaveBeenCalledWith('words')
  })
})
