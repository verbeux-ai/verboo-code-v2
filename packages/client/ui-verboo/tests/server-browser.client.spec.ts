// @vitest-environment jsdom
/** The window reaches the browser of the server where a conversation works. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ServerBrowserFrame, ServerBrowserInput } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { ServerBrowsers } from '../src/client/server-browser.ts'

const talk = 'talk' as SessionId
const child = 'child' as SessionId
const times = { retryMs: 2000, absentMs: 30000 }

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

type Ending = 'end' | 'fail'

/** One view of the Host, which the test feeds and ends. */
function view() {
  const waiting: (() => void)[] = []
  const frames: ServerBrowserFrame[] = []
  let ending: Ending | undefined
  const wake = (): void => { for (const run of waiting.splice(0)) run() }
  return {
    sent: [] as ServerBrowserInput[],
    refuse: false,
    push(frame: ServerBrowserFrame) { frames.push(frame); wake() },
    end(how: Ending = 'end') { ending = how; wake() },
    send(input: ServerBrowserInput) { if (this.refuse) throw new Error('ended'); this.sent.push(input) },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        const frame = frames.shift()
        if (frame !== undefined) { yield frame; continue }
        if (ending === 'fail') throw new Error('broken')
        if (ending === 'end') return
        await new Promise<void>((resolve) => { waiting.push(resolve) })
      }
    },
  }
}

function fixture() {
  const views: ReturnType<typeof view>[] = []
  const disposed = vi.fn()
  let carrier: (() => void) | undefined
  let reopen: (() => AsyncIterable<ServerBrowserFrame>) | undefined
  const watchServerBrowser = vi.fn(() => { const next = view(); views.push(next); return next })
  const saveServerBrowserDownload = vi.fn()
  const place = createSnapshotStore<{ place?: { away: boolean } }>({ place: { away: true } })
  const state = createSnapshotStore(0)
  const list = createSnapshotStore({ items: [{ path: '/project', sessionIds: [talk] }] })
  const sessions = createSnapshotStore(0)
  const ctx = {
    remote: {
      verboo: { watchServerBrowser, saveServerBrowserDownload },
      $stream: (options: { open(signal: AbortSignal): AsyncIterable<ServerBrowserFrame>; carrierFailed(): void; ended(): Error }) => {
        carrier = () => { options.carrierFailed() }
        reopen = () => options.open(new AbortController().signal)
        expect(options.ended().message).toBe('server_browser_stream_ended')
        return {
          async *[Symbol.asyncIterator]() {
            for await (const value of options.open(new AbortController().signal)) yield { value, accept: vi.fn() }
          },
          dispose: async () => { disposed() },
        }
      },
    },
    sessions: { list: sessions, subagentAddress: (id: SessionId) => id === child ? { parentSessionId: talk } : undefined },
    workspaces: { list },
  }
  const browsers = new ServerBrowsers(ctx as never, { of: () => place, state } as never, times)
  return {
    browsers, views, disposed, watchServerBrowser, saveServerBrowserDownload, place, state, list,
    carrier: () => carrier?.(), reopen: () => reopen!(),
  }
}
const settle = () => vi.advanceTimersByTimeAsync(0)

describe('ServerBrowsers', () => {
  it('follows where a conversation and its subagents work', () => {
    const f = fixture()
    const [main, sub, lone] = [f.browsers.onServer(talk), f.browsers.onServer(child), f.browsers.onServer('lone' as SessionId)]
    expect(f.browsers.onServer(talk)).toBe(main)
    expect([main, sub, lone].map(one => one.getSnapshot())).toEqual([true, true, false])
    f.place.set({ place: { away: false } })
    f.state.set(1)
    expect([main, sub].map(one => one.getSnapshot())).toEqual([false, false])
    f.place.set({})
    f.state.set(2)
    expect(main.getSnapshot()).toBe(false)
    f.browsers.dispose()
    f.place.set({ place: { away: true } })
    f.state.set(3)
    expect(main.getSnapshot()).toBe(false)
  })

  it('opens a view again after an interruption, and slowly while there is no browser', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const received: ServerBrowserFrame[] = []
    const link = f.browsers.open(talk, (frame) => { received.push(frame) })
    await settle()
    f.views[0]!.push({ type: 'connection', state: 'open' })
    await settle()
    link.send({ type: 'back' })
    expect(f.views[0]!.sent).toEqual([{ type: 'back' }])
    f.views[0]!.refuse = true
    expect(() => { link.send({ type: 'back' }) }).not.toThrow()
    f.carrier()
    expect(received.at(-1)).toEqual({ type: 'connection', state: 'lost' })
    f.views[0]!.end('fail')
    await settle()
    link.send({ type: 'back' })
    await vi.advanceTimersByTimeAsync(times.retryMs)
    expect(f.views).toHaveLength(2)
    f.views[1]!.push({ type: 'connection', state: 'unavailable' })
    f.views[1]!.end()
    await settle()
    expect(received.at(-1)).toEqual({ type: 'connection', state: 'unavailable' })
    await vi.advanceTimersByTimeAsync(times.retryMs)
    expect(f.views).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(times.absentMs)
    expect(f.views).toHaveLength(3)
    link.close()
    expect(f.disposed).toHaveBeenCalledOnce()
    const before = received.length
    f.carrier()
    f.views[2]!.push({ type: 'connection', state: 'open' })
    await vi.advanceTimersByTimeAsync(times.absentMs)
    expect(received).toHaveLength(before)
    expect(f.views).toHaveLength(3)
  })

  it('sends to the latest view after the connection was opened again', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const received: ServerBrowserFrame[] = []
    const link = f.browsers.open(talk, (frame) => { received.push(frame) })
    await settle()
    const picture: ServerBrowserFrame = { type: 'picture', number: 1, width: 1, height: 1, data: '' }
    f.views[0]!.push(picture)
    await settle()
    expect(received).toEqual([picture])
    const again = f.reopen()[Symbol.asyncIterator]()
    const next = again.next()
    f.views[0]!.end()
    await settle()
    link.send({ type: 'back' })
    expect([f.views[0]!.sent, f.views[1]!.sent]).toEqual([[], [{ type: 'back' }]])
    f.views[1]!.end()
    await next
    link.close()
  })

  it('ends every view with the window', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.browsers.open(talk, vi.fn())
    await settle()
    f.browsers.dispose()
    f.views[0]!.end()
    await vi.advanceTimersByTimeAsync(times.absentMs)
    expect(f.views).toHaveLength(1)
    expect(f.disposed).toHaveBeenCalledOnce()
  })

  it('saves a download on this computer', async () => {
    const f = fixture()
    const download = { id: 'd', name: 'a.pdf', status: 'complete', size: 1, received: 1 } as never
    f.saveServerBrowserDownload.mockResolvedValueOnce({ ok: true, value: { ok: true, path: '/a.pdf' } }).mockResolvedValueOnce({ ok: false })
    expect(await f.browsers.save(talk, download)).toEqual({ ok: true, path: '/a.pdf' })
    expect(await f.browsers.save(talk, download)).toEqual({ ok: false, code: 'not-saved' })
    expect(f.saveServerBrowserDownload).toHaveBeenCalledWith(talk, { id: 'd', name: 'a.pdf' })
  })

  it('sends files one by one as one answer to the page', async () => {
    const f = fixture()
    const answers = [200, 200, 409, 413, 502]
    const request = vi.fn(async (_url: URL, _init: RequestInit) => new Response(null, { status: answers.shift()! }))
    vi.stubGlobal('fetch', request)
    const files = [new File(['a'], 'á b.txt'), new File(['b'], 'c.txt')]
    const { signal } = new AbortController()
    expect(await f.browsers.upload(talk, files, signal)).toBeNull()
    const [first, second] = request.mock.calls.map(([url]) => url.searchParams)
    expect([first!.get('name'), first!.get('last'), second!.get('last')]).toEqual(['á b.txt', '0', '1'])
    expect(first!.get('batch')).toBe(second!.get('batch'))
    expect(request.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: files[0], credentials: 'include', signal })
    for (const refusal of ['no-chooser', 'too-large', 'failed']) expect(await f.browsers.upload(talk, files, signal)).toBe(refusal)
    expect(request).toHaveBeenCalledTimes(5)
  })
})
