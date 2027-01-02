/** What the Browser tab needs from the product to show the browser that runs beside a conversation on a server. */
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  ServerBrowserDownload, ServerBrowserFrame, ServerBrowserInput, ServerFileResult,
} from '@deepseek-ai/dsh-api-verboo-product/types'

/** One open view of the browser of a conversation. */
export interface ServerBrowserLink {
  /**
   * Pass on what the user does.
   * @param input - action. It is dropped while the connection is lost, because the page may be another one later.
   */
  send(input: ServerBrowserInput): void
  /** End the view. The browser and its pages stay on the server. */
  close(): void
}

/** Why a file did not reach the page. */
export type ServerFileRefusal = 'no-chooser' | 'too-large' | 'failed'

/** Optional service `serverBrowser`. Without it, every conversation uses the browser of this computer. */
export interface ServerBrowserProvider {
  /**
   * Follow where a conversation works.
   * @param sessionId - conversation.
   * @returns true while it works on a server, from the same source for the same conversation.
   */
  onServer(sessionId: SessionId): HostObservable<boolean>
  /**
   * Open a view, which is reached again by itself after an interruption.
   * @param sessionId - conversation on a server.
   * @param receive - receives each frame in order.
   * @returns the way back, until it is closed.
   */
  open(sessionId: SessionId, receive: (frame: ServerBrowserFrame) => void): ServerBrowserLink
  /**
   * Bring a completed download to this computer.
   * @param sessionId - conversation that owns it.
   * @param download - completed download.
   * @returns where the file is, or why it is not here.
   */
  save(sessionId: SessionId, download: ServerBrowserDownload): Promise<ServerFileResult>
  /**
   * Give files to the page that waits for them, all of them or none.
   * @param sessionId - conversation that owns the page.
   * @param files - files of this computer.
   * @param signal - gives up.
   * @returns null once the page has them, or the reason.
   */
  upload(sessionId: SessionId, files: readonly File[], signal: AbortSignal): Promise<ServerFileRefusal | null>
}

/** Optional service `serverBrowserPanel`, which shows the Browser tab of a conversation on a server. */
export interface ServerBrowserPanel {
  /** Show the tab beside the conversation. Does nothing while another conversation is on screen. */
  readonly show: (sessionId: SessionId) => void
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    serverBrowser: ServerBrowserProvider
    serverBrowserPanel: ServerBrowserPanel
  }
}
