/** The browser of each conversation that works on a server, as this window sees it. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  ServerBrowserDownload, ServerBrowserFrame, ServerBrowserInput, ServerBrowserState, ServerFileResult,
} from '@deepseek-ai/dsh-api-verboo-product/types'
import type { ServerBrowserLink, ServerBrowserProvider, ServerFileRefusal } from './contracts.ts'

type Picture = Extract<ServerBrowserFrame, { type: 'picture' }>

/** Something that the page would open outside its picture. */
export type PagePopup = Extract<ServerBrowserFrame, { type: 'select' | 'pick' | 'context' }>

/** What the tab shows besides the picture. */
export interface ServerBrowserView {
  /** The conversation works on a server. */
  readonly server: boolean
  readonly connection: 'connecting' | Exclude<Extract<ServerBrowserFrame, { type: 'connection' }>['state'], 'local'>
  /** Last known tabs. They stay while the connection is lost. */
  readonly page: ServerBrowserState | undefined
  readonly cursor: string
  readonly popup: PagePopup | undefined
  /** The last picture belongs to the active tab. */
  readonly painted: boolean
}

/** Size of a place that shows the page, in CSS pixels. */
export interface ScreenSize {
  readonly width: number
  readonly height: number
  readonly scale: number
}

/** Image of the page with its size in CSS pixels. */
export interface PageImage {
  readonly image: ImageBitmap
  readonly width: number
  readonly height: number
}

/** A place that shows the page. */
export interface ServerScreen {
  /** @param image - page as it is now. */
  draw(image: PageImage): void
}

const AWAY: ServerBrowserView = { server: false, connection: 'connecting', page: undefined, cursor: 'default', popup: undefined, painted: false }

/** What a room needs from the window that it is in. */
export interface RoomHost {
  /** Show the Browser tab of a conversation, because its assistant began to use it or needs the user. */
  reveal(sessionId: SessionId): void
  /** Decode the picture of a page. */
  decode(data: string): Promise<ImageBitmap>
}

/** Follows the browser of one conversation while its window shows it. */
export class ServerRoom {
  /** What the tab shows. */
  readonly view = createSnapshotStore<ServerBrowserView>(AWAY)
  private link: ServerBrowserLink | undefined
  private readonly screens = new Map<ServerScreen, ScreenSize>()
  private last: PageImage | undefined
  private drawing = Promise.resolve()
  /** Whether the tab already opened because of the assistant. */
  private shown = false
  /** Addresses that wait for the tabs to be known. */
  private wanted: readonly string[] = []
  private readonly asked = new Set<string>()
  private copies: ((text: string) => void)[] = []
  private provider: ServerBrowserProvider | undefined
  private stopPlace: (() => void) | undefined
  private focused = false

  /**
   * @param id - conversation.
   * @param host - window that shows it.
   */
  constructor(private readonly id: SessionId, private readonly host: RoomHost) {}

  /**
   * Adopt the service that knows where conversations work.
   * @param provider - service, or undefined once it went away.
   */
  provide(provider: ServerBrowserProvider | undefined): void {
    this.stopPlace?.()
    this.stopPlace = undefined
    this.provider = provider
    const place = provider?.onServer(this.id)
    const follow = (): void => {
      const server = place?.getSnapshot() === true
      if (server !== this.view.getSnapshot().server) {
        this.close()
        this.view.set({ ...AWAY, server })
      }
      this.adjust()
    }
    this.stopPlace = place?.subscribe(follow)
    follow()
  }

  /**
   * Follow the browser only while the conversation is on screen.
   * @param focused - whether it is.
   */
  focus(focused: boolean): void {
    this.focused = focused
    this.adjust()
  }

  /** End everything that this window holds. */
  dispose(): void {
    this.provide(undefined)
    this.close()
    this.release()
  }

  /**
   * Pass on what the user does.
   * @param input - action.
   */
  readonly send = (input: ServerBrowserInput): void => {
    if (input.type === 'choose' || input.type === 'pick') this.dismiss()
    this.link?.send(input)
  }

  /** Close what the page would open outside its picture. */
  readonly dismiss = (): void => {
    const view = this.view.getSnapshot()
    if (view.popup !== undefined) this.view.set({ ...view, popup: undefined })
  }

  /**
   * Show an address that something outside the page asked for, once for each request.
   * @param request - identity of the request.
   * @param url - address.
   */
  readonly want = (request: string, url: string): void => {
    if (this.asked.has(request)) return
    this.asked.add(request)
    this.wanted = [...this.wanted, url]
    this.open()
  }

  /** Open a new tab, or the first one. */
  readonly newTab = (): void => { this.send({ type: 'tab.new' }) }

  /**
   * Copy what is selected in the page. The clipboard accepts a text that arrives later only when it is asked for at once.
   * @param cut - whether the page also erases it.
   * @returns the text, or an empty one when the page has nothing to give.
   */
  readonly copy = (cut: boolean): Promise<string> => new Promise((resolve) => {
    const done = (text: string): void => {
      clearTimeout(limit)
      this.copies = this.copies.filter(one => one !== done)
      resolve(text)
    }
    const limit = setTimeout(() => { done('') }, 3000)
    this.copies.push(done)
    this.send({ type: 'copy', cut })
  })

  /**
   * Bring a completed download to this computer.
   * @param download - completed download.
   * @returns where the file is, or why it is not here.
   */
  readonly save = async (download: ServerBrowserDownload): Promise<ServerFileResult> =>
    await this.provider?.save(this.id, download) ?? { ok: false, code: 'server-unreachable' }

  /**
   * Give files to the page that waits for them.
   * @param files - files of this computer.
   * @param signal - gives up.
   * @returns null once the page has them, or the reason.
   */
  readonly upload = async (files: readonly File[], signal: AbortSignal): Promise<ServerFileRefusal | null> =>
    this.provider === undefined ? 'failed' : await this.provider.upload(this.id, files, signal)

  /**
   * Show the page in one place. The server sends pictures only while there is one.
   * @param screen - place.
   * @param size - its size, which the page takes.
   */
  readonly show = (screen: ServerScreen, size: ScreenSize): void => {
    const fresh = !this.screens.has(screen)
    // The latest change decides the size when two places show the same page.
    this.screens.delete(screen)
    this.screens.set(screen, size)
    if (fresh && this.last !== undefined) screen.draw(this.last)
    this.look()
  }

  /**
   * Stop showing the page in one place.
   * @param screen - place.
   */
  readonly hide = (screen: ServerScreen): void => {
    if (this.screens.delete(screen)) this.look()
  }

  private look(): void {
    const size = [...this.screens.values()].at(-1)
    this.link?.send({
      type: 'view', on: size !== undefined, width: size?.width ?? 0, height: size?.height ?? 0, scale: size?.scale ?? 1,
      languages: navigator.languages.slice(0, 5), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    })
  }

  private adjust(): void {
    const wanted = this.focused && this.view.getSnapshot().server && this.provider !== undefined
    if (wanted && this.link === undefined) this.link = this.provider?.open(this.id, (frame) => { this.receive(frame) })
    else if (!wanted) this.close()
  }

  private close(): void {
    this.link?.close()
    this.link = undefined
    for (const copied of this.copies) copied('')
    const view = this.view.getSnapshot()
    // What the page said is kept, but nobody can answer it now.
    if (view.connection !== 'connecting' || view.popup !== undefined) this.view.set({ ...view, connection: 'connecting', popup: undefined })
  }

  private release(): void {
    this.last?.image.close()
    this.last = undefined
  }

  private receive(frame: ServerBrowserFrame): void {
    const view = this.view.getSnapshot()
    switch (frame.type) {
      case 'connection':
        // The Host left the server first; the place of the conversation follows.
        if (frame.state === 'local') return
        this.view.set({ ...view, connection: frame.state, popup: undefined })
        if (frame.state === 'open') this.look()
        return
      case 'state': {
        const before = view.page
        const [now, then] = [frame, before].map(state => state?.tabs.find(tab => tab.id === state.active))
        const tab = now !== undefined && now.id === then?.id
        if (!tab) this.release()
        this.view.set({
          ...view, page: frame, painted: tab && view.painted, popup: tab && !now.loading && now.url === then.url ? view.popup : undefined,
        })
        const asks = frame.ask !== undefined && frame.ask.id !== before?.ask?.id
        // The tab opens by itself once in a window, and then only for a request. Whoever closes it meant to.
        const uses = frame.working || before !== undefined && frame.uses > before.uses
        const begins = uses && !this.shown || before !== undefined && frame.attached && !before.attached
        if (asks || begins) {
          this.shown = true
          this.host.reveal(this.id)
        }
        this.open()
        return
      }
      case 'picture': {
        const link = this.link
        this.drawing = this.drawing.then(() => this.draw(frame)).finally(() => { link?.send({ type: 'ack' }) })
        return
      }
      case 'cursor':
        this.view.set({ ...view, cursor: frame.cursor })
        return
      case 'copied':
        this.copies[0]?.(frame.text)
        return
      default:
        this.view.set({ ...view, popup: frame })
    }
  }

  private async draw(picture: Picture): Promise<void> {
    if (this.screens.size === 0) return
    try {
      const image = await this.host.decode(picture.data)
      this.release()
      this.last = { image, width: picture.width, height: picture.height }
      for (const screen of this.screens.keys()) screen.draw(this.last)
      const view = this.view.getSnapshot()
      if (!view.painted && view.page?.active !== undefined) this.view.set({ ...view, painted: true })
    } catch (_error) {
      // A damaged picture is skipped, and the next one replaces it.
    }
  }

  private open(): void {
    const page = this.view.getSnapshot().page
    if (page === undefined || this.link === undefined || this.wanted.length === 0) return
    const urls = this.wanted
    this.wanted = []
    for (const url of urls) {
      const open = page.tabs.find(tab => tab.url === url)
      this.send(open === undefined ? { type: 'tab.new', url } : { type: 'tab.select', tab: open.id })
    }
  }
}

/** Rooms of a window. Only the one of the conversation on screen is followed. */
export class ServerRooms {
  private readonly rooms = new Map<SessionId, ServerRoom>()
  private provider: ServerBrowserProvider | undefined
  private focused: SessionId | undefined

  /** @param host - window that shows them. */
  constructor(private readonly host: RoomHost) {}

  /**
   * Find the room of a conversation.
   * @param id - conversation.
   * @returns the same room for the same conversation.
   */
  readonly of = (id: SessionId): ServerRoom => {
    let room = this.rooms.get(id)
    if (room === undefined) {
      this.rooms.set(id, room = new ServerRoom(id, this.host))
      room.provide(this.provider)
      room.focus(id === this.focused)
    }
    return room
  }

  /**
   * Adopt the service that knows where conversations work.
   * @param provider - service, or undefined once it went away.
   */
  provide(provider: ServerBrowserProvider | undefined): void {
    this.provider = provider
    for (const room of this.rooms.values()) room.provide(provider)
  }

  /**
   * Follow the conversation on screen.
   * @param onScreen - source of its id.
   * @returns the end of it, which also ends every room.
   */
  follow(onScreen: HostObservable<SessionId | undefined>): () => void {
    const sync = (): void => {
      this.focused = onScreen.getSnapshot()
      if (this.focused !== undefined) this.of(this.focused)
      for (const [id, room] of this.rooms) room.focus(id === this.focused)
    }
    const stop = onScreen.subscribe(sync)
    sync()
    return () => {
      stop()
      for (const room of this.rooms.values()) room.dispose()
      this.rooms.clear()
    }
  }
}

/**
 * Decode the picture of a page.
 * @param data - JPEG in base64.
 * @returns image that the caller closes.
 */
export async function decodePicture(data: string): Promise<ImageBitmap> {
  const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0))
  return await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }))
}
