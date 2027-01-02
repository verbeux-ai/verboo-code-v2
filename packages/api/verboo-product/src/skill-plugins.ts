/** Desktop-owned storage and registry provider for imported skill bundles. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-app-boot'
import { isSkillName, type SkillCandidate, type SkillDefinition, type SkillLookupOptions } from '@deepseek-ai/dsh-skill'
import { parseSkillDocument } from '@deepseek-ai/dsh-skill-filesystem'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { z } from 'zod'
import type { LocalSkill } from './cloud-skills.ts'
import { inspectPlugin, PluginError, portableName, type PluginSnapshot } from './plugin-sources.ts'
import type { InstalledPlugin, PluginPreview, PluginResult, PluginScope, PluginSource } from './plugin-types.ts'

const MAX_INSTALLED = 64
const PREVIEW_TTL = 10 * 60_000
const MAX_PREVIEWS = 4
const installationId = /^[0-9a-f]{64}$/
const scopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('profile') }),
  z.object({ kind: z.literal('project'), workspaceId: z.uuid() }),
])
const manifestSchema = z.object({
  id: z.string().regex(installationId),
  title: z.string().min(1).max(4096),
  source: z.string().min(1).max(4096),
  revision: z.string().regex(/^[0-9a-f]{40}$/).optional(),
  version: z.string().min(1).max(128).optional(),
  scope: scopeSchema,
  skills: z.array(z.object({
    name: z.string().refine(isSkillName).refine(portableName),
    description: z.string().max(1024),
  })).min(1).max(48),
})
const onDemand = { modelInvocable: false, userInvocable: true }
const provider = 'verboo-plugins'
/** A skill of one project comes before those of the user, and one for every project after them. */
const RANKS = { project: 250, profile: 550 } as const

function isAbsent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
}

interface PreviewEntry {
  snapshot: PluginSnapshot
  expiresAt: number
}

interface SkillLocator {
  installation: string
  name: string
}

/** Store reviewed plugin bundles and expose visible skills to the skill registry. */
export class VerbooSkillPlugins {
  private readonly previews = new Map<string, PreviewEntry>()
  private installations?: Promise<Map<string, InstalledPlugin>>
  private mutation: Promise<unknown> = Promise.resolve()
  private invalidate!: () => void

  constructor(private readonly ctx: Context) {
    ctx.skills.registerProvider((control) => {
      this.invalidate = control.invalidate
      return {
        name: provider,
        list: options => this.candidates(options),
        get: (candidate, options) => this.load(candidate, options),
      }
    })
  }

  private get root(): string {
    return join(this.ctx.profileContext.dir, 'verboo-plugins')
  }

  private async readInstallations(): Promise<Map<string, InstalledPlugin>> {
    const rows = new Map<string, InstalledPlugin>()
    let entries
    try {
      entries = await readdir(this.root, { withFileTypes: true })
    } catch (error) {
      if (isAbsent(error)) return rows
      throw error
    }
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (!entry.isDirectory() || !installationId.test(entry.name)) continue
      try {
        const parsed = manifestSchema.parse(JSON.parse(await readFile(join(this.root, entry.name, 'plugin.json'), 'utf8')))
        if (parsed.id !== entry.name) continue
        const { revision, version, ...row } = parsed
        rows.set(entry.name, { ...row, ...(revision === undefined ? {} : { revision }), ...(version === undefined ? {} : { version }) })
      } catch {
        this.ctx.logger.warn('Verboo Plugins: ignored an unreadable installation')
      }
    }
    return rows
  }

  private async rows(): Promise<Map<string, InstalledPlugin>> {
    this.installations ??= this.readInstallations().catch((error: unknown) => {
      delete this.installations
      throw error
    })
    return await this.installations
  }

  private async result<T>(work: () => Promise<T>, fallback: 'source-unavailable' | 'storage-error'): Promise<PluginResult<T>> {
    try {
      return { ok: true, value: await work() }
    } catch (error) {
      return { ok: false, code: error instanceof PluginError ? error.code : fallback }
    }
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.mutation.then(work, work)
    this.mutation = run
    return run
  }

  /**
   * Read the installations in this profile.
   * @returns The installed bundles or a storage error.
   */
  list(): Promise<PluginResult<InstalledPlugin[]>> {
    return this.result(async () => [...(await this.rows()).values()], 'storage-error')
  }

  /**
   * List every installed skill where it is on this disk, for a server that receives a copy.
   * @returns the skills with the project that has them, unless every project does.
   */
  async installed(): Promise<LocalSkill[]> {
    return [...(await this.rows()).values()].flatMap(({ id, scope, skills }) => {
      const project = scope.kind === 'project' ? this.ctx.workspaceRegistry.get(WorkspaceId(scope.workspaceId))?.path : undefined
      if (scope.kind === 'project' && project === undefined) return []
      return skills.map(({ name }) => ({
        path: join(this.root, id, 'skills', name), rank: RANKS[scope.kind], onDemand: true, ...project === undefined ? {} : { project },
      }))
    })
  }

  /**
   * Capture a source revision for review.
   * @param input - The source to inspect.
   * @param caller - Cancellation from the caller.
   * @returns Display metadata and a temporary installation token, or a source error.
   */
  preview(input: PluginSource, caller: AbortSignal): Promise<PluginResult<PluginPreview>> {
    return this.result(async () => {
      const signal = AbortSignal.any([caller, AbortSignal.timeout(45_000)])
      const { key, files, ...details } = await inspectPlugin(input, signal)
      signal.throwIfAborted()
      const token = randomUUID()
      const now = Date.now()
      for (const [id, entry] of this.previews) {
        if (entry.expiresAt <= now) this.previews.delete(id)
      }
      if (this.previews.size >= MAX_PREVIEWS) {
        for (const oldest of this.previews.keys()) {
          this.previews.delete(oldest)
          break
        }
      }
      this.previews.set(token, { snapshot: { key, files, ...details }, expiresAt: now + PREVIEW_TTL })
      return { ...details, token }
    }, 'source-unavailable')
  }

  /**
   * Install the exact bundle captured during review.
   * @param token - The token returned by inspection.
   * @param requestedScope - Where the installed skills should be visible.
   * @returns The created installation or an installation error.
   */
  install(token: string, requestedScope: PluginScope): Promise<PluginResult<InstalledPlugin>> {
    return this.result(() => this.serial(async () => {
      const entry = this.previews.get(token)
      if (!entry || entry.expiresAt <= Date.now()) {
        this.previews.delete(token)
        throw new PluginError('preview-expired')
      }
      const scope = scopeSchema.safeParse(requestedScope)
      if (!scope.success || (scope.data.kind === 'project' && !this.ctx.workspaceRegistry.get(WorkspaceId(scope.data.workspaceId)))) {
        throw new PluginError('project-unavailable')
      }
      const { key, files, ...details } = entry.snapshot
      const id = createHash('sha256').update(JSON.stringify([key, scope.data])).digest('hex')
      const rows = await this.rows()
      const existing = rows.get(id)
      if (existing) {
        if ((existing.revision !== undefined && existing.revision === details.revision) ||
          (existing.version !== undefined && existing.version === details.version)) {
          this.previews.delete(token)
          return existing
        }
        throw new PluginError('already-installed')
      }
      if (rows.size >= MAX_INSTALLED) throw new PluginError('plugin-limit')
      const workspaceId = scope.data.kind === 'project' ? scope.data.workspaceId : undefined
      const names = new Set(details.skills.map(skill => skill.name))
      for (const installed of rows.values()) {
        const otherProject = installed.scope.kind === 'project' ? installed.scope.workspaceId : undefined
        if (workspaceId === otherProject && installed.skills.some(skill => names.has(skill.name))) {
          throw new PluginError('duplicate-skill')
        }
      }
      const row: InstalledPlugin = { id, scope: scope.data, ...details }
      await mkdir(this.root, { recursive: true, mode: 0o700 })
      const temporary = await mkdtemp(join(this.root, '.install-'))
      try {
        for (const [path, data] of files) {
          const target = join(temporary, path)
          await mkdir(dirname(target), { recursive: true, mode: 0o700 })
          await writeFile(target, data, { flag: 'wx', mode: 0o600 })
        }
        await writeFile(join(temporary, 'plugin.json'), JSON.stringify(row), { flag: 'wx', mode: 0o600 })
        await rename(temporary, join(this.root, id))
      } finally {
        await rm(temporary, { recursive: true, force: true }).catch(() => {})
      }
      rows.set(id, row)
      this.previews.delete(token)
      this.invalidate()
      return row
    }), 'storage-error')
  }

  /**
   * Remove an installation and invalidate its registered skills.
   * @param id - The installed bundle identifier.
   * @returns Whether removal found an installation, or a storage error.
   */
  remove(id: string): Promise<PluginResult<boolean>> {
    return this.result(() => this.serial(async () => {
      if (!installationId.test(id)) throw new PluginError('invalid-source')
      const rows = await this.rows()
      if (!rows.has(id)) return false
      const pendingRemoval = join(this.root, '.remove-' + randomUUID())
      try {
        await rename(join(this.root, id), pendingRemoval)
      } catch (error) {
        if (!isAbsent(error)) throw error
      }
      rows.delete(id)
      this.invalidate()
      await rm(pendingRemoval, { recursive: true, force: true }).catch(() => {
        this.ctx.logger.warn('Verboo Plugins: could not clean up a removed installation')
      })
      return true
    }), 'storage-error')
  }

  private applies(row: InstalledPlugin, { projectPath }: SkillLookupOptions): boolean {
    if (row.scope.kind === 'profile') return true
    if (projectPath === undefined) return false
    return this.ctx.workspaceRegistry.get(WorkspaceId(row.scope.workspaceId))?.path === projectPath
  }

  private async candidates(options: SkillLookupOptions): Promise<SkillCandidate[]> {
    const rows = await this.rows()
    options.signal?.throwIfAborted()
    return [...rows.values()].sort((a, b) => a.id.localeCompare(b.id)).flatMap((row) => {
      if (!this.applies(row, options)) return []
      return row.skills.map((skill) => {
        const directory = join(this.root, row.id, 'skills', skill.name)
        return {
          ...skill,
          path: join(directory, 'SKILL.md'),
          provider,
          source: provider,
          resourceBase: { kind: 'directory', path: directory },
          invocation: onDemand,
          rank: RANKS[row.scope.kind],
          locator: { installation: row.id, name: skill.name } satisfies SkillLocator,
        }
      })
    })
  }

  private async load(candidate: SkillCandidate, options: SkillLookupOptions): Promise<SkillDefinition | undefined> {
    const location = candidate.locator as SkillLocator
    const row = (await this.rows()).get(location.installation)
    if (!row || !this.applies(row, options) || !row.skills.some(skill => skill.name === location.name)) return
    const directory = join(this.root, row.id, 'skills', location.name)
    const path = join(directory, 'SKILL.md')
    try {
      const parsed = parseSkillDocument(await readFile(path, { encoding: 'utf8', signal: options.signal }))
      if (parsed?.name !== location.name || !parsed.invocation.userInvocable) return
      return { ...parsed, path, source: provider, provider, invocation: onDemand, resourceBase: { kind: 'directory', path: directory } }
    } catch (error) {
      if (!isAbsent(error)) throw error
    }
  }
}
