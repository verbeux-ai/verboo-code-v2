/** Files between this computer and the pages of the browser on a server. They are streamed and never held in memory. */
import { createWriteStream } from 'node:fs'
import { link, mkdir, rm } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeStream } from 'node:stream/web'
import { randomUUID } from 'node:crypto'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { CloudUnreachable, type CloudLink } from './cloud-link.ts'
import type { ServerFileResult } from './types.ts'

const REF = /^[\w-]{1,64}$/u
/** Names tried before a download gives up, as `report (2).pdf`. */
const MAX_COPIES = 1000

/**
 * Bring a file that a page downloaded to this computer. It never replaces one.
 * @param server - way to the server.
 * @param id - conversation that owns the page.
 * @param file - download and the name that the page gave it.
 * @param folder - folder that receives it.
 * @param signal - gives up and leaves no partial file.
 * @returns where the file is now.
 */
export async function saveDownload(
  server: Pick<CloudLink, 'transfer'>, id: SessionId, file: { readonly ref: string; readonly name: string }, folder: string, signal: AbortSignal,
): Promise<ServerFileResult> {
  if (!REF.test(file.ref)) return { ok: false, code: 'not-found' }
  await mkdir(folder, { recursive: true })
  const partial = join(folder, `.${randomUUID()}.part`)
  try {
    const answer = await server.transfer(`/v1/cloud/browser/${id}/downloads/${file.ref}`, undefined, signal)
    if (answer.statusCode !== 200) {
      answer.destroy()
      return { ok: false, code: 'not-found' }
    }
    await pipeline(answer, createWriteStream(partial, { flags: 'wx' }), { signal })
    const name = safeName(file.name)
    const kind = extname(name)
    for (let copy = 1; copy <= MAX_COPIES; copy++) {
      const path = join(folder, copy === 1 ? name : `${basename(name, kind)} (${String(copy)})${kind}`)
      try {
        await link(partial, path)
        return { ok: true, path }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    return { ok: false, code: 'not-saved' }
  } catch (error) {
    return { ok: false, code: error instanceof CloudUnreachable ? 'server-unreachable' : 'not-saved' }
  } finally {
    await rm(partial, { force: true })
  }
}

/** The page chose this name, so it may not leave the folder or hide the file. */
function safeName(name: string): string {
  return name.replace(/[\u0000-\u001F<>:"/\\|?*]/gu, '_').replace(/^\.+|[. ]+$/gu, '').slice(0, 180) || 'download'
}

/** Route of this computer that gives a file to a page of the server. */
export const PAGE_FILE_PATH = '/api/server-browser.file'

/**
 * Give a file of this computer to the page that waits for it.
 * @param server - way to the server.
 * @param request - request of the application, with the conversation, the batch, the name and whether it is the last one.
 * @returns an answer with the reason when the page did not get it.
 */
export async function sendToPage(server: Pick<CloudLink, 'transfer'>, request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams
  const [id, batch, name] = ['sessionId', 'batch', 'name'].map(key => query.get(key) ?? '') as [string, string, string]
  if (!/^[\w.:-]{1,200}$/u.test(id) || !REF.test(batch) || name === '' || request.body === null) return Response.json({ code: 'invalid' }, { status: 400 })
  const target = `/v1/cloud/browser/${id}/uploads/${batch}?${new URLSearchParams({ name, last: query.get('last') === '1' ? '1' : '0' }).toString()}`
  try {
    const answer = await server.transfer(target, Readable.fromWeb(request.body as NodeStream), request.signal)
    answer.resume()
    if (answer.statusCode === 200) return Response.json({ code: 'sent' })
    const code = answer.statusCode === 409 ? 'no-chooser' : answer.statusCode === 413 ? 'too-large' : 'not-sent'
    return Response.json({ code }, { status: answer.statusCode === 409 || answer.statusCode === 413 ? answer.statusCode : 502 })
  } catch (error) {
    return Response.json({ code: 'server-unreachable' }, { status: error instanceof CloudUnreachable ? 503 : 499 })
  }
}
