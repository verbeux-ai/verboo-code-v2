/** Which side of the cloud mode each project of this computer works on. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

const projectRecord = z.object({
  /** Tells this project from another one of the same name, also on another computer. */
  identity: z.uuid(),
  /** Server the project was last used with, which keeps its files the same. */
  server: z.string(),
  /** Directory of the project there, known once its files were copied. */
  directory: z.string().optional(),
  /** Whether files with keys and passwords go too, once the user decided. */
  secrets: z.boolean().optional(),
  /** Whether it works there now, instead of on this computer. */
  away: z.boolean(),
  /** Present while it goes there: the conversation that goes with it once its files were copied, or true without one. */
  going: z.union([z.string().transform(id => brandString<SessionId>(id)), z.literal(true)]).optional(),
  /** The user continued it here from the copy, so a conversation whose server does not answer continues here too. */
  copied: z.literal(true).optional(),
  /** Whether both sides already had the same files once. */
  whole: z.boolean().optional(),
  /** The user gave up the first copy, which waits for another request. */
  stopped: z.boolean().optional(),
})
/** What this computer knows about a project that was used in the cloud. */
export type CloudProject = z.infer<typeof projectRecord>

/** A conversation of which a server may have more than this computer. */
export interface CloudLeft {
  readonly id: SessionId
  readonly server: string
  readonly kept?: SessionId | undefined
  readonly partial?: true | undefined
}

const spec = defineDomain({
  name: 'cloud_projects',
  version: 1,
  tables: {
    projects: domainTable<string, CloudProject>(projectRecord),
    /** Conversations continued here while a server could not say what it had, one record for each server. */
    left: domainTable<string, CloudLeft>(z.object({
      id: z.string().transform(id => brandString<SessionId>(id)),
      server: z.string(),
      /** Conversation of this computer that keeps what the server had. */
      kept: z.string().transform(id => brandString<SessionId>(id)).optional(),
      /** The kept conversation is still being written, and the server has all of it. */
      partial: z.literal(true).optional(),
    })),
  },
})

const WINDOWS_PATH = /^(?:[a-z]:|\\)\\/i
/** Name a file under one folder as the same file under another, or nothing for a file outside it. */
function moved(file: string, from: string, to: string): string | undefined {
  const rest = file.slice(from.length)
  if (!file.startsWith(from) || rest !== '' && !/^[\\/]/.test(rest)) return undefined
  return to + (WINDOWS_PATH.test(from) ? rest.replaceAll('\\', '/') : WINDOWS_PATH.test(to) ? rest.replaceAll('/', '\\') : rest)
}

/** Durable choices behind the cloud mode, keyed by the local path of each project. */
export class CloudProjects {
  private constructor(private readonly domain: Domain<typeof spec>) {}

  /**
   * Open the stored choices.
   * @param ctx - Host context with storage.
   * @returns the choices; `close` releases them.
   */
  static async open(ctx: Context): Promise<CloudProjects> {
    return new CloudProjects(await ctx.storageDomain.open(spec))
  }

  /**
   * List the projects that were used in the cloud.
   * @returns each one with its local path.
   */
  all(): readonly (readonly [string, CloudProject])[] {
    return [...this.domain.table('projects').entries()]
  }

  /**
   * Read one project.
   * @param path - local path.
   * @returns its record, or undefined before its first use in the cloud.
   */
  get(path: string): CloudProject | undefined {
    return this.domain.table('projects').get(path)
  }

  /**
   * Choose the server of a project.
   * @param path - local path.
   * @param server - server it is about to use.
   * @returns the stored record.
   */
  async claim(path: string, server: string): Promise<CloudProject> {
    const known = this.get(path)
    if (known?.server === server) return known
    // Another server knows nothing about the directory of the last one, nor has any of its files.
    const record = { identity: known?.identity ?? randomUUID(), secrets: known?.secrets, server, away: false }
    await this.domain.table('projects').put(path, record)
    return record
  }

  /**
   * Record what became known or was decided about a project.
   * @param path - local path of a claimed project.
   * @param change - new values.
   */
  async update(path: string, change: Partial<Omit<CloudProject, 'identity' | 'server'>>): Promise<void> {
    await this.domain.table('projects').put(path, { ...this.get(path) as CloudProject, ...change })
  }

  /**
   * Name a file as one side does. Both keep a project the same, in folders of their own.
   * @param file - absolute path of either side.
   * @param server - side to name it for, or null for this computer.
   * @param project - local path of the only project to look in, when it is known.
   * @returns the path there, or the same one for a file outside every project.
   */
  named(file: string, server: string | null, project?: string): string {
    for (const [path, { server: of, directory }] of this.all()) {
      if (directory === undefined || project !== undefined && path !== project) continue
      const name = server === null ? moved(file, directory, path) : of === server ? moved(file, path, directory) : undefined
      if (name !== undefined) return name
    }
    return file
  }

  /**
   * List the conversations of which a server may have more than this computer.
   * @returns each one with that server.
   */
  left(): readonly CloudLeft[] {
    return [...this.domain.table('left').entries()].map(([, one]) => one)
  }

  /**
   * Remember that a conversation continued here without a server.
   * @param left - the conversation, the server to ask later and what was already kept of it.
   */
  async leave(left: CloudLeft): Promise<void> {
    await this.domain.table('left').put(`${left.server} ${left.id}`, left)
  }

  /**
   * Forget what a server was still to be asked about a conversation.
   * @param id - conversation identity.
   * @param server - server that answered.
   */
  async settle(id: SessionId, server: string): Promise<void> {
    await this.domain.table('left').delete(`${server} ${id}`)
  }

  /**
   * Find the conversation that already keeps what a server had of another one.
   * @param id - conversation that continued here.
   * @param server - server that had more.
   * @returns the other conversation, or undefined when nothing was completely kept yet.
   */
  keptOf(id: SessionId, server: string): SessionId | undefined {
    const left = this.domain.table('left').get(`${server} ${id}`)
    return left?.partial ? undefined : left?.kept
  }

  /** Release the storage. */
  close(): Promise<void> {
    return this.domain.close()
  }
}
