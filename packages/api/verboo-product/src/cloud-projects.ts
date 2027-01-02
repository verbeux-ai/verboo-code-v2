/** Which side of the cloud mode each project of this computer works on. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { scheduleTaskSchema } from '@deepseek-ai/dsh-schedule'
import type { ScheduleId, ScheduleStoredTask } from '@deepseek-ai/dsh-schedule/client'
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

/** A schedule that left this computer with its project, or that must still leave a server. */
export interface CloudSchedule {
  readonly server: string
  /** Project of the task here, and its folder on that server. */
  readonly path: string
  readonly directory: string
  /**
   * `going` until the server has the task, `there` while it does, and `returning` once the server may have let go of it.
   * With `left`, only the server still has to forget it.
   */
  readonly phase: 'going' | 'there' | 'returning' | 'left'
  /** Latest known state, with the folders of this computer. */
  readonly task: ScheduleStoredTask
}

/** Apart from the projects, so that an application from before this feature leaves it alone. */
const schedules = defineDomain({
  name: 'cloud_schedules',
  version: 1,
  tables: {
    /** Server of each conversation that started there and was shown here once. */
    welcomed: domainTable<SessionId, string>(z.string()),
    held: domainTable<string, CloudSchedule>(z.object({
      server: z.string(),
      path: z.string(),
      directory: z.string(),
      phase: z.enum(['going', 'there', 'returning', 'left']),
      task: scheduleTaskSchema,
    })),
  },
})

/** Something of this computer that a server may still have. */
export interface CloudLoan {
  /** Names this computer to that server. */
  readonly id: string
  /** Epoch milliseconds at which it ends by itself, or after which nobody tries to take it back. */
  readonly until: number
}

/** What a computer lends: its ChatGPT account, its MCP servers and its skills. */
export type CloudLoanKind = 'account' | 'mcp' | 'skills'

/** How long a server that does not answer is asked to give something back. One that was ended lost everything anyway. */
const LENT_MS = 30 * 24 * 60 * 60 * 1_000

const loanSchema = z.object({ id: z.uuid(), until: z.number() })

/** Apart from the projects, for the same reason as the schedules. */
const accounts = defineDomain({
  name: 'cloud_accounts',
  version: 1,
  tables: { loans: domainTable<string, CloudLoan>(loanSchema) },
})

/** Apart from the accounts, which an application from before this feature already stores. */
const lentTools = defineDomain({
  name: 'cloud_tools',
  version: 1,
  tables: { mcp: domainTable<string, CloudLoan>(loanSchema), skills: domainTable<string, CloudLoan>(loanSchema) },
})

const WINDOWS_PATH = /^(?:[a-z]:|\\)\\/i
/**
 * Name a file under one folder as the same file under another.
 * @param file - absolute path.
 * @param from - folder that has it.
 * @param to - the same folder on the other side.
 * @returns the path there, or undefined for a file outside the folder.
 */
export function moved(file: string, from: string, to: string): string | undefined {
  const rest = file.slice(from.length)
  if (!file.startsWith(from) || rest !== '' && !/^[\\/]/.test(rest)) return undefined
  return to + (WINDOWS_PATH.test(from) ? rest.replaceAll('\\', '/') : WINDOWS_PATH.test(to) ? rest.replaceAll('/', '\\') : rest)
}

/** Durable choices behind the cloud mode, keyed by the local path of each project. */
export class CloudProjects {
  private constructor(
    private readonly domain: Domain<typeof spec>,
    private readonly held: Domain<typeof schedules>,
    private readonly lent: Domain<typeof accounts>,
    private readonly tools: Domain<typeof lentTools>,
  ) {}

  /**
   * Open the stored choices.
   * @param ctx - Host context with storage.
   * @returns the choices; `close` releases them.
   */
  static async open(ctx: Context): Promise<CloudProjects> {
    const { storageDomain } = ctx
    return new CloudProjects(
      await storageDomain.open(spec), await storageDomain.open(schedules), await storageDomain.open(accounts),
      await storageDomain.open(lentTools),
    )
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

  /**
   * Remember that a conversation of a server is shown here, so that deleting it here is final.
   * @param id - conversation identity.
   * @param server - where it started.
   */
  async welcome(id: SessionId, server: string): Promise<void> {
    await this.held.table('welcomed').put(id, server)
  }

  /**
   * Tell whether a conversation that started on a server was ever shown here.
   * @param id - conversation identity.
   * @returns true from then on, even once it is deleted.
   */
  welcomed(id: SessionId): boolean {
    return this.held.table('welcomed').get(id) !== undefined
  }

  /**
   * Find the project that a folder of this computer belongs to.
   * @param file - absolute path here.
   * @returns the local path of the innermost project used in the cloud, or undefined outside all of them.
   */
  around(file: string): string | undefined {
    return this.all().map(([path]) => path).filter(path => moved(file, path, '') !== undefined)
      .sort((left, right) => right.length - left.length)[0]
  }

  /**
   * Find the project that a folder of a server belongs to.
   * @param server - the server.
   * @param directory - absolute path there.
   * @returns the local path of the innermost project with its files around that folder, or undefined outside all of them.
   */
  across(server: string, directory: string): string | undefined {
    return this.all().filter(([, project]) => project.server === server && project.directory !== undefined
      && moved(directory, project.directory, '') !== undefined)
      .sort(([, left], [, right]) => String(right.directory).length - String(left.directory).length)[0]?.[0]
  }

  /**
   * List the schedules that left this computer, and those that a server must still forget.
   * @returns each one with where it is.
   */
  schedules(): readonly CloudSchedule[] {
    return [...this.held.table('held').entries()].map(([, one]) => one)
  }

  /**
   * Read what this computer keeps about one schedule of a server.
   * @param server - the server.
   * @param id - task identity.
   * @returns the record, or undefined when that server has nothing to do with it.
   */
  schedule(server: string, id: ScheduleId): CloudSchedule | undefined {
    return this.held.table('held').get(`${server} ${id}`)
  }

  /**
   * Keep the latest state of a schedule, before anything is asked of its server.
   * @param schedule - replacement record.
   */
  async keepSchedule(schedule: CloudSchedule): Promise<void> {
    await this.held.table('held').put(`${schedule.server} ${schedule.task.record.id}`, schedule)
  }

  /**
   * Forget a schedule that is stored here again, or nowhere.
   * @param schedule - record to remove.
   */
  async forgetSchedule(schedule: CloudSchedule): Promise<void> {
    await this.held.table('held').delete(`${schedule.server} ${schedule.task.record.id}`)
  }

  private loansOf(kind: CloudLoanKind) {
    return kind === 'account' ? this.lent.table('loans') : this.tools.table(kind)
  }

  /**
   * List the servers that may have something of this computer.
   * @returns each loan with its kind and its server.
   */
  loans(): readonly (readonly [CloudLoanKind, string, CloudLoan])[] {
    return (['account', 'mcp', 'skills'] as const).flatMap(kind =>
      [...this.loansOf(kind).entries()].map(([server, loan]) => [kind, server, loan] as const))
  }

  /**
   * Read what a server may have.
   * @param kind - what was lent.
   * @param server - the server.
   * @returns the loan, or undefined when there is nothing to take back.
   */
  loan(kind: CloudLoanKind, server: string): CloudLoan | undefined {
    return this.loansOf(kind).get(server)
  }

  /**
   * Remember that a server is about to receive something.
   * @param kind - what is lent.
   * @param server - the server.
   * @param until - when it ends by itself, in epoch milliseconds.
   * @returns the name of this computer for that server.
   */
  async lend(kind: CloudLoanKind, server: string, until = Date.now() + LENT_MS): Promise<string> {
    const { id } = this.loan(kind, server) ?? { id: randomUUID() }
    await this.loansOf(kind).put(server, { id, until })
    return id
  }

  /**
   * Forget what a server gave back, or what ended.
   * @param kind - what was lent.
   * @param server - the server.
   */
  async endLoan(kind: CloudLoanKind, server: string): Promise<void> {
    await this.loansOf(kind).delete(server)
  }

  /** Release the storage. */
  async close(): Promise<void> {
    await this.domain.close()
    await this.held.close()
    await this.lent.close()
    await this.tools.close()
  }
}
