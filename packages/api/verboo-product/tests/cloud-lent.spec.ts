/** The MCP servers and the skills of this computer on the servers where its projects work. */
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { finished } from 'node:stream/promises'
import type { LentMcpServer, McpLoan } from '@deepseek-ai/dsh-api-verboo-mcp/types'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { extract } from 'tar'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { CloudProjects } from '../src/cloud-projects.ts'
import { CloudSessions } from '../src/cloud-sessions.ts'
import { userSkills, type LocalSkill } from '../src/cloud-skills.ts'
import type { CloudServerId } from '../src/types.ts'
import { computer, Engine, EngineLink } from './cloud-fixture.ts'

vi.mock('../src/cloud-files.ts', async original => ({ ...await original<object>(), CloudFiles: (await import('./cloud-fixture.ts')).MemoryFiles }))

const main = 'session-main' as SessionId
const one = 'one' as CloudServerId
const shop = '/work/shop'
const signal = new AbortController().signal
const turn = () => new Promise<void>((resolve) => { setImmediate(resolve) })

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

async function folder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-verboo-lent-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

/** A base system that knows both routes, unless the test says otherwise. */
class Base {
  mcp = new Map<string, LentMcpServer[]>()
  skills = new Map<string, string>()
  views: object[] = []
  status: number | undefined

  answer = (method: string, path: string, body: string | undefined): { status: number; text: string } => {
    if (this.status !== undefined) return { status: this.status, text: '' }
    const [, , , kind, rest] = path.split('/') as [string, string, string, string, string | undefined]
    const [from, revision] = (rest ?? '').split('?revision=') as [string, string | undefined]
    if (kind === 'mcp') {
      if (method === 'PUT') this.mcp.set(from, (JSON.parse(body as string) as { servers: LentMcpServer[] }).servers)
      return { status: 200, text: JSON.stringify({ servers: this.views }) }
    }
    if (kind !== 'skills') return { status: 404, text: '' }
    if (method === 'GET') return { status: 200, text: JSON.stringify({ skills: Object.fromEntries(this.skills) }) }
    if (method === 'DELETE') this.skills.delete(from)
    else this.skills.set(from, revision as string)
    return { status: 204, text: '' }
  }
}

interface Options {
  mounted?: boolean
  /** An empty one is unknown. */
  name?: string
  prepare?: (projects: CloudProjects) => Promise<unknown>
}

async function fixture({ mounted = true, name = 'Loja', prepare }: Options = {}) {
  const host = await computer()
  host.project(shop, main)
  const warn = vi.spyOn(host.ctx.logger, 'warn').mockImplementation(() => undefined)
  const engine = new Engine()
  const base = new Base()
  engine.base = base.answer
  const loan: { now: McpLoan } = { now: { servers: [], local: [] } }
  const mount = () => { host.ctx.provide('verbooMcp', { lend: async () => loan.now } as never) }
  if (mounted) mount()
  const skills: { now: readonly LocalSkill[] } = { now: [] }
  const projects = await CloudProjects.open(host.ctx)
  await prepare?.(projects)
  const cloud = new CloudSessions(host.ctx, projects, {
    connect: () => new EngineLink(engine), nameOf: () => name === '' ? undefined : name, filesProgram: '/program', filesData: '/data', localSkills: async () => skills.now,
  })
  const settled = async () => {
    for (let round = 0; round < 20; round++) {
      await turn()
      await cloud.mcp.idle()
      await cloud.skills.idle()
    }
  }
  const change = async (server: CloudServerId | null) => {
    expect(await cloud.switch(shop, main, server, {}, signal)).toEqual({ outcome: 'done' })
    await settled()
  }
  await settled()
  return { ...host, warn, engine, base, loan, mount, skills, projects, cloud, settled, change }
}

const docs: LentMcpServer = { name: 'docs', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer t' }, secrets: ['t'] }
const issues: LentMcpServer = { name: 'issues', command: 'npx', args: ['-y', 'issues'], env: {}, secrets: [] }

describe('the MCP servers', () => {
  it('are on a server while a project works there, and follow every change', async () => {
    const f = await fixture()
    f.loan.now = { servers: [docs], local: [] }
    f.ctx.emit('verboo-mcp/changed')
    await f.settled()
    expect(f.base.mcp.size).toBe(0)
    await f.change(one)
    const [from] = [...f.base.mcp.keys()] as [string]
    expect(from).toMatch(/^[\w-]{8,64}$/)
    expect(f.base.mcp.get(from)).toEqual([docs])
    f.loan.now = { servers: [docs, issues], local: [] }
    f.ctx.emit('verboo-mcp/changed')
    await f.settled()
    expect(f.base.mcp.get(from)).toEqual([docs, issues])
    // The same ones are not sent again.
    const sent = () => f.engine.asked.filter(([method, path]) => method === 'PUT' && path.startsWith('/v1/cloud/mcp')).length
    const before = sent()
    f.ctx.emit('verboo-mcp/changed')
    await f.settled()
    expect(sent()).toBe(before)
    f.loan.now = { servers: [], local: [] }
    f.ctx.emit('verboo-mcp/changed')
    await f.settled()
    expect(f.base.mcp.get(from)).toEqual([])
    expect(f.projects.loan('mcp', one)).toBeUndefined()
    expect(f.warn).not.toHaveBeenCalled()
  })

  it('are taken back when the project returns, also after this computer was off', async () => {
    const f = await fixture()
    f.loan.now = { servers: [docs], local: [] }
    await f.change(one)
    const from = f.projects.loan('mcp', one)?.id as string
    await f.change(null)
    expect(f.base.mcp.get(from)).toEqual([])
    const later = await fixture({ mounted: false, prepare: projects => projects.lend('mcp', one) })
    expect([...later.base.mcp.values()]).toEqual([[]])
    expect(later.projects.loans()).toEqual([])
  })

  it('stay as they are on a server until this computer read them', async () => {
    const f = await fixture({ mounted: false })
    await f.change(one)
    expect(f.base.mcp.size).toBe(0)
    f.loan.now = { servers: [docs], local: [] }
    f.mount()
    await f.settled()
    expect([...f.base.mcp.values()]).toEqual([[docs]])
  })

  it('do not matter to an older server, and another refusal is reported', async () => {
    const f = await fixture()
    f.base.status = 404
    f.loan.now = { servers: [docs], local: [] }
    await f.change(one)
    expect(f.warn).not.toHaveBeenCalled()
    expect(await f.cloud.mcp.states(signal)).toEqual([])
    f.base.status = 422
    f.loan.now = { servers: [issues], local: [] }
    f.ctx.emit('verboo-mcp/changed')
    await f.settled()
    expect(f.warn).toHaveBeenCalledWith(expect.stringContaining('the server answered 422 about the MCP servers'))
  })

  it('say how they work there, without those of other computers', async () => {
    const f = await fixture()
    f.loan.now = { servers: [docs, issues], local: ['design'] }
    expect(await f.cloud.mcp.states(signal)).toEqual([])
    await f.change(one)
    f.base.views = [
      { name: 'docs', state: 'ready' }, { name: 'elsewhere', state: 'ready' },
      { name: 'issues', state: 'failed', reason: 'command_missing', detail: 'npx' },
    ]
    expect(await f.cloud.mcp.states(signal)).toEqual([{ server: one, name: 'Loja', states: [
      { name: 'docs', state: 'ready' }, { name: 'issues', state: 'failed', reason: 'command_missing', detail: 'npx' },
      { name: 'design', state: 'local' },
    ] }])
    const unnamed = await fixture({ name: '' })
    await unnamed.change(one)
    expect(await unnamed.cloud.mcp.states(signal)).toEqual([{ server: one, name: null, states: [] }])
    f.base.views = [{ name: 'docs', state: 'failed', reason: 'something new' }]
    expect((await f.cloud.mcp.states(signal))[0]?.states[0]).toEqual({ name: 'docs', state: 'failed', reason: undefined })
    vi.spyOn(EngineLink.prototype, 'ask').mockRejectedValueOnce(new Error('broken'))
    expect(await f.cloud.mcp.states(signal)).toEqual([])
    expect(f.warn).toHaveBeenCalledWith(expect.stringContaining('broken'))
  })
})

const document = (name: string, more = '') => `---\nname: ${name}\ndescription: Does ${name}\n${more}---\nbody of ${name}\n`

async function write(root: string, files: Record<string, string>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true })
    await writeFile(join(root, name), content)
  }
}

/** Unpack the latest archive that the server received. */
async function unpacked({ engine }: { engine: Engine }) {
  const root = await folder()
  const [path, content] = engine.received.at(-1) as [string, Buffer]
  const out = extract({ cwd: root })
  Readable.from([content]).pipe(out)
  await finished(out)
  const read = (name: string) => readFile(join(root, name), 'utf8')
  return { path, read, list: (JSON.parse(await read('skills.json')) as { skills: object[] }).skills }
}

describe('the skills', () => {
  it('go with their files, each under the name that wins on this computer', async () => {
    // Another project chose the same server, which has no folder for it yet.
    const f = await fixture({ prepare: projects => projects.claim('/work/elsewhere', one) })
    const root = await folder()
    await write(root, {
      'deploy/SKILL.md': document('deploy', 'whenToUse: To publish\n'), 'deploy/scripts/run.sh': 'echo run', 'deploy/.env': 'KEY=1',
      'deploy/.env.example': 'KEY=', 'deploy/node_modules/a/index.js': '', 'deploy/key.pem': '', 'notes.md': document('notes'),
      'other-deploy/SKILL.md': document('deploy'), 'plugin/SKILL.md': document('review'), 'shop/SKILL.md': document('notes'),
      'broken/SKILL.md': 'nothing', 'readme.txt': 'x', 'elsewhere/SKILL.md': document('elsewhere'),
      'real/linked.md': 'behind a link',
    })
    await symlink(join(root, 'real'), join(root, 'deploy', 'real'))
    await symlink(join(root, 'deploy'), join(root, 'deploy', 'again'))
    await symlink(join(root, 'gone'), join(root, 'deploy', 'gone'))
    const own = (name: string, rank: number) => ({ path: join(root, name), rank, onDemand: false })
    f.skills.now = [
      own('other-deploy', 500), own('deploy', 400), own('notes.md', 400), own('broken', 400), own('readme.txt', 400), own('absent', 400),
      { path: join(root, 'plugin'), rank: 550, onDemand: true },
      { path: join(root, 'shop'), rank: 250, onDemand: true, project: shop },
      { path: join(root, 'elsewhere'), rank: 250, onDemand: true, project: '/work/elsewhere' },
    ]
    await f.change(one)
    const { list, path, read } = await unpacked(f)
    const from = f.projects.loan('skills', one)?.id as string
    expect(path).toBe(`/v1/cloud/skills/${from}?revision=${f.base.skills.get(from) as string}`)
    const free = { modelInvocable: true, userInvocable: true }
    const asked = { modelInvocable: false, userInvocable: true }
    expect(list).toEqual([
      { name: 'notes', description: 'Does notes', rank: 250, folder: 'notes', invocation: asked, project: '/root/shop' },
      { name: 'deploy', description: 'Does deploy', whenToUse: 'To publish', rank: 400, folder: 'deploy', invocation: free },
      { name: 'notes', description: 'Does notes', rank: 400, folder: 'notes-2', invocation: free },
      { name: 'review', description: 'Does review', rank: 550, folder: 'review', invocation: asked },
    ])
    expect(await read('deploy/scripts/run.sh')).toBe('echo run')
    expect(await read('deploy/real/linked.md')).toBe('behind a link')
    expect(await read('deploy/.env.example')).toBe('KEY=')
    expect(await read('notes-2/SKILL.md')).toBe(document('notes'))
    for (const name of ['deploy/.env', 'deploy/key.pem', 'deploy/node_modules', 'deploy/again']) await expect(read(name)).rejects.toThrow()
    expect(f.warn).not.toHaveBeenCalled()
  })

  it('are sent again only after a change, and taken back at the end', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const f = await fixture()
    const root = await folder()
    await write(root, { 'deploy/SKILL.md': document('deploy') })
    f.skills.now = [{ path: join(root, 'deploy'), rank: 400, onDemand: false }]
    await f.change(one)
    expect(f.engine.received).toHaveLength(1)
    f.ctx.emit('skills/change')
    await f.settled()
    expect(f.engine.received).toHaveLength(1)
    // A server that still has them after a broken connection receives nothing either.
    f.engine.leave()
    f.engine.down = undefined
    await vi.waitFor(() => { expect(f.engine.sockets.length).toBeGreaterThan(1) }, { timeout: 5_000 })
    await f.settled()
    expect(f.engine.received).toHaveLength(1)
    await utimes(join(root, 'deploy', 'SKILL.md'), 1, 1)
    vi.advanceTimersByTime(10 * 60_000)
    await f.settled()
    expect(f.engine.received).toHaveLength(2)
    await f.change(null)
    expect(f.base.skills.size).toBe(0)
    expect(f.projects.loans()).toEqual([])
  }, 15_000)

  it('stay on this computer when they are too large, or when the server is older', async () => {
    const f = await fixture()
    const root = await folder()
    await write(root, { 'big/SKILL.md': document('big'), 'big/model.bin': 'x'.repeat(17 * 1024 * 1024), 'small/SKILL.md': document('small') })
    const own = (name: string) => ({ path: join(root, name), rank: 400, onDemand: false })
    f.skills.now = [own('big'), own('small')]
    await f.change(one)
    expect((await unpacked(f)).list).toMatchObject([{ name: 'small' }])
    f.ctx.emit('skills/change')
    await f.settled()
    expect(f.warn).toHaveBeenCalledTimes(1)
    expect(f.warn).toHaveBeenCalledWith(expect.stringContaining('"big" is too large'))
    const older = await fixture()
    older.base.status = 404
    older.skills.now = [own('small')]
    await older.change(one)
    expect(older.engine.received).toEqual([])
    expect(older.warn).not.toHaveBeenCalled()
  })

  it('with more files than a server takes stay here too', async () => {
    const f = await fixture()
    const root = await folder()
    await write(root, { 'many/SKILL.md': document('many'), ...Object.fromEntries(Array.from({ length: 2_001 }, (_, at) => [`many/${String(at)}`, ''])) })
    f.skills.now = [{ path: join(root, 'many'), rank: 400, onDemand: false }]
    await f.change(one)
    expect(f.engine.received).toEqual([])
    expect(f.warn).toHaveBeenCalledWith(expect.stringContaining('"many" is too large'))
  })

  it('are reported when the server refuses them', async () => {
    const f = await fixture()
    const root = await folder()
    await write(root, { 'deploy/SKILL.md': document('deploy') })
    f.skills.now = [{ path: join(root, 'deploy'), rank: 400, onDemand: false }]
    const { answer } = f.base
    let status = 502
    f.engine.base = (method, path, body) => method === 'PUT' && path.startsWith('/v1/cloud/skills') ? { status, text: '' } : answer(method, path, body)
    await f.change(one)
    expect(f.warn).toHaveBeenCalledWith(expect.stringContaining('the server answered 502 about the skills'))
    f.warn.mockClear()
    // One that ended the session gets them later.
    status = 401
    f.ctx.emit('skills/change')
    await f.settled()
    expect(f.warn).not.toHaveBeenCalled()
    status = 204
    f.ctx.emit('skills/change')
    await f.settled()
    expect(f.warn).not.toHaveBeenCalled()
  })

  it('of the user are in two folders', async () => {
    const root = await folder()
    vi.stubEnv('DSH_HOME', join(root, 'dsh'))
    vi.stubEnv('DSH_AGENTS_HOME', join(root, 'agents'))
    expect(await userSkills()).toEqual([])
    await write(root, { 'dsh/skills/.system/a/SKILL.md': '', 'dsh/skills/b/SKILL.md': '', 'agents/skills/c.md': '', 'agents/skills/.DS_Store': '' })
    expect(await userSkills()).toEqual([
      { path: join(root, 'dsh/skills/b'), rank: 400, onDemand: false }, { path: join(root, 'agents/skills/c.md'), rank: 500, onDemand: false },
    ])
  })
})
