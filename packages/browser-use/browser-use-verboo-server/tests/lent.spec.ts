/** MCP servers and skills of the user's computers, as the engine of a server uses them. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { FsError } from '@deepseek-ai/dsh-fs'
import Skills from '@deepseek-ai/dsh-skill'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { useLoans } from '../src/lent.ts'
import { base } from './base.ts'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => { vi.useRealTimers() })
})

type Lent = { revision: string; servers: { name: string; edition: number }[]; skills: { folder: string; revision: string }[] }

async function fixture() {
  const offers: (number | Lent)[] = []
  let waiting: ((offer: number | Lent) => void) | undefined
  const { ctx, received, server } = await base(async () => {
    const offer = offers.shift() ?? await new Promise<number | Lent>((resolve) => { waiting = resolve })
    return typeof offer === 'number' ? [offer] : [200, offer]
  })
  const warn = vi.spyOn(ctx.logger, 'warn').mockReturnValue(undefined)
  const root = await mkdtemp(join(tmpdir(), 'dsh-verboo-lent-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const readText = vi.fn(async (path: string) => await readFile(path, 'utf8').catch(() => { throw new FsError(path, 'FS_NOT_FOUND') }))
  ctx.provide('fs', { resolve: async (path: string) => path, readText } as never)
  await ctx.plugin(Skills)
  const connections: string[] = []
  const ended: string[] = []
  const register = vi.fn((name: string, { url }: { url: string }) => {
    if (name === 'taken') throw new Error('already configured')
    connections.push(`${name} ${new URL(url).pathname}`)
    return () => { ended.push(name) }
  })
  ctx.provide('mcpManager', { register } as never)
  const offer = (value: number | Lent): void => {
    if (waiting === undefined) offers.push(value)
    else waiting(value)
    waiting = undefined
  }
  /** Write a folder as the computer sent it. */
  const folder = async (name: string, skills: object[], files: Record<string, string> = {}) => {
    for (const [path, content] of Object.entries({ 'skills.json': JSON.stringify({ skills }), ...files })) {
      await mkdir(dirname(join(root, name, path)), { recursive: true })
      await writeFile(join(root, name, path), content)
    }
    return join(root, name)
  }
  const names = async (options: { cwd?: string; projectPath?: string } = {}) => (await ctx.skills.list(options)).map(({ name }) => name)
  return { ctx, warn, received, offer, register, connections, ended, folder, names, readText, start: () => { useLoans(ctx, server) } }
}

const soon = (check: () => void | Promise<void>): Promise<void> => vi.waitFor(check, { interval: 5 })
const skill = (name: string, change: object = {}) => ({
  name, description: `Does ${name}`, rank: 400, folder: name, invocation: { modelInvocable: true, userInvocable: true }, ...change,
})
const document = (name: string) => `---\nname: ${name}\ndescription: Does ${name}\n---\nbody of ${name}`

it('connects to each MCP server once for each edition', async () => {
  const f = await fixture()
  f.start()
  f.offer({ revision: 'a', servers: [{ name: 'docs', edition: 1 }, { name: 'issues', edition: 2 }, { name: 'taken', edition: 3 }], skills: [] })
  await soon(() => { expect(f.connections).toEqual(['docs /v1/mcp/docs', 'issues /v1/mcp/issues']) })
  expect(f.register.mock.calls[0]?.[1]).toMatchObject({ transport: 'streamable-http', headers: {}, env: {} })
  expect(f.warn).toHaveBeenCalledWith(expect.stringContaining('"taken" could not be used'))
  f.offer({ revision: 'b', servers: [{ name: 'docs', edition: 4 }, { name: 'issues', edition: 2 }], skills: [] })
  await soon(() => { expect(f.connections).toHaveLength(3) })
  expect(f.connections[2]).toBe('docs /v1/mcp/docs')
  expect(f.ended).toEqual(['docs'])
  f.offer({ revision: '', servers: [], skills: [] })
  await soon(() => { expect(f.ended).toEqual(['docs', 'issues', 'docs']) })
  await soon(() => { expect(f.received.map(({ path }) => path)).toEqual(['', 'a', 'b', ''].map(known => `/v1/lent?known=${known}`)) })
})

it('asks again after the base system restarts, and stops with the engine', async () => {
  const f = await fixture()
  f.start()
  f.offer(502)
  await soon(() => { expect(vi.getTimerCount()).toBe(1) })
  f.offer({ revision: 'a', servers: [{ name: 'docs', edition: 1 }], skills: [] })
  await vi.advanceTimersByTimeAsync(5_000)
  await soon(() => { expect(f.connections).toHaveLength(1) })
  f.offer(502)
  await soon(() => { expect(vi.getTimerCount()).toBe(1) })
  await f.ctx.fiber.dispose()
  expect(vi.getTimerCount()).toBe(0)
  expect(f.received).toHaveLength(3)
})

it('offers the skills of each folder, and those of a project only there', async () => {
  const f = await fixture()
  f.start()
  const changed = vi.fn()
  f.ctx.on('skills/change', changed)
  const one = await f.folder('one', [
    skill('deploy', { whenToUse: 'To publish' }), skill('shop', { project: '/projects/shop', rank: 250 }),
    skill('renamed'), skill('gone'),
  ], { 'deploy/SKILL.md': document('deploy'), 'renamed/SKILL.md': document('another') })
  const two = await f.folder('two', [skill('review', { rank: 550, invocation: { modelInvocable: false, userInvocable: true } })])
  f.offer({ revision: 'a', servers: [], skills: [{ folder: one, revision: '1' }, { folder: two, revision: '1' }] })
  await soon(async () => { expect(await f.names()).toEqual(expect.arrayContaining(['deploy', 'renamed', 'gone', 'review'])) })
  expect(await f.names()).not.toContain('shop')
  expect(await f.names({ cwd: '/projects/shop/web' })).toContain('shop')
  expect(await f.names({ cwd: '/projects/shop' })).toContain('shop')
  expect(await f.names({ cwd: '/projects/shop-two' })).not.toContain('shop')
  expect(await f.names({ cwd: '/elsewhere', projectPath: '/projects/shop' })).toContain('shop')
  expect(await f.ctx.skills.get('deploy', {})).toMatchObject({
    name: 'deploy', content: expect.stringContaining('body of deploy') as string,
    path: join(one, 'deploy', 'SKILL.md'), resourceBase: { kind: 'directory', path: join(one, 'deploy') },
  })
  expect((await f.ctx.skills.list({})).find(({ name }) => name === 'deploy')?.whenToUse).toBe('To publish')
  expect(await f.ctx.skills.get('renamed', {})).toBeUndefined()
  expect(await f.ctx.skills.get('gone', {})).toBeUndefined()
  // Each list is read once for each revision.
  expect(f.readText.mock.calls.filter(([path]) => path === join(one, 'skills.json'))).toHaveLength(1)

  changed.mockClear()
  await f.folder('one', [skill('deploy')])
  f.offer({ revision: 'b', servers: [{ name: 'docs', edition: 1 }], skills: [{ folder: one, revision: '1' }, { folder: two, revision: '1' }] })
  await soon(() => { expect(f.connections).toHaveLength(1) })
  expect(changed).not.toHaveBeenCalled()
  f.offer({ revision: 'c', servers: [], skills: [{ folder: one, revision: '2' }] })
  await soon(() => { expect(changed).toHaveBeenCalled() })
  expect(await f.names()).toEqual(['deploy'])
})

it('reports a folder that it cannot read and tries it again', async () => {
  const f = await fixture()
  f.start()
  const one = await f.folder('one', [skill('deploy')], { 'deploy/SKILL.md': document('deploy') })
  f.readText.mockRejectedValueOnce(new Error('the environment starts'))
  f.offer({ revision: 'a', servers: [], skills: [{ folder: one, revision: '1' }] })
  await soon(() => { expect(f.received).toHaveLength(2) })
  await f.names()
  expect(f.warn).toHaveBeenCalledWith(expect.stringContaining('the environment starts'))
  expect(await f.names()).toEqual(['deploy'])
  f.readText.mockRejectedValueOnce(new Error('broken'))
  await expect(f.ctx.skills.get('deploy', {})).rejects.toThrow('broken')
  await f.folder('one', [{ name: 'deploy' }])
  f.offer({ revision: 'b', servers: [], skills: [{ folder: one, revision: '2' }] })
  await soon(() => { expect(f.received).toHaveLength(3) })
  expect(await f.names()).toEqual([])
})
