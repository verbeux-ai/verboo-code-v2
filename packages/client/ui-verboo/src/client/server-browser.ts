/** Gives the Browser tab the browser of the server where a conversation works. */
import type { Context } from '@deepseek-ai/cordis'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ServerBrowserLink, ServerBrowserProvider, ServerFileRefusal } from '@deepseek-ai/dsh-client-ui-sidebar-browser/client'
import type { ServerBrowserFrame, ServerBrowserInput } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { CloudMode } from './cloud.ts'

type Scope = Pick<Context, 'remote' | 'sessions' | 'workspaces'>
type Handle = ReturnType<Context['remote']['verboo']['watchServerBrowser']>

/** Waits before a view is opened again. */
export interface ServerBrowserTimes {
  /** After an interruption. */
  readonly retryMs: number
  /** While the server has no browser, which an automatic update brings. */
  readonly absentMs: number
}

/** Follows where conversations work, and opens views of their browsers. */
export class ServerBrowsers implements ServerBrowserProvider {
  private readonly places = new Map<SessionId, SnapshotStore<boolean>>()
  private readonly links = new Set<ServerBrowserLink>()
  private readonly stops: readonly (() => void)[]

  /**
   * @param ctx - window services.
   * @param cloud - where each project works.
   * @param times - waits before a view is opened again.
   */
  constructor(private readonly ctx: Scope, private readonly cloud: Pick<CloudMode, 'of' | 'state'>, private readonly times: ServerBrowserTimes) {
    const sync = (): void => { for (const [id, place] of this.places) place.set(this.away(id)) }
    this.stops = [cloud.state.subscribe(sync), ctx.sessions.list.subscribe(sync), ctx.workspaces.list.subscribe(sync)]
  }

  readonly onServer = (sessionId: SessionId): SnapshotStore<boolean> => {
    let place = this.places.get(sessionId)
    if (place === undefined) this.places.set(sessionId, place = createSnapshotStore(this.away(sessionId)))
    return place
  }

  readonly open = (sessionId: SessionId, receive: (frame: ServerBrowserFrame) => void): ServerBrowserLink => {
    let handle: Handle | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let stop: (() => Promise<void>) | undefined
    let closed = false
    const follow = async (): Promise<void> => {
      let state: Extract<ServerBrowserFrame, { type: 'connection' }>['state'] | undefined
      const { verboo } = this.ctx.remote
      const stream = this.ctx.remote.$stream<ServerBrowserFrame>({
        name: 'verboo-server-browser',
        open: async function *(signal) {
          const opened = handle = verboo.watchServerBrowser(sessionId, signal)
          try {
            yield* opened
          } finally {
            if (handle === opened) handle = undefined
          }
        },
        ended: () => new Error('server_browser_stream_ended'),
        // The page stays on the server, and only this window lost it.
        carrierFailed: () => { if (!closed) receive({ type: 'connection', state: 'lost' }) },
      })
      stop = () => stream.dispose()
      try {
        for await (const frame of stream) {
          if (closed) return
          frame.accept()
          if (frame.value.type === 'connection') ({ state } = frame.value)
          receive(frame.value)
        }
      } catch (_error) {
        // Every end is handled below, and a new view shows the state again.
      }
      if (closed) return
      if (state !== 'unavailable' && state !== 'local') receive({ type: 'connection', state: 'lost' })
      timer = setTimeout(() => { void follow() }, state === 'unavailable' ? this.times.absentMs : this.times.retryMs)
    }
    const link: ServerBrowserLink = {
      send: (input: ServerBrowserInput) => {
        try {
          handle?.send(input)
        } catch (_error) {
          // The stream just ended, and what the user did belongs to a page that may be another one later.
        }
      },
      close: () => {
        closed = true
        clearTimeout(timer)
        this.links.delete(link)
        void stop?.()
      },
    }
    this.links.add(link)
    void follow()
    return link
  }

  readonly save: ServerBrowserProvider['save'] = async (sessionId, { id, name }) => {
    const result = await this.ctx.remote.verboo.saveServerBrowserDownload(sessionId, { id, name })
    return result.ok ? result.value : { ok: false, code: 'not-saved' }
  }

  readonly upload = async (sessionId: SessionId, files: readonly File[], signal: AbortSignal): Promise<ServerFileRefusal | null> => {
    const batch = randomUUID()
    for (const [index, file] of files.entries()) {
      const query = new URLSearchParams({ sessionId, batch, name: file.name, last: index === files.length - 1 ? '1' : '0' })
      const answer = await fetch(new URL(`api/server-browser.file?${query.toString()}`, document.baseURI), {
        method: 'POST', body: file, headers: { 'content-type': 'application/octet-stream' }, credentials: 'include', signal,
      })
      if (!answer.ok) return answer.status === 409 ? 'no-chooser' : answer.status === 413 ? 'too-large' : 'failed'
    }
    return null
  }

  /** End every view of this window. */
  dispose(): void {
    for (const stop of this.stops) stop()
    for (const link of this.links) link.close()
  }

  private away(sessionId: SessionId): boolean {
    let root = sessionId
    // A subagent works where the conversation that started it does.
    for (;;) {
      const parent = this.ctx.sessions.subagentAddress(root)?.parentSessionId
      if (parent === undefined) break
      root = parent
    }
    const project = this.ctx.workspaces.list.getSnapshot().items.find(item => item.sessionIds.includes(root))
    return project !== undefined && this.cloud.of(project.path).getSnapshot().place?.away === true
  }
}
