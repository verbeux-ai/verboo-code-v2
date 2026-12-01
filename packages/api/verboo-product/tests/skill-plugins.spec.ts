import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { create } from 'tar'
import { inspectPlugin } from '../src/plugin-sources.ts'
import { VerbooSkillPlugins } from '../src/skill-plugins.ts'
import type { PluginResult } from '../src/plugin-types.ts'

const projectId = '970b9c6a-3739-4757-9627-fc3c537da74a'
const signal = new AbortController().signal
const dispose: (() => Promise<unknown>)[] = []

afterEach(async () => {
  vi.unstubAllGlobals()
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
  return { ctx, plugins: new VerbooSkillPlugins(ctx) }
}

function skill(name: string, body: string): string {
  return `---\nname: ${name}\ndescription: Fixture skill\n---\n${body}\n`
}

function unwrap<T>(result: PluginResult<T>): T {
  if (!result.ok) throw new Error(result.code)
  return result.value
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
  })
})
