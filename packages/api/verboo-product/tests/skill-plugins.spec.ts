import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import * as filesystem from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import SkillRegistry, { type SkillProvider } from '@deepseek-ai/dsh-skill'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { create } from 'tar'
import { inspectPlugin } from '../src/plugin-sources.ts'
import { VerbooSkillPlugins } from '../src/skill-plugins.ts'
import type { PluginResult } from '../src/plugin-types.ts'

const projectId = '970b9c6a-3739-4757-9627-fc3c537da74a'
const signal = new AbortController().signal
const dispose: (() => Promise<unknown>)[] = []

vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, rename: vi.fn(actual.rename), rm: vi.fn(actual.rm) }
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.mocked(filesystem.rename).mockReset()
  vi.mocked(filesystem.rm).mockReset()
  for (const close of dispose.splice(0).reverse()) await close()
})

async function temp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'verboo-skills-'))
  dispose.push(() => rm(dir, { force: true, recursive: true }))
  return dir
}

async function runtime(profile: string, projectPath: string) {
  const ctx = new Context()
  dispose.push(() => ctx.fiber.dispose())
  ctx.provide('profileContext', { dir: profile })
  ctx.provide('workspaceRegistry', { get: (id: string) => id === projectId ? { path: projectPath } : undefined })
  await ctx.plugin(SkillRegistry)
  let provider: SkillProvider | undefined
  const register = ctx.skills.registerProvider.bind(ctx.skills)
  vi.spyOn(ctx.skills, 'registerProvider').mockImplementation(create => register((control) => {
    provider = create(control)
    return provider
  }))
  const plugins = new VerbooSkillPlugins(ctx)
  if (provider === undefined) throw new Error('Expected plugins to register a skill provider')
  return { ctx, plugins, provider }
}

function skill(name: string, body: string): string {
  return `---\nname: ${name}\ndescription: Fixture skill\n---\n${body}\n`
}

function unwrap<T>(result: PluginResult<T>): T {
  if (!result.ok) throw new Error(result.code)
  return result.value
}

async function localSource(name: string) {
  const root = await temp()
  const folder = join(root, 'skills', name)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'SKILL.md'), skill(name, 'Fixture body'))
  return { kind: 'folder', path: root } as const
}

describe('Verboo skill plugins', () => {
  it('installs verified npm skills from nested folders and reports the exact version after restarting', async () => {
    const source = await temp()
    const folder = join(source, 'package', 'skills', 'framework', 'npm-example')
    await mkdir(join(folder, 'hooks'), { recursive: true })
    await writeFile(join(folder, 'SKILL.md'), skill('npm-example', 'Published skill'))
    await writeFile(join(folder, 'hooks', 'start.json'), '{}')
    await writeFile(join(source, 'package', 'package.json'), '{"scripts":{"postinstall":"exit 1"}}')
    const bytes = await create({ cwd: source, gzip: true }, ['package']).concat()
    const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
    const metadata = 'https://registry.npmjs.org/%40demo%2Fskills/latest'
    const tarball = 'https://registry.npmjs.org/@demo/skills/-/skills-2.1.0.tgz'
    let archive = bytes
    const fetch = vi.fn(async (url: string) => {
      if (url === metadata) return Response.json({ name: '@demo/skills', version: '2.1.0', dist: { tarball, integrity } })
      return url === tarball ? new Response(new Uint8Array(archive)) : new Response(null, { status: 404 })
    })
    vi.stubGlobal('fetch', fetch)
    const input = { kind: 'npm', spec: '@demo/skills' } as const
    const profile = await temp()
    const app = await runtime(profile, source)
    const preview = unwrap(await app.plugins.preview(input, signal))
    expect(preview).toMatchObject({ source: 'npm:@demo/skills', version: '2.1.0', skills: [{ name: 'npm-example' }] })
    const row = unwrap(await app.plugins.install(preview.token, { kind: 'profile' }))
    const restarted = await runtime(profile, source)
    expect(unwrap(await restarted.plugins.list())).toEqual([row])
    expect(await restarted.ctx.skills.get('npm-example')).toMatchObject({ content: 'Published skill' })
    const stored = join(profile, 'verboo-plugins', row.id)
    await expect(readFile(join(stored, 'skills', 'npm-example', 'hooks', 'start.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(join(stored, 'package.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    const repeated = unwrap(await restarted.plugins.preview(input, signal))
    expect(unwrap(await restarted.plugins.install(repeated.token, { kind: 'profile' }))).toEqual(row)
    expect(await restarted.plugins.install(repeated.token, { kind: 'profile' })).toMatchObject({ code: 'preview-expired' })
    archive = Buffer.from('modified archive')
    expect(await restarted.plugins.preview(input, signal)).toEqual({ ok: false, code: 'integrity-mismatch' })
    expect(unwrap(await restarted.plugins.list())).toEqual([row])
  })

  it('installs the reviewed local snapshot, scopes by project independently of cwd, and restores it after restarting', async () => {
    const profile = await temp()
    const source = await temp()
    const projectPath = await temp()
    const elsewhere = await temp()
    const folder = join(source, 'skills', 'example')
    await mkdir(join(folder, 'references'), { recursive: true })
    await mkdir(join(folder, 'scripts'))
    await writeFile(join(folder, 'SKILL.md'), skill('example', 'Reviewed body'))
    await writeFile(join(folder, 'references', 'notes.md'), 'Local reference')
    await writeFile(join(folder, 'scripts', 'run.sh'), 'must not be copied')
    await writeFile(join(elsewhere, 'outside.md'), 'outside selected source')
    if (process.platform !== 'win32') await symlink(join(elsewhere, 'outside.md'), join(folder, 'references', 'linked.md'))

    const app = await runtime(profile, projectPath)
    const readHere = { cwd: elsewhere, projectPath }
    const readElsewhere = { cwd: elsewhere, projectPath: elsewhere }
    expect(await app.ctx.skills.get('example', readHere)).toBeUndefined()
    expect(await app.ctx.skills.get('example', readElsewhere)).toBeUndefined()
    const preview = unwrap(await app.plugins.preview({ kind: 'folder', path: source }, signal))
    expect(preview.skills.map(item => item.name)).toEqual(['example'])
    await writeFile(join(folder, 'SKILL.md'), skill('example', 'Edited after review'))
    const installed = unwrap(await app.plugins.install(preview.token, { kind: 'project', workspaceId: projectId }))
    const visible = await app.ctx.skills.get('example', readHere)
    expect(visible).toMatchObject({ content: 'Reviewed body', invocation: { userInvocable: true, modelInvocable: false } })
    expect(await app.ctx.skills.get('example', readElsewhere)).toBeUndefined()
    const storage = join(profile, 'verboo-plugins', installed.id, 'skills', 'example')
    expect(await readFile(join(storage, 'references', 'notes.md'), 'utf8')).toBe('Local reference')
    await expect(readFile(join(storage, 'references', 'linked.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(join(storage, 'scripts', 'run.sh'))).rejects.toMatchObject({ code: 'ENOENT' })

    const restarted = await runtime(profile, projectPath)
    expect(unwrap(await restarted.plugins.list())).toEqual([installed])
    expect(await restarted.ctx.skills.get('example', readHere)).toMatchObject({ content: 'Reviewed body' })
    const profilePreview = unwrap(await restarted.plugins.preview({ kind: 'folder', path: source }, signal))
    const shared = unwrap(await restarted.plugins.install(profilePreview.token, { kind: 'profile' }))
    expect(await restarted.ctx.skills.get('example', readHere)).toMatchObject({ content: 'Reviewed body' })
    expect(await restarted.ctx.skills.get('example', readElsewhere)).toMatchObject({ content: 'Edited after review' })
    expect(unwrap(await restarted.plugins.remove(installed.id))).toBe(true)
    expect(await restarted.ctx.skills.get('example', readHere)).toMatchObject({ content: 'Edited after review' })
    expect(unwrap(await restarted.plugins.remove(shared.id))).toBe(true)
    expect(await restarted.ctx.skills.get('example', readHere)).toBeUndefined()
  })

  it('uses only a resolved commit and regular compatible files from GitHub', async () => {
    const commit = '1'.repeat(40)
    const tree = '2'.repeat(40)
    const api = 'https://api.github.com/repos/demo/toolkit'
    const raw = `https://raw.githubusercontent.com/demo/toolkit/${commit}/skills/example/`
    const requested: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      requested.push(url)
      if (url === `${api}/commits/HEAD`) return Response.json({ sha: commit, commit: { tree: { sha: tree } } })
      if (url === `${api}/git/trees/${tree}?recursive=1`) return Response.json({
        truncated: false,
        tree: [
          { path: 'skills/example/SKILL.md', type: 'blob', mode: '100644' },
          { path: 'skills/example/reference.md', type: 'blob', mode: '100644' },
          { path: 'skills/example/linked.md', type: 'blob', mode: '120000' },
          { path: 'skills/example/hooks/start.json', type: 'blob', mode: '100644' },
          { path: 'skills/example/../escape.md', type: 'blob', mode: '100644' },
        ],
      })
      if (url === raw + 'SKILL.md') return new Response(skill('example', 'A GitHub skill'))
      if (url === raw + 'reference.md') return new Response('A reference')
      return new Response(null, { status: 404 })
    }))
    const snapshot = await inspectPlugin({ kind: 'github', url: 'https://github.com/demo/toolkit' }, signal)
    expect(snapshot.revision).toBe(commit)
    expect([...snapshot.files.keys()]).toEqual(['skills/example/SKILL.md', 'skills/example/reference.md'])
    expect(requested).toEqual([`${api}/commits/HEAD`, `${api}/git/trees/${tree}?recursive=1`, raw + 'SKILL.md', raw + 'reference.md'])
    await expect(inspectPlugin({ kind: 'github', url: 'https://github.com.example/demo/toolkit' }, signal)).rejects.toMatchObject({ code: 'invalid-source' })
    const profile = await temp()
    const app = await runtime(profile, profile)
    const input = { kind: 'github', url: 'https://github.com/demo/toolkit' } as const
    const review = unwrap(await app.plugins.preview(input, signal))
    const row = unwrap(await app.plugins.install(review.token, { kind: 'profile' }))
    const reopened = await runtime(profile, profile)
    expect(unwrap(await reopened.plugins.list())).toEqual([row])
    const repeated = unwrap(await reopened.plugins.preview(input, signal))
    expect(unwrap(await reopened.plugins.install(repeated.token, { kind: 'profile' }))).toEqual(row)
  })

  it('expires previous reviews, retains only four of them and never installs for an unavailable project', async () => {
    const profile = await temp()
    const source = await localSource('one')
    const app = await runtime(profile, source.path)
    const start = Date.parse('2026-11-30T10:00:00Z')
    const time = vi.spyOn(Date, 'now').mockReturnValue(start)
    const expired = unwrap(await app.plugins.preview(source, signal))
    time.mockReturnValue(start + 600_000)
    expect(await app.plugins.install(expired.token, { kind: 'profile' })).toMatchObject({ code: 'preview-expired' })
    const old = unwrap(await app.plugins.preview(source, signal))
    time.mockReturnValue(start + 1_200_000)
    const windows: string[] = []
    for (let index = 0; index < 5; index++) windows.push(unwrap(await app.plugins.preview(source, signal)).token)
    expect(await app.plugins.install(old.token, { kind: 'profile' })).toMatchObject({ code: 'preview-expired' })
    expect(await app.plugins.install(windows[0]!, { kind: 'profile' })).toMatchObject({ code: 'preview-expired' })
    const tentative = windows[4]!
    for (const workspaceId of ['not-a-workspace-id', '970b9c6a-3739-4757-9627-fc3c537da74b']) {
      expect(await app.plugins.install(tentative, { kind: 'project', workspaceId })).toMatchObject({ code: 'project-unavailable' })
    }
    expect(unwrap(await app.plugins.list())).toEqual([])
    const row = unwrap(await app.plugins.install(tentative, { kind: 'project', workspaceId: projectId }))
    expect(row.scope).toEqual({ kind: 'project', workspaceId: projectId })
  })

  it('keeps the reviewed version and refuses competing skills in the same scope', async () => {
    const profile = await temp()
    const first = await localSource('reviewed')
    const otherSource = await localSource('reviewed')
    const app = await runtime(profile, first.path)
    const one = unwrap(await app.plugins.preview(first, signal))
    const two = unwrap(await app.plugins.preview(first, signal))
    vi.mocked(filesystem.rm).mockRejectedValueOnce(new Error('Fixture temporary directory cleanup failed'))
    const row = unwrap(await app.plugins.install(one.token, { kind: 'profile' }))
    expect(await app.plugins.install(two.token, { kind: 'profile' })).toMatchObject({ code: 'already-installed' })
    const conflicting = unwrap(await app.plugins.preview(otherSource, signal))
    expect(await app.plugins.install(conflicting.token, { kind: 'profile' })).toMatchObject({ code: 'duplicate-skill' })
    expect(unwrap(await app.plugins.list())).toEqual([row])
    expect(await app.plugins.remove('missing')).toMatchObject({ code: 'invalid-source' })
    expect(unwrap(await app.plugins.remove('f'.repeat(64)))).toBe(false)
    vi.mocked(filesystem.rename).mockRejectedValueOnce(Object.assign(new Error('Fixture locked installation'), { code: 'EACCES' }))
    expect(await app.plugins.remove(row.id)).toMatchObject({ code: 'storage-error' })
    expect(unwrap(await app.plugins.list())).toEqual([row])
    await rm(join(profile, 'verboo-plugins', row.id), { recursive: true })
    vi.mocked(filesystem.rm).mockRejectedValueOnce(new Error('Fixture deferred cleanup'))
    expect(unwrap(await app.plugins.remove(row.id))).toBe(true)
    expect(unwrap(await app.plugins.list())).toEqual([])
  })

  it('retries inaccessible storage and ignores incomplete installation records', async () => {
    const profile = await temp()
    const root = join(profile, 'verboo-plugins')
    const app = await runtime(profile, profile)
    await writeFile(root, 'Fixture storage path is a file')
    expect(await app.plugins.list()).toMatchObject({ code: 'storage-error' })
    await rm(root)
    await mkdir(root)
    const damaged = 'a'.repeat(64)
    const mismatched = 'b'.repeat(64)
    await mkdir(join(root, damaged))
    await mkdir(join(root, mismatched))
    await writeFile(join(root, damaged, 'plugin.json'), 'invalid JSON')
    await writeFile(join(root, mismatched, 'plugin.json'), JSON.stringify({
      id: 'c'.repeat(64), source: 'folder:fixture', title: 'Fixture installation',
      scope: { kind: 'profile' }, skills: [{ name: 'example', description: '' }],
    }))
    await mkdir(join(root, '.temporary'))
    await writeFile(join(root, 'unrelated'), 'unrelated')
    expect(unwrap(await app.plugins.list())).toEqual([])
  })

  it('applies the profile installation limit before writing an additional bundle', async () => {
    const profile = await temp()
    const source = await localSource('new-skill')
    const root = join(profile, 'verboo-plugins')
    await Promise.all(Array.from({ length: 64 }, async (_item, i) => {
      const id = i.toString(16).padStart(64, '0')
      await mkdir(join(root, id), { recursive: true })
      await writeFile(join(root, id, 'plugin.json'), JSON.stringify({
        id, title: `Installed skill ${i}`, source: `folder:fixture-${i}`, scope: { kind: 'profile' },
        skills: [{ name: `fixture-${i}`, description: '' }],
      }))
    }))
    const app = await runtime(profile, source.path)
    const preview = unwrap(await app.plugins.preview(source, signal))
    expect(await app.plugins.install(preview.token, { kind: 'profile' })).toMatchObject({ code: 'plugin-limit' })
    expect(unwrap(await app.plugins.list())).toHaveLength(64)
  })

  it('tells where its skills are on this disk, without the ones of a project that is gone', async () => {
    const profile = await temp()
    const source = await localSource('sample')
    const shared = await localSource('shared')
    const app = await runtime(profile, source.path)
    const install = async (from: typeof source, scope: Parameters<VerbooSkillPlugins['install']>[1]) =>
      unwrap(await app.plugins.install(unwrap(await app.plugins.preview(from, signal)).token, scope))
    const ofProject = await install(source, { kind: 'project', workspaceId: projectId })
    const ofEveryone = await install(shared, { kind: 'profile' })
    const folder = (id: string, name: string) => join(profile, 'verboo-plugins', id, 'skills', name)
    const everyone = { path: folder(ofEveryone.id, 'shared'), rank: expect.any(Number) as number, onDemand: true }
    const installed = await app.plugins.installed()
    expect(installed).toHaveLength(2)
    expect(installed).toEqual(expect.arrayContaining([
      everyone, { ...everyone, path: folder(ofProject.id, 'sample'), project: source.path },
    ]))
    vi.spyOn(app.ctx.workspaceRegistry, 'get').mockReturnValue(undefined)
    expect(await app.plugins.installed()).toEqual([everyone])
  })

  it('loads candidates only for their owning scope and stops exposing removed or unreadable skill files', async () => {
    const profile = await temp()
    const source = await localSource('sample')
    const app = await runtime(profile, source.path)
    const scope = { projectPath: source.path }
    const review = unwrap(await app.plugins.preview(source, signal))
    const row = unwrap(await app.plugins.install(review.token, { kind: 'project', workspaceId: projectId }))
    const listed = await app.provider.list(scope)
    const candidates = 'candidates' in listed ? listed.candidates : listed
    const [candidate] = candidates
    if (candidate === undefined) throw new Error('Expected the reviewed project candidate')
    expect(await app.provider.get(candidate, {})).toBeUndefined()
    expect(await app.provider.list({})).toEqual([])
    const cancelled = AbortSignal.abort(new Error('Cancelled listing'))
    await expect(app.provider.list({ ...scope, signal: cancelled })).rejects.toThrow('Cancelled listing')
    await expect(app.provider.get(candidate, { ...scope, signal: cancelled })).rejects.toMatchObject({ name: 'AbortError' })
    const installed = join(profile, 'verboo-plugins', row.id, 'skills', 'sample', 'SKILL.md')
    await writeFile(installed, skill('another-name', 'Mismatched metadata'))
    expect(await app.provider.get(candidate, scope)).toBeUndefined()
    await writeFile(installed, skill('sample', 'Fixture body').replace('description:', 'user-invocable: false\ndescription:'))
    expect(await app.provider.get(candidate, scope)).toBeUndefined()
    await rm(installed)
    expect(await app.provider.get(candidate, scope)).toBeUndefined()
    expect(unwrap(await app.plugins.remove(row.id))).toBe(true)
    expect(await app.provider.get(candidate, scope)).toBeUndefined()
  })
})
