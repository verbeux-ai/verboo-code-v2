/** Files cross between this computer and a page of the server whole or not at all. */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import * as filesystem from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { saveDownload, sendToPage } from '../src/cloud-browser-files.ts'
import { CloudLink } from '../src/cloud-link.ts'
import { answer, serve } from './server-fixture.ts'

vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, link: vi.fn(actual.link) }
})

const id = 'talk-1' as SessionId

async function fixture(status = 200) {
  const files: string[] = []
  const { server } = await serve(async (request, response) => {
    if (request.url === '/v1/cloud/session') { answer(response, 200, { session: 'fixture-session-of-login-1' }); return }
    if (request.method === 'PUT') {
      files.push(`${String(request.url)} ${await text(request)}`)
      answer(response, status, {})
    } else if (request.url?.endsWith('/broken') === true) {
      response.writeHead(200, { 'content-length': '100' }).write('half')
      setTimeout(() => { response.destroy() }, 20)
    } else if (request.url?.endsWith('/whole') === true) response.end('content')
    else answer(response, status === 200 ? 404 : status, {})
  })
  const link = new CloudLink(() => Promise.resolve(server))
  const folder = await mkdtemp(join(tmpdir(), 'verboo-downloads-'))
  onTestFinished(async () => { link.close(); await rm(folder, { recursive: true }) })
  return { link, folder, files }
}
const signal = new AbortController().signal

it('saves a download under a safe name and never replaces a file', async () => {
  const f = await fixture()
  const save = (ref: string, name: string) => saveDownload(f.link, id, { ref, name }, f.folder, signal)
  await writeFile(join(f.folder, 'report.pdf'), 'mine')
  expect(await save('whole', 'report.pdf')).toEqual({ ok: true, path: join(f.folder, 'report (2).pdf') })
  expect(await save('whole', '../../.ssh/keys: a?')).toEqual({ ok: true, path: join(f.folder, '_.._.ssh_keys_ a_') })
  expect(await save('whole', '...')).toEqual({ ok: true, path: join(f.folder, 'download') })
  expect(await readFile(join(f.folder, 'report.pdf'), 'utf8')).toBe('mine')
  expect(await readFile(join(f.folder, 'report (2).pdf'), 'utf8')).toBe('content')
  expect(await save('other', 'a')).toEqual({ ok: false, code: 'not-found' })
  expect(await save('../x', 'a')).toEqual({ ok: false, code: 'not-found' })
  expect(await save('broken', 'a')).toEqual({ ok: false, code: 'not-saved' })
  expect((await readdir(f.folder)).sort()).toEqual(['_.._.ssh_keys_ a_', 'download', 'report (2).pdf', 'report.pdf'])
})

const upload = (query: string, body: string | null = 'content') => new Request(`http://fixture/api/x?${query}`, { method: 'POST', body })

it('gives a file to the page that waits for it', async () => {
  const f = await fixture()
  const sent = await sendToPage(f.link, upload('sessionId=talk-1&batch=b1&name=a%20b.txt&last=1'))
  expect([sent.status, await sent.json()]).toEqual([200, { code: 'sent' }])
  await sendToPage(f.link, upload('sessionId=talk-1&batch=b1&name=c'))
  expect(f.files).toEqual(['/v1/cloud/browser/talk-1/uploads/b1?name=a+b.txt&last=1 content', '/v1/cloud/browser/talk-1/uploads/b1?name=c&last=0 content'])
  for (const wrong of [upload('batch=b&name=a'), upload('sessionId=a&batch=../b&name=a'), upload('sessionId=a&batch=b'), upload('sessionId=a&batch=b&name=a', null)]) {
    expect((await sendToPage(f.link, wrong)).status).toBe(400)
  }
})

it.each([[409, 409, 'no-chooser'], [413, 413, 'too-large'], [500, 502, 'not-sent']])('explains the refusal %i of a file', async (status, shown, code) => {
  const f = await fixture(status)
  const refused = await sendToPage(f.link, upload('sessionId=talk-1&batch=b1&name=a'))
  expect([refused.status, await refused.json()]).toEqual([shown, { code }])
})

it('tells a server that is away', async () => {
  const link = new CloudLink(() => Promise.resolve({ address: '127.0.0.1:1', fingerprint: '', ticket: 'fixture' }))
  onTestFinished(() => { link.close() })
  const folder = await mkdtemp(join(tmpdir(), 'verboo-downloads-'))
  onTestFinished(() => rm(folder, { recursive: true }))
  expect(await saveDownload(link, id, { ref: 'a', name: 'a' }, folder, signal)).toEqual({ ok: false, code: 'server-unreachable' })
  expect((await sendToPage(link, upload('sessionId=talk-1&batch=b1&name=a'))).status).toBe(503)
  const gone = { transfer: () => Promise.reject(new DOMException('gone', 'AbortError')) }
  expect((await sendToPage(gone, upload('sessionId=talk-1&batch=b1&name=a'))).status).toBe(499)
})

it('leaves nothing behind when the folder takes no file or every name is taken', async () => {
  const f = await fixture()
  const save = () => saveDownload(f.link, id, { ref: 'whole', name: 'report.pdf' }, f.folder, signal)
  const fail = (code: string) => () => Promise.reject(Object.assign(new Error('fixture'), { code }))
  vi.mocked(filesystem.link).mockImplementationOnce(fail('ENOSPC'))
  expect(await save()).toEqual({ ok: false, code: 'not-saved' })
  const real = vi.mocked(filesystem.link).getMockImplementation()
  onTestFinished(() => { vi.mocked(filesystem.link).mockImplementation(real as typeof filesystem.link) })
  vi.mocked(filesystem.link).mockImplementation(fail('EEXIST'))
  expect(await save()).toEqual({ ok: false, code: 'not-saved' })
  expect(await readdir(f.folder)).toEqual([])
})
