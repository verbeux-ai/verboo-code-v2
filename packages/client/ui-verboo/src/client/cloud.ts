/** Where each project works: this computer or one of the account's servers. */
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { deepEqualJson } from '@deepseek-ai/dsh-util-values'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  CloudAbsence, CloudConflictChoice, CloudEngineState, CloudPlace, CloudPlaces, CloudServer, CloudServerId, CloudSwitch, CloudSwitchOptions,
} from '@deepseek-ai/dsh-api-verboo-product/types'

/** A project that the user chose a side for. */
export interface CloudProject {
  readonly path: string
  readonly title: string
  /** Conversation of the project that was open then, or null. */
  readonly sessionId: SessionId | null
}

type ServerState = CloudEngineState | 'connecting'

/** Something only the user can decide, or needs to know. */
export type CloudQuestion =
  /** The latest command about the files may have been refused. */
  | { readonly kind: 'details'; readonly failed?: boolean }
  /** What a change in progress is doing. It ends with the change. The latest command about the files may have been refused. */
  | { readonly kind: 'change'; readonly server: CloudServerId | null; readonly failed?: boolean }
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

/** What the window shows about one project. */
export interface CloudSnapshot {
  /** The account has an active server, or the project still has to return from one. */
  readonly offered: boolean
  readonly servers: readonly Pick<CloudServer, 'id' | 'name' | 'status'>[]
  readonly place: CloudPlace | null
  /** Server that this project goes to unless another one is chosen, or null when the account has none. */
  readonly next: CloudServerId | null
  /** What the server of this project, or the one it goes to, is doing. */
  readonly state: ServerState
  readonly change: CloudChange | null
}

/** The open question, with what the window knows about its project. */
export interface CloudQuestioned extends CloudSnapshot {
  readonly asked: { readonly project: CloudProject; readonly question: CloudQuestion } | null
}

/** Host operations behind the choice. None of them rejects. */
export interface CloudApi {
  switch(
    this: void, path: string, session: SessionId | null, server: CloudServerId | null, how: CloudSwitchOptions, signal: AbortSignal,
  ): Promise<CloudSwitch>
  /** Turn on a server that is off. */
  start(this: void, server: CloudServerId): Promise<boolean>
  resolve(this: void, path: string, file: string, keep: CloudConflictChoice): Promise<readonly string[] | null>
  restore(this: void, path: string): Promise<boolean>
  allowSecrets(this: void, path: string, secrets: boolean): Promise<boolean>
  /** Stop taking a project to a server. */
  abandon(this: void, path: string): Promise<void>
  /** Name a project. */
  titleOf(this: void, path: string): string
  /**
   * Open the conversation, or a new one of the project, with a request for the assistant to join the two versions of a file. False when it
   * was not written.
   */
  join(this: void, project: CloudProject, file: string, copies: readonly string[]): Promise<boolean>
}

/** Servers that can work now or after a command of the user. */
const usable = new Set<CloudServer['status']>(['running', 'stopped', 'reinstalling', 'suspended', 'unknown'])
/** Servers that take a project as soon as the user asks. */
const inviting = new Set<CloudServer['status']>(['running', 'stopped'])
/** States that end by themselves. */
const passing = new Set<ServerState>(['connecting', 'preparing', 'starting', 'reinstalling', 'ready'])
/** States of a server where nothing works. */
const asleep = new Set<ServerState>(['server_stopped', 'server_suspended'])
/** States of a server that was just told to turn on. */
const off = new Set<ServerState>(['server_stopped', 'server_unreachable'])
const none: CloudPlaces = { available: false, projects: [], servers: [], absence: null }

type Asked = NonNullable<CloudQuestioned['asked']>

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

/** Follows where projects work and carries out what the user decides about each one. */
export class CloudMode {
  /** The question that the window shows. */
  readonly state = createSnapshotStore<CloudQuestioned>({
    offered: false, servers: [], place: null, next: null, state: 'connecting', change: null, asked: null,
  })
  /** A server can take a project, and every listed one works on this computer. */
  readonly unused = createSnapshotStore(false)
  /** A server of the account can take projects, now or once the user turns it on. */
  get offered(): boolean { return this.places.available && this.able().length > 0 }

  /** What conversations on servers did while no application was open, until it was seen. */
  readonly absence = createSnapshotStore<CloudAbsence | null>(null)
  private readonly projects = new Map<string, SnapshotStore<CloudSnapshot>>()
  private places = none
  private listed: ReadonlySet<string> = new Set()
  private servers: CloudSnapshot['servers'] = []
  private open: Pick<CloudProject, 'path'> & { readonly sessionId: SessionId } | null = null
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
    if (!deepEqualJson(this.absence.getSnapshot(), places.absence)) this.absence.set(places.absence)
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
   * Adopt the projects that the sidebar lists. A project that was removed there may still have a side.
   * @param paths - project paths on this computer.
   */
  readonly list = (paths: readonly string[]): void => {
    this.listed = new Set(paths)
    this.publish()
  }

  /**
   * Adopt the focused conversation, which changes side at once with its project.
   * @param open - the conversation with the path of its project, or null when it has none.
   */
  readonly focus = (open: CloudMode['open']): void => {
    this.open = open
  }

  /**
   * Follow one project.
   * @param path - project path on this computer.
   * @returns what the window shows about it, the same source for the same path.
   */
  readonly of = (path: string): SnapshotStore<CloudSnapshot> => {
    let store = this.projects.get(path)
    if (store === undefined) this.projects.set(path, store = createSnapshotStore(this.snapshotOf(path)))
    return store
  }

  /**
   * Change the side of a project, unless it is already changing. The user first chooses among several servers.
   * @param path - project path on this computer.
   */
  readonly toggle = (path: string): void => {
    const place = this.placeOf(path)
    const server = this.serverFor(place)
    if (this.changes.has(path) || place === undefined && this.able().length > 1) this.details(path)
    else if (place?.away === true) this.go(this.projectOf(path), null)
    else if (server !== undefined) this.go(this.projectOf(path), server)
  }

  /**
   * List the projects that have a folder on a server.
   * @param server - owned server.
   * @returns their names, with the folder of each one.
   */
  readonly projectsOn = (server: CloudServerId): readonly { readonly directory: string; readonly title: string }[] =>
    this.places.projects.flatMap(({ path, server: place, directory }) =>
      place !== server || directory === null ? [] : [{ directory, title: this.api.titleOf(path) }])

  /**
   * Show the server and the files of a project, or what a change in progress is doing.
   * @param path - project path on this computer.
   */
  readonly details = (path: string): void => {
    const running = this.changes.get(path)
    if (running === undefined) this.ask(this.projectOf(path), { kind: 'details' })
    else this.tell(this.projectOf(path), running)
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
      if (now?.project.path === project.path && (now.question.kind === 'details' || now.question.kind === 'change')) this.dismiss()
      const written = await this.api.join(project, file, copies)
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- disposed while the conversation opened.
      if (written || this.disposed) return
    }
    this.refuse(project)
  }

  /** Fill again the side of the project shown that lost its files, and continue the change that it stopped. */
  readonly restore = async (): Promise<void> => {
    const asked = this.command()
    if (asked === undefined) return
    const { project, question } = asked
    const started = await this.api.restore(project.path)
    if (this.disposed) return
    if (!started) {
      if (question.kind === 'files') this.ask(project, { kind: 'failed', server: question.server })
      else this.refuse(project)
    } else if (question.kind === 'files' && this.questions[0] === asked) this.decide(question.server)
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
    if (!this.disposed && !applied) this.refuse(project)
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
      if (!going || this.continued.has(path) || !this.servers.some(one => one.id === server)) continue
      // The Host remembers the conversation that was open when it began.
      this.go({ path, title: this.api.titleOf(path), sessionId: null }, server)
    }
  }

  private projectOf(path: string): CloudProject {
    return { path, title: this.api.titleOf(path), sessionId: this.open?.path === path ? this.open.sessionId : null }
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

  private able(): CloudSnapshot['servers'] {
    return this.servers.filter(one => one.status !== 'suspended')
  }

  /** A project keeps its server. Another one goes where projects already work. */
  private serverFor(place: CloudPlace | undefined): CloudServerId | undefined {
    const { servers } = this
    const able = this.able()
    const used = this.places.projects.map(one => one.server)
    return (servers.find(one => one.id === place?.server) ?? able.find(one => used.includes(one.id)) ?? able[0] ?? servers[0])?.id
  }

  private async run(project: CloudProject, running: Running, how: CloudSwitchOptions): Promise<void> {
    const { server, control: { signal } } = running
    let question: CloudQuestion | undefined
    const ending = this.ending.get(project.path)
    if (ending !== undefined) await ending
    for (;;) {
      if (signal.aborted) return
      const result = await this.api.switch(project.path, project.sessionId, server, how, signal)
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- aborted while the Host was asked.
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
      question = this.questionOf(server, result, running.started || this.placeOf(project.path)?.going === true)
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
    const told = this.questions.some(one => one.project.path === project.path && one.question.kind === 'change')
    // Whoever follows the project to the server is told that it arrived.
    if (question === undefined && told && server !== null) question = { kind: 'details' }
    if (question !== undefined) this.ask(project, question)
    else {
      this.questions = this.questions.filter(one => one.project.path !== project.path || one.question.kind !== 'change')
      this.publish()
    }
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
    if (asked === undefined) return undefined
    const { project, question } = asked
    if (question.kind === 'details' && question.failed === true) this.ask(project, { kind: 'details' })
    if (question.kind === 'change' && question.failed === true) this.ask(project, { kind: 'change', server: question.server })
    return this.questions[0]
  }

  /** Tell that the Host refused a command about the files, without hiding a change in progress. */
  private refuse(project: CloudProject): void {
    const running = this.changes.get(project.path)
    this.ask(project, running === undefined ? { kind: 'details', failed: true } : { kind: 'change', server: running.server, failed: true })
  }

  private close(): Asked | undefined {
    const [asked, ...rest] = this.questions
    this.questions = rest
    return asked
  }

  private snapshotOf(path: string | undefined): CloudSnapshot {
    const { servers } = this
    const place = this.placeOf(path) ?? null
    const running = path === undefined ? undefined : this.changes.get(path)
    const change = running === undefined ? null
      : { server: running.server, waiting: running.waiting, copied: running.copied, started: running.started }
    const offered = place?.away === true || change !== null || this.able().length > 0
    return {
      offered: this.places.available && offered, servers, place, next: this.serverFor(place ?? undefined) ?? null, change,
      state: this.stateOf(change?.server ?? place?.server),
    }
  }

  private publish(): void {
    for (const [path, store] of this.projects) {
      const next = this.snapshotOf(path)
      // A copy reports many times a second, and only its own project has something new to show.
      if (!deepEqualJson(store.getSnapshot(), next)) store.set(next)
    }
    const asked = this.questions[0] ?? null
    this.state.set({ ...this.snapshotOf(asked?.project.path), asked })
    this.unused.set(this.places.available && this.servers.some(one => inviting.has(one.status)) && this.listed.size > 0
      && this.changes.size === 0 && !this.places.projects.some(one => (one.away || one.going) && this.listed.has(one.path)))
  }
}
