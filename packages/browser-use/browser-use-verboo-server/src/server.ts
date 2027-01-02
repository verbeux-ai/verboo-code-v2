/** Requests to the base system of the server, which has the browser, the vault, and the line to the outside. @module */
import { request, type IncomingMessage } from 'node:http'
import { text } from 'node:stream/consumers'
import type { ScheduleId, WebRequest } from '@deepseek-ai/dsh-schedule/client'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** Conversation ids that the base system accepts. */
const ROOM = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u

type Body = Record<string, JsonValue>

/** An answer names its outcome. */
export type Answer = Body & { readonly status: string }

/** What a conversation did last, as the base system keeps it. */
export type ConversationState = 'finished' | 'failed' | 'waiting' | 'working'

/** One request to the web address of an automation. */
export interface AddressedRequest {
  readonly id: string
  readonly task: ScheduleId
  /** Grows with each request, also after a restart of the base system. */
  readonly order: number
  readonly request: WebRequest
}

/** Skills that one computer lent, in a folder of the customer environment. */
export interface LentSkills {
  readonly folder: string
  /** Changes with the content. */
  readonly revision: string
}

/** What the user's computers lend to this server now. */
export interface LentTools {
  readonly revision: string
  /** MCP servers by name. Another edition needs a new connection. */
  readonly servers: readonly { readonly name: string; readonly edition: number }[]
  readonly skills: readonly LentSkills[]
}

/** The same request as the base system writes it, with its body in base64. */
type OfferedRequest = Omit<AddressedRequest, 'request'> & Omit<WebRequest, 'body'> & { readonly body: string | null }

/** The base system of the server as one engine reaches it. */
export class BaseSystem {
  /**
   * @param origin - Loopback origin of the base system.
   */
  constructor(private readonly origin: string) {}

  /**
   * Ask the browser of one conversation for something.
   * @param conversation - Conversation that owns the tabs.
   * @param path - Operation below the conversation, without a leading slash.
   * @param body - JSON arguments of the operation.
   * @param signal - Cancels the request.
   * @returns The JSON answer, which always has a status.
   * @throws When the browser does not run or the base system refuses the request.
   */
  async browser(conversation: string, path: string, body: Body, signal: AbortSignal): Promise<Answer> {
    if (!ROOM.test(conversation)) throw new Error('This conversation cannot use the browser of the server.')
    return await this.ask(
      `browser/${conversation}/${path}`, body, signal,
      'The browser of the server is starting or unavailable. Wait a moment and try once more, then tell the user.',
    )
  }

  /**
   * Ask the vault for something. No answer has a secret.
   * @param path - Operation of the vault.
   * @param body - JSON arguments of the operation.
   * @param signal - Cancels the request.
   * @returns The JSON answer, which always has a status.
   * @throws When the base system refuses the request.
   */
  async vault(path: 'ask' | 'environment' | 'keys', body: Body, signal: AbortSignal): Promise<Answer> {
    return await this.ask(`vault/${path}`, body, signal, 'The vault of the server is unavailable. Tell the user.')
  }

  /**
   * Replace every secret of the vault in some texts.
   * @param texts - Texts that the model may read or that the session keeps.
   * @param signal - Cancels the request.
   * @returns The texts in the same order, or the same array when none had a secret.
   * @throws When the base system could not check them.
   */
  async hide(texts: readonly string[], signal: AbortSignal): Promise<readonly string[]> {
    // No secret has a null character, so none spans two of these parts.
    const sent = texts.join('\0')
    if (sent === '') return texts
    const response = await this.post('vault/hide', 'text/plain; charset=utf-8', sent, signal)
    const hidden = await text(response)
    if (response.statusCode !== 200) throw new Error('The vault of the server could not check a text for secrets.')
    if (hidden === sent) return texts
    const parts = hidden.split('\0')
    let next = 0
    return texts.map((one) => {
      const count = one.split('\0').length
      next += count
      return parts.slice(next - count, next).join('\0')
    })
  }

  /**
   * Report what conversations did.
   * @param conversations - Last state of each conversation that changed.
   * @param signal - Cancels the request.
   * @throws When the base system did not take the report.
   */
  async conversations(conversations: Record<string, ConversationState>, signal: AbortSignal): Promise<void> {
    await this.tell('POST', 'conversations', { conversations }, signal)
  }

  /**
   * Wait a while for requests to the web addresses of automations.
   * @param after - Order of the last request that this engine has.
   * @param signal - Cancels the request.
   * @returns The next requests, or none when the wait ended.
   * @throws When the base system refuses the request.
   */
  async requests(after: number, signal: AbortSignal): Promise<readonly AddressedRequest[]> {
    const response = await this.send('GET', `hooks/events?after=${after}`, undefined, undefined, signal)
    const received = await text(response)
    if (response.statusCode !== 200) throw new Error('The base system has no requests to give.')
    const { events } = JSON.parse(received) as { events: OfferedRequest[] }
    return events.map(({ id, task, order, receivedAt, contentType, headers, body }) => ({
      id, task, order,
      request: { receivedAt: new Date(receivedAt).toISOString(), contentType, headers, body: Buffer.from(body ?? '', 'base64') },
    }))
  }

  /**
   * Say that a request reached its automation or has none, so the base system forgets it.
   * @param id - The request.
   * @param signal - Cancels the message.
   * @throws When the base system did not take the message.
   */
  async requestSettled(id: string, signal: AbortSignal): Promise<void> {
    await this.tell('DELETE', `hooks/events/${encodeURIComponent(id)}`, undefined, signal)
  }

  /**
   * Close the web address of an automation, if it has one.
   * @param task - The automation.
   * @param signal - Cancels the request.
   * @throws When the address may still be open.
   */
  async closeAddress(task: ScheduleId, signal: AbortSignal): Promise<void> {
    await this.tell('DELETE', `hooks/${encodeURIComponent(task)}`, undefined, signal)
  }

  /**
   * Wait a while for something other than what this engine knows.
   * @param known - Revision that this engine has, or an empty text at first.
   * @param signal - Cancels the request.
   * @returns What is lent now, which is the same when the wait ended.
   * @throws When the base system refuses the request.
   */
  async lent(known: string, signal: AbortSignal): Promise<LentTools> {
    const response = await this.send('GET', `lent?known=${encodeURIComponent(known)}`, undefined, undefined, signal)
    const received = await text(response)
    if (response.statusCode !== 200) throw new Error('The base system did not tell what is lent.')
    return JSON.parse(received) as LentTools
  }

  /**
   * Find the address of a lent MCP server, whose secrets only the base system has.
   * @param name - The server.
   * @returns Its endpoint for the Streamable HTTP transport.
   */
  toolsOf(name: string): string {
    return `${this.origin}/v1/mcp/${name}`
  }

  private async tell(method: string, path: string, body: Body | undefined, signal: AbortSignal): Promise<void> {
    const response = await this.send(method, path, 'application/json', body === undefined ? undefined : JSON.stringify(body), signal)
    response.resume()
    if (response.statusCode !== 204) throw new Error(`The base system answered ${response.statusCode}.`)
  }

  private async ask(path: string, body: Body, signal: AbortSignal, refused: string): Promise<Answer> {
    const response = await this.post(path, 'application/json', JSON.stringify(body), signal)
    const received = await text(response)
    if (response.statusCode !== 200) throw new Error(refused)
    const answer = JSON.parse(received) as JsonValue
    if (typeof answer !== 'object' || answer === null || Array.isArray(answer) || typeof answer.status !== 'string') {
      throw new Error('The server returned an invalid result.')
    }
    return { ...answer, status: answer.status }
  }

  /** The user may take longer to answer than `fetch` waits for the first byte. */
  private post(path: string, type: string, body: string, signal: AbortSignal): Promise<IncomingMessage> {
    return this.send('POST', path, type, body, signal)
  }

  private send(
    method: string, path: string, type: string | undefined, body: string | undefined, signal: AbortSignal,
  ): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      request(`${this.origin}/v1/${path}`, { method, headers: type === undefined ? {} : { 'content-type': type }, signal }, resolve)
        .on('error', reject).end(body)
    })
  }
}
