/** Controls the program that keeps the files of projects the same on this computer and on their servers. */
import { spawn, type ChildProcessByStdio } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import type { CloudConflictChoice, CloudFilesState } from './types.ts'

/** Longest wait for the program to save its state before it is ended. */
const LEAVE_MS = 10_000

const state = z.object({
  project: z.string(),
  state: z.enum(['connecting', 'working', 'same', 'emptied', 'missing']),
  side: z.enum(['computer', 'server']).optional(),
  step: z.enum(['checking', 'sending', 'receiving', 'saving']).optional(),
  files: z.number().default(0),
  allFiles: z.number().default(0),
  size: z.number().default(0),
  copied: z.number().default(0),
  path: z.string().optional(),
  received: z.number().default(0),
  expected: z.number().default(0),
  conflicts: z.array(z.object({ path: z.string(), computer: z.enum(['changed', 'deleted']), server: z.enum(['changed', 'deleted']) })),
  problems: z.array(z.object({
    path: z.string(), side: z.enum(['computer', 'server']), reason: z.enum(['full', 'permission', 'link', 'unsupported', 'failed']),
  })),
  more: z.number().default(0),
})
const line = z.union([
  z.object({ projects: z.array(state) }),
  z.object({ need: z.number(), server: z.string(), rejected: z.boolean().default(false) }),
  z.object({
    id: z.number(), error: z.string().optional(), directory: z.string().optional(), secrets: z.array(z.string()).default([]),
    copies: z.array(z.string()).default([]),
  }),
])
type Answer = Extract<z.infer<typeof line>, { id: number }>

/** Why the program could not do what was asked. */
export class CloudFilesError extends Error {
  /** @param reason - fixed reason of the program, or `stopped` when it ended. */
  constructor(readonly reason: string) {
    super(`cloud files: ${reason}`)
  }
}

/** How to reach a server for one connection. */
export interface CloudFilesAccess { address: string; fingerprint: string; session: string }

/** What this controller needs from the rest of the cloud mode. */
export interface CloudFilesOptions {
  /** Executable of this computer. */
  readonly program: string
  /** Folder that only this program uses. */
  readonly data: string
  /** Answers how to reach a server now, or undefined while it does not answer. */
  access(this: void, server: string, rejected: boolean): Promise<CloudFilesAccess | undefined>
  /** The state of a project changed. */
  changed(this: void): void
  warn(this: void, error: unknown): void
}

/** What to keep the same, and where. */
export interface CloudFilesProject {
  readonly identity: string
  readonly root: string
  readonly server: string
  /** Folder it should have there; another one is chosen when it is taken. */
  readonly name: string
  /** Whether files with keys and passwords go too. */
  readonly secrets: boolean
}

interface Running {
  readonly child: ChildProcessByStdio<Writable, Readable, null>
  readonly waiting: Map<number, { resolve: (answer: Answer) => void; reject: (error: Error) => void }>
  readonly ended: Promise<void>
}

/** Starts the program with the first project and keeps it while this Host runs. */
export class CloudFiles {
  private running: Running | undefined
  private last = 0
  private closed = false
  private states: ReadonlyMap<string, CloudFilesState> = new Map()

  /** @param options - executable, folder and access to servers. */
  constructor(private readonly options: CloudFilesOptions) {}

  /**
   * Read how a project is doing.
   * @param identity - project identity.
   * @returns its latest state, or undefined before the first one.
   */
  stateOf(identity: string): CloudFilesState | undefined {
    return this.states.get(identity)
  }

  /**
   * Keep a project the same on both sides from now on.
   * @param project - folder of this computer and its server.
   * @returns its folder there.
   */
  async keep(project: CloudFilesProject): Promise<string> {
    const { identity, ...rest } = project
    return (await this.ask('keep', identity, rest)).directory as string
  }

  /**
   * Copy every change made until now, in both directions.
   * @param identity - project identity.
   * @param patient - goes on by itself whenever the server answers again, until the copy is paused.
   */
  async flush(identity: string, patient = false): Promise<void> {
    await this.ask('flush', identity, patient ? { patient } : {})
  }

  /**
   * Stop copying a project until it is kept again. What each side already received stays there.
   * @param identity - project identity.
   */
  async pause(identity: string): Promise<void> {
    await this.ask('pause', identity)
  }

  /**
   * Give the commits and branches of one side to the other, once their files are the same.
   * @param identity - project identity.
   * @param from - side that was in use.
   */
  async commits(identity: string, from: 'computer' | 'server'): Promise<void> {
    await this.ask('git', identity, { from })
  }

  /**
   * Fill again the side that lost its files.
   * @param identity - project identity.
   */
  async restore(identity: string): Promise<void> {
    await this.ask('restore', identity)
  }

  /**
   * Decide one conflict. The other version is moved away, not erased.
   * @param identity - project identity.
   * @param path - conflict as the state names it.
   * @param keep - side whose version stays, or both.
   * @returns the names given to the versions of the server when both stay.
   */
  async resolve(identity: string, path: string, keep: CloudConflictChoice): Promise<readonly string[]> {
    return (await this.ask('resolve', identity, { path, keep })).copies
  }

  /**
   * Find files with keys and passwords.
   * @param identity - project identity.
   * @param root - folder of this computer.
   * @returns the first of them, relative to the folder.
   */
  async secrets(identity: string, root: string): Promise<readonly string[]> {
    return (await this.ask('secrets', identity, { root })).secrets
  }

  /**
   * End the connections of a server that stopped answering, except the ones that still copy.
   * @param server - server identity.
   * @param all - ends those too.
   */
  cut(server: string, all = false): void {
    if (this.running !== undefined) this.write(this.running, { do: 'cut', server, ...all ? { all } : {} })
  }

  /** Stop. What was not copied yet is copied the next time. */
  async close(): Promise<void> {
    this.closed = true
    const { running } = this
    if (running === undefined) return
    running.child.stdin.end()
    const timer = setTimeout(() => { running.child.kill('SIGKILL') }, LEAVE_MS)
    await running.ended
    clearTimeout(timer)
  }

  private ask(action: string, project: string, rest: object = {}): Promise<Answer> {
    const running = this.start()
    const id = ++this.last
    return new Promise<Answer>((resolve, reject) => {
      running.waiting.set(id, { resolve, reject })
      this.write(running, { id, do: action, project, ...rest })
    }).then((answer) => {
      if (answer.error !== undefined) throw new CloudFilesError(answer.error)
      return answer
    })
  }

  private write({ child }: Running, value: object): void {
    child.stdin.write(`${JSON.stringify(value)}\n`)
  }

  private start(): Running {
    if (this.running !== undefined) return this.running
    if (this.closed) throw new CloudFilesError('stopped')
    const env: Record<string, string> = { MUTAGEN_DATA_DIRECTORY: this.options.data }
    for (const name of ['HOME', 'PATH', 'TMPDIR', 'SystemRoot', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA']) {
      const value = process.env[name]
      if (value !== undefined) env[name] = value
    }
    const child = spawn(this.options.program, ['host'], { env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
    const waiting: Running['waiting'] = new Map()
    const end = Promise.withResolvers<void>()
    const running: Running = { child, waiting, ended: end.promise }
    const over = () => {
      if (this.running !== running) return
      this.running = undefined
      this.states = new Map()
      for (const { reject } of waiting.values()) reject(new CloudFilesError('stopped'))
      if (!this.closed) this.options.changed()
      end.resolve()
    }
    child.once('error', (error) => {
      this.options.warn(error)
      over()
    })
    child.once('close', over)
    // The reason why it ended is told by the end itself.
    child.stdin.on('error', () => undefined)
    createInterface({ input: child.stdout }).on('line', (text) => {
      try {
        this.heard(running, text)
      } catch (error) {
        // What it says cannot be trusted anymore. The next request starts it again.
        this.options.warn(error)
        child.kill()
      }
    })
    this.running = running
    return running
  }

  private heard(running: Running, text: string): void {
    const message = line.parse(JSON.parse(text))
    if ('projects' in message) {
      this.states = new Map(message.projects.map(({ project, ...rest }) => [project, rest]))
      this.options.changed()
    } else if ('need' in message) {
      void this.options.access(message.server, message.rejected).catch(() => undefined).then((access) => {
        this.write(running, { do: 'access', need: message.need, access })
      })
    } else {
      running.waiting.get(message.id)?.resolve(message)
      running.waiting.delete(message.id)
    }
  }
}
