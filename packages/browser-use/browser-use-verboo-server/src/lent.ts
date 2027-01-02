/** Uses the MCP servers and the skills that the user's computers lend to this server. @module */
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { FsError } from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-mcp-manager'
import type { SkillCandidate, SkillDefinition, SkillLookupOptions, SkillProviderObservation } from '@deepseek-ai/dsh-skill'
import { parseSkillDocument } from '@deepseek-ai/dsh-skill-filesystem'
import { z } from 'zod'
import { pause } from './pause.ts'
import type { BaseSystem, LentSkills, LentTools } from './server.ts'

/** The base system may install the program of a server before its first answer. */
const STARTUP_MS = 5 * 60_000
const CALL_MS = 60_000
const PROVIDER = 'verboo-computers'

/** The list beside the folders. Programs of the user can write there too. */
const manifest = z.object({ skills: z.array(z.object({
  name: z.string(),
  description: z.string(),
  whenToUse: z.string().optional(),
  rank: z.number(),
  invocation: z.object({ modelInvocable: z.boolean(), userInvocable: z.boolean() }),
  folder: z.string().regex(/^[\w-]+$/u),
  /** Folder of the only project that has it. */
  project: z.string().optional(),
})) })

type Manifest = z.infer<typeof manifest>['skills']

/** Offers the skills of every folder, each to the conversations of its project. */
class LentSkillCatalog {
  private folders: readonly LentSkills[] = []
  /** Lists that were read, by folder and revision. */
  private readonly read = new Map<string, Promise<Manifest>>()

  constructor(private readonly ctx: Context, private readonly invalidate: () => void) {}

  replace(folders: readonly LentSkills[]): void {
    if (JSON.stringify(folders) === JSON.stringify(this.folders)) return
    this.folders = folders
    this.read.clear()
    this.invalidate()
  }

  async list({ cwd, projectPath }: SkillLookupOptions): Promise<SkillProviderObservation> {
    const candidates: SkillCandidate[] = []
    let complete = true
    for (const folder of this.folders) {
      try {
        for (const { folder: name, project, whenToUse, ...skill } of await this.manifest(folder)) {
          if (project !== undefined && project !== projectPath && cwd !== project && cwd?.startsWith(`${project}/`) !== true) continue
          const directory = join(folder.folder, name)
          candidates.push({
            ...skill, ...whenToUse === undefined ? {} : { whenToUse }, provider: PROVIDER, source: PROVIDER, locator: directory,
            path: join(directory, 'SKILL.md'), resourceBase: { kind: 'directory', path: directory },
          })
        }
      } catch (error) {
        complete = false
        this.ctx.logger.warn(`verboo server: the skills of ${folder.folder} could not be read: ${String(error)}`)
      }
    }
    return { candidates, complete }
  }

  async get({ invocation, locator, name }: SkillCandidate, { signal }: SkillLookupOptions): Promise<SkillDefinition | undefined> {
    const directory = locator as string
    const path = join(directory, 'SKILL.md')
    try {
      const document = parseSkillDocument(await this.text(path, signal))
      if (document?.name !== name) return undefined
      return { ...document, path, invocation, provider: PROVIDER, source: PROVIDER, resourceBase: { kind: 'directory', path: directory } }
    } catch (error) {
      if (error instanceof FsError && error.code === 'FS_NOT_FOUND') return undefined
      throw error
    }
  }

  private manifest({ folder, revision }: LentSkills): Promise<Manifest> {
    const key = `${folder}\n${revision}`
    let reading = this.read.get(key)
    if (reading === undefined) {
      reading = this.text(join(folder, 'skills.json')).then(text => manifest.parse(JSON.parse(text)).skills)
      this.read.set(key, reading)
      // The next lookup tries again.
      reading.catch(() => { this.read.delete(key) })
    }
    return reading
  }

  /** Read through the customer environment, which decides what a link there leads to. */
  private async text(path: string, signal?: AbortSignal): Promise<string> {
    return await this.ctx.fs.readText(await this.ctx.fs.resolve(path), signal)
  }
}

/**
 * Connect to the lent MCP servers and offer the lent skills, and follow every change of both.
 * @param ctx - Engine context with a file system of the customer environment.
 * @param server - Connection to the base system.
 */
export function useLoans(ctx: Context, server: BaseSystem): void {
  ctx.inject(['mcpManager', 'skills'], (scoped) => {
    const stopped = new AbortController()
    const { signal } = stopped
    let catalog!: LentSkillCatalog
    scoped.skills.registerProvider(({ invalidate }) => {
      catalog = new LentSkillCatalog(ctx, invalidate)
      return { name: PROVIDER, list: options => catalog.list(options), get: (candidate, options) => catalog.get(candidate, options) }
    })
    const connected = new Map<string, { readonly edition: number; readonly end: () => void }>()

    const connect = (servers: LentTools['servers']): void => {
      const wanted = new Map(servers.map(({ name, edition }) => [name, edition]))
      for (const [name, { edition, end }] of connected) {
        if (wanted.get(name) === edition) continue
        end()
        connected.delete(name)
      }
      for (const [name, edition] of wanted) {
        if (connected.has(name)) continue
        try {
          const end = scoped.mcpManager.register(name, {
            transport: 'streamable-http', url: server.toolsOf(name), headers: {}, command: '', args: [], env: {}, cwd: '',
            toolCallTimeoutMs: CALL_MS, startupTimeoutMs: STARTUP_MS,
          })
          connected.set(name, { edition, end })
        } catch (error) {
          ctx.logger.warn(`verboo server: the MCP server ${JSON.stringify(name)} could not be used: ${String(error)}`)
        }
      }
    }

    const listen = async (): Promise<void> => {
      let known = ''
      for (;;) {
        try {
          const { revision, servers, skills } = await server.lent(known, signal)
          known = revision
          connect(servers)
          catalog.replace(skills)
        } catch {
          if (signal.aborted) return
          // The base system restarts.
          await pause(signal)
        }
      }
    }

    scoped.effect(() => {
      const listening = listen()
      return async () => {
        stopped.abort()
        await listening
      }
    })
  })
}
