/** Inspect plugin distribution sources without invoking their code. */
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, relative } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { parseSkillDocument } from '@deepseek-ai/dsh-skill-filesystem'
import { Parser } from 'tar'
import { z } from 'zod'
import type { PluginCatalogEntry, PluginDetails, PluginErrorCode, PluginSource } from './plugin-types.ts'

const MAX_SKILLS = 48
const MAX_FILES = 256
const MAX_FILE_BYTES = 2 * 1024 * 1024
const MAX_PACKAGE_BYTES = 12 * 1024 * 1024
const MAX_TREE_BYTES = 8 * 1024 * 1024
const MAX_ARCHIVE_BYTES = 24 * 1024 * 1024
const NPM_ORIGIN = 'https://registry.npmjs.org'
const npmName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const npmSelector = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,127}$/
const bareName = /^[a-zA-Z0-9_.-]{1,100}$/
const sha = /^[0-9a-f]{40}$/
const text = new TextDecoder('utf-8', { fatal: true })

interface PinnedGitHubSource {
  title: string
  commit: string
  skills?: readonly string[]
}

type CatalogSource = PluginCatalogEntry & (
  | ({ kind: 'github' } & PinnedGitHubSource)
  | { kind: 'npm'; packageName: string; version: string }
  | { kind: 'adapted'; version: string; instructions: string }
  | { kind: 'mcp'; mcp: NonNullable<PluginCatalogEntry['mcp']> }
)

const vercelSkillsCommit = '5a37a6329fbad3666c3207392a6a7c0110e92efb'
const vercelSkillsUrl = `https://github.com/vercel-labs/agent-skills/tree/${vercelSkillsCommit}/skills`

const anthropicRepository = 'https://github.com/anthropics/claude-plugins-official'
const frontendDesignCommit = '30202c767cfaf325212b3921ab484f83adaec850'
const skillCreatorCommit = '2a40fd2e7c52207aa903bd33fc4c65716126966e'
const claudeMdCommit = 'aecd4c852f10b466245f18383fa6aad8c0b10d57'
const vercelCommit = '50af4780eed8b2f69bc2290d20c670744f1e739c'
const externalCommit = '22d3def39e4a6ad96d4fffff7fce5fb28c8d6215'

// Unique installs from Anthropic's official marketplace, snapshot of 2026-11-27.
const catalog: readonly CatalogSource[] = [
  {
    kind: 'github', id: 'frontend-design', title: 'Frontend Design', version: '1.1.1', installs: 1_303_185,
    url: `${anthropicRepository}/tree/${frontendDesignCommit}/plugins/frontend-design`, commit: frontendDesignCommit,
  },
  {
    kind: 'github', id: 'superpowers', title: 'Superpowers', version: 'v7.0.2', installs: 1_155_811,
    url: 'https://github.com/obra/superpowers', commit: '22f0b463e7a5e579904dd6211a520321035526f7',
    skills: ['writing-plans', 'systematic-debugging', 'test-driven-development'],
  },
  {
    kind: 'adapted', id: 'code-review', title: 'Code Review', version: '1.0.0', installs: 481_779,
    url: `${anthropicRepository}/tree/9780cf407f5593727b668bae95a0c4ae2e0de1ae/plugins/code-review`,
    instructions: 'Review the supplied diff or the current local changes. Read the surrounding code, relevant tests and repository guidance. Report only findings with a concrete failure path, ordered by severity with file and line, impact and a suggested correction. If there are no findings, say so and state verification gaps. Keep the review read-only and return it in chat.',
  },
  {
    kind: 'mcp', id: 'context7', title: 'Context7', installs: 444_092,
    url: `${anthropicRepository}/tree/${externalCommit}/external_plugins/context7`,
    mcp: { transport: 'streamable-http', url: 'https://mcp.context7.com/mcp' },
  },
  {
    kind: 'github', id: 'skill-creator', title: 'Skill Creator', version: skillCreatorCommit.slice(0, 7), installs: 432_496,
    url: `${anthropicRepository}/tree/${skillCreatorCommit}/plugins/skill-creator`, commit: skillCreatorCommit,
  },
  {
    kind: 'adapted', id: 'code-simplifier', title: 'Code Simplifier', version: '1.0.0', installs: 373_394,
    url: `${anthropicRepository}/tree/${claudeMdCommit}/plugins/code-simplifier`,
    instructions: 'Simplify the requested code or the relevant recent changes. Preserve public interfaces, output, error handling and side effects. Follow repository conventions, prefer clear control flow, and keep edits within the requested scope. Exercise the affected behavior with existing focused checks and report the changes and verification. For a review-only request, propose the refactor in chat.',
  },
  {
    kind: 'mcp', id: 'playwright', title: 'Playwright', version: '0.0.86', installs: 365_574,
    url: `${anthropicRepository}/tree/${externalCommit}/external_plugins/playwright`,
    mcp: { transport: 'stdio', command: 'npx', args: ['--yes', '--prefer-offline', '--package', '@playwright/mcp@0.0.86', 'playwright-mcp', '--headless'] },
  },
  {
    kind: 'mcp', id: 'github', title: 'GitHub', installs: 347_133,
    url: `${anthropicRepository}/tree/${externalCommit}/external_plugins/github`,
    mcp: { transport: 'streamable-http', url: 'https://api.githubcopilot.com/mcp/', header: 'Authorization' },
  },
  {
    kind: 'github', id: 'vercel', title: 'Vercel', version: '0.56.0', installs: 326_165,
    url: 'https://github.com/vercel/vercel-plugin', commit: vercelCommit,
    skills: ['deployments-cicd', 'routing-middleware', 'vercel-functions'],
  },
  {
    kind: 'github', id: 'claude-md-management', title: 'Claude MD Management', version: '1.0.0', installs: 316_066,
    url: `${anthropicRepository}/tree/${claudeMdCommit}/plugins/claude-md-management`, commit: claudeMdCommit,
  },
  {
    kind: 'github', id: 'vercel-composition-patterns', title: 'Vercel Composition Patterns',
    version: vercelSkillsCommit.slice(0, 7), url: `${vercelSkillsUrl}/composition-patterns`, commit: vercelSkillsCommit,
  },
  {
    kind: 'github', id: 'vercel-web-guidelines', title: 'Vercel Web Interface Guidelines',
    version: vercelSkillsCommit.slice(0, 7), url: `${vercelSkillsUrl}/web-design-guidelines`, commit: vercelSkillsCommit,
  },
  {
    kind: 'npm', id: 'tanstack-router', title: 'TanStack Router', version: '1.170.46',
    url: 'https://tanstack.com/router', packageName: '@tanstack/react-router',
  },
  {
    kind: 'npm', id: 'slidev', title: 'Slidev', version: '53.2.1',
    url: 'https://sli.dev', packageName: '@slidev/cli',
  },
]

/** Public catalog metadata stripped of internal source resolution fields. */
export const pluginCatalog: readonly PluginCatalogEntry[] = catalog.map(entry => ({
  id: entry.id, title: entry.title, url: entry.url,
  ...(entry.version === undefined ? {} : { version: entry.version }),
  ...(entry.installs === undefined ? {} : { installs: entry.installs }),
  ...(entry.kind === 'adapted' ? { adapted: true } : {}),
  ...(entry.kind === 'mcp' ? { mcp: entry.mcp } : {}),
}))

/** A plugin failure carrying a code safe to return to the client. */
export class PluginError extends Error {
  constructor(readonly code: PluginErrorCode) {
    super(code)
  }
}

interface SourceFile {
  path: string
  size?: number
  /** Omitted when an archive entry exceeded the per-file size limit. */
  read?(signal: AbortSignal): Promise<Buffer>
}

interface SourceSnapshot {
  title: string
  source: string
  key: string
  revision?: string
  version?: string
  files: SourceFile[]
  selectedSkills?: readonly string[]
}

/** Validated metadata and files captured together for review and installation. */
export interface PluginSnapshot extends PluginDetails {
  key: string
  files: Map<string, Buffer>
}

/**
 * Validate a path segment for use across supported desktop platforms.
 * @param value - The proposed path segment.
 * @returns Whether the segment is portable.
 */
export function portableName(value: string): boolean {
  return value.length > 0 && value.length <= 160 && !value.startsWith('.') &&
    !/[<>:"/\\|?*\u0000-\u001f\u007f]/u.test(value) && !/[. ]$/.test(value) &&
    !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(value)
}

function safePath(path: string): boolean {
  return path.length <= 512 && path.split('/').every(portableName)
}

function skillRoot(path: string): string | undefined {
  if (path === 'SKILL.md') return ''
  const parts = path.split('/')
  if (parts.at(-1) !== 'SKILL.md') return
  if (parts.length === 2 || (parts.length >= 3 && parts[0] === 'skills')) return parts.slice(0, -1).join('/')
}

function resource(path: string): boolean {
  const lower = path.toLowerCase()
  return !lower.split('/').some(part => ['hooks', 'scripts', 'node_modules', 'agents'].includes(part)) &&
    /\.(?:md|txt|json|ya?ml|csv|png|jpe?g|gif|webp|svg)$/.test(lower)
}

function license(path: string): boolean {
  return /^(?:license|licence|copying)(?:\.(?:md|txt))?$/i.test(path)
}

function limited(size: number, limit: number): void {
  if (size > limit) throw new PluginError('too-large')
}

async function boundedBody(response: Response, limit: number): Promise<Buffer> {
  const reader = response.body?.getReader()
  if (!reader) throw new PluginError('source-unavailable')
  let bytes = 0
  const chunks: Uint8Array[] = []
  try {
    limited(Number(response.headers.get('content-length')), limit)
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) return Buffer.concat(chunks, bytes)
      bytes += chunk.value.byteLength
      limited(bytes, limit)
      chunks.push(chunk.value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

async function githubRead(url: string, signal: AbortSignal, limit = MAX_FILE_BYTES): Promise<Buffer> {
  return await remoteRead(url, signal, limit, 'application/vnd.github+json')
}

async function remoteRead(url: string, signal: AbortSignal, limit: number, accept: string): Promise<Buffer> {
  const response = await fetch(url, {
    redirect: 'error',
    signal,
    headers: { 'user-agent': 'Verboo-Code-Desktop', accept },
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new PluginError('source-unavailable')
  }
  return await boundedBody(response, limit)
}

function parseNpmSpec(input: string): { name: string; versionOrTag: string } {
  const spec = input.trim().replace(/^npm:/, '')
  const delimiter = spec.lastIndexOf('@')
  const name = delimiter > 0 ? spec.slice(0, delimiter) : spec
  const versionOrTag = delimiter > 0 ? spec.slice(delimiter + 1) : 'latest'
  if (name.length > 214 || !npmName.test(name) || !npmSelector.test(versionOrTag)) {
    throw new PluginError('invalid-source')
  }
  return { name, versionOrTag }
}

const npmManifest = z.object({
  name: z.string(),
  version: z.string().regex(npmSelector),
  dist: z.object({ tarball: z.url(), integrity: z.string() }),
})

function npmFiles(archive: Buffer, signal: AbortSignal): Promise<SourceFile[]> {
  let decoded: Buffer
  try {
    decoded = gunzipSync(archive, { maxOutputLength: MAX_ARCHIVE_BYTES })
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === 'ERR_BUFFER_TOO_LARGE') throw new PluginError('too-large')
    throw new PluginError('source-unavailable')
  }
  return new Promise((resolve, reject) => {
    const files: SourceFile[] = []
    let entries = 0
    let rejected = false
    const parser = new Parser({
      strict: true,
      onReadEntry(entry) {
        const path = entry.path.startsWith('package/') ? entry.path.slice('package/'.length) : ''
        entries += 1
        if (entries > 6000 || signal.aborted) {
          rejected = true
          reject(new PluginError(signal.aborted ? 'source-unavailable' : 'too-large'))
        }
        if (rejected || (entry.type !== 'File' && entry.type !== 'OldFile') ||
          !safePath(path) || (!resource(path) && !license(path))) {
          entry.resume()
          return
        }
        // Oversized unrelated package files are skipped by the shared
        // snapshot filter. Reject only if the file belongs to a selected skill.
        if (entry.size > MAX_FILE_BYTES) {
          files.push({ path, size: entry.size })
          entry.resume()
          return
        }
        const chunks: Buffer[] = []
        entry.on('data', (chunk: Buffer) => { chunks.push(chunk) })
        entry.on('end', () => {
          const data = Buffer.concat(chunks)
          files.push({ path, size: data.length, read: () => Promise.resolve(data) })
        })
        entry.resume()
      },
    })
    parser.on('error', reject)
    parser.on('end', () => { resolve(files) })
    parser.end(decoded)
  })
}

async function npmSource(spec: string, signal: AbortSignal): Promise<SourceSnapshot> {
  const { name, versionOrTag } = parseNpmSpec(spec)
  const metadata = await remoteRead(
    `${NPM_ORIGIN}/${encodeURIComponent(name)}/${encodeURIComponent(versionOrTag)}`, signal, MAX_TREE_BYTES, 'application/json',
  )
  const manifest = npmManifest.parse(JSON.parse(metadata.toString('utf8')))
  const tarball = new URL(manifest.dist.tarball)
  if (manifest.name !== name || tarball.origin !== NPM_ORIGIN || tarball.username || tarball.password ||
    tarball.search || tarball.hash || !tarball.pathname.startsWith(`/${name}/-/`) || !tarball.pathname.endsWith('.tgz')) {
    throw new PluginError('source-unavailable')
  }
  const archive = await remoteRead(tarball.href, signal, MAX_PACKAGE_BYTES, 'application/octet-stream')
  const integrity = 'sha512-' + createHash('sha512').update(archive).digest('base64')
  if (!manifest.dist.integrity.split(/\s+/).includes(integrity)) throw new PluginError('integrity-mismatch')
  signal.throwIfAborted()
  return {
    title: name,
    source: `npm:${name}`,
    version: manifest.version,
    key: `npm:${name}`,
    files: await npmFiles(archive, signal),
  }
}

const commitSchema = z.object({ sha: z.string().regex(sha), commit: z.object({ tree: z.object({ sha: z.string().regex(sha) }) }) })
const treeSchema = z.object({
  truncated: z.boolean(),
  tree: z.array(z.object({ path: z.string(), type: z.string(), mode: z.string(), size: z.number().int().nonnegative().optional() })),
})

function parseGitHub(raw: string): { owner: string; repo: string; ref?: string; subtree: string } {
  if (raw.length > 512) throw new PluginError('invalid-source')
  const url = URL.parse(raw.trim())
  if (url?.origin !== 'https://github.com' || url.username || url.password || url.search || url.hash) {
    throw new PluginError('invalid-source')
  }
  let segments
  try {
    segments = url.pathname.replace(/^\/|\/$/g, '').split('/').map(decodeURIComponent)
  } catch {
    throw new PluginError('invalid-source')
  }
  const [owner, repository, operation, ref, ...subtree] = segments
  const repo = repository?.replace(/\.git$/i, '')
  if (!owner || !repo || !bareName.test(owner) || !bareName.test(repo) || owner === '.' || owner === '..' || repo === '.' || repo === '..') {
    throw new PluginError('invalid-source')
  }
  if (operation === undefined) return { owner, repo, subtree: '' }
  if ((operation !== 'tree' && operation !== 'commit') || !ref || !portableName(ref) ||
    (operation === 'commit' && (!sha.test(ref) || subtree.length > 0)) || !subtree.every(portableName)) {
    throw new PluginError('invalid-source')
  }
  return { owner, repo, ref, subtree: subtree.join('/') }
}

async function githubSource(url: string, signal: AbortSignal, trusted?: PinnedGitHubSource): Promise<SourceSnapshot> {
  const { owner, repo, ref, subtree } = parseGitHub(url)
  const api = `https://api.github.com/repos/${owner}/${repo}`
  // HEAD resolves the repository default branch. Raw files are fetched only
  // after resolving the immutable commit and excluding links and gitlinks.
  const commit = commitSchema.parse(JSON.parse((await githubRead(
    `${api}/commits/${encodeURIComponent(trusted?.commit ?? ref ?? 'HEAD')}`, signal, MAX_TREE_BYTES,
  )).toString('utf8')))
  if (trusted && commit.sha !== trusted.commit) throw new PluginError('source-unavailable')
  const tree = treeSchema.parse(JSON.parse((await githubRead(
    `${api}/git/trees/${commit.commit.tree.sha}?recursive=1`, signal, MAX_TREE_BYTES,
  )).toString('utf8')))
  if (tree.truncated) throw new PluginError('too-large')
  const prefix = subtree === '' ? '' : subtree + '/'
  const source = `https://github.com/${owner}/${repo}`
  const files: SourceFile[] = []
  for (const entry of tree.tree) {
    if (entry.type !== 'blob' || (entry.mode !== '100644' && entry.mode !== '100755') ||
      !entry.path.startsWith(prefix) || !safePath(entry.path)) continue
    files.push({
      path: entry.path.slice(prefix.length),
      ...(entry.size === undefined ? {} : { size: entry.size }),
      read: fileSignal => githubRead(
        `https://raw.githubusercontent.com/${owner}/${repo}/${commit.sha}/${entry.path.split('/').map(encodeURIComponent).join('/')}`,
        fileSignal,
      ),
    })
  }
  return {
    title: trusted?.title ?? (subtree ? basename(subtree) : repo),
    source: subtree ? `${source}/tree/${commit.sha}/${subtree.split('/').map(encodeURIComponent).join('/')}` : source,
    key: `github:${owner.toLowerCase()}/${repo.toLowerCase()}/${subtree}`,
    revision: commit.sha,
    files,
    ...(trusted?.skills === undefined ? {} : { selectedSkills: trusted.skills }),
  }
}

async function enumerateLocal(root: string, signal: AbortSignal): Promise<SourceFile[]> {
  const files: SourceFile[] = []
  let visited = 0
  const walk = async (path: string, depth: number): Promise<void> => {
    if (depth > 8) return
    const absolute = join(root, path)
    if ((await lstat(absolute)).isSymbolicLink()) return
    for (const entry of await readdir(absolute, { withFileTypes: true })) {
      signal.throwIfAborted()
      visited += 1
      limited(visited, 6000)
      if (!portableName(entry.name)) continue
      const child = path ? `${path}/${entry.name}` : entry.name
      if (!safePath(child)) continue
      if (entry.isDirectory()) {
        if (!['hooks', 'scripts', 'node_modules', 'agents'].includes(entry.name.toLowerCase())) await walk(child, depth + 1)
        continue
      }
      if (!entry.isFile() || (!resource(child) && !license(child))) continue
      files.push({
        path: child,
        read: async (fileSignal) => {
          const target = join(root, child)
          const canonical = await realpath(target)
          if (relative(root, canonical) !== relative(root, target)) throw new PluginError('source-unavailable')
          const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
          try {
            const info = await handle.stat()
            if (!info.isFile()) throw new PluginError('source-unavailable')
            limited(info.size, MAX_FILE_BYTES)
            const data = Buffer.alloc(info.size + 1)
            let bytes = 0
            while (bytes < data.length) {
              fileSignal.throwIfAborted()
              const { bytesRead } = await handle.read(data, bytes, data.length - bytes, bytes)
              if (!bytesRead) return data.subarray(0, bytes)
              bytes += bytesRead
            }
            throw new PluginError('source-unavailable')
          } finally {
            await handle.close()
          }
        },
      })
    }
  }
  await walk('', 0)
  return files
}

async function folderSource(path: string, signal: AbortSignal): Promise<SourceSnapshot> {
  if (path.length > 4096 || !isAbsolute(path) || path.includes('\0')) throw new PluginError('invalid-source')
  const root = await realpath(path)
  if (basename(root) === '' || !(await lstat(root)).isDirectory()) throw new PluginError('invalid-source')
  return { title: basename(root), source: root, key: `folder:${root}`, files: await enumerateLocal(root, signal) }
}

/**
 * Resolve a source and capture its validated skills and companion files.
 * @param input - The plugin source to inspect.
 * @param signal - Cancellation for network and filesystem reads.
 * @returns The files and metadata associated with the reviewed source revision.
 */
export async function inspectPlugin(input: PluginSource, signal: AbortSignal): Promise<PluginSnapshot> {
  let from: SourceSnapshot
  if (input.kind === 'catalog') {
    const entry = catalog.find(candidate => candidate.id === input.id)
    if (entry === undefined) throw new PluginError('invalid-source')
    if (entry.kind === 'mcp') throw new PluginError('no-skills')
    if (entry.kind === 'github') from = await githubSource(entry.url, signal, entry)
    else if (entry.kind === 'adapted') {
      const document = Buffer.from(`---
name: ${entry.id}
description: ${entry.title} workflow adapted for Verboo Code.
---

${entry.instructions}
`)
      from = {
        title: entry.title, source: entry.url, key: `catalog:${entry.id}`, version: entry.version,
        files: [{ path: 'SKILL.md', size: document.byteLength, read: () => Promise.resolve(document) }],
      }
    } else {
      from = await npmSource(`${entry.packageName}@${entry.version}`, signal)
      if (from.version !== entry.version) throw new PluginError('source-unavailable')
    }
  } else if (input.kind === 'npm') from = await npmSource(input.spec, signal)
  else if (input.kind === 'github') from = await githubSource(input.url, signal)
  else from = await folderSource(input.path, signal)
  const definitions = from.files.flatMap((file) => {
    const root = skillRoot(file.path)
    return root !== undefined && (from.selectedSkills === undefined || from.selectedSkills.some(name => root === `skills/${name}`))
      ? [{ file, root }]
      : []
  })
  limited(definitions.length, MAX_SKILLS)
  const skills: PluginSnapshot['skills'] = []
  const files = new Map<string, Buffer>()
  const paths = new Set<string>()
  const names = new Set<string>()
  let bytes = 0
  const read = async (file: SourceFile) => {
    if (file.read === undefined) throw new PluginError('too-large')
    limited(file.size ?? 0, MAX_FILE_BYTES)
    const result = await file.read(signal)
    bytes += result.byteLength
    limited(bytes, MAX_PACKAGE_BYTES)
    return result
  }
  const add = (path: string, data: Buffer) => {
    const folded = path.toLowerCase()
    if (paths.has(folded)) throw new PluginError('invalid-source')
    paths.add(folded)
    limited(paths.size, MAX_FILES)
    files.set(path, data)
  }
  for (const { file, root } of definitions.sort((left, right) => left.file.path.localeCompare(right.file.path))) {
    const raw = await read(file)
    let parsed
    try {
      parsed = parseSkillDocument(text.decode(raw))
    } catch {
      continue
    }
    if (!parsed?.invocation.userInvocable || !parsed.content || !portableName(parsed.name) || parsed.name === 'plugin') continue
    if (names.has(parsed.name)) throw new PluginError('duplicate-skill')
    names.add(parsed.name)
    skills.push({ name: parsed.name, description: parsed.description.slice(0, 1024) })
    add(`skills/${parsed.name}/SKILL.md`, raw)
    const prefix = root === '' ? '' : root + '/'
    for (const sibling of from.files) {
      if (!sibling.path.startsWith(prefix) || sibling.path === file.path) continue
      const relativePath = sibling.path.slice(prefix.length)
      if (skillRoot(relativePath) !== undefined || !resource(relativePath) ||
        (root === '' && relativePath.startsWith('skills/'))) continue
      add(`skills/${parsed.name}/${relativePath}`, await read(sibling))
    }
  }
  if (skills.length === 0 || (from.selectedSkills && skills.length !== from.selectedSkills.length)) throw new PluginError('no-skills')
  for (const file of from.files.filter(file => license(file.path))) add(file.path, await read(file))
  return {
    title: from.title,
    source: from.source,
    key: from.key,
    ...(from.revision === undefined ? {} : { revision: from.revision }),
    ...(from.version === undefined ? {} : { version: from.version }),
    skills,
    files,
  }
}
