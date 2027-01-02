/**
 * Live view of the browser that runs beside the engine on a customer server.
 *
 * It goes straight to the base system of the server. What the user types there
 * never passes through the engine, so the assistant cannot read it.
 */
import type { Duplex } from 'node:stream'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import { CloudUnreachable, type CloudLink } from './cloud-link.ts'
import { Outlet, pause } from './cloud-streams.ts'
import type { ServerBrowserFrame, ServerBrowserInput, ServerBrowserState } from './types.ts'

const HEADER_BYTES = 5
/** Number, width and height before the image. */
const PICTURE_BYTES = 8
/** The server sends at most three unconfirmed pictures, each far below this size. */
const MAX_MESSAGE_BYTES = 8 * 1024 * 1024
/** Waits between attempts to reach the browser again. */
const RETRY_MS = { first: 500, longest: 5000 }
const ROOM = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u

const tab = z.object({
  id: z.string(), url: z.string(), title: z.string(), loading: z.boolean().default(false),
  fault: z.enum(['not-found', 'insecure', 'unreachable', 'crashed', 'too-heavy', 'browser-unavailable']).optional().catch('unreachable'),
})
const state = z.object({
  type: z.literal('state'), tabs: z.array(tab), active: z.string().optional(), back: z.boolean(), forward: z.boolean(),
  attached: z.boolean(), working: z.boolean(), user: z.boolean(), uses: z.number(),
  ask: z.object({ id: z.string(), reason: z.string().default('other'), message: z.string() }).optional(),
  dialog: z.object({ type: z.enum(['alert', 'confirm', 'prompt', 'auth']), message: z.string(), value: z.string().optional() }).optional(),
  chooser: z.object({ multiple: z.boolean() }).optional(),
  downloads: z.array(z.object({
    id: z.string(), name: z.string(), status: z.enum(['downloading', 'complete', 'failed']), size: z.number(), received: z.number(),
  })),
}) satisfies z.ZodType<ServerBrowserState>
const notice = z.discriminatedUnion('type', [
  state,
  z.object({
    type: z.literal('select'), x: z.number(), y: z.number(), width: z.number(), height: z.number(), selected: z.number(),
    options: z.array(z.object({ label: z.string(), disabled: z.boolean().default(false), group: z.string().optional() })),
  }),
  z.object({
    type: z.literal('pick'), x: z.number(), y: z.number(), width: z.number(), height: z.number(),
    kind: z.enum(['color', 'date', 'time', 'datetime-local', 'month', 'week']), value: z.string(), min: z.string(), max: z.string(), step: z.string(),
  }),
  z.object({
    type: z.literal('context'), x: z.number(), y: z.number(), editable: z.boolean(), selected: z.boolean(),
    link: z.string().refine(link => /^https?:\/\//iu.test(link)).optional().catch(undefined),
  }),
  z.object({ type: z.literal('cursor'), cursor: z.string() }),
  z.object({ type: z.literal('copied'), text: z.string() }),
])

/**
 * Encode one message for the server.
 * @param input - what the user did.
 * @returns its bytes on the connection.
 */
export function encodeInput(input: ServerBrowserInput): Buffer {
  const body = Buffer.from(JSON.stringify(input))
  const head = Buffer.alloc(HEADER_BYTES)
  head.write('J')
  head.writeUInt32BE(body.length, 1)
  return Buffer.concat([head, body])
}

/** Splits the bytes of a connection into the messages of the server. */
export class BrowserMessages {
  private parts: Buffer[] = []
  private held = 0

  /**
   * Take the next bytes.
   * @param part - bytes in the order of the connection.
   * @returns the messages that are complete now. One of an unknown kind is left out.
   * @throws When a message is larger than any the server sends.
   */
  take(part: Buffer): ServerBrowserFrame[] {
    this.parts.push(part)
    this.held += part.length
    const out: ServerBrowserFrame[] = []
    for (;;) {
      if (this.held < HEADER_BYTES) return out
      // Joining happens only once a message is complete, so a large picture is copied once.
      let all = this.parts[0]
      if (all === undefined || all.length < HEADER_BYTES) this.parts = [all = Buffer.concat(this.parts)]
      const size = all.readUInt32BE(1)
      if (size > MAX_MESSAGE_BYTES) throw new Error('the browser of the server sent too much at once')
      if (this.held < HEADER_BYTES + size) return out
      if (this.parts.length > 1) all = Buffer.concat(this.parts)
      const rest = all.subarray(HEADER_BYTES + size)
      this.parts = rest.length === 0 ? [] : [rest]
      this.held = rest.length
      const message = read(String.fromCharCode(all.readUInt8(0)), all.subarray(HEADER_BYTES, HEADER_BYTES + size))
      if (message !== undefined) out.push(message)
    }
  }
}

function read(kind: string, body: Buffer): ServerBrowserFrame | undefined {
  if (kind === 'F' && body.length > PICTURE_BYTES) {
    return {
      type: 'picture', number: body.readUInt32BE(0), width: body.readUInt16BE(4), height: body.readUInt16BE(6),
      data: body.subarray(PICTURE_BYTES).toString('base64'),
    }
  }
  if (kind !== 'J') return undefined
  // A newer server may tell more than this version knows.
  const known = notice.safeParse(JSON.parse(body.toString('utf8')))
  return known.success ? known.data : undefined
}

/** Where a conversation runs. */
export interface BrowserPlace {
  readonly link: Pick<CloudLink, 'upgrade' | 'browserState'>
}

/**
 * Follow the browser of one conversation, and reach it again when the connection ends.
 * @param id - conversation, which has the same id on the server.
 * @param placeOf - server of the conversation now, or undefined while it runs on this computer.
 * @param input - what the user does in the page.
 * @param signal - ends the view. The browser and its pages stay on the server.
 * @returns the connection state, then the state of the tabs and pictures of the active one.
 */
export async function *watchBrowser(
  id: SessionId, placeOf: () => BrowserPlace | undefined, input: AsyncIterable<ServerBrowserInput>, signal: AbortSignal,
): AsyncGenerator<ServerBrowserFrame> {
  if (!ROOM.test(id)) {
    yield { type: 'connection', state: 'unavailable' }
    return
  }
  let socket: Duplex | undefined
  void forward(input, () => socket, signal)
  // The view may end during any wait.
  const ended = (): boolean => signal.aborted
  for (let attempt = 0; !ended(); attempt++) {
    const place = placeOf()
    if (place === undefined) {
      yield { type: 'connection', state: 'local' }
      return
    }
    const opened = await place.link.upgrade(`/v1/cloud/browser/${id}/watch`, 'verboo-browser', signal).catch((error: unknown) => reasonOf(error))
    if (typeof opened === 'string') {
      const why = opened === 'refused' ? await place.link.browserState(signal) : opened
      if (ended()) return
      yield { type: 'connection', state: why }
      // An older server has no browser, and asking again changes nothing until it is updated.
      if (why === 'unavailable') return
    } else {
      attempt = -1
      socket = opened
      try {
        yield { type: 'connection', state: 'open' }
        if (!ended()) yield* messages(opened, signal)
      } finally {
        socket = undefined
        opened.destroy()
      }
      if (ended()) return
      yield { type: 'connection', state: 'lost' }
    }
    await pause(Math.min(RETRY_MS.first * 2 ** Math.max(attempt, 0), RETRY_MS.longest), signal)
  }
}

function reasonOf(error: unknown): 'refused' | 'lost' {
  return error instanceof CloudUnreachable && error.state === 'unavailable' ? 'refused' : 'lost'
}

/** Messages until the connection ends. The server waits for confirmations, so only a few pictures can wait here. */
async function *messages(socket: Duplex, signal: AbortSignal): AsyncGenerator<ServerBrowserFrame> {
  const outlet = new Outlet<ServerBrowserFrame>()
  const split = new BrowserMessages()
  const bytes = async function *(): AsyncGenerator<ServerBrowserFrame> {
    for await (const part of socket) yield* split.take(part as Buffer)
  }
  const stop = () => { socket.destroy() }
  signal.addEventListener('abort', stop, { once: true })
  // A broken connection is an end like any other: the caller reaches the browser again.
  const reading = outlet.follow(bytes(), (frame) => { outlet.push(frame) })
  try {
    yield* outlet.read()
  } catch {
    // The connection or one of its messages broke.
  } finally {
    signal.removeEventListener('abort', stop)
    socket.destroy()
    await reading
  }
}

/** Pass on what the user does. Without a connection it is dropped, because the page may be another one later. */
async function forward(input: AsyncIterable<ServerBrowserInput>, socket: () => Duplex | undefined, signal: AbortSignal): Promise<void> {
  try {
    for await (const one of input) {
      if (signal.aborted) return
      const open = socket()
      if (open?.writable === true) open.write(encodeInput(one))
    }
  } catch {
    // The view ended, and its reader learns why.
  }
}
