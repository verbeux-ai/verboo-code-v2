import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import * as filesystem from 'node:fs/promises'
import * as zlib from 'node:zlib'
import { join, parse } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { create } from 'tar'
import { inspectPlugin, pluginCatalog } from '../src/plugin-sources.ts'

const signal = new AbortController().signal
const commit = '1'.repeat(40)
const tree = '2'.repeat(40)
const catalogCommit = '22f0b463e7a5e579904dd6211a520321035526f7'
const archiveFixture = vi.hoisted(() => ({ count: 0, beforeEntries: undefined as (() => void) | undefined }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof filesystem>()
  return {
    ...actual, lstat: vi.fn(actual.lstat), realpath: vi.fn(actual.realpath), open: vi.fn(actual.open), readdir: vi.fn(actual.readdir),
  }
})

vi.mock(import('node:zlib'), async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, gunzipSync: vi.fn(actual.gunzipSync) }
})

vi.mock('tar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('tar')>()
  const { EventEmitter } = await import('node:events')
  type Options = NonNullable<ConstructorParameters<typeof actual.Parser>[0]>
  return {
    ...actual,
    Parser: function (options: Options) {
      if (archiveFixture.count === 0) return new actual.Parser(options)
      const onEntry = options.onReadEntry
      if (onEntry === undefined) throw new Error('Expected an archive entry consumer')
      const consumeEntry: NonNullable<Options['onReadEntry']> = onEntry
      class FixtureParser extends EventEmitter {
        end(): void {
          archiveFixture.beforeEntries?.()
          const header = new actual.Header({ path: 'package/', type: 'Directory', size: 0 })
          const entry = new actual.ReadEntry(header)
          for (let index = 0; index < archiveFixture.count; index++) consumeEntry(entry)
          this.emit('end')
        }
      }
      return new FixtureParser()
    },
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.mocked(filesystem.lstat).mockReset()
  vi.mocked(filesystem.realpath).mockReset()
  vi.mocked(filesystem.open).mockReset()
  vi.mocked(filesystem.readdir).mockReset()
  vi.mocked(zlib.gunzipSync).mockReset()
  archiveFixture.count = 0
  archiveFixture.beforeEntries = undefined
})

async function temporary() {
  const root = await mkdtemp(join(tmpdir(), 'plugin-source-test-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

const definition = (name: string, text = 'Test instructions', options = '') => `---\nname: ${name}\ndescription: Example\n${options}---\n${text}\n`

type Entry = { path: string; size?: number; mode?: string }

function github(owner: string, repo: string, entries: Entry[], options: {
  ref?: string
  resolved?: string
  truncated?: boolean
  content?: Record<string, string>
} = {}) {
  const resolved = options.resolved ?? commit
  const api = `https://api.github.com/repos/${owner}/${repo}`
  const raw = `https://raw.githubusercontent.com/${owner}/${repo}/${resolved}/`
  const fetch = vi.fn(async (address: string) => {
    if (address === `${api}/commits/${options.ref ?? 'HEAD'}`) {
      return Response.json({ sha: resolved, commit: { tree: { sha: tree } } })
    }
    if (address === `${api}/git/trees/${tree}?recursive=1`) {
      return Response.json({ truncated: options.truncated ?? false,
        tree: entries.map(({ mode, ...entry }) => ({ ...entry, mode: mode ?? '100644', type: 'blob' })) })
    }
    if (address.startsWith(raw)) {
      const body = options.content?.[address.slice(raw.length)]
      if (body !== undefined) return new Response(body)
    }
    return new Response(null, { status: 404 })
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

async function npmBundle(withLargeFile = false) {
  const root = await temporary()
  await mkdir(join(root, 'package'))
  await writeFile(join(root, 'package', 'SKILL.md'), definition('example'))
  await writeFile(join(root, 'README.txt'), 'Source notes outside the package')
  if (withLargeFile) await writeFile(join(root, 'package', 'notes.txt'), Buffer.alloc(2 * 1024 * 1024 + 1))
  return await create({ cwd: root, gzip: true, portable: true }, ['package', 'README.txt']).concat()
}

function npm(packageName: string, version: string, archive: Buffer, requested = version,
  tarball = `https://registry.npmjs.org/${packageName}/-/bundle-${version}.tgz`, published = packageName) {
  const metadata = `https://registry.npmjs.org/${encodeURIComponent(packageName)}/${requested}`
  const integrity = 'sha512-' + createHash('sha512').update(archive).digest('base64')
  const fetch = vi.fn(async (address: string) => {
    if (address === metadata) return Response.json({ name: published, version, dist: { tarball, integrity } })
    if (address === tarball) return new Response(new Uint8Array(archive))
    return new Response(null, { status: 404 })
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

it('ships adapted skills and identifies catalog rows that require a different setup', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  await expect(inspectPlugin({ kind: 'catalog', id: 'code-review' }, signal)).resolves.toMatchObject({
    title: 'Code Review', version: '1.0.0', skills: [{ name: 'code-review' }],
  })
  await expect(inspectPlugin({ kind: 'catalog', id: 'context7' }, signal)).rejects.toMatchObject({ code: 'no-skills' })
  await expect(inspectPlugin({ kind: 'catalog', id: 'unlisted' }, signal)).rejects.toMatchObject({ code: 'invalid-source' })
  expect(pluginCatalog.find(row => row.id === 'context7')?.mcp?.transport).toBe('streamable-http')
  expect(fetch).not.toHaveBeenCalled()
})

it('requires the curated npm version and bounds the related package content', async () => {
  const archive = await npmBundle()
  npm('@tanstack/react-router', '1.170.46', archive)
  await expect(inspectPlugin({ kind: 'catalog', id: 'tanstack-router' }, signal)).resolves.toMatchObject({
    version: '1.170.46', skills: [{ name: 'example' }],
  })
  npm('@tanstack/react-router', '1.170.45', archive, '1.170.46')
  await expect(inspectPlugin({ kind: 'catalog', id: 'tanstack-router' }, signal)).rejects.toMatchObject({ code: 'source-unavailable' })
  npm('example', '2.0.0', await npmBundle(true))
  await expect(inspectPlugin({ kind: 'npm', spec: 'npm:example@2.0.0' }, signal)).rejects.toMatchObject({ code: 'too-large' })
  npm('example', '2.0.0', Buffer.from('Incomplete archive'))
  await expect(inspectPlugin({ kind: 'npm', spec: 'example@2.0.0' }, signal)).rejects.toMatchObject({ code: 'source-unavailable' })
  vi.mocked(zlib.gunzipSync).mockImplementationOnce(() => {
    throw Object.assign(new RangeError('Fixture archive size exceeded'), { code: 'ERR_BUFFER_TOO_LARGE' })
  })
  npm('example', '2.0.0', archive)
  await expect(inspectPlugin({ kind: 'npm', spec: 'example@2.0.0' }, signal)).rejects.toMatchObject({ code: 'too-large' })
})

it.each(['none@', 'not a package', 'a'.repeat(215)])('refuses an invalid npm selector', async (spec) => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  await expect(inspectPlugin({ kind: 'npm', spec }, signal)).rejects.toMatchObject({ code: 'invalid-source' })
  expect(fetch).not.toHaveBeenCalled()
})

it('requires matching npm metadata and handles absent or oversized download responses', async () => {
  const fixture = Buffer.from('fixture')
  const mismatched = npm('example', '2.0.0', fixture, '2.0.0', undefined, 'other')
  await expect(inspectPlugin({ kind: 'npm', spec: 'example@2.0.0' }, signal)).rejects.toMatchObject({ code: 'source-unavailable' })
  expect(mismatched).toHaveBeenCalledOnce()
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 404 })))
  await expect(inspectPlugin({ kind: 'npm', spec: 'example' }, signal)).rejects.toMatchObject({ code: 'source-unavailable' })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })))
  await expect(inspectPlugin({ kind: 'npm', spec: 'example' }, signal)).rejects.toMatchObject({ code: 'source-unavailable' })
  const body = new ReadableStream({ cancel() { throw new Error('Fixture stream already closed') } })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { headers: { 'content-length': '99999999' } })))
  await expect(inspectPlugin({ kind: 'npm', spec: 'example' }, signal)).rejects.toMatchObject({ code: 'too-large' })
})

it('ends package inspection when the archive reader reaches its entry budget or receives cancellation', async () => {
  const archive = await npmBundle()
  const source = { kind: 'npm', spec: 'example@2.0.0' } as const
  npm('example', '2.0.0', archive)
  archiveFixture.count = 6_001
  await expect(inspectPlugin(source, signal)).rejects.toMatchObject({ code: 'too-large' })
  const caller = new AbortController()
  archiveFixture.count = 1
  archiveFixture.beforeEntries = () => { caller.abort() }
  await expect(inspectPlugin(source, caller.signal)).rejects.toMatchObject({ code: 'source-unavailable' })
})

it.each([
  'https://github.com', 'https://github.com/demo', 'https://github.com/%zz/demo',
  'https://github.com/demo/toolkit/tree', 'https://github.com/demo/toolkit/issues/123',
  'https://github.com/demo/toolkit/commit/wrong', 'https://github.com/demo/toolkit/path?view=plain',
  `https://github.com/demo/toolkit/tree/${'a'.repeat(520)}`,
])('rejects unsupported GitHub source locations', async (url) => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  await expect(inspectPlugin({ kind: 'github', url }, signal)).rejects.toMatchObject({ code: 'invalid-source' })
  expect(fetch).not.toHaveBeenCalled()
})

it('uses the selected GitHub subtree and reports only its resolved immutable files', async () => {
  const required = 'packages/samples/SKILL.md'
  const fetch = github('demo', 'toolkit', [
    { path: required, size: 100 },
    { path: 'packages/samples/LICENCE.txt', size: 3 },
    { path: 'packages/other/SKILL.md', mode: '100755' },
  ], { ref: 'release', content: { [required]: definition('example'), 'packages/samples/LICENCE.txt': 'MIT' } })
  const snapshot = await inspectPlugin({ kind: 'github', url: 'https://github.com/demo/toolkit.git/tree/release/packages/samples' }, signal)
  expect(snapshot).toMatchObject({ title: 'samples', source: `https://github.com/demo/toolkit/tree/${commit}/packages/samples` })
  expect([...snapshot.files.keys()]).toEqual(['skills/example/SKILL.md', 'skills/example/LICENCE.txt', 'LICENCE.txt'])
  expect(fetch.mock.calls.map(([address]) => address)).not.toContain(`https://raw.githubusercontent.com/demo/toolkit/${commit}/packages/other/SKILL.md`)
  github('demo', 'toolkit', [], { ref: commit, truncated: true })
  await expect(inspectPlugin({ kind: 'github', url: `https://github.com/demo/toolkit/commit/${commit}` }, signal))
    .rejects.toMatchObject({ code: 'too-large' })
})

it('requires the pinned commit and each selected curated GitHub skill', async () => {
  const selected = ['writing-plans', 'systematic-debugging', 'test-driven-development']
  const names = [...selected, 'other']
  const entries = names.map(name => ({ path: `skills/${name}/SKILL.md` }))
  const content = Object.fromEntries(names.map(name => [`skills/${name}/SKILL.md`, definition(name)]))
  github('obra', 'superpowers', entries, { ref: catalogCommit, content })
  const source = { kind: 'catalog', id: 'superpowers' } as const
  await expect(inspectPlugin(source, signal)).rejects.toMatchObject({ code: 'source-unavailable' })
  github('obra', 'superpowers', entries, { ref: catalogCommit, resolved: catalogCommit, content })
  const snapshot = await inspectPlugin(source, signal)
  expect(snapshot.title).toBe('Superpowers')
  expect(snapshot.skills.map(skill => skill.name).sort()).toEqual(selected.sort())
  github('obra', 'superpowers', entries.slice(0, 1), { ref: catalogCommit, resolved: catalogCommit, content })
  await expect(inspectPlugin(source, signal)).rejects.toMatchObject({ code: 'no-skills' })
})

it('validates the local project folder and skips unrecognized documents', async () => {
  const folder = await temporary()
  const path = join(folder, 'readme.md')
  await writeFile(path, 'Ordinary project notes')
  for (const location of ['relative/folder', path, parse(folder).root]) {
    await expect(inspectPlugin({ kind: 'folder', path: location }, signal)).rejects.toMatchObject({ code: 'invalid-source' })
  }
  await mkdir(join(folder, 'unrelated', 'examples'), { recursive: true })
  await mkdir(join(folder, ...Array.from({ length: 9 }, () => 'nested')), { recursive: true })
  await writeFile(join(folder, '.discarded'), 'Private project setting')
  await writeFile(join(folder, 'unrelated', 'examples', 'SKILL.md'), definition('extra'))
  await writeFile(join(folder, 'SKILL.md'), new Uint8Array([255]))
  await expect(inspectPlugin({ kind: 'folder', path: folder }, signal)).rejects.toMatchObject({ code: 'no-skills' })
  await writeFile(join(folder, 'SKILL.md'), definition('root-example'))
  const sub = join(folder, 'skills', 'subset')
  await mkdir(sub, { recursive: true })
  await writeFile(join(sub, 'SKILL.md'), definition('subset'))
  await writeFile(join(sub, 'ignored.py'), 'pass')
  await writeFile(join(sub, 'guide.txt'), 'Companion document')
  const snapshot = await inspectPlugin({ kind: 'folder', path: folder }, signal)
  expect([...snapshot.files.keys()].sort()).toEqual([
    'skills/root-example/SKILL.md', 'skills/root-example/readme.md',
    'skills/root-example/unrelated/examples/SKILL.md',
    'skills/subset/SKILL.md', 'skills/subset/guide.txt',
  ])
  await writeFile(join(sub, 'SKILL.md'), definition('root-example'))
  await expect(inspectPlugin({ kind: 'folder', path: folder }, signal)).rejects.toMatchObject({ code: 'duplicate-skill' })
})

it('stops before reading a GitHub file with an oversized advertised size', async () => {
  const fetch = github('demo', 'toolkit', [{ path: 'SKILL.md', size: 3 * 1024 * 1024 }])
  await expect(inspectPlugin({ kind: 'github', url: 'https://github.com/demo/toolkit' }, signal)).rejects.toMatchObject({ code: 'too-large' })
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('treats names that collide on a case-insensitive filesystem as ambiguous', async () => {
  github('demo', 'toolkit', [
    { path: 'SKILL.md' }, { path: 'Notes.md' }, { path: 'notes.md' },
  ], { content: { 'SKILL.md': definition('example'), 'Notes.md': 'One document', 'notes.md': 'Another document' } })
  await expect(inspectPlugin({ kind: 'github', url: 'https://github.com/demo/toolkit' }, signal))
    .rejects.toMatchObject({ code: 'invalid-source' })
})

it('excludes non-invocable, reserved and empty definitions from an import', async () => {
  const folder = await temporary()
  for (const [name, content] of [
    ['not-invocable', definition('not-invocable', 'Fixture body', 'user-invocable: false\n')],
    ['reserved', definition('plugin')],
    ['empty', definition('empty', '')],
  ] as const) {
    await mkdir(join(folder, name))
    await writeFile(join(folder, name, 'SKILL.md'), content)
  }
  await expect(inspectPlugin({ kind: 'folder', path: folder }, signal)).rejects.toMatchObject({ code: 'no-skills' })
})

it('rejects a local file when the observed file or directory changes during a read', async () => {
  const folder = await temporary()
  const file = join(folder, 'SKILL.md')
  await writeFile(file, definition('example'))
  const canonical = await filesystem.realpath(folder)
  const directory = await filesystem.lstat(folder)
  const original = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(filesystem.lstat).mockResolvedValueOnce(directory)
    .mockResolvedValueOnce(Object.assign(await original.lstat(folder), { isSymbolicLink: () => true }))
  await expect(inspectPlugin({ kind: 'folder', path: folder }, signal)).rejects.toMatchObject({ code: 'no-skills' })
  vi.mocked(filesystem.realpath).mockResolvedValueOnce(canonical).mockResolvedValueOnce(join(canonical, 'different.md'))
  await expect(inspectPlugin({ kind: 'folder', path: folder }, signal)).rejects.toMatchObject({ code: 'source-unavailable' })

  async function alteredHandle(fields: object) {
    const handle = await original.open(file)
    const stat = await handle.stat()
    vi.spyOn(handle, 'stat').mockResolvedValueOnce(Object.assign(stat, fields))
    return handle
  }
  vi.mocked(filesystem.open).mockResolvedValueOnce(await alteredHandle({ isFile: () => false }))
  await expect(inspectPlugin({ kind: 'folder', path: folder }, signal)).rejects.toMatchObject({ code: 'source-unavailable' })
  vi.mocked(filesystem.open).mockResolvedValueOnce(await alteredHandle({ size: 0 }))
  await expect(inspectPlugin({ kind: 'folder', path: folder }, signal)).rejects.toMatchObject({ code: 'source-unavailable' })
})

it('does not descend into a directory once its relative path outgrows the portable limit', async () => {
  const folder = await temporary()
  await mkdir(join(folder, 'child'))
  const stats = await filesystem.lstat(folder)
  const [child] = await filesystem.readdir(folder, { withFileTypes: true })
  if (child === undefined) throw new Error('Expected the test directory entry')
  const long = Object.assign(child, { name: 'a'.repeat(150) })
  const readDirectory = vi.mocked<(path: string, options: { withFileTypes: true }) => Promise<Dirent[]>>(filesystem.readdir)
  vi.mocked(filesystem.lstat).mockResolvedValueOnce(stats)
  readDirectory.mockClear()
  for (let level = 0; level < 4; level++) {
    vi.mocked(filesystem.lstat).mockResolvedValueOnce(stats)
    readDirectory.mockResolvedValueOnce([long])
  }
  await expect(inspectPlugin({ kind: 'folder', path: folder }, signal)).rejects.toMatchObject({ code: 'no-skills' })
  expect(filesystem.readdir).toHaveBeenCalledTimes(4)
})
