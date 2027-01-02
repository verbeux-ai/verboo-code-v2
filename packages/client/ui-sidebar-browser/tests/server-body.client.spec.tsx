// @vitest-environment jsdom
/** What the user sees and does with the browser of a server. */
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ServerBrowserFrame, ServerBrowserInput, ServerBrowserState } from '@deepseek-ai/dsh-api-verboo-product/types'
import { ServerRoom } from '../src/client/server/room.ts'
import type { SidebarBrowserBodyProps } from '../src/client/view/SidebarBrowserBody.tsx'
import { SidebarBrowserBody } from '../src/client/view/SidebarBrowserBody.tsx'
import type { ServerBrowserProvider } from '../src/client/server/contracts.ts'
import { en } from '../src/client/locales.ts'

vi.mock('../src/client/view/BrowserBody.tsx', () => ({ BrowserBody: () => <p>Browser of this computer</p> }))

const copy: Readonly<Record<string, string>> = en
const t = (key: string, values: Readonly<Record<string, string>> = {}): string =>
  Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, value), copy[key] ?? key)
const tab = (id: string, more: object = {}) => ({ id, url: `https://${id}.example/`, title: `Page ${id}`, loading: false, ...more })
const state = (more: Partial<ServerBrowserState> = {}): ServerBrowserState => ({
  type: 'state', tabs: [tab('one')], active: 'one', back: false, forward: false, attached: false, working: false, uses: 0, user: false, downloads: [], ...more,
})

let resized: () => void
let frame = 0
const frames = new Map<number, () => void>()
/** Mouse moves and the wheel are sent once for each frame of the screen. */
const paint = () => { act(() => { const due = [...frames.values()]; frames.clear(); for (const run of due) run() }) }
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resized = callback }
    observe = vi.fn()
    disconnect = vi.fn()
  })
  frames.clear()
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => { frames.set(++frame, run); return frame })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
  for (const [name, value] of [['clientWidth', 400], ['clientHeight', 300]] as const) vi.spyOn(HTMLElement.prototype, name, 'get').mockReturnValue(value)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 50, 400, 300))
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function hookOf<T>(store: { subscribe(listener: () => void): () => void; getSnapshot(): T }) {
  return <S,>(select: (value: T) => S): S => select(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))
}

function open(options: { running?: boolean; url?: string; visible?: boolean; fullscreen?: boolean; pending?: string } = {}) {
  const sent: ServerBrowserInput[] = []
  const place = createSnapshotStore(true)
  let receive: (frame: ServerBrowserFrame) => void = () => {}
  const provider = {
    onServer: () => place,
    open: (_id: SessionId, next: typeof receive) => {
      receive = next
      return { send: (input: ServerBrowserInput) => { sent.push(input) }, close: vi.fn() }
    },
    save: vi.fn<ServerBrowserProvider['save']>(async () => ({ ok: true, path: '/Downloads/a' })),
    upload: vi.fn<ServerBrowserProvider['upload']>(async () => null),
  }
  const room = new ServerRoom('talk' as SessionId, { reveal: vi.fn(), decode: async () => ({ width: 800, height: 600, close: vi.fn() }) })
  room.provide(provider)
  room.focus(true)
  let refresh: (() => void) | undefined
  const info = { sidebar: { expanded: true, fullscreen: options.fullscreen ?? false }, tab: {
    id: 'tab' as TabId, title: 'Browser', visible: options.visible ?? true, signal: new AbortController().signal,
    navigation: { params: options.url === undefined ? undefined : { url: options.url } }, refreshShortcut: undefined,
    actions: { bindCommands: (commands: { refresh: () => void }) => { refresh = commands.refresh; return () => {} } },
  } }
  const showConversation = vi.fn()
  const status = new Map([['talk', { pendingInteraction: options.pending === undefined ? undefined : { kind: options.pending } }]])
  const props: SidebarBrowserBodyProps = {
    t, sessionId: 'talk', server: room, showConversation, useServerBrowser: hookOf(room.view), useTabInfo: () => info,
    useSession: <S,>(select: (session: { running: boolean }) => S) => select({ running: options.running ?? false }),
    useSessionStatus: <S,>(select: (all: typeof status) => S) => select(status),
  } as never
  render(<SidebarBrowserBody {...props} />)
  const say = (...frames: ServerBrowserFrame[]) => { act(() => { for (const frame of frames) receive(frame) }) }
  const ready = (more: Partial<ServerBrowserState> = {}) => { say({ type: 'connection', state: 'open' }, state(more)) }
  const last = () => sent.filter(one => one.type !== 'view' && one.type !== 'ack').at(-1)
  const comeBack = () => { act(() => { place.set(false) }) }
  const clear = () => { sent.length = 0 }
  return { say, ready, comeBack, sent, last, provider, room, showConversation, refresh: () => refresh?.(), clear }
}
const clipboard = (value: object) => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value })
  onTestFinished(() => { Reflect.deleteProperty(navigator, 'clipboard') })
}
const page = () => screen.getByRole('textbox', { name: /^Page on your server/u })
const stage = () => document.querySelector('[data-server-page]')!
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const address = () => screen.getByRole<HTMLInputElement>('textbox', { name: en['address.placeholder'] })

describe('states', () => {
  it('explains what happens before there is a page', () => {
    const f = open()
    expect(screen.getByText(en['server.connecting'])).toBeTruthy()
    expect(address().disabled).toBe(true)
    f.say({ type: 'connection', state: 'preparing' })
    expect(screen.getByText(en['server.preparing-detail'])).toBeTruthy()
    f.say({ type: 'connection', state: 'unavailable' })
    expect(screen.getByText(en['server.unavailable'])).toBeTruthy()
    f.ready({ tabs: [], active: undefined })
    expect(screen.getByText(en['server.start'])).toBeTruthy()
    f.ready({ tabs: [tab('one', { url: 'about:blank', title: '' })] })
    expect(screen.getByText(en['server.start'])).toBeTruthy()
    expect(address().value).toBe('')
  })

  it('gives its place to the browser of this computer when the conversation comes back', () => {
    const f = open()
    f.ready()
    f.comeBack()
    expect(screen.getByText('Browser of this computer')).toBeTruthy()
    expect(document.querySelector('[data-server-page]')).toBeNull()
  })

  it('keeps the last page on screen while the connection is lost', () => {
    const f = open()
    f.ready()
    expect(screen.queryByText(en['server.lost'])).toBeNull()
    f.say({ type: 'connection', state: 'lost' })
    expect(screen.getByText(en['server.lost'])).toBeTruthy()
    expect(page()).toHaveProperty('disabled', true)
    expect(button(en.back).disabled).toBe(true)
    f.say({ type: 'connection', state: 'open' })
    expect(screen.queryByText(en['server.lost'])).toBeNull()
  })

  it.each(['not-found', 'insecure', 'unreachable', 'crashed', 'too-heavy', 'browser-unavailable'] as const)('explains the failure %s and tries again', (fault) => {
    const f = open()
    f.ready({ tabs: [tab('one', { fault })] })
    expect(screen.getByText(en[`server.fault-${fault}`])).toBeTruthy()
    fireEvent.click(button(en['server.retry']))
    expect(f.last()).toEqual({ type: 'reload' })
  })

  it('draws the page at its size and tells when it has a new one', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const f = open()
    f.ready()
    expect(f.sent.find(one => one.type === 'view')).toMatchObject({ on: true, width: 400, height: 300 })
    expect(screen.getByText(en.loading)).toBeTruthy()
    f.say({ type: 'picture', number: 1, width: 800, height: 600, data: '' })
    await waitFor(() => { expect(document.querySelector('canvas')!.hidden).toBe(false) })
    expect(document.querySelector('canvas')!.style.width).toBe('400px')
    f.say({ type: 'picture', number: 2, width: 800, height: 600, data: '' })
    await waitFor(() => { expect(f.sent.filter(one => one.type === 'ack')).toHaveLength(2) })
    f.clear()
    act(() => { resized(); vi.advanceTimersByTime(200) })
    expect(document.querySelector('canvas')!.style.width).toBe('400px')
    f.clear()
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(0)
    act(() => { resized(); vi.advanceTimersByTime(200) })
    expect(f.sent).toEqual([])
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(320)
    act(() => { resized(); vi.advanceTimersByTime(200) })
    expect(f.sent).toEqual([expect.objectContaining({ type: 'view', on: true, width: 320 })])
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(f.sent.at(-1)).toMatchObject({ type: 'view', on: false })
    vi.useRealTimers()
  })

  it('asks for no pictures in a tab that nobody sees', () => {
    const f = open({ visible: false })
    f.ready()
    expect(f.sent.find(one => one.type === 'view')).toMatchObject({ on: false })
  })
})

describe('controls', () => {
  it('opens an address, refuses a wrong one and restores the current one with Escape', () => {
    const f = open()
    f.ready()
    expect(address().value).toBe('https://one.example/')
    fireEvent.keyDown(address(), { key: 'Escape' })
    fireEvent.submit(address().closest('form')!)
    expect(f.last()).toEqual({ type: 'open', url: 'https://one.example/' })
    fireEvent.mouseDown(button(en.go))
    fireEvent.change(address(), { target: { value: 'file:///etc/passwd' } })
    fireEvent.submit(address().closest('form')!)
    expect(screen.getByRole('alert').textContent).toBe(en['error.protocol'])
    fireEvent.keyDown(address(), { key: 'Escape' })
    expect(address().value).toBe('https://one.example/')
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.change(address(), { target: { value: 'localhost:3000' } })
    fireEvent.submit(address().closest('form')!)
    expect(f.last()).toEqual({ type: 'open', url: 'https://localhost:3000/' })
    expect(document.activeElement).toBe(page())
  })

  it('goes back, forward, stops and reloads', () => {
    const f = open()
    f.ready({ back: true, forward: true })
    for (const [name, type] of [[en.back, 'back'], [en.forward, 'forward'], [en.reload, 'reload']] as const) {
      fireEvent.click(button(name))
      expect(f.last()).toEqual({ type })
    }
    f.say(state({ tabs: [tab('one', { loading: true })] }))
    fireEvent.click(button(en['server.stop']))
    expect(f.last()).toEqual({ type: 'stop' })
    act(() => { f.refresh() })
    expect(f.last()).toEqual({ type: 'reload' })
  })

  it('shows tabs only when there are several, and works with the keyboard', () => {
    const f = open()
    f.ready()
    expect(screen.queryByRole('tablist')).toBeNull()
    f.say(state({ tabs: [tab('one'), tab('two', { title: '' }), tab('three', { url: 'about:blank', title: '' })] }))
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map(one => one.textContent)).toEqual(['Page one', 'two.example', en['server.new-tab']])
    fireEvent.keyDown(tabs[0]!, { key: 'ArrowRight' })
    expect(f.last()).toEqual({ type: 'tab.select', tab: 'two' })
    f.clear()
    fireEvent.keyDown(tabs[0]!, { key: 'ArrowLeft' })
    fireEvent.keyDown(tabs[0]!, { key: 'Home' })
    expect(f.sent).toEqual([])
    fireEvent.click(button('Close two.example'))
    expect(f.last()).toEqual({ type: 'tab.close', tab: 'two' })
    fireEvent.click(button(en['server.new-tab']))
    expect(f.last()).toEqual({ type: 'tab.new' })
  })

  it('opens the address that the conversation asked for', () => {
    const f = open({ url: 'http://localhost:5173/' })
    f.ready()
    expect(f.last()).toEqual({ type: 'tab.new', url: 'http://localhost:5173/' })
    cleanup()
    const wrong = open({ url: 'file:///a' })
    wrong.ready()
    expect(wrong.last()).toBeUndefined()
  })

  it('signs out of a site only after a confirmation', () => {
    const f = open()
    f.ready()
    const ask = () => {
      fireEvent.click(button(en['server.more']))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out of one.example' }))
      return within(screen.getByRole('alertdialog'))
    }
    fireEvent.click(button(en['server.more']))
    fireEvent.keyDown(screen.getByRole('menuitem', { name: en['server.new-tab'] }), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(ask().getByRole('button', { name: en['change.cancel'] }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(f.last()).toBeUndefined()
    fireEvent.click(ask().getByRole('button', { name: en['server.forget-action'] }))
    expect(f.last()).toEqual({ type: 'site.clear' })
    fireEvent.click(button(en['server.more']))
    fireEvent.click(screen.getByRole('menuitem', { name: en['server.new-tab'] }))
    expect(f.last()).toEqual({ type: 'tab.new' })
  })
})

describe('the assistant', () => {
  it('lets the user take over and hand back', () => {
    const f = open({ running: true })
    f.ready()
    expect(screen.queryByText(en['server.assistant'])).toBeNull()
    f.say(state({ attached: true }))
    fireEvent.click(button(en['control.take']))
    expect(f.last()).toEqual({ type: 'take' })
    f.say(state({ attached: true, user: true }))
    expect(screen.getByText(en['control.user']).title).toBe(en['server.waits'])
    fireEvent.click(button(en['control.resume']))
    expect(f.last()).toEqual({ type: 'give' })
  })

  it('shows what it needs until the user is done', () => {
    const f = open({ running: true })
    f.ready({ attached: true, ask: { id: 'q', reason: 'verification-code', message: 'Code by SMS' } })
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain(en['server.ask-verification-code'])
    expect(alert.textContent).toContain('Code by SMS')
    fireEvent.click(button(en['server.done']))
    expect(f.last()).toEqual({ type: 'ask.done', id: 'q' })
    f.say(state({ ask: { id: 'r', reason: 'from-the-future', message: '' } }))
    expect(screen.getByRole('alert').textContent).toContain(en['server.ask-other'])
  })

  it.each([[false, 'server-request', 0], [true, 'server-request', 1], [false, 'approval', 1]] as const)(
    'does not repeat what the conversation beside it asks (full screen %s, %s)', (fullscreen, pending, alerts) => {
      const f = open({ fullscreen, pending })
      f.ready({ ask: { id: 'q', reason: 'captcha', message: 'Solve it' } })
      expect(screen.queryAllByRole('alert')).toHaveLength(alerts)
    })

  it('leads back to a conversation that it covers and that waits', () => {
    const f = open({ running: true, fullscreen: true, pending: 'server-request' })
    f.ready({ attached: true })
    expect(screen.getByRole('alert').textContent).toContain(en['server.conversation-waits'])
    expect(screen.queryByText(en['server.assistant'])).toBeNull()
    fireEvent.click(button(en['server.show-conversation']))
    expect(f.showConversation).toHaveBeenCalledOnce()
  })
})

describe('the page', () => {
  it('receives the mouse in its own measures, until the button goes up anywhere', async () => {
    const f = open()
    f.ready()
    f.say({ type: 'picture', number: 1, width: 800, height: 600, data: '' })
    await waitFor(() => { expect(document.querySelector('canvas')!.style.width).toBe('400px') })
    fireEvent.mouseMove(stage(), { clientX: 105, clientY: 60 })
    fireEvent.mouseMove(stage(), { clientX: 110, clientY: 60 })
    f.clear()
    paint()
    expect(f.sent).toHaveLength(1)
    expect(f.last()).toMatchObject({ type: 'mouse', event: 'move', x: 20, y: 20, button: 'none', buttons: 0 })
    fireEvent.mouseDown(stage(), { clientX: 200, clientY: 100, button: 0, buttons: 1, detail: 2 })
    expect(f.last()).toMatchObject({ event: 'down', x: 200, y: 100, button: 'left', buttons: 1, clicks: 2 })
    expect(document.activeElement).toBe(page())
    fireEvent.mouseMove(window, { clientX: 5000, clientY: 0, buttons: 1 })
    paint()
    expect(f.last()).toMatchObject({ event: 'move', x: 799, y: 0, buttons: 1 })
    fireEvent.mouseDown(stage(), { clientX: 200, clientY: 100, button: 2, buttons: 3 })
    fireEvent.mouseUp(window, { clientX: 200, clientY: 100, button: 2, buttons: 1 })
    fireEvent.mouseUp(window, { clientX: 200, clientY: 100, button: 0, buttons: 0, detail: 1 })
    expect(f.last()).toMatchObject({ event: 'up', button: 'left', buttons: 0, clicks: 1 })
    f.clear()
    fireEvent.mouseMove(window, { clientX: 1, clientY: 1 })
    paint()
    expect(f.sent).toEqual([])
    const menu = createEvent.contextMenu(stage())
    fireEvent(stage(), menu)
    expect(menu.defaultPrevented).toBe(true)
  })

  it('scrolls with the wheel and with a finger', () => {
    const f = open()
    f.ready()
    fireEvent.wheel(stage(), { deltaY: 2, deltaMode: 1, clientX: 110, clientY: 60 })
    fireEvent.wheel(stage(), { deltaY: 1, deltaMode: 1, clientX: 110, clientY: 60 })
    paint()
    expect(f.last()).toMatchObject({ event: 'wheel', deltaX: 0, deltaY: 96 })
    f.clear()
    fireEvent.wheel(stage(), { deltaY: 3, ctrlKey: true })
    paint()
    expect(f.sent).toEqual([])
    fireEvent.wheel(stage(), { deltaY: 7 })
    paint()
    expect(f.last()).toMatchObject({ event: 'wheel', deltaY: 7 })
    const finger = (type: 'touchStart' | 'touchMove' | 'touchEnd', clientY?: number) => {
      fireEvent[type](stage(), { touches: clientY === undefined ? [] : [{ clientX: 120, clientY }] })
    }
    finger('touchStart', 200)
    finger('touchMove', 170)
    expect(f.last()).toMatchObject({ event: 'wheel', deltaY: 30 })
    finger('touchEnd')
    f.clear()
    finger('touchMove', 90)
    expect(f.sent).toEqual([])
  })

  it('receives nothing while it waits for an answer', () => {
    const f = open()
    f.ready({ dialog: { type: 'confirm', message: 'Leave?' } })
    f.clear()
    fireEvent.mouseMove(stage(), { clientX: 110, clientY: 60 })
    fireEvent.mouseDown(stage(), { clientX: 110, clientY: 60 })
    paint()
    expect(f.sent).toEqual([])
    // A move that waits for the next frame goes nowhere when the tab closes.
    f.say(state())
    fireEvent.mouseMove(stage(), { clientX: 110, clientY: 60 })
    cleanup()
    expect(frames.size).toBe(0)
  })

  it('receives keys, and releases the held ones when it loses the keyboard', () => {
    const f = open()
    f.ready()
    act(() => { page().focus() })
    fireEvent.keyDown(page(), { key: 'a', code: 'KeyA', keyCode: 65 })
    expect(f.last()).toMatchObject({ type: 'key', event: 'down', key: 'a', text: 'a' })
    fireEvent.keyUp(page(), { key: 'a', code: 'KeyA' })
    expect(f.last()).toMatchObject({ event: 'up', key: 'a' })
    fireEvent.keyDown(page(), { key: 'b', code: 'KeyB', keyCode: 66 })
    fireEvent.keyUp(page(), { key: 'x', code: 'KeyX' })
    expect(f.last()).toMatchObject({ event: 'down', key: 'b' })
    fireEvent.keyDown(page(), { key: 'Escape', shiftKey: true })
    expect(document.activeElement).toBe(address())
    expect(f.last()).toMatchObject({ event: 'up', key: 'b' })
    f.clear()
    fireEvent.keyDown(page(), { key: 'F5', code: 'F5' })
    expect(f.sent).toEqual([])
    fireEvent.keyDown(page(), { key: 'a', code: 'KeyA', keyCode: 65, ctrlKey: true })
    expect(f.sent.map(one => one.type === 'key' && [one.event, one.key, one.modifiers])).toEqual([['down', 'a', 2], ['up', 'a', 2]])
    fireEvent.keyDown(page(), { key: '€', altKey: true, ctrlKey: true })
    expect(f.last()).toEqual({ type: 'text', text: '€' })
  })

  it('tells how to leave only to who came with the keyboard', () => {
    open().ready()
    act(() => { page().focus() })
    expect(stage().hasAttribute('data-keyed')).toBe(true)
    fireEvent.mouseDown(stage(), { button: 0 })
    expect(stage().hasAttribute('data-keyed')).toBe(false)
  })

  it('receives accents, dictation and pastes', () => {
    const f = open()
    f.ready()
    fireEvent.compositionUpdate(page(), { data: '´' })
    expect(f.last()).toEqual({ type: 'compose', text: '´' })
    fireEvent.compositionEnd(page(), { data: 'é' })
    expect(f.last()).toEqual({ type: 'text', text: 'é' })
    fireEvent.compositionEnd(page(), { data: '' })
    expect(f.last()).toEqual({ type: 'compose', text: '' })
    fireEvent.input(page(), { target: { value: 'dictated' } })
    expect(f.last()).toEqual({ type: 'text', text: 'dictated' })
    f.clear()
    fireEvent.input(page())
    fireEvent.input(page(), { target: { value: 'half' }, isComposing: true })
    fireEvent.paste(page(), { clipboardData: { getData: () => '' } })
    expect(f.sent).toEqual([])
    fireEvent.paste(page(), { clipboardData: { getData: () => 'pasted' } })
    expect(f.last()).toEqual({ type: 'paste', text: 'pasted' })
  })

  it('copies the selection, and says when there is none', async () => {
    const writeText = vi.fn(async () => {})
    clipboard({ writeText })
    const f = open()
    f.ready()
    fireEvent.keyDown(page(), { key: 'c', code: 'KeyC', ctrlKey: true })
    expect(f.last()).toEqual({ type: 'copy', cut: false })
    f.say({ type: 'copied', text: 'words' })
    await waitFor(() => { expect(writeText).toHaveBeenCalledWith('words') })
    fireEvent.keyDown(page(), { key: 'x', code: 'KeyX', ctrlKey: true })
    f.say({ type: 'copied', text: '' })
    expect(await screen.findByText(en['server.copy-nothing'])).toBeTruthy()
    f.say(state({ tabs: [tab('one', { url: 'https://two.example/' })] }))
    expect(screen.queryByText(en['server.copy-nothing'])).toBeNull()
  })
})

describe('what the page opens', () => {
  const select: ServerBrowserFrame = { type: 'select', x: 10, y: 10, width: 100, height: 20, selected: 1, options: [
    { label: 'Argentina', disabled: false, group: 'South' }, { label: 'Brazil', disabled: false, group: 'South' }, { label: '', disabled: true }, { label: 'Canada', disabled: false, group: 'North' },
  ] }

  it('shows a list of the page, which also answers to typing', () => {
    const f = open()
    f.ready()
    f.say(select)
    const menu = screen.getByRole('menu')
    expect(within(menu).getByText('South')).toBeTruthy()
    const argentina = within(menu).getByRole('menuitem', { name: 'Argentina' })
    fireEvent.keyDown(argentina, { key: ' ' })
    fireEvent.keyDown(argentina, { key: 'b', ctrlKey: true })
    fireEvent.keyDown(argentina, { key: 'c' })
    expect(document.activeElement?.textContent).toContain('Canada')
    fireEvent.keyDown(argentina, { key: 'z' })
    expect(document.activeElement?.textContent).toContain('Canada')
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000)
    fireEvent.keyDown(argentina, { key: 'b' })
    expect(document.activeElement?.textContent).toContain('Brazil')
    f.clear()
    const canada = within(menu).getByRole('menuitem', { name: 'Canada' })
    fireEvent.mouseMove(canada)
    fireEvent.mouseDown(canada)
    fireEvent.mouseUp(canada)
    paint()
    fireEvent.click(canada)
    expect(f.sent).toEqual([{ type: 'choose', index: 3 }])
    expect(screen.queryByRole('menu')).toBeNull()
    f.say(select)
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Argentina' }), { key: 'Escape' })
    expect(f.last()).toEqual({ type: 'choose', index: -1 })
  })

  it('has a menu for links, fields and selections', async () => {
    const readText = vi.fn(async () => 'from the clipboard')
    const writeText = vi.fn(async () => {})
    clipboard({ readText, writeText })
    const f = open()
    f.ready({ back: true })
    const choose = (name: string, more: object = {}) => {
      f.say({ type: 'context', x: 10, y: 10, editable: true, selected: true, link: 'https://link.example/', ...more })
      fireEvent.click(screen.getByRole('menuitem', { name }))
      expect(screen.queryByRole('menu')).toBeNull()
    }
    choose(en['server.open-link'])
    expect(f.last()).toEqual({ type: 'tab.new', url: 'https://link.example/' })
    choose(en['server.copy-link'])
    expect(writeText).toHaveBeenCalledWith('https://link.example/')
    choose(en['server.cut'])
    expect(f.last()).toEqual({ type: 'copy', cut: true })
    choose(en['server.copy'])
    expect(f.last()).toEqual({ type: 'copy', cut: false })
    choose(en.back)
    expect(f.last()).toEqual({ type: 'back' })
    choose(en['server.paste'])
    await waitFor(() => { expect(f.last()).toEqual({ type: 'paste', text: 'from the clipboard' }) })
    choose(en.reload)
    expect(f.last()).toEqual({ type: 'reload' })
    readText.mockResolvedValueOnce('')
    choose(en['server.paste'])
    await act(async () => { await Promise.resolve() })
    expect(f.last()).toEqual({ type: 'reload' })
    readText.mockRejectedValueOnce(new Error('denied'))
    choose(en['server.paste'])
    expect(await screen.findByText('Press Ctrl+V to paste into the page.')).toBeTruthy()
    f.say({ type: 'context', x: 10, y: 10, editable: false, selected: false })
    expect(screen.getAllByRole('menuitem').map(one => one.textContent)).toEqual([en.back, en.forward, en.reload])
    fireEvent.keyDown(screen.getByRole('menuitem', { name: en.back }), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('chooses dates and colors', () => {
    const f = open()
    f.ready()
    const pick = (kind: 'date' | 'color' | 'time', value: string): ServerBrowserFrame =>
      ({ type: 'pick', x: 1, y: 1, width: 10, height: 10, kind, value, min: '', max: '', step: '' })
    f.say(pick('date', '2027-01-31'))
    fireEvent.change(screen.getByLabelText(en['server.pick-date'], { selector: 'input' }), { target: { value: '2027-02-01' } })
    fireEvent.click(button(en['server.apply']))
    expect(f.last()).toEqual({ type: 'pick', text: '2027-02-01' })
    f.say(pick('time', '10:00'))
    fireEvent.click(button(en['server.clear']))
    expect(f.last()).toEqual({ type: 'pick', text: '' })
    f.say(pick('color', '#ffffff'))
    expect(screen.queryByRole('button', { name: en['server.clear'] })).toBeNull()
    fireEvent.pointerDown(screen.getByRole('dialog'))
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
    f.say(pick('color', '#ffffff'))
    const color = screen.getByLabelText(en['server.pick-color'], { selector: 'input' })
    fireEvent.keyDown(color, { key: 'Tab' })
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.keyDown(color, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('answers the questions of the page', () => {
    const f = open()
    f.ready({ dialog: { type: 'confirm', message: 'Leave?' } })
    const card = () => within(screen.getByRole('alertdialog'))
    expect(screen.getByRole('alertdialog', { name: 'one.example says' })).toBeTruthy()
    expect(page()).toHaveProperty('disabled', true)
    fireEvent.click(card().getByRole('button', { name: en['change.cancel'] }))
    expect(f.last()).toEqual({ type: 'dialog', accept: false, text: '', user: '' })
    f.say(state({ dialog: { type: 'prompt', message: 'Name?', value: 'Ana' } }))
    fireEvent.change(card().getByRole('textbox', { name: 'Name?' }), { target: { value: 'Bia' } })
    fireEvent.submit(screen.getByRole('alertdialog'))
    expect(f.last()).toEqual({ type: 'dialog', accept: true, text: 'Bia', user: '' })
    f.say(state({ dialog: { type: 'alert', message: 'Saved' } }))
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Tab' })
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    expect(card().queryByRole('button', { name: en['change.cancel'] })).toBeNull()
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })
    expect(f.last()).toEqual({ type: 'dialog', accept: true, text: '', user: '' })
    f.say(state({ tabs: [tab('one', { url: 'about:blank' })], dialog: { type: 'auth', message: '' } }))
    fireEvent.change(card().getByLabelText(en['server.username']), { target: { value: 'ana' } })
    fireEvent.change(card().getByLabelText(en['server.password']), { target: { value: 'secret' } })
    fireEvent.click(card().getByRole('button', { name: en['server.sign-in'] }))
    expect(f.last()).toEqual({ type: 'dialog', accept: true, text: 'secret', user: 'ana' })
  })

  it('gives files to the page, and explains a refusal', async () => {
    const f = open()
    f.ready({ chooser: { multiple: true } })
    const input = document.querySelector<HTMLInputElement>('[data-server-files]')!
    const click = vi.spyOn(input, 'click')
    fireEvent.click(button(en['server.choose-files']))
    expect(click).toHaveBeenCalled()
    fireEvent.change(input, { target: { files: [] } })
    expect(f.provider.upload).not.toHaveBeenCalled()
    const file = new File(['a'], 'a.txt')
    f.provider.upload.mockResolvedValueOnce('too-large')
    fireEvent.change(input, { target: { files: [file] } })
    expect((await screen.findByRole('alert')).textContent).toBe(en['server.file-too-large'])
    let finish: (value: null) => void = () => {}
    f.provider.upload.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    fireEvent.change(input, { target: { files: [file] } })
    expect(button(en['server.sending']).disabled).toBe(true)
    fireEvent.click(button(en['change.cancel']))
    expect(f.provider.upload.mock.calls.at(-1)![2].aborted).toBe(true)
    await act(async () => { finish(null); await Promise.resolve() })
    f.provider.upload.mockRejectedValueOnce(new Error('offline'))
    fireEvent.change(input, { target: { files: [file] } })
    expect((await screen.findByRole('alert')).textContent).toBe(en['server.file-failed'])
    fireEvent.click(button(en['change.cancel']))
    expect(f.last()).toEqual({ type: 'chooser.cancel' })
    f.say(state({ chooser: { multiple: false } }))
    expect(button(en['server.choose-file'])).toBeTruthy()
    fireEvent.change(input, { target: { files: null } })
    expect(f.provider.upload).toHaveBeenCalledTimes(3)
  })

  it('opens the list of a new download and saves it here', async () => {
    const f = open()
    f.ready()
    expect(screen.queryByRole('button', { name: en['downloads.title'] })).toBeNull()
    const file = { id: 'd', name: 'a.pdf', status: 'downloading', size: 200, received: 50 } as const
    f.say(state({ downloads: [file] }))
    expect(screen.getByText(/Downloading… 25%/u)).toBeTruthy()
    f.say(state({ downloads: [{ ...file, status: 'complete' }] }))
    f.provider.save.mockRejectedValueOnce(new Error('offline'))
    fireEvent.click(button(en['server.save']))
    expect((await screen.findByRole('alert')).textContent).toBe(en['server.save-failed'])
    fireEvent.click(button(en['server.save']))
    expect(await screen.findByText(en['server.saved'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['server.save'] })).toBeNull()
    fireEvent.click(button(en['downloads.title']))
    expect(screen.queryByText('a.pdf')).toBeNull()
  })
})
