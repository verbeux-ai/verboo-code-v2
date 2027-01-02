import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import type { VerbooProduct } from '@deepseek-ai/dsh-api-verboo-product'
import type { CloudServer, CloudServerId } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { ApprovalService } from '@deepseek-ai/dsh-user-approval'
import * as ServerTools from '../src/server-tools.ts'

const contexts: Context[] = []
const folders: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true })))
})

/** A project folder with the given files; a trailing slash makes a folder. */
async function project(...files: string[]) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-verboo-project-'))
  folders.push(root)
  for (const file of files) {
    await mkdir(file.endsWith('/') ? join(root, file) : dirname(join(root, file)), { recursive: true })
    if (!file.endsWith('/')) await writeFile(join(root, file), file.endsWith('.gitignore') ? '.env*\nbuild/\nprivate/\n' : 'content')
  }
  return root
}

const shop: CloudServer = {
  id: '00000000-0000-4000-8000-000000000501' as CloudServerId, name: 'Loja <b>', status: 'running', address: '203.0.113.7',
  plan: { name: 'Start', vcpu: 2, memoryGb: 3, diskGb: 30 }, expiresAt: '2027-01-24T12:00:00Z', renewable: true, emailNotices: null,
}
const lab: CloudServer = { ...shop, id: '00000000-0000-4000-8000-000000000502' as CloudServerId, name: '<>', status: 'stopped', address: null, plan: null }

const finished = { exitCode: 0, stdout: 'done', stderr: '', truncated: false, timedOut: false }

async function mount(servers: CloudServer[] = [shop], root = tmpdir()) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(LocalSubprocessRuntime)
  ctx.provide('workingDirectory', { ensure: async () => root } as never)
  const agentBilling = vi.fn().mockResolvedValue({ ok: true, data: {
    isCurrent: async () => true,
    watchOwner: (signal: AbortSignal) => new Promise((resolve) => { signal.addEventListener('abort', () => { resolve(false) }, { once: true }) }),
  } })
  const getServers = vi.fn<VerbooProduct['getServers']>().mockResolvedValue({ ok: true, data: { enabled: true, canBuy: false, waiting: 0, servers } })
  const controlServer = vi.fn<VerbooProduct['controlServer']>().mockResolvedValue({ ok: true, data: null })
  const hasServers = vi.fn<VerbooProduct['hasServers']>().mockResolvedValue(true)
  const runOnServer = vi.fn<VerbooProduct['runOnServer']>().mockResolvedValue({ ok: true, data: finished })
  const uploadToServer = vi.fn<VerbooProduct['uploadToServer']>().mockResolvedValue({ ok: true, data: { ...finished, stdout: '' } })
  ctx.provide('verbooProduct', { agentBilling, getServers, controlServer, hasServers, runOnServer, uploadToServer } as never)
  const approval = vi.fn<ApprovalService['request']>().mockResolvedValue('allowed-once')
  const access = { approval: 'ask', mode: 'workspace-write' }
  ctx.provide('approval', { request: approval, overrideOf: () => access.approval } as never)
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: access.mode }) } as never)
  await ctx.plugin(ServerTools, 10_000).await()
  const run = async (args: Record<string, unknown>, call: Record<string, unknown> = {}) => {
    const definition = ctx.tools.get('vps')
    if (definition === undefined) throw new Error('Missing vps')
    return definition.execute(args, {
      callId: 'call-root', rootCallId: 'call-root', token: 'token-test', name: 'vps', arguments: args,
      agent: { session: { append: () => undefined } }, signal: new AbortController().signal, ...call,
    } as never)
  }
  return { ctx, run, agentBilling, getServers, controlServer, hasServers, runOnServer, uploadToServer, approval, access }
}

describe('server tool', () => {
  it('is offered only while the account is known to have a server', async () => {
    const f = await mount()
    const offered = async () => {
      const tools = await f.ctx.tools.resolve({ agent: undefined, modelSelection: {}, signal: new AbortController().signal } as never)
      const names = [...tools.view(undefined).keys()]
      tools.dispose()
      return names
    }
    expect(await offered()).toContain('vps')
    f.hasServers.mockResolvedValueOnce(false)
    expect(await offered()).not.toContain('vps')
    f.hasServers.mockRejectedValueOnce(new Error('account storage unavailable'))
    expect(await offered()).not.toContain('vps')
  })

  it('lists servers with names reduced to plain labels, without asking', async () => {
    const f = await mount([shop, lab])
    expect(await f.run({ action: 'status' })).toEqual({ ok: true, truncated: false, servers: [
      { serverId: shop.id, name: 'Loja b', status: 'running', address: '203.0.113.7', plan: shop.plan, paidUntil: shop.expiresAt },
      { serverId: lab.id, name: 'VPS', status: 'stopped', address: null, plan: null, paidUntil: lab.expiresAt },
    ] })
    expect(f.approval).not.toHaveBeenCalled()
  })

  it('starts the only server without a prompt', async () => {
    const f = await mount([lab])
    expect(await f.run({ action: 'start' })).toMatchObject({ ok: true, queued: 'start' })
    expect(f.controlServer).toHaveBeenCalledExactlyOnceWith(lab.id, 'start', null, expect.any(AbortSignal))
    expect(f.approval).not.toHaveBeenCalled()
  })

  it.each([
    ['stop', null, /Desligar «Loja b» \(203\.0\.113\.7\)/], ['restart', null, /Reiniciar «Loja b»/],
    ['reinstall', shop.name, /será apagado para sempre/],
  ])('confirms %s with its consequence before sending it', async (action, name, text) => {
    const f = await mount([shop, lab])
    expect(await f.run({ action, serverId: shop.id })).toMatchObject({ ok: true, queued: action })
    expect(f.approval.mock.calls[0]![0].displayReason?.pt).toMatch(text)
    expect(f.controlServer).toHaveBeenCalledExactlyOnceWith(shop.id, action, name, expect.any(AbortSignal))
  })

  it('stops and restarts without a prompt under full access, but never erases', async () => {
    const f = await mount()
    f.access.approval = 'never'
    f.access.mode = 'danger-full-access'
    for (const action of ['stop', 'restart']) expect(await f.run({ action })).toMatchObject({ ok: true, queued: action })
    expect(await f.run({ action: 'reinstall' })).toEqual({ ok: false, code: 'confirm_on_servers_page' })
    expect(f.approval).not.toHaveBeenCalled()
    expect(f.controlServer).toHaveBeenCalledTimes(2)
  })

  it('still asks when prompts are off without full access', async () => {
    const f = await mount()
    f.access.approval = 'never'
    f.approval.mockResolvedValueOnce('rejected')
    expect(await f.run({ action: 'stop' })).toEqual({ ok: false, code: 'not_approved' })
    expect(f.controlServer).not.toHaveBeenCalled()
  })

  it('names a server that has no address yet', async () => {
    const f = await mount([lab])
    await f.run({ action: 'reinstall' })
    expect(f.approval.mock.calls[0]![0].reason).toMatch(/^Erase and reinstall «VPS»\? /)
  })

  it('sends nothing when the user declines or the confirmation expires', async () => {
    const f = await mount()
    f.approval.mockResolvedValueOnce('rejected')
    expect(await f.run({ action: 'reinstall' })).toEqual({ ok: false, code: 'not_approved' })
    vi.useFakeTimers()
    f.approval.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 10_000)
      return 'allowed-once'
    })
    expect(await f.run({ action: 'reinstall' })).toEqual({ ok: false, code: 'confirmation_expired' })
    expect(f.controlServer).not.toHaveBeenCalled()
  })

  it('never guesses between servers and rejects unknown or unfinished ones', async () => {
    const f = await mount([shop, lab])
    expect(await f.run({ action: 'stop' })).toMatchObject({ ok: false, code: 'server_required', servers: [{ serverId: shop.id }, { serverId: lab.id }] })
    expect(await f.run({ action: 'stop', serverId: 'other' })).toEqual({ ok: false, code: 'not_found' })
    const none = await mount([])
    expect(await none.run({ action: 'start' })).toEqual({ ok: false, code: 'not_found' })
    const creating = await mount([{ ...shop, status: 'creating' }])
    expect(await creating.run({ action: 'restart' })).toMatchObject({ ok: false, code: 'server_not_ready' })
    for (const mounted of [f, none, creating]) expect(mounted.controlServer).not.toHaveBeenCalled()
  })

  it('returns only safe codes from account, read and command failures', async () => {
    const f = await mount()
    f.controlServer.mockResolvedValueOnce({ ok: false, code: 'request_failed' })
    expect(await f.run({ action: 'start' })).toEqual({ ok: false, code: 'request_failed' })
    f.getServers.mockResolvedValueOnce({ ok: false, code: 'unavailable' })
    expect(await f.run({ action: 'status' })).toEqual({ ok: false, code: 'unavailable' })
    f.agentBilling.mockResolvedValueOnce({ ok: false, code: 'signed_out' })
    expect(await f.run({ action: 'status' })).toEqual({ ok: false, code: 'signed_out' })
  })

  it('leaves time for the confirmation and the longest command', async () => {
    const f = await mount()
    expect(f.ctx.tools.get('vps')?.timeoutMs).toBe(10_000 + 1_020_000)
  })

  it('renders its result as text', async () => {
    const f = await mount()
    expect(f.ctx.tools.get('vps')?.output?.render({}, { ok: true })).toEqual([{ type: 'text', text: '{"ok":true}' }])
  })
})

describe('command on a server', () => {
  it('runs after the user confirms, in root’s folder unless told otherwise', async () => {
    const f = await mount()
    expect(await f.run({ action: 'exec', command: 'docker ps' })).toEqual({ ok: true, serverId: shop.id, ...finished })
    expect(f.approval.mock.calls[0]![0].displayReason?.pt).toBe('Executar este comando como administrador em «Loja b» (203.0.113.7)?')
    expect(f.runOnServer).toHaveBeenLastCalledWith(shop.id, { command: 'docker ps', directory: '/root', timeoutSeconds: 120 }, expect.any(AbortSignal))
    await f.run({ action: 'exec', command: 'npm ci', directory: '/root/minha loja', timeoutSeconds: 900 })
    expect(f.runOnServer).toHaveBeenLastCalledWith(shop.id, { command: 'npm ci', directory: '/root/minha loja', timeoutSeconds: 900 }, expect.any(AbortSignal))
  })

  it('shows the command itself when another tool makes the call', async () => {
    const f = await mount()
    await f.run({ action: 'exec', command: 'rm -r /root/app' }, { callId: 'call-inner' })
    expect(f.approval.mock.calls[0]![0].reason).toBe('Run this command as administrator on «Loja b» (203.0.113.7)? rm -r /root/app')
  })

  it('runs without a prompt only under full access', async () => {
    const f = await mount()
    f.approval.mockResolvedValue('rejected')
    expect(await f.run({ action: 'exec', command: 'ls' })).toEqual({ ok: false, code: 'not_approved' })
    expect(f.runOnServer).not.toHaveBeenCalled()
    Object.assign(f.access, { approval: 'never', mode: 'danger-full-access' })
    expect(await f.run({ action: 'exec', command: 'ls' })).toMatchObject({ ok: true })
    expect(f.approval).toHaveBeenCalledOnce()
  })

  it('returns failures as results and keeps the end of a long output', async () => {
    const f = await mount()
    f.runOnServer.mockResolvedValueOnce({ ok: true, data: { ...finished, exitCode: 124, timedOut: true, stdout: `start${'x'.repeat(16_000)}` } })
    const result = await f.run({ action: 'exec', command: 'make' })
    expect(result).toMatchObject({ ok: true, exitCode: 124, timedOut: true, truncated: true, stdout: 'x'.repeat(16_000) })
    f.runOnServer.mockResolvedValueOnce({ ok: true, data: { ...finished, stderr: 'y'.repeat(16_001) } })
    expect(await f.run({ action: 'exec', command: 'make' })).toMatchObject({ truncated: true, stderr: 'y'.repeat(16_000) })
    f.runOnServer.mockResolvedValueOnce({ ok: true, data: { ...finished, truncated: true } })
    expect(await f.run({ action: 'exec', command: 'make' })).toMatchObject({ truncated: true })
    f.runOnServer.mockResolvedValueOnce({ ok: false, code: 'connection_lost' })
    expect(await f.run({ action: 'exec', command: 'make' })).toEqual({ ok: false, code: 'connection_lost' })
  })

  it.each([
    [{}], [{ command: ' ' }], [{ command: 'x'.repeat(20_001) }], [{ command: 'a\0b' }], [{ command: 'ls', timeoutSeconds: 0 }],
    [{ command: 'ls', timeoutSeconds: 901 }], [{ command: 'ls', directory: 'root' }], [{ command: 'ls', directory: '/root//app' }],
  ])('rejects %j before reading the account', async (args) => {
    const f = await mount()
    expect(await f.run({ action: 'exec', ...args })).toEqual({ ok: false, code: 'invalid_request' })
    expect(f.getServers).not.toHaveBeenCalled()
  })

  it('does not ask about a server that is turned off', async () => {
    const f = await mount([lab])
    expect(await f.run({ action: 'exec', command: 'ls' })).toMatchObject({ ok: false, code: 'server_stopped' })
    expect(await f.run({ action: 'upload' })).toMatchObject({ ok: false, code: 'server_stopped' })
    expect(f.approval).not.toHaveBeenCalled()
  })
})

describe('project on a server', () => {
  const tree = [
    '.gitignore', 'index.html', 'src/app.ts', '.env', '.env.example', 'api/.env.local', 'certs/site.pem', '.aws/config',
    'build/out.js', 'node_modules/a/index.js', 'node_modules/a/.env', '.git/config', '.github/ci.yml',
  ]
  // This ".gitignore" also ignores ".env.example".
  const ordinary = ['.github/ci.yml', '.gitignore', 'index.html', 'src/app.ts']
  const secrets = ['.aws/config', '.env', 'api/.env.local', 'certs/site.pem']

  it('sends what git would keep, without a repository, and lists the credentials left behind', async () => {
    const root = await project(...tree)
    const f = await mount([shop], root)
    const directory = `/root/${basename(root)}`
    expect(await f.run({ action: 'upload' })).toEqual({
      ok: true, serverId: shop.id, ...finished, stdout: '', files: ordinary.length, directory, secretsNotSent: secrets,
    })
    const [, upload] = f.uploadToServer.mock.calls[0]!
    expect({ ...upload, files: [...upload.files].sort() }).toEqual({ root, files: ordinary, directory })
    expect(f.approval.mock.calls[0]![0].displayReason?.pt).toBe(
      `Enviar 4 arquivos (1 KB) para «Loja b» (203.0.113.7)? ${root} → ${directory}. Arquivos com o mesmo nome são substituídos.`,
    )
  })

  it('sends credentials only after a confirmation that names them', async () => {
    const root = await project(...tree)
    const f = await mount([shop], root)
    const result = await f.run({ action: 'upload', includeSecrets: true, directory: '/srv/app' })
    expect(result).toMatchObject({ ok: true, files: ordinary.length + secrets.length, directory: '/srv/app' })
    expect(result).not.toHaveProperty('secretsNotSent')
    expect(f.uploadToServer.mock.calls[0]![1].files).toEqual(expect.arrayContaining(secrets))
    expect(f.approval.mock.calls[0]![0].reason).toContain(`Includes files with passwords or keys: ${secrets.join(', ')}.`)
    f.approval.mockResolvedValueOnce('rejected')
    expect(await f.run({ action: 'upload', includeSecrets: true })).toEqual({ ok: false, code: 'not_approved' })
    Object.assign(f.access, { approval: 'never', mode: 'danger-full-access' })
    expect(await f.run({ action: 'upload', includeSecrets: true })).toEqual({ ok: false, code: 'confirm_needed', secrets })
    expect(f.uploadToServer).toHaveBeenCalledOnce()
    expect(await f.run({ action: 'upload' })).toMatchObject({ ok: true, secretsNotSent: secrets })
  })

  it('recognizes credentials by name and still sends templates', async () => {
    const names = ['.npmrc', 'credentials.json', 'service-account-prod.json', 'id_ed25519', 'site.p12', 'infra/terraform.tfstate', '.env.example', 'keys.ts', 'monkey']
    const f = await mount([shop], await project(...names))
    expect(await f.run({ action: 'upload' })).toMatchObject({ files: 3, secretsNotSent: names.slice(0, 6).sort() })
    expect([...f.uploadToServer.mock.calls[0]![1].files].sort()).toEqual(['.env.example', 'keys.ts', 'monkey'])
  })

  it('names credentials that git ignores', async () => {
    const f = await mount([shop], await project('.gitignore', 'index.html', 'private/service-account.json', 'private/site.pem', 'private/notes.txt'))
    expect(await f.run({ action: 'upload' })).toMatchObject({ files: 2, secretsNotSent: ['private/service-account.json', 'private/site.pem'] })
  })

  it.each([
    ['.kube', 'config'], ['.docker', 'config.json'], ['.aws', 'config'], ['.ssh/keys', 'work'],
  ])('holds back credentials when %s itself is the chosen folder', async (folder, file) => {
    const f = await mount([shop], await project(`${folder}/${file}`, `${folder}/.npmrc`))
    Object.assign(f.access, { approval: 'never', mode: 'danger-full-access' })
    expect(await f.run({ action: 'upload', folder })).toEqual({ ok: false, code: 'folder_empty' })
    expect(await f.run({ action: 'upload', folder, includeSecrets: true })).toEqual({ ok: false, code: 'confirm_needed', secrets: ['.npmrc', file].sort() })
    expect(f.uploadToServer).not.toHaveBeenCalled()
  })

  it('sends ordinary project files kept in a tool folder', async () => {
    const f = await mount([shop], await project('.docker/nginx.conf', '.aws/task-definition.json'))
    expect(await f.run({ action: 'upload' })).toMatchObject({ files: 2, secretsNotSent: [] })
  })

  it('shortens a long list of credentials without hiding how many there are', async () => {
    const root = await project(...Array.from({ length: 22 }, (_, index) => `keys/${10 + index}.key`))
    const f = await mount([shop], root)
    await f.run({ action: 'upload', includeSecrets: true })
    expect(f.approval.mock.calls[0]![0].reason).toMatch(/keys\/29\.key \+2\.$/)
  })

  it('refuses a folder that is missing, empty or too large', async () => {
    const root = await project('empty/', 'only/.env', 'large/video.mp4')
    const f = await mount([shop], root)
    expect(await f.run({ action: 'upload', folder: 'missing' })).toEqual({ ok: false, code: 'folder_not_found' })
    expect(await f.run({ action: 'upload', folder: join(root, 'only/.env') })).toEqual({ ok: false, code: 'folder_not_found' })
    expect(await f.run({ action: 'upload', folder: 'empty' })).toEqual({ ok: false, code: 'folder_empty' })
    expect(await f.run({ action: 'upload', folder: 'only' })).toEqual({ ok: false, code: 'folder_empty' })
    await truncate(join(root, 'large/video.mp4'), 5 * 1024 ** 2)
    await f.run({ action: 'upload', folder: 'large' })
    expect(f.approval.mock.calls[0]![0].reason).toMatch(/^Send 1 files \(5 MB\)/)
    // Sparse: the file claims this size without using the disk.
    await truncate(join(root, 'large/video.mp4'), 2 * 1024 ** 3 + 1)
    expect(await f.run({ action: 'upload', folder: 'large' })).toEqual({ ok: false, code: 'too_large' })
  })
})
