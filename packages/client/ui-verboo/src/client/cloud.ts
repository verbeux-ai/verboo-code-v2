/** Where the project of the focused conversation works: this computer or one of the account's servers. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  CloudConflictChoice, CloudEngineState, CloudPlace, CloudPlaces, CloudServer, CloudServerId, CloudSwitch, CloudSwitchOptions,
} from '@deepseek-ai/dsh-api-verboo-product/types'

/** The project of the focused conversation. */
export interface CloudProject {
  readonly path: string
  readonly title: string
  readonly sessionId: SessionId
}

type ServerState = CloudEngineState | 'connecting'

/** Something only the user can decide, or needs to know. */
export type CloudQuestion =
  /** The latest command about the files may have been refused. */
  | { readonly kind: 'details'; readonly failed?: boolean }
  /** What a change in progress is doing. It ends with the change. */
  | { readonly kind: 'change'; readonly server: CloudServerId | null }
  | { readonly kind: 'secrets'; readonly server: CloudServerId; readonly files: readonly string[] }
  /**
   * `server` does not answer, which can be the one being left. With `to` null the project is returning, and can continue here from what
   * was copied.
   */
  | { readonly kind: 'unreachable'; readonly server: CloudServerId; readonly state: ServerState; readonly to: CloudServerId | null }
  | { readonly kind: 'files'; readonly server: CloudServerId | null; readonly reason: Extract<CloudSwitch, { outcome: 'files' }>['reason'] }
  | { readonly kind: 'failed'; readonly server: CloudServerId | null }

/** A change of side in progress. */
export interface CloudChange {
  /** Server the project goes to, or null when it returns. */
  readonly server: CloudServerId | null
  /** Work in progress has to end first. */
  readonly waiting: boolean
  /** Highest percentage of the project copied so far. Files saved during the copy do not lower it. */
  readonly copied: number
  /** The server was off and was told to turn on. */
  readonly started: boolean
}

/** What the window shows about the project of the focused conversation. */
export interface CloudSnapshot {
  readonly available: boolean
  readonly servers: readonly Pick<CloudServer, 'id' | 'name' | 'status'>[]
  readonly project: CloudProject | null
  readonly place: CloudPlace | null
  /** What the server of this project, or the one it goes to, is doing. */
  readonly state: ServerState
  readonly change: CloudChange | null
  readonly asked: { readonly project: CloudProject; readonly question: CloudQuestion } | null
}

/** Host operations behind the choice. None of them rejects. */
export interface CloudApi {
  switch(this: void, session: SessionId, server: CloudServerId | null, how: CloudSwitchOptions, signal: AbortSignal): Promise<CloudSwitch>
  /** Turn on a server that is off. */
  start(this: void, server: CloudServerId): Promise<boolean>
  resolve(this: void, path: string, file: string, keep: CloudConflictChoice): Promise<readonly string[] | null>
  restore(this: void, path: string): Promise<boolean>
  allowSecrets(this: void, path: string, secrets: boolean): Promise<boolean>
  /** Stop taking a project to a server. */
  abandon(this: void, path: string): Promise<void>
  /** Name a project whose conversation may not be open. */
  titleOf(this: void, path: string): string
  /** Open the conversation with a request for the assistant to join the two versions of a file. False when it was not written. */
  join(this: void, session: SessionId, file: string, copies: readonly string[]): boolean
}

/** Servers that can work now or after a command of the user. */
const usable = new Set<CloudServer['status']>(['running', 'stopped', 'reinstalling', 'suspended', 'unknown'])
/** States that end by themselves. */
const passing = new Set<ServerState>(['connecting', 'preparing', 'starting', 'reinstalling', 'ready'])
/** States of a server where nothing works. */
const asleep = new Set<ServerState>(['server_stopped', 'server_suspended'])
/** States of a server that was just told to turn on. */
const off = new Set<ServerState>(['server_stopped', 'server_unreachable'])
const none: CloudPlaces = { available: false, projects: [], servers: [] }

type Asked = NonNullable<CloudSnapshot['asked']>

interface Running {
  readonly server: CloudServerId | null
  waiting: boolean
  /** When the work in progress began to hold it. */
  since: number
  /** The user already saw what it is doing. */
  told: boolean
  copied: number
  started: boolean
  readonly control: AbortController
}

/**
 * Tell how much of a whole project is already on the side being filled.
 * @param place - where the project works.
 * @returns whole percentage, or undefined when nothing is being copied.
 */
export function copiedPercent(place: CloudPlace | null): number | undefined {
  const files = place?.files
  if (files?.state !== 'working' || files.allFiles === 0) return undefined
  const current = files.expected > 0 ? files.received / files.expected : 0
  return Math.min(100, Math.floor((files.files + current) / files.allFiles * 100))
}

/** Follows the focused project and carries out what the user decides about it. Other projects keep their own side. */
export class CloudMode {
  /** What the window shows. */
  readonly state = createSnapshotStore<CloudSnapshot>({
    available: false, servers: [], project: null, place: null, state: 'connecting', change: null, asked: null,
  })
  private places = none
  private servers: CloudSnapshot['servers'] = []
  private project: CloudProject | null = null
  /** Open questions, at most one for each project. The first is shown. */
  private questions: readonly Asked[] = []
  private readonly changes = new Map<string, Running>()
  /** Projects whose change of side this page began or continued. */
  private readonly continued = new Set<string>()
  /** Changes that the Host is still ending, before which another one of the same project would be ended too. */
  private readonly ending = new Map<string, Promise<void>>()
  private disposed = false

  /**
   * @param api - Host operations.
   * @param retryMs - wait between attempts while a server prepares itself or work ends.
   * @param askMs - how long work in progress may hold a change before the user is asked about it.
   */
  constructor(private readonly api: CloudApi, private readonly retryMs: number, private readonly askMs: number) {}

  /**
   * Adopt where projects work and what their servers are doing.
   * @param places - latest report of the Host.
   */
  readonly place = (places: CloudPlaces): void => {
    this.places = places
    for (const place of places.projects) {
      const running = this.changes.get(place.path)
      if (running !== undefined) running.copied = Math.max(running.copied, copiedPercent(place) ?? 0)
    }
    this.resume()
    this.publish()
  }

  /**
   * Adopt the servers of the account.
   * @param servers - latest list, or null before it was read.
   */
  readonly own = (servers: readonly CloudServer[] | null): void => {
    this.servers = (servers ?? []).filter(one => usable.has(one.status)).map(({ id, name, status }) => ({ id, name, status }))
    this.resume()
    this.publish()
  }

  /**
   * Follow another conversation.
   * @param project - its project, or null when it has none.
   */
  readonly focus = (project: CloudProject | null): void => {
    const last = this.project
    if (project?.path === last?.path && project?.title === last?.title && project?.sessionId === last?.sessionId) return
    this.project = project
    this.publish()
  }

  /** Change side, or show what a change in progress is doing. */
  readonly toggle = (): void => {
    const cloud = this.state.getSnapshot()
    const { project, place } = cloud
    if (project === null) return
    const running = this.changes.get(project.path)
    if (running !== undefined) this.tell(project, running)
    else if (place?.away === true) this.go(project, null)
    else {
      const server = this.serverFor(cloud)
      if (server !== undefined) this.go(project, server)
    }
  }

  /** Show the server and the files of the project. */
  readonly details = (): void => {
    if (this.project !== null) this.ask(this.project, { kind: 'details' })
  }

  /** Leave the open question. The project stays where it is. */
  readonly dismiss = (): void => {
    this.close()
    this.publish()
  }

  /**
   * Take the project of the open question to a server, or bring it back.
   * @param server - destination, or null for this computer.
   * @param how - what the user decided.
   */
  readonly decide = (server: CloudServerId | null, how: CloudSwitchOptions = {}): void => {
    const asked = this.close()
    if (asked !== undefined) this.go(asked.project, server, how)
  }

  /** Give up the change that is shown, with its copy. */
  readonly abandon = (): void => {
    const asked = this.close()
    if (asked === undefined) return
    const { path } = asked.project
    this.cancel(path)
    const end = this.api.abandon(path).finally(() => { if (this.ending.get(path) === end) this.ending.delete(path) })
    this.ending.set(path, end)
  }

  /**
   * Decide one conflict of the project shown.
   * @param file - file that both sides changed.
   * @param keep - version that stays; with both, the assistant is asked to join them.
   */
  readonly resolve = async (file: string, keep: CloudConflictChoice): Promise<void> => {
    const asked = this.command()
    if (asked === undefined) return
    const { project } = asked
    const copies = await this.api.resolve(project.path, file, keep)
    if (this.disposed || copies?.length === 0) return
    if (copies !== null) {
      const now = this.questions[0]
      if (now?.project === project && now.question.kind === 'details') this.dismiss()
      if (this.api.join(project.sessionId, file, copies)) return
    }
    this.ask(project, { kind: 'details', failed: true })
  }

  /** Fill again the side of the project shown that lost its files, and continue the change that it stopped. */
  readonly restore = async (): Promise<void> => {
    const asked = this.command()
    if (asked === undefined) return
    const { project, question } = asked
    const started = await this.api.restore(project.path)
    if (this.disposed) return
    if (!started) this.ask(project, question.kind === 'files' ? { kind: 'failed', server: question.server } : { kind: 'details', failed: true })
    else if (question.kind === 'files' && this.questions[0] === asked) this.decide(question.server)
  }

  /**
   * Decide whether files with keys and passwords of the project shown go too.
   * @param secrets - the decision.
   */
  readonly allowSecrets = async (secrets: boolean): Promise<void> => {
    const asked = this.command()
    if (asked === undefined) return
    const { project } = asked
    const applied = await this.api.allowSecrets(project.path, secrets)
    if (!this.disposed && !applied) this.ask(project, { kind: 'details', failed: true })
  }

  /** Forget every change and question: the account left, and nothing answers for its servers. */
  readonly leave = (): void => {
    this.stop()
    this.publish()
  }

  /** Stop waiting. What the Host already began is finished there. */
  dispose(): void {
    this.disposed = true
    this.stop()
  }

  private stop(): void {
    for (const { control } of this.changes.values()) control.abort()
    this.changes.clear()
    this.continued.clear()
    this.questions = []
  }

  /** Continue what an earlier page or run of the application began, once its server is known to be of this account. */
  private resume(): void {
    for (const { path, server, going } of this.places.projects) {
      if (going === null || this.continued.has(path) || !this.servers.some(one => one.id === server)) continue
      this.go({ path, title: this.api.titleOf(path), sessionId: going }, server)
    }
  }

  /**
   * Record whether a change waits for work in progress. Some work never ends, such as a development server, so the user
   * is asked once after a while.
   */
  private wait(project: CloudProject, running: Running, waiting: boolean): void {
    if (waiting && !running.waiting) running.since = Date.now()
    running.waiting = waiting
    const open = this.questions.some(one => one.project.path === project.path)
    if (waiting && !running.told && !open && Date.now() - running.since >= this.askMs) this.tell(project, running)
    this.publish()
  }

  private tell(project: CloudProject, running: Running): void {
    running.told = true
    this.ask(project, { kind: 'change', server: running.server })
  }

  private go(project: CloudProject, server: CloudServerId | null, how: CloudSwitchOptions = {}): void {
    this.cancel(project.path)
    const running: Running = { server, waiting: false, since: 0, told: false, copied: 0, started: false, control: new AbortController() }
    this.changes.set(project.path, running)
    this.continued.add(project.path)
    this.publish()
    void this.run(project, running, how)
  }

  private cancel(path: string): void {
    this.changes.get(path)?.control.abort()
    this.changes.delete(path)
    this.publish()
  }

  /** A project keeps its server. Another one goes where projects already work. */
  private serverFor({ place, servers }: CloudSnapshot): CloudServerId | undefined {
    const able = servers.filter(one => one.status !== 'suspended')
    const used = this.places.projects.map(one => one.server)
    return (servers.find(one => one.id === place?.server) ?? able.find(one => used.includes(one.id)) ?? able[0] ?? servers[0])?.id
  }

  private async run(project: CloudProject, running: Running, how: CloudSwitchOptions): Promise<void> {
    const { server, control: { signal } } = running
    let question: CloudQuestion | undefined
    const ending = this.ending.get(project.path)
    if (ending !== undefined) await ending
    for (;;) {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- aborted while the last change ended, or between attempts.
      if (signal.aborted) return
      const result = await this.api.switch(project.sessionId, server, how, signal)
      if (signal.aborted) return
      if (result.outcome === 'unreachable') {
        if (result.server !== server && asleep.has(result.state) && how.copied !== true) {
          // Nothing works there, so the copy is where the project stopped. Anything missing comes when the server is on again.
          how = { ...how, copied: true }
          continue
        }
        if (result.server === server && result.state === 'server_stopped' && !running.started) {
          this.wait(project, running, false)
          running.started = await this.api.start(server)
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- aborted while the server was asked.
          if (signal.aborted) return
          if (!running.started) {
            question = { kind: 'failed', server }
            break
          }
        }
      }
      this.wait(project, running, result.outcome === 'working')
      question = this.questionOf(server, result, running.started || this.placeOf(project.path)?.going != null)
      if (question !== undefined || result.outcome === 'done') break
      await new Promise<void>((resolve) => {
        const end = () => {
          clearTimeout(timer)
          signal.removeEventListener('abort', end)
          resolve()
        }
        const timer = setTimeout(end, this.retryMs)
        signal.addEventListener('abort', end)
      })
    }
    this.changes.delete(project.path)
    this.questions = this.questions.filter(one => one.project.path !== project.path || one.question.kind !== 'change')
    if (question === undefined) this.publish()
    else this.ask(project, question)
  }

  /**
   * What stops a change, or undefined when it is done or only needs time. A server that is `expected` was told to turn on, or already
   * received files, so its silence ends by itself.
   */
  private questionOf(server: CloudServerId | null, result: CloudSwitch, expected: boolean): CloudQuestion | undefined {
    switch (result.outcome) {
      case 'done':
      case 'working': return undefined
      case 'secrets': return { kind: 'secrets', server: server as CloudServerId, files: result.files }
      case 'files': return { kind: 'files', server, reason: result.reason }
      case 'failed': return { kind: 'failed', server }
      case 'unreachable': {
        const { server: silent, state } = result
        if (server !== null && (passing.has(state) || expected && silent === server && off.has(state))) return undefined
        return { kind: 'unreachable', server: silent, state, to: server }
      }
    }
  }

  private placeOf(path: string | undefined): CloudPlace | undefined {
    return this.places.projects.find(one => one.path === path)
  }

  private stateOf(server: CloudServerId | null | undefined): ServerState {
    return this.places.servers.find(one => one.id === server)?.state ?? 'connecting'
  }

  private ask(project: CloudProject, question: CloudQuestion): void {
    const asked: Asked = { project, question }
    const index = this.questions.findIndex(one => one.project.path === project.path)
    this.questions = index < 0 ? [...this.questions, asked] : this.questions.with(index, asked)
    this.publish()
  }

  /** Find the question that a command belongs to, and forget that the last command was refused. */
  private command(): Asked | undefined {
    const asked = this.questions[0]
    if (asked?.question.kind === 'details' && asked.question.failed === true) this.ask(asked.project, { kind: 'details' })
    return this.questions[0]
  }

  private close(): Asked | undefined {
    const [asked, ...rest] = this.questions
    this.questions = rest
    return asked
  }

  private publish(): void {
    const { project, servers } = this
    const asked = this.questions[0] ?? null
    const shown = asked?.project ?? project
    const place = this.placeOf(shown?.path) ?? null
    const running = shown === null ? undefined : this.changes.get(shown.path)
    const change = running === undefined ? null
      : { server: running.server, waiting: running.waiting, copied: running.copied, started: running.started }
    this.state.set({
      available: this.places.available, servers, project: shown, place, change, asked,
      state: this.stateOf(change?.server ?? place?.server),
    })
  }
}
