/** Work on a customer server over a real TLS 1.3 connection to this computer. */
import { X509Certificate } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer } from 'node:https'
import { createServer as createTcpServer, type AddressInfo, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buffer, text } from 'node:stream/consumers'
import { list } from 'tar'
import { generate } from 'selfsigned'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCommand, sendFiles, type ServerConnection } from '../src/vps-connection.ts'

const { cert, private: key } = generate([{ name: 'commonName', value: 'fixture' }], { keySize: 2048, algorithm: 'sha256' })
const fingerprint = new X509Certificate(cert).fingerprint256.replaceAll(':', '').toLowerCase()
const finished = { exitCode: 0, stdout: 'olá\n', stderr: '', truncated: false, timedOut: false }
const command = { command: 'echo olá', directory: '/root', timeoutSeconds: 5 }
const signal = new AbortController().signal

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

async function listen(server: Server, stop: () => void): Promise<ServerConnection> {
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  cleanups.push(() => new Promise((resolve) => {
    server.close(resolve)
    stop()
  }))
  return { address: `127.0.0.1:${(server.address() as AddressInfo).port}`, fingerprint, ticket: 'fixture.ticket' }
}

async function serve(handler: (request: IncomingMessage, response: ServerResponse) => unknown) {
  const seen = vi.fn(handler)
  const server = createServer({ cert, key, minVersion: 'TLSv1.3' }, (request, response) => { void seen(request, response) })
  return { seen, server: await listen(server, () => { server.closeAllConnections() }) }
}

function answer(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'content-type': 'application/json' }).end(typeof body === 'string' ? body : JSON.stringify(body))
}

async function project() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-verboo-upload-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'src'))
  await writeFile(join(root, 'src', 'olá mundo.txt'), 'oi')
  await writeFile(join(root, '@page.txt'), 'at')
  await writeFile(join(root, 'extra.txt'), 'not chosen')
  return root
}

describe('command on a server', () => {
  it('sends the script with its ticket and reads the result', async () => {
    let received: unknown
    const { seen, server } = await serve(async (request, response) => {
      received = JSON.parse(await text(request))
      answer(response, 200, finished)
    })
    expect(await runCommand(server, command, signal)).toEqual({ ok: true, data: finished })
    expect(received).toEqual(command)
    expect(seen.mock.calls[0]![0]).toMatchObject({ method: 'POST', url: '/v1/exec', headers: { authorization: 'Bearer fixture.ticket' } })
  })

  it('sends nothing to a server with another certificate', async () => {
    const { seen, server } = await serve((_request, response) => { answer(response, 200, finished) })
    expect(await runCommand({ ...server, fingerprint: '0'.repeat(64) }, command, signal)).toEqual({ ok: false, code: 'server_unverified' })
    expect(seen).not.toHaveBeenCalled()
  })

  it.each([
    [401, 'ticket_rejected', 'server_busy'], [429, 'too_many_requests', 'server_busy'], [409, 'server_busy', 'server_busy'],
    [409, 'server_stopped', 'server_stopped'], [403, 'server_suspended', 'server_suspended'], [502, 'command_not_run', 'command_not_run'],
  ])('reads the refusal %s %s as %s', async (status, error, code) => {
    const { server } = await serve((_request, response) => { answer(response, status, { error }) })
    expect(await runCommand(server, command, signal)).toEqual({ ok: false, code })
  })

  it.each<[string, (request: IncomingMessage, response: ServerResponse) => void]>([
    ['the connection drops', (request) => { request.socket.destroy() }],
    ['the answer stops halfway', (_request, response) => { response.writeHead(200, { 'content-length': '100' }).write('{', () => { response.destroy() }) }],
    ['the answer is not JSON', (_request, response) => { answer(response, 200, '<html>') }],
    ['the answer has another shape', (_request, response) => { answer(response, 200, { ok: true }) }],
    ['the refusal is unknown', (_request, response) => { answer(response, 500, { error: 'never-return' }) }],
    ['the answer is too large', (_request, response) => { answer(response, 200, 'x'.repeat(1024 * 1024 + 1)) }],
  ])('reports an unknown outcome when %s', async (_case, handler) => {
    const { server } = await serve(handler)
    expect(await runCommand(server, command, signal)).toEqual({ ok: false, code: 'connection_lost' })
  })

  it('stops when the caller cancels before, while connecting or while running', async () => {
    const { seen, server } = await serve(() => undefined)
    expect(await runCommand(server, command, AbortSignal.abort())).toEqual({ ok: false, code: 'cancelled' })
    expect(seen).not.toHaveBeenCalled()
    const running = new AbortController()
    const result = runCommand(server, command, running.signal)
    await vi.waitFor(() => { expect(seen).toHaveBeenCalledOnce() })
    running.abort()
    expect(await result).toEqual({ ok: false, code: 'cancelled' })
  })

  it('gives up on a server that accepts the connection and never identifies itself', async () => {
    const elapsed = new AbortController()
    const limits = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(elapsed.signal)
    const accepted = vi.fn((socket: { destroy: () => void }) => { cleanups.push(async () => { socket.destroy() }) })
    const server = await listen(createTcpServer(accepted), () => undefined)
    const result = runCommand(server, command, signal)
    await vi.waitFor(() => { expect(accepted).toHaveBeenCalledOnce() })
    elapsed.abort()
    expect(await result).toEqual({ ok: false, code: 'server_unreachable' })
    expect(limits).toHaveBeenCalledExactlyOnceWith(15_000)
  })
})

describe('files on a server', () => {
  it('sends exactly the chosen files, including names that look like options', async () => {
    const root = await project()
    const names: string[] = []
    const { seen, server } = await serve(async (request, response) => {
      const reader = list({ onReadEntry: (entry) => { names.push(entry.path) } })
      reader.end(await buffer(request))
      answer(response, 200, finished)
    })
    expect(await sendFiles(server, { root, files: ['src/olá mundo.txt', '@page.txt'], directory: '/root/minha loja' }, signal))
      .toEqual({ ok: true, data: finished })
    expect(names).toEqual(['./src/olá mundo.txt', './@page.txt'])
    expect(seen.mock.calls[0]![0]).toMatchObject({ method: 'PUT', url: '/v1/files?directory=%2Froot%2Fminha%20loja' })
  })

  it('names a local file it could not read', async () => {
    const { server } = await serve(async (request, response) => {
      await buffer(request).then(() => { answer(response, 200, finished) }, () => undefined)
    })
    expect(await sendFiles(server, { root: await project(), files: ['@page.txt', 'gone.txt'], directory: '/root/app' }, signal))
      .toEqual({ ok: false, code: 'files_unreadable' })
  })

  it('keeps the server’s own refusal', async () => {
    const { server } = await serve((_request, response) => { answer(response, 409, { error: 'server_stopped' }) })
    expect(await sendFiles(server, { root: await project(), files: ['@page.txt'], directory: '/root/app' }, signal))
      .toEqual({ ok: false, code: 'server_stopped' })
  })
})
