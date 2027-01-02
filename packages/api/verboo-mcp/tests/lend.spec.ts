/** What a server of the user receives of the definitions of this computer, and when it is told again. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import McpServerManager from '@deepseek-ai/dsh-mcp-manager/src/index.ts'
import { credentialRef, type CredentialRef, type ResolvedCredential } from '@deepseek-ai/dsh-credentials'
import { MemoryCredentials } from './memory-credentials.ts'
import VerbooMcpServers from '../src/index.ts'
import { onlyHere } from '../src/lend.ts'
import type { McpServerInput } from '../src/types.ts'

vi.mock('@modelcontextprotocol/client', async importOriginal => ({
  ...await importOriginal<typeof import('@modelcontextprotocol/client')>(),
  StreamableHTTPClientTransport: vi.fn(function () { throw new Error('no network in this test') }),
}))
vi.mock('@modelcontextprotocol/client/stdio', () => ({
  StdioClientTransport: vi.fn(function () { throw new Error('no command in this test') }),
}))

const undo: Array<() => Promise<void>> = []
afterEach(async () => { while (undo.length > 0) await undo.pop()!() })

async function folder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-verboo-mcp-lend-'))
  undo.push(() => rm(root, { recursive: true, force: true }))
  return root
}

async function mount(prepare: (ctx: Context) => Promise<void> = async () => undefined) {
  const ctx = new Context()
  const root = await folder()
  undo.push(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(MemoryCredentials)
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(McpServerManager, {})
  await prepare(ctx)
  await ctx.plugin(VerbooMcpServers, {})
  const changed = vi.fn()
  ctx.on('verboo-mcp/changed', changed)
  return { service: ctx.verbooMcp, credentials: ctx.get('credentials') as MemoryCredentials, changed }
}

const remote = (change: Partial<McpServerInput> = {}): McpServerInput => ({
  name: 'docs', transport: 'streamable-http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer secret-token' },
  command: '', args: [], env: {}, enabled: true, ...change,
})
const local = (change: Partial<McpServerInput> = {}): McpServerInput => ({
  name: 'issues', transport: 'stdio', url: '', headers: {}, command: 'npx', args: ['-y', '@acme/issues'],
  env: { ISSUES_KEY: 'key-123456' }, enabled: true, ...change,
})

describe('what a server receives', () => {
  it('has the values, and says which of them are secret', async () => {
    const { service, credentials } = await mount()
    credentials.values.set('TEAM', 'team-987654')
    await service.saveFromClient(remote())
    await service.saveFromClient(local({ args: ['-y', '@acme/issues', '--team=${credential:TEAM}'] }))
    expect(await service.lend()).toEqual({
      servers: [
        {
          name: 'docs', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer secret-token' },
          secrets: ['Bearer secret-token', 'secret-token'],
        },
        {
          name: 'issues', command: 'npx', args: ['-y', '@acme/issues', '--team=team-987654'], env: { ISSUES_KEY: 'key-123456' },
          secrets: ['team-987654', 'key-123456'],
        },
      ],
      local: [],
    })
  })

  it('leaves out what is switched off, what misses a value and what needs this computer', async () => {
    const { service, credentials } = await mount()
    await service.saveFromClient(remote({ name: 'off', enabled: false }))
    await service.saveFromClient(remote({ name: 'signed-out', headers: {}, auth: 'oauth' }))
    await service.saveFromClient(local({ name: 'keyless' }))
    credentials.values.delete('VERBOO_MCP_KEYLESS_ISSUES_KEY')
    await service.saveFromClient(remote({ name: 'here', url: 'http://localhost:3845/mcp' }))
    expect(await service.lend()).toEqual({ servers: [], local: ['here'] })
  })

  it('reports a store of secrets that fails', async () => {
    const { service, credentials } = await mount()
    await service.saveFromClient(remote())
    credentials.resolve = (_ref: CredentialRef): Promise<ResolvedCredential | undefined> => Promise.reject(new Error('locked'))
    await expect(service.lend()).rejects.toThrow('locked')
  })

  it.each([
    'http://127.0.0.1:3845/mcp', 'https://localhost/mcp', 'https://[::1]/mcp', 'https://[fd00::1]/mcp', 'https://10.0.0.4/mcp',
    'https://172.20.0.4/mcp', 'https://192.168.1.9/mcp', 'https://100.100.1.1/mcp', 'https://169.254.1.1/mcp',
    'https://studio.local/mcp', 'https://intranet/mcp', 'https://git.home.arpa./mcp',
  ])('keeps %s on this computer', async (url) => {
    expect(await onlyHere({ name: 'a', url, secrets: [] })).toBe(true)
  })

  it.each(['https://mcp.example.com/mcp', 'https://8.8.8.8/mcp', 'https://172.32.0.1/mcp', 'https://[2606:4700::1111]/mcp'])(
    'takes %s anywhere', async (url) => {
      expect(await onlyHere({ name: 'a', url, secrets: [] })).toBe(false)
    },
  )

  it('keeps a command that uses a file of this disk', async () => {
    const file = join(await folder(), 'key.json')
    await writeFile(file, '{}')
    const command = (change: { command?: string; args?: string[]; env?: Record<string, string> }) =>
      onlyHere({ name: 'a', command: 'npx', secrets: [], ...change })
    expect(await command({ command: '/opt/homebrew/bin/node' })).toBe(true)
    expect(await command({ command: 'C:\\tools\\mcp.exe' })).toBe(true)
    expect(await command({ args: [file] })).toBe(true)
    expect(await command({ args: [`--key=${file}`] })).toBe(true)
    expect(await command({ args: ['../server.js'] })).toBe(true)
    expect(await command({ env: { KEY_FILE: file } })).toBe(true)
    expect(await command({ args: [`~/${file.slice(homedir().length + 1)}`] })).toBe(file.startsWith(homedir()))
    expect(await command({})).toBe(false)
    expect(await command({ args: ['-y', '@acme/issues', 'https://example.com/a', '--a=b'], env: { KEY: '/not+a/path=' } })).toBe(false)
  })
})

describe('the change', () => {
  it('is told once for each operation, after everything is stored', async () => {
    const { service, changed } = await mount()
    await service.saveFromClient(remote())
    expect(changed).toHaveBeenCalledTimes(1)
    await service.setEnabledFromClient('docs', false)
    expect(changed).toHaveBeenCalledTimes(2)
    await service.removeFromClient('docs')
    expect(changed).toHaveBeenCalledTimes(3)
    await service.listFromClient()
    await service.probeFromClient(remote(), new AbortController().signal)
    expect(changed).toHaveBeenCalledTimes(3)
  })

  it('is told once for operations that run together', async () => {
    const { service, changed } = await mount()
    await Promise.all([service.saveFromClient(remote()), service.saveFromClient(local())])
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('is told when a value that a definition uses changes elsewhere', async () => {
    const { service, credentials, changed } = await mount()
    await service.saveFromClient(local({ args: ['${credential:TEAM}'] }))
    changed.mockClear()
    await credentials.set(credentialRef('SOMETHING_ELSE'), 'x')
    await credentials.set(credentialRef('VERBOO_MCP_ISSUES_ISSUES_KEY'), 'new')
    await vi.waitFor(() => { expect(changed).toHaveBeenCalledTimes(1) })
    await credentials.set(credentialRef('TEAM'), 'b')
    await vi.waitFor(() => { expect(changed).toHaveBeenCalledTimes(2) })
  })

  it('is not told when the definitions cannot be read', async () => {
    const { credentials, changed } = await mount(async (ctx) => {
      vi.spyOn(ctx.storageDomain, 'open').mockRejectedValue(new Error('damaged'))
    })
    await credentials.set(credentialRef('ANY'), 'x')
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(changed).not.toHaveBeenCalled()
  })
})
