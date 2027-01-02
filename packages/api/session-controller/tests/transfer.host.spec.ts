/** Two real Hosts pass stored Sessions to each other, and only one of them ever writes a Session. */
import { appendFile, chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, truncate } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import { JobId, JobRegistry } from '@deepseek-ai/dsh-jobs'
import type { JobEvents, JobStatus, JobView } from '@deepseek-ai/dsh-jobs'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionCache from '@deepseek-ai/dsh-session-projection-cache'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { CloudProjects } from '../../verboo-product/src/cloud-projects.ts'
import { CloudSessions } from '../../verboo-product/src/cloud-sessions.ts'
import type { CloudServerId } from '../../verboo-product/src/types.ts'
import { Engine, EngineLink, MemoryFiles } from '../../verboo-product/tests/cloud-fixture.ts'
import type { RemoteRelay } from '@deepseek-ai/dsh-api-gateway'
import { attachmentsIn } from '../src/index.ts'
import type { SessionTransfer } from '../src/index.ts'
import type {
  SessionRequestId, SessionTransferAttachment, SessionTransferBatch, SessionTransferBytes, SessionWireEvent,
} from '../src/types.ts'
import { createSessionTestController } from './test-remote.ts'

vi.mock('../../verboo-product/src/cloud-files.ts', async original => ({
  ...await original<object>(), CloudFiles: (await import('../../verboo-product/tests/cloud-fixture.ts')).MemoryFiles,
}))

const MIB = 1024 * 1024
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC'

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function folder(name: string): Promise<string> {
  const path = await realpath(await mkdtemp(join(tmpdir(), `dsh-transfer-spec-${name}-`)))
  cleanups.push(() => rm(path, { recursive: true, force: true }))
  return path
}

const said = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })

/** Jobs that a test adds and that end as soon as they are killed. */
class ScriptedJobs extends JobRegistry {
  readonly rows: { readonly id: string; readonly owner?: SessionId; status: JobStatus }[] = []
  readonly kills: unknown[][] = []
  readonly events: JobEvents = { subscribe: () => () => {} }

  list(caller?: SessionId): JobView[] {
    return this.rows.filter(({ owner }) => owner === undefined || owner === caller).map(({ id, owner, status }) => ({
      id: JobId(id), kind: 'bash', label: id, ...owner === undefined ? {} : { owner }, status, startedAt: 0,
      output: { total: 0, earliest: 0 },
    }))
  }

  kill(...call: [id: JobId, caller?: SessionId, reason?: string]): 'requested' {
    this.kills.push(call)
    for (const row of this.rows) if (row.id === call[0]) row.status = 'killed'
    return 'requested'
  }

  start(): never { throw new Error('not scripted') }
  get(): never { throw new Error('not scripted') }
  read(): never { throw new Error('not scripted') }
  readAt(): never { throw new Error('not scripted') }
  wait(): never { throw new Error('not scripted') }
  remove(): never { throw new Error('not scripted') }
  attachController(): never { throw new Error('not scripted') }
}

let requests = 0
/** Boot one Host over `home`; booting the same folder again is a restart. */
async function boot(home: string, script: ConstructorParameters<typeof MockAdapter>[0] = []) {
  const ctx = new Context()
  const stop = () => ctx.fiber.dispose()
  cleanups.push(stop)
  await ctx.plugin(TypertRegistry)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root: join(home, 'sessions'), compression: 'none' })
  await ctx.plugin(LocalAttachmentStore, { dshHome: home })
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(home, 'storage') })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(SessionProjectionCache, { writeEveryEvents: 64, writeIntervalMs: 1000 })
  await ctx.plugin(WorkspaceRegistry)
  await mountAgentLoopTestHarness(ctx)
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const controller = await createSessionTestController(ctx, {
    defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }), cwd: home,
  })
  await vi.waitFor(() => { expect(ctx.get('sessionTransfer')).toBeDefined() })
  const project = join(home, 'project')
  await mkdir(project, { recursive: true })
  return {
    ctx, controller, adapter, warn, project, stop, transfer: ctx.sessionTransfer,
    /** A Session whose log is stored: one that says nothing yet leaves no trace. */
    create: async (id: string): Promise<Agent> => {
      const { sessionId } = await controller.create({ sessionId: SessionId(id), cwd: project })
      const agent = ctx.agents.get(sessionId) as Agent
      agent.session.append('todo/write', { todos: [] })
      return agent
    },
    prompt: (sessionId: SessionId, text: string) => controller.prompt({
      requestId: `transfer-${String(requests++)}` as SessionRequestId, sessionId, mode: 'queue', content: [{ type: 'text', text }],
    }, new AbortController().signal),
    /** A Session that lives with its parent `owner`: a subagent unless `meta` says otherwise. */
    delegate: async (owner: Agent, id: string, meta: { origin?: 'subagent' } = { origin: 'subagent' }): Promise<AgentHandle> => {
      const handle = await owner.ctx.agents.create({
        sessionId: SessionId(id), meta: { cwd: project, parentSession: owner.id, ...meta },
        agentOptions: { provider: 'mock', model: 'mock' },
      })
      handle.agent.session.append('todo/write', { todos: [] })
      return handle
    },
    settle: async (id: SessionId) => { await ctx.agents.get(id)?.whenIdle() },
    stored: async (id: SessionId) => {
      await using handle = await ctx.sessionPersistence.open(id, 'read')
      return { events: (await handle.read()).events, inheritedEventCount: handle.inheritedEventCount, header: handle.header }
    },
  }
}

/** Send what `to` lacks of one log. */
async function send(from: SessionTransfer, to: SessionTransfer, id: SessionId, place: string): Promise<number> {
  let offset = await to.count(id) ?? 0
  for (let pages = 1; ; pages += 1) {
    const { header, inheritedEventCount, events, more } = await from.read(id, offset)
    await to.write(id, { header, inheritedEventCount, offset, events, place })
    offset += events.length
    if (!more) return pages
  }
}

describe('Session transfer between two Hosts', () => {
  it('continues a conversation on the other Host and brings it back, with one writer at a time', async () => {
    const laptop = await boot(await folder('laptop'), [textResponse('one'), textResponse('three')])
    const server = await boot(await folder('server'), [textResponse('two')])
    const directory = join(server.project, 'moved')
    const removed = vi.fn()
    laptop.ctx.on('api-session/removed', removed)
    const { id } = await laptop.create('conversation')
    await laptop.prompt(id, 'first')
    await laptop.settle(id)

    await laptop.transfer.hold(id, { place: 'server', moving: 'out' })
    await laptop.transfer.hold(id, { place: 'server', moving: 'opening' })
    expect(laptop.transfer.placeOf(id)).toEqual({ place: 'server', moving: 'opening' })
    await send(laptop.transfer, server.transfer, id, 'laptop')
    await laptop.transfer.mark(id, { place: 'server', directory })
    expect(laptop.transfer.away()).toEqual([[id, { place: 'server', directory }]])
    expect(server.transfer.placeOf(id)).toEqual({ place: 'laptop' })
    await expect(laptop.prompt(id, 'refused')).rejects.toMatchObject({ code: 'session/writer-held' })
    await expect(server.prompt(id, 'refused')).rejects.toMatchObject({ code: 'session/writer-held' })
    await server.transfer.open(id, directory)
    expect(server.ctx.workspaceRegistry.projectPathOf(id)).toBe(directory)
    expect(server.transfer.away()).toEqual([])

    await server.prompt(id, 'second')
    const running = server.ctx.agents.get(id)
    await server.settle(id)
    await server.transfer.open(id, directory)
    expect(server.ctx.agents.get(id)).toBe(running)
    const kept = await laptop.transfer.count(id) as number
    const [here, there] = [await laptop.transfer.describe(id, kept), await server.transfer.describe(id, kept)]
    expect(there?.digest).toBe(here?.digest)
    expect(there?.count).toBeGreaterThan(kept)

    await expect(server.transfer.take(id, 'laptop')).resolves.toEqual([id])
    await expect(server.prompt(id, 'refused')).rejects.toMatchObject({ code: 'session/writer-held' })
    await send(server.transfer, laptop.transfer, id, 'server')
    expect(await laptop.stored(id)).toEqual(await server.stored(id))
    await laptop.transfer.release(id)
    expect(laptop.transfer.placeOf(id)).toBeUndefined()
    await laptop.prompt(id, 'third')
    await laptop.settle(id)
    const heard = JSON.stringify(laptop.adapter.requests.at(-1)?.messages)
    for (const text of ['first', 'one', 'second', 'two', 'third']) expect(heard).toContain(text)
    expect(removed).not.toHaveBeenCalled()
  })

  it('lists and opens what another Host does in a Session that said nothing here, also after a restart without that Host', async () => {
    const home = await folder('laptop')
    const laptop = await boot(home)
    const server = await boot(await folder('server'), [textResponse('done there')])
    const { id } = await laptop.create('silent')
    const { id: blank } = await laptop.create('blank')
    for (const one of [id, blank]) await laptop.transfer.hold(one, { place: 'server', directory: server.project })
    await send(laptop.transfer, server.transfer, id, 'laptop')
    await server.transfer.open(id, server.project)
    await server.prompt(id, 'work')
    await server.settle(id)
    const { header, inheritedEventCount, events } = await server.transfer.read(id, 0)
    const own = await laptop.transfer.count(id) as number
    const end = events.findIndex(({ type }) => type === 'turn/end')
    const bring = (to: typeof laptop, from: number, until?: number) => to.transfer.write(id, {
      header, inheritedEventCount, offset: from, events: events.slice(from, until), place: 'server',
    })
    const listed = async ({ controller }: typeof laptop) => Object.fromEntries(
      (await controller.list({}, new AbortController().signal)).items.map(one => [one.sessionId, one.blank]))
    const opened = async ({ ctx, controller }: typeof laptop) => {
      const interrupted = vi.fn()
      const stop = ctx.on('session/interruption-observed', interrupted)
      try {
        for await (const item of controller.follow({ address: { kind: 'session', sessionId: id } }, new AbortController().signal)) {
          expect(interrupted).not.toHaveBeenCalled()
          return item.type === 'snapshot' ? item.cursor : undefined
        }
        return undefined
      } finally {
        stop()
      }
    }
    await expect(listed(laptop)).resolves.toEqual({ [id]: true, [blank]: true })
    await laptop.transfer.limit(id, id)
    await bring(laptop, own, end)
    await expect(listed(laptop)).resolves.toEqual({ [id]: false, [blank]: true })
    await expect(opened(laptop)).resolves.toBe(end - 1)
    await laptop.stop()

    const again = await boot(home)
    await expect(listed(again)).resolves.toEqual({ [id]: false, [blank]: true })
    await expect(opened(again)).resolves.toBe(end - 1)
    await bring(again, end)
    await expect(opened(again)).resolves.toBe(events.length - 1)
    expect((await again.stored(id)).events.map(({ seq }) => seq)).toEqual(events.map(({ seq }) => seq))
  })

  it('shows a Session whose listed values it could not compare with the log, and compares them again later', async () => {
    const home = await folder('laptop')
    const laptop = await boot(home)
    const { id } = await laptop.create('unread')
    await laptop.transfer.hold(id, { place: 'server' })
    const { header, inheritedEventCount } = await laptop.transfer.read(id, 0)
    const own = await laptop.transfer.count(id) as number
    await laptop.transfer.limit(id, id)
    const write = (type: string, data: SessionWireEvent['data'], offset: number) => laptop.transfer.write(id, {
      header, inheritedEventCount, offset, events: [{ type, seq: offset, time: 1, data }] as never, place: 'server',
    })
    await write('todo/write', { todos: [] }, own)
    const { sessionProjectionCache: cache } = laptop.ctx
    const refresh = vi.spyOn(cache, 'refresh').mockRejectedValue(new Error('the disk is full'))
    const blank = async () => (await laptop.controller.list({}, new AbortController().signal)).items[0]?.blank
    await expect(blank()).resolves.toBe(false)
    await laptop.transfer.release(id)
    expect(laptop.warn).toHaveBeenCalledWith(`session-transfer: what lists show of "${id}" is out of date: Error: the disk is full`)
    refresh.mockRestore()
    const refreshed = vi.spyOn(cache, 'refresh')
    // Nothing was said in it, there or here.
    await expect(blank()).resolves.toBe(true)
    await expect(blank()).resolves.toBe(true)
    expect(refreshed).toHaveBeenCalledOnce()
  })

  it('sends a long log in pages and keeps the boundary a fork inherited', async () => {
    const laptop = await boot(await folder('laptop'), ['one', 'two', 'three'].map(textResponse))
    const server = await boot(await folder('server'))
    const source = await laptop.create('source')
    for (const letter of ['a', 'b', 'c']) {
      await laptop.prompt(source.id, letter.repeat(3 * MIB))
      await laptop.settle(source.id)
    }
    const { sessionId: id } = await laptop.controller.fork({ sessionId: source.id })
    await laptop.transfer.hold(id, { place: 'server' })

    expect(await send(laptop.transfer, server.transfer, id, 'laptop')).toBeGreaterThan(1)
    const [sent, received] = [await laptop.stored(id), await server.stored(id)]
    expect(received).toEqual(sent)
    expect(received.inheritedEventCount).toBeGreaterThan(0)
  })

  it('moves the attachments that events name and refuses bytes that do not match them', async () => {
    const [laptop, server, staging] = [await boot(await folder('laptop')), await boot(await folder('server')), await folder('staging')]
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, staging)
    const data = Buffer.alloc(5 * MIB, 'verboo')
    const image = await laptop.ctx.attachments.saveImage({ data: Buffer.from(PNG, 'base64'), mediaType: 'image/png', name: 'shot.png' })
    const file = await laptop.ctx.attachments.saveFile({ data, name: 'big.bin' })
    const { id, session } = await laptop.create('with-attachments')
    session.append('user/message', createUserMessage({
      content: [{ type: 'image', attachment: image }, { type: 'file', attachment: file }, { type: 'file', attachment: file }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    await laptop.transfer.hold(id, { place: 'server' })
    const refs = attachmentsIn((await laptop.stored(id)).events)
    expect(refs).toEqual([image, file])
    const bare = { attachmentId: 'sha256:bare', bytes: 1 }
    expect(attachmentsIn([null, 'text', { deep: [bare] }])).toEqual([bare])

    const copy = async (ref: SessionTransferAttachment, change = (part: SessionTransferBytes) => part): Promise<number> => {
      for (let offset = 0, parts = 1; ; parts += 1) {
        const part = await laptop.transfer.bytes(ref, offset)
        await server.transfer.store(ref, change(part))
        offset += Buffer.from(part.data, 'base64').length
        if (!part.more) return parts
      }
    }
    const garbled = (part: SessionTransferBytes) => ({ ...part, data: Buffer.from('other bytes').toString('base64') })
    await expect(server.transfer.missing(refs)).resolves.toEqual(refs)
    await expect(copy(image, garbled)).rejects.toMatchObject({ code: 'ATTACHMENT_CORRUPT' })
    await expect(copy(file, garbled)).rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(server.transfer.missing(refs)).resolves.toEqual(refs)

    await expect(copy(image)).resolves.toBe(1)
    await expect(server.transfer.missing(refs)).resolves.toEqual([file])
    await expect(copy(file)).resolves.toBe(2)
    await expect(server.transfer.missing(refs)).resolves.toEqual([])
    const damaged = laptop.ctx.attachments.fileHostPath(file) as string
    await chmod(damaged, 0o600)
    await truncate(damaged, MIB)
    await expect(copy(file)).rejects.toThrow('attachment bytes do not match')
    await expect(server.ctx.attachments.readImage(image)).resolves.toMatchObject({ ref: image })
    expect((await readFile(server.ctx.attachments.fileHostPath(file) as string)).equals(data)).toBe(true)
    expect(await readdir(staging)).toHaveLength(1)
    await server.stop()
    expect(await readdir(staging)).toEqual([])

    vi.spyOn(laptop.ctx.attachments, 'fileHostPath').mockReturnValue(undefined)
    await expect(laptop.transfer.bytes(file, 0)).rejects.toThrow('not stored in files')
  })

  it('refuses a batch that does not continue what it stores, and leaves the Session where it is', async () => {
    const laptop = await boot(await folder('laptop'))
    const server = await boot(await folder('server'), [textResponse('still here')])
    const { id } = await laptop.create('refused')
    await expect(server.transfer.count(id)).resolves.toBeUndefined()
    await expect(server.transfer.describe(id, 0)).resolves.toBeNull()
    await laptop.transfer.hold(id, { place: 'server' })
    const { header, inheritedEventCount, events } = await laptop.transfer.read(id, 0)
    const batch: SessionTransferBatch = { header, inheritedEventCount, events, offset: 0, place: 'laptop' }
    const newer = SESSION_FORMAT_VERSION + 1
    const refusesWrongBatches = async (offset: number): Promise<void> => {
      const next = { ...batch, offset, events: offset === 0 ? events : [] }
      const wrong: [SessionTransferBatch, string][] = [
        [{ ...next, offset: offset + 1 }, `the log has ${String(offset)} events, not ${String(offset + 1)}`],
        [{ ...next, header: { ...header, version: newer } }, `Session format ${String(newer)} is not supported`],
        [{ ...next, header: { ...header, id: SessionId('another') } }, 'the header names another Session'],
      ]
      for (const [refused, message] of wrong) {
        await expect(server.transfer.write(id, refused)).rejects.toMatchObject({ code: 'gateway/bad-request', message })
      }
    }

    await refusesWrongBatches(0)
    expect(server.transfer.away()).toEqual([])
    await expect(server.ctx.sessionPersistence.stat(id)).resolves.toBeUndefined()

    await server.transfer.write(id, batch)
    await refusesWrongBatches(events.length)
    expect(server.transfer.away()).toEqual([[id, { place: 'laptop' }]])

    await server.transfer.open(id, server.project)
    await server.prompt(id, 'are you there?')
    await server.settle(id)
    const running = server.ctx.agents.get(id) as Agent
    await server.ctx.sessions.flush(running.session)
    const count = await server.transfer.count(id) as number
    await refusesWrongBatches(count)
    expect(server.transfer.away()).toEqual([])
    expect(server.ctx.agents.get(id)).toBe(running)

    await server.transfer.write(id, { ...batch, offset: count, events: [] })
    expect(server.transfer.placeOf(id)).toEqual({ place: 'laptop' })
    await expect(server.transfer.count(id)).resolves.toBe(count)
  })
})

describe('Session transfer on one Host', () => {
  it('allows a returning Session what it was allowed before, whatever was chosen elsewhere', async () => {
    const { transfer, create, stored } = await boot(await folder('laptop'))
    const { id, session } = await create('limited')
    session.append('sandbox/mode', { mode: 'read-only' })
    session.append('permission/preset', { preset: 'ask' })
    session.append('sandbox/mode', { mode: 'workspace-write' })
    session.append('approval/policy', { policy: 'ask' })
    await transfer.hold(id, { place: 'server' })
    const count = await transfer.count(id) as number
    const { header, inheritedEventCount } = await transfer.read(id, count)
    const choose = async (...chosen: [string, SessionWireEvent['data']][]) => {
      const offset = await transfer.count(id) as number
      const events = chosen.map(([type, data], index) => ({ type, seq: offset + index, time: 1, data }))
      await transfer.write(id, { header, inheritedEventCount, offset, events, place: 'server' })
    }
    await transfer.limit(id, id)
    await choose(['sandbox/mode', { mode: 'danger-full-access' }], ['permission/preset', { preset: 'ask' }])
    await transfer.limit(id, id)
    await choose(['approval/policy', { policy: 'never' }])

    const copy = SessionId('copy')
    const other = await create('other')
    other.session.append('sandbox/mode', { mode: 'read-only' })
    await expect(transfer.limit(copy, null)).rejects.toThrow('nothing decides what a new Session may do')
    await expect(transfer.limit(copy, SessionId('gone'))).rejects.toThrow('session "gone" is not stored')
    await transfer.limit(copy, id)
    await transfer.limit(copy, other.id)
    const chosen = { type: 'sandbox/mode', seq: 0, time: 1, data: { mode: 'danger-full-access' } }
    await transfer.write(copy, { header: { ...header, id: copy }, inheritedEventCount: 0, offset: 0, events: [chosen], place: 'server' })
    for (const one of [id, copy]) await transfer.release(one)

    const read = async (one: SessionId, from: number) => (await stored(one)).events.slice(from).map(({ type, data }) => [type, data])
    expect(await read(id, count)).toEqual([
      ['sandbox/mode', { mode: 'danger-full-access' }], ['permission/preset', { preset: 'ask' }], ['approval/policy', { policy: 'never' }],
      ['sandbox/mode', { mode: 'workspace-write' }], ['approval/policy', { policy: 'ask' }],
    ])
    expect(await read(copy, 1)).toEqual([
      ['permission/preset', { preset: 'ask' }], ['sandbox/mode', { mode: 'workspace-write' }], ['approval/policy', { policy: 'ask' }],
    ])

    const last = await transfer.count(id) as number
    await transfer.hold(id, { place: 'server' })
    await transfer.limit(id, id)
    await transfer.release(id)
    await transfer.limit(id, id)
    await transfer.release(id)
    await transfer.hold(id, { place: 'server' })
    await choose(['approval/policy', { policy: 'never' }])
    await transfer.release(id)
    expect(await read(id, last)).toEqual([['approval/policy', { policy: 'never' }]])
  })

  it('keeps a Session that works, itself or through its subagents, until it is interrupted', async () => {
    const laptop = await boot(await folder('laptop'), ['hang', 'hang'])
    const server = await boot(await folder('server'))
    const { ctx, transfer, adapter, create, delegate } = laptop
    await ctx.plugin(ScriptedJobs)
    const jobs = ctx.jobs as ScriptedJobs
    const [idle, parent] = [await create('idle'), await create('parent')]
    const { agent: child } = await delegate(parent, 'child')
    const { agent: grandchild } = await delegate(child, 'grandchild')
    ctx.on('workspace/session-activity', async (_request, next) => [...await next(), { kind: 'schedule' }])
    jobs.rows.push({ id: 'unowned', status: 'running' }, { id: 'ended', owner: parent.id, status: 'completed' })
    const family = [idle.id, parent.id, child.id, grandchild.id]
    await expect(transfer.working(family)).resolves.toEqual([])

    jobs.rows.push({ id: 'build', owner: child.id, status: 'running' })
    await expect(transfer.working(family)).resolves.toEqual([parent.id, child.id])
    parent.followup(said('delegate'))
    grandchild.followup(said('work'))
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
    await expect(transfer.working(family)).resolves.toEqual([parent.id, child.id, grandchild.id])
    await expect(transfer.hold(parent.id, { place: 'server' })).rejects.toMatchObject({ code: 'session/agent-busy' })
    expect(transfer.away()).toEqual([])
    await transfer.interrupt(parent.id)
    expect([parent.status, grandchild.status]).toEqual(['idle', 'idle'])
    expect(jobs.kills).toEqual([['build', child.id, 'the project moved']])

    const members = await transfer.take(parent.id, 'server')
    expect(members).toEqual([parent.id, child.id, grandchild.id])
    expect(ctx.agents.list()).toEqual([idle])
    for (const member of members) await send(transfer, server.transfer, member, 'laptop')
    expect(server.transfer.away()).toHaveLength(3)
    await server.transfer.open(parent.id, server.project)
    expect(server.transfer.away()).toEqual([])
    expect((await server.stored(grandchild.id)).events).toEqual((await laptop.stored(grandchild.id)).events)
  })

  it('refuses to give away a Session that is not stored', async () => {
    const { transfer } = await boot(await folder('laptop'))
    await expect(transfer.hold(SessionId('unknown'), { place: 'server' })).rejects.toMatchObject({
      code: 'gateway/bad-request', message: 'session "unknown" is not stored',
    })
    expect(transfer.away()).toEqual([])
  })

  it('does not lose a Session that says nothing yet', async () => {
    const { controller, transfer, project, prompt, settle } = await boot(await folder('laptop'), [textResponse('hello')])
    const { sessionId } = await controller.create({ sessionId: SessionId('blank'), cwd: project })
    await transfer.hold(sessionId, { place: 'server' }).catch(() => undefined)
    await transfer.release(sessionId)
    await prompt(sessionId, 'hi')
    await settle(sessionId)
  })

  it('announces as removed what ends, but not the subagents that leave with their parent', async () => {
    const { ctx, transfer, create, delegate } = await boot(await folder('laptop'))
    const removed: SessionId[] = []
    ctx.on('api-session/removed', (id) => { removed.push(id) })
    const parent = await create('parent')
    const finished = await delegate(parent, 'finished')
    const { agent: child } = await delegate(parent, 'child')
    await delegate(child, 'grandchild')
    const { agent: fork } = await delegate(parent, 'fork', {})
    await finished.dispose()
    expect(removed).toEqual([finished.agent.id])
    await transfer.hold(parent.id, { place: 'server' })
    expect(ctx.agents.list()).toEqual([])
    expect(removed).toEqual([finished.agent.id, fork.id])
  })

  it('finds the family of Sessions whose stored parents form a circle', async () => {
    const { ctx, transfer, project } = await boot(await folder('laptop'))
    const [one, two, other] = [SessionId('one'), SessionId('two'), SessionId('other')]
    for (const [id, parentSession] of [[one, two], [two, one]] as const) {
      const { agent } = await ctx.agents.create({
        sessionId: id, meta: { cwd: project, origin: 'subagent', parentSession }, agentOptions: { provider: 'mock', model: 'mock' },
      })
      agent.session.append('todo/write', { todos: [] })
    }
    ctx.on('workspace/session-activity', async (_request, next) => [...await next(), { kind: 'turn' }])
    await expect(transfer.children(one)).resolves.toEqual([two])
    await expect(transfer.starterOf(one)).resolves.toBe(one)
    await expect(transfer.working([other])).resolves.toEqual([])
    await expect(transfer.working([one, two])).resolves.toEqual([one, two])
  })

  it('fills a page with the bytes that travel, and sends an event larger than a page alone', async () => {
    const { transfer, create } = await boot(await folder('laptop'))
    const { id, session } = await create('long')
    for (const text of ['é'.repeat(1.5 * MIB), 'é'.repeat(MIB), 'x'.repeat(5 * MIB), 'end']) {
      session.append('user/message', said(text), { surfaceOp: 'append' })
    }
    await transfer.hold(id, { place: 'server' })
    const pages: [first: number, events: number, more: boolean][] = [[0, 2, true], [1, 1, true], [2, 1, true], [3, 1, true], [4, 1, false]]
    for (const [first, count, more] of pages) {
      const page = await transfer.read(id, first)
      expect([first, page.events.length, page.more]).toEqual([first, count, more])
    }
  })

  it('counts a command in a terminal as work that an interruption ends, but moves the Session without waiting for it', async () => {
    const { ctx, transfer, create } = await boot(await folder('laptop'))
    const [typing, idle] = [await create('typing'), await create('idle')]
    const commands = new Set([typing.id])
    ctx.provide('terminalController', {
      busy: async (id: SessionId) => commands.has(id), release: async (id: SessionId) => { commands.delete(id) },
    } as never)
    await expect(transfer.working([idle.id, typing.id])).resolves.toEqual([typing.id])
    await transfer.hold(typing.id, { place: 'server' })
    await transfer.release(typing.id)
    await transfer.interrupt(typing.id)
    await expect(transfer.working([idle.id, typing.id])).resolves.toEqual([])
  })

  it('lets go of a Session whose log it cannot read', async () => {
    const { ctx, transfer, create } = await boot(await folder('laptop'))
    const { id } = await create('unreadable')
    const open = ctx.sessionPersistence.open.bind(ctx.sessionPersistence)
    vi.spyOn(ctx.sessionPersistence, 'open').mockImplementationOnce(async (...request) => {
      const handle = await open(...request)
      vi.spyOn(handle, 'read').mockRejectedValueOnce(new Error('disk failure'))
      return handle
    })
    await expect(transfer.hold(id, { place: 'server' })).rejects.toThrow('disk failure')
    expect(transfer.away()).toEqual([])
    await transfer.hold(id, { place: 'server' })
    expect(transfer.placeOf(id)).toEqual({ place: 'server' })
  })

  it('gives up on work that does not stop', async () => {
    const { ctx, transfer, create } = await boot(await folder('laptop'))
    const { id } = await create('stubborn')
    ctx.on('workspace/session-activity', async (_request, next) => [...await next(), { kind: 'job' }])
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const interrupted = expect(transfer.interrupt(id)).rejects.toMatchObject({
      code: 'session/agent-busy', message: 'session "stubborn" did not stop',
    })
    await vi.advanceTimersByTimeAsync(16_000)
    await interrupted
  })

  it('still holds after a restart the Sessions that run elsewhere, and reports the ones it cannot', async () => {
    const home = await folder('laptop')
    const first = await boot(home)
    const ids = { kept: SessionId('kept'), lost: SessionId('lost'), damaged: SessionId('damaged') }
    const paths = new Map<SessionId, string>()
    for (const id of Object.values(ids)) {
      await first.create(id)
      await first.transfer.hold(id, { place: 'server' })
      paths.set(id, (await first.ctx.sessionPersistence.stat(id))?.location?.path as string)
    }
    const count = await first.transfer.count(ids.kept)
    await first.stop()
    await rm(dirname(paths.get(ids.lost) as string), { recursive: true })
    await appendFile(paths.get(ids.damaged) as string, `${JSON.stringify({ type: 'other/event', seq: count, time: 1, data: {} })}\n`)

    const second = await boot(home)
    expect(second.transfer.away().map(([id]) => id).sort()).toEqual(Object.values(ids).sort())
    expect(second.warn.mock.calls.map(([message]) => String(message).split(':').slice(0, 2).join(':')).sort()).toEqual([
      'session-transfer: cannot hold "damaged"', 'session-transfer: cannot hold "lost"',
    ])
    await expect(second.prompt(ids.kept, 'refused')).rejects.toMatchObject({ code: 'session/writer-held' })
    await expect(second.transfer.count(ids.kept)).resolves.toBe(count)
    await second.transfer.release(ids.lost)
    expect(second.transfer.placeOf(ids.lost)).toBeUndefined()
  })

  it('keeps what it recorded about a Session that it could not hold after a restart, unless another Host writes it', async () => {
    const home = await folder('laptop')
    const first = await boot(home)
    const ids = [(await first.create('same')).id, (await first.create('other')).id] as const
    const away = { place: 'server', directory: '/root/project' }
    for (const id of ids) await first.transfer.hold(id, away)
    const second = await boot(home)
    const { transfer } = second
    expect(second.warn).toHaveBeenCalledTimes(2)
    await first.stop()
    for (const [index, place] of ['server', 'elsewhere'].entries()) {
      const id = ids[index] as SessionId
      const offset = await transfer.count(id) as number
      await transfer.write(id, { ...await transfer.read(id, offset), offset, place })
    }
    expect(ids.map(id => transfer.placeOf(id))).toEqual([away, { place: 'elsewhere' }])
  })

  it('releases a Session with what it may do here only once no other Host writes it', async () => {
    const home = await folder('laptop')
    const first = await boot(home)
    const { id, session } = await first.create('limited')
    session.append('sandbox/mode', { mode: 'read-only' })
    await first.transfer.hold(id, { place: 'server' })
    await first.transfer.limit(id, id)
    const offset = await first.transfer.count(id) as number
    const chosen = { type: 'sandbox/mode', seq: offset, time: 1, data: { mode: 'danger-full-access' } }
    await first.transfer.write(id, { ...await first.transfer.read(id, offset), offset, events: [chosen], place: 'server' })
    const { transfer, stored } = await boot(home)
    await expect(transfer.release(id)).rejects.toThrow('already owned')
    expect(transfer.away()).toEqual([[id, { place: 'server' }]])
    await first.stop()
    await transfer.release(id)
    expect(transfer.away()).toEqual([])
    const { events } = await stored(id)
    expect(events.slice(offset).map(({ data }) => data)).toEqual([{ mode: 'danger-full-access' }, { mode: 'read-only' }])
  })

  it('releases a Session that a stop left without any event', async () => {
    const home = await folder('laptop')
    const first = await boot(home)
    const { id } = await first.create('source')
    const { header, events } = await first.transfer.read(id, 0)
    const copy = SessionId('copy')
    const persistence = first.ctx.sessionPersistence
    const create = persistence.create.bind(persistence)
    vi.spyOn(persistence, 'create').mockImplementationOnce(async (...args) => {
      const handle = await create(...args)
      vi.spyOn(handle, 'append').mockRejectedValue(new Error('stopped'))
      return handle
    })
    await first.transfer.limit(copy, id)
    const batch = { header: { ...header, id: copy }, inheritedEventCount: 0, offset: 0, events: events.slice(0, 1), place: 'server' }
    await expect(first.transfer.write(copy, batch)).rejects.toThrow('stopped')
    await first.stop()
    const { transfer } = await boot(home)
    expect([transfer.away(), await transfer.count(copy)]).toEqual([[[copy, { place: 'server' }]], undefined])
    await transfer.release(copy)
    expect([transfer.away(), transfer.returned(copy)]).toEqual([[], false])
  })

  it('knows which Session given away started a subagent, also after a restart, until that Session is released', async () => {
    const home = await folder('laptop')
    const first = await boot(home)
    const [parent, other] = [await first.create('parent'), await first.create('other')]
    const { agent: child } = await first.delegate(parent, 'child')
    const { agent: grandchild } = await first.delegate(child, 'grandchild')
    const { agent: fork } = await first.delegate(parent, 'fork', {})
    const { agent: helper } = await first.delegate(other, 'helper')
    const leaders = (transfer: SessionTransfer) => [parent, child, grandchild, fork, helper].map(({ id }) => transfer.leaderOf(id))
    expect(leaders(first.transfer)).toEqual([undefined, undefined, undefined, undefined, undefined])
    await first.transfer.hold(parent.id, { place: 'server' })
    expect(leaders(first.transfer)).toEqual([undefined, parent.id, parent.id, undefined, undefined])
    await first.transfer.hold(other.id, { place: 'server' })
    await first.stop()

    const { transfer } = await boot(home)
    expect(leaders(transfer)).toEqual([undefined, parent.id, parent.id, undefined, other.id])
    await transfer.release(parent.id)
    expect(leaders(transfer)).toEqual([undefined, undefined, undefined, undefined, other.id])
    await expect(Promise.all([parent, child, grandchild, fork, helper].map(({ id }) => transfer.starterOf(id))))
      .resolves.toEqual([parent.id, parent.id, parent.id, fork.id, other.id])
  })

  it('knows which Session given away started a subagent that another Host wrote here', async () => {
    const { transfer, create, delegate } = await boot(await folder('laptop'))
    const [parent, other] = [await create('parent'), await create('other')]
    const { agent: { id: child } } = await delegate(parent, 'child')
    await transfer.hold(parent.id, { place: 'server' })
    const { header } = await transfer.read(child, 0)
    const written = [['of-parent', parent.id], ['of-child', child], ['of-other', other.id]] as const
    for (const [id, parentSession] of written) {
      const event = { type: 'todo/write', seq: 0, time: 1, data: { todos: [] } }
      await transfer.write(SessionId(id), {
        header: { ...header, id: SessionId(id), parentSession }, inheritedEventCount: 0, offset: 0, events: [event], place: 'server',
      })
    }
    expect(written.map(([id]) => transfer.leaderOf(SessionId(id)))).toEqual([parent.id, parent.id, undefined])
  })

  it('announces the logs that grew together, until its reader leaves', async () => {
    const { transfer, create } = await boot(await folder('laptop'))
    const [one, two] = [await create('one'), await create('two')]
    const left = new AbortController()
    const changes = transfer.changes(left.signal)[Symbol.asyncIterator]()
    await expect(changes.next()).resolves.toEqual({ done: false, value: { sessionIds: [] } })
    for (const { session } of [one, two, one]) session.append('turn/start', { turn: 1 })
    await expect(changes.next()).resolves.toEqual({ done: false, value: { sessionIds: [one.id, two.id] } })
    const waiting = changes.next()
    two.session.append('turn/start', { turn: 2 })
    await expect(waiting).resolves.toEqual({ done: false, value: { sessionIds: [two.id] } })
    const last = changes.next()
    left.abort()
    await expect(last).resolves.toEqual({ done: true, value: undefined })
  })
})

describe('the cloud mode between two Hosts', () => {
  const place = 'vps' as CloudServerId
  const { signal } = new AbortController()
  type Host = Awaited<ReturnType<typeof boot>>

  function engineOf(server: Host): Engine {
    const engine = new Engine(server.transfer as never)
    engine.answers['session/list'] = () => ({ items: [] })
    engine.answers['workspace/deleteSession'] = ({ request }) =>
      server.ctx.workspaceRegistry.deleteSession((request as { sessionId: SessionId }).sessionId, { stopActivity: true })
    return engine
  }

  /** Start the cloud mode of `laptop`, whose servers are `server` and `other`. */
  async function cloudOf(laptop: Host, server: Host, other = server) {
    const engine = engineOf(server)
    const second = engineOf(other)
    const relays: RemoteRelay[] = []
    laptop.ctx.provide('typertGateway', { relay: (relay: RemoteRelay) => {
      relays.push(relay)
      return () => undefined
    } } as never)
    laptop.ctx.provide('connection', { fetch: { relay: () => undefined } } as never)
    const projects = await CloudProjects.open(laptop.ctx)
    const cloud = new CloudSessions(laptop.ctx, projects, {
      connect: id => new EngineLink(id === place ? engine : second), nameOf: () => undefined, filesProgram: '/program', filesData: '/data',
      localSkills: async () => [],
    })
    const files = MemoryFiles.created.at(-1) as MemoryFiles
    files.keep.mockImplementation(async ({ server: id }) => join((id === place ? server : other).project, 'moved'))
    return { cloud, projects, engine, relay: relays[0] as RemoteRelay }
  }

  const eventually = (check: () => unknown) => vi.waitFor(check, { timeout: 10_000 })
  const modeOf = async (host: Host, id: SessionId) => (await host.stored(id)).events.findLast(({ type }) => type === 'sandbox/mode')?.data

  /** Let a Session work on a server, where everything is allowed. A subagent that is new there continues the header of `like`. */
  async function works(server: Host, id: SessionId, like = id): Promise<number> {
    const offset = await server.transfer.count(id) ?? 0
    const { header } = await server.transfer.read(like, 0)
    await server.transfer.write(id, {
      header: { ...header, id }, inheritedEventCount: 0, offset, place: 'laptop', events: [
        { type: 'todo/write', seq: offset, time: 1, data: { todos: [] } },
        { type: 'sandbox/mode', seq: offset + 1, time: 1, data: { mode: 'danger-full-access' } },
      ],
    })
    await server.transfer.release(id)
    return offset + 2
  }

  /** The same with a subagent, both limited to reading here. */
  async function limited() {
    const f = await prepared()
    const { agent: { id: child, session } } = await f.laptop.delegate(f.agent, 'child')
    for (const one of [f.agent.session, session]) one.append('sandbox/mode', { mode: 'read-only' })
    return { ...f, child }
  }

  /** A stored conversation of a project, on a Host that a server waits for. */
  async function prepared() {
    const home = await folder('laptop')
    const laptop = await boot(home)
    const server = await boot(await folder('server'), [textResponse('two')])
    const agent = await laptop.create('conversation')
    const workspace = await laptop.ctx.workspaceRegistry.create(laptop.project)
    await laptop.ctx.workspaceRegistry.moveSession(agent.id, workspace.id, { stopActivity: true })
    return { home, laptop, server, agent, id: agent.id }
  }

  it('shows a conversation that started on the server, which then goes on in the project of this computer', async () => {
    const { laptop, server, id } = await prepared()
    laptop.ctx.provide('permissionPresets', {
      defaultPreset: 'ask', resolve: () => ({ sandbox: 'workspace-write', approval: 'on-request' }),
    } as never)
    const { cloud, engine } = await cloudOf(laptop, server)
    await expect(cloud.switch(laptop.project, id, place, {}, signal)).resolves.toEqual({ outcome: 'done' })
    const directory = join(server.project, 'moved')
    const { sessionId: born } = await server.controller.create({ sessionId: SessionId('born'), cwd: directory })
    server.ctx.agents.get(born)?.session.append('sandbox/mode', { mode: 'danger-full-access' })
    engine.socket.say('$events', { type: 'emit', event: 'api-session/added', args: [
      { sessionId: born, cwd: directory, agentAvailable: true, updatedAt: 1, running: false, blank: false },
    ] })
    const { workspaceRegistry } = laptop.ctx
    await eventually(() => { expect(workspaceRegistry.projectPathOf(born)).toBe(laptop.project) })
    expect(laptop.transfer.placeOf(born)).toEqual({ place, directory })
    expect(server.ctx.agents.get(born)).toBeDefined()

    await expect(cloud.switch(laptop.project, null, null, {}, signal)).resolves.toEqual({ outcome: 'done' })
    await eventually(() => { expect(laptop.transfer.placeOf(born)).toBeUndefined() })
    expect(await modeOf(laptop, born)).toEqual({ mode: 'workspace-write' })
    expect(workspaceRegistry.list().find(({ path }) => path === laptop.project)?.sessionIds).toContain(born)
    expect(laptop.warn).not.toHaveBeenCalled()
  })

  it('keeps a conversation that the Host could not hold when it started, also after the next start', async () => {
    const { home, laptop, server, id } = await prepared()
    const { cloud } = await cloudOf(laptop, server)
    await expect(cloud.switch(laptop.project, id, place, {}, signal)).resolves.toEqual({ outcome: 'done' })
    const away = laptop.transfer.placeOf(id)
    expect(away).toEqual({ place, directory: join(server.project, 'moved') })

    const second = await boot(home)
    expect(second.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`cannot hold "${id}"`))
    await laptop.stop()
    await server.prompt(id, 'more')
    await server.settle(id)
    const count = await server.transfer.count(id)
    await cloudOf(second, server)
    await vi.waitFor(async () => { expect(await second.transfer.count(id)).toBe(count) })
    expect(second.transfer.placeOf(id)).toEqual(away)
    await second.stop()

    const third = await boot(home)
    const { engine } = await cloudOf(third, server)
    await vi.waitFor(() => { expect(engine.calls.map(([endpoint]) => endpoint)).toContain('sessionTransfer/read') })
    expect([third.transfer.away(), await third.transfer.count(id)]).toEqual([[[id, away]], count])
    expect(third.ctx.workspaceRegistry.projectPathOf(id)).toBe(third.project)
  })

  it('brings back what a conversation and its subagents did there while it continued here, and nothing they were allowed', async () => {
    const { home, laptop, server, id, child } = await limited()
    const fresh = SessionId('fresh')
    const { cloud, engine } = await cloudOf(laptop, server)
    await expect(cloud.switch(laptop.project, id, place, {}, signal)).resolves.toEqual({ outcome: 'done' })
    engine.leave()
    await expect(cloud.switch(laptop.project, id, null, { copied: true }, signal)).resolves.toEqual({ outcome: 'done' })
    await laptop.stop()
    await works(server, id)
    await works(server, child)
    await works(server, fresh, child)

    const again = await boot(home)
    const { cloud: next, projects } = await cloudOf(again, server)
    expect(projects.left()).toEqual([{ id, server: place }])
    await eventually(() => { expect(projects.left()).toEqual([]) })
    const kept = again.ctx.workspaceRegistry.list().flatMap(({ sessionIds }) => sessionIds).filter(one => ![id, child, fresh].includes(one))
    expect(kept).toHaveLength(1)
    for (const one of [id, child, fresh, ...kept]) expect(await modeOf(again, one)).toEqual({ mode: 'read-only' })
    await expect(server.ctx.sessionPersistence.list()).resolves.toEqual([])
    await expect(next.switch(laptop.project, id, place, {}, signal)).resolves.toEqual({ outcome: 'done' })
    expect(await server.transfer.children(id)).toEqual(expect.arrayContaining([child, fresh]))
    await again.stop()

    const last = await boot(home)
    const { engine: asked, relay } = await cloudOf(last, server)
    asked.answers['subagents/prompt'] = () => 'there'
    await vi.waitFor(() => { expect(asked.calls.map(([endpoint]) => endpoint)).toContain('sessionTransfer/read') })
    asked.calls.length = 0
    await expect(relay.invoke({ endpoint: 'subagents/prompt', payload: { args: {} }, signal, resources: [{ kind: 'session', id: child }] },
      async () => ({ ok: true, value: 'here' }))).resolves.toEqual({ ok: true, value: 'there' })
    expect(asked.calls).toEqual([['subagents/prompt', {}]])
    expect([last.warn.mock.calls, last.transfer.away().map(([one]) => one)]).toEqual([[], [id]])
  })

  it('forks what works there with what it may do here, also after it continued here without the server', async () => {
    const { home, laptop, server, id, child } = await limited()
    const { cloud, engine, relay } = await cloudOf(laptop, server)
    await expect(cloud.switch(laptop.project, id, place, {}, signal)).resolves.toEqual({ outcome: 'done' })
    const forks: SessionId[] = []
    const requests: { sessionId: SessionId; atSeq: number }[] = []
    const fork = async (request: { sessionId: SessionId; atSeq: number }) => {
      const answer = await relay.invoke({ endpoint: 'session/fork', payload: { args: { request } }, signal, resources: [] },
        async () => ({ ok: true, value: await laptop.controller.fork(request) }))
      if (!answer.ok) throw new Error('not forked')
      const { sessionId } = answer.value as { sessionId: SessionId }
      forks.push(sessionId)
      expect((await laptop.stored(sessionId)).inheritedEventCount).toBe(request.atSeq + 1)
    }
    for (const one of [id, child]) {
      const count = await works(server, one)
      const request = { sessionId: one, atSeq: count - 1 }
      requests.push(request)
      await fork(request)
      expect(await laptop.transfer.count(one)).toBe(count)
    }
    expect(laptop.transfer.away().map(([one]) => one)).toEqual([id, child])
    engine.leave()
    await expect(cloud.switch(laptop.project, id, null, { copied: true }, signal)).resolves.toEqual({ outcome: 'done' })
    // The same messages again, which come before what the return wrote.
    for (const request of requests) await fork(request)
    expect([forks.length, laptop.transfer.away()]).toEqual([4, []])
    for (const one of [id, child, ...forks]) expect(await modeOf(laptop, one)).toEqual({ mode: 'read-only' })
    const counts = await Promise.all([id, child].map(one => laptop.transfer.count(one)))
    await laptop.stop()

    const again = await boot(home)
    const { projects } = await cloudOf(again, server)
    expect(projects.left()).toEqual([{ id, server: place }])
    await eventually(() => { expect(projects.left()).toEqual([]) })
    expect([await Promise.all([id, child].map(one => again.transfer.count(one))), again.transfer.away()]).toEqual([counts, []])
    expect(again.warn).not.toHaveBeenCalled()
  })

  it('finishes what it was bringing back when it stopped, with what each subagent may do here', async () => {
    const { home, laptop, server, id, child } = await limited()
    const { cloud, engine, projects } = await cloudOf(laptop, server)
    await expect(cloud.switch(laptop.project, id, place, {}, signal)).resolves.toEqual({ outcome: 'done' })
    engine.leave()
    await expect(cloud.switch(laptop.project, id, null, { copied: true }, signal)).resolves.toEqual({ outcome: 'done' })
    const count = await works(server, child)
    const releasing = vi.spyOn(laptop.transfer, 'release').mockReturnValue(new Promise(() => undefined))
    engine.down = undefined
    await eventually(() => { expect(releasing).toHaveBeenCalledExactlyOnceWith(child) })
    expect(await modeOf(laptop, child)).toEqual({ mode: 'danger-full-access' })
    expect(projects.left()).toEqual([{ id, server: place }])
    await laptop.stop()

    const again = await boot(home)
    const { projects: rest } = await cloudOf(again, server)
    await eventually(() => { expect(rest.left()).toEqual([]) })
    expect([await modeOf(again, child), await again.transfer.count(child)]).toEqual([{ mode: 'read-only' }, count + 1])
    expect(again.transfer.away()).toEqual([])
    await expect(again.transfer.children(id)).resolves.toEqual([child])
    await expect(server.ctx.sessionPersistence.list()).resolves.toEqual([])
    expect(again.warn).not.toHaveBeenCalled()
  })

  it('keeps apart what two servers did with one subagent', async () => {
    const { laptop, server, id, child } = await limited()
    const other = await boot(await folder('other'))
    const elsewhere = 'other' as CloudServerId
    const { cloud, engine, projects } = await cloudOf(laptop, server, other)
    await expect(cloud.switch(laptop.project, id, place, {}, signal)).resolves.toEqual({ outcome: 'done' })
    engine.leave()
    await expect(cloud.switch(laptop.project, id, null, { copied: true }, signal)).resolves.toEqual({ outcome: 'done' })
    await expect(cloud.switch(laptop.project, id, elsewhere, {}, signal)).resolves.toEqual({ outcome: 'done' })
    await works(server, child)
    for (const one of [id, child, child]) await works(other, one)
    engine.down = undefined
    await eventually(() => { expect(projects.left()).toEqual([]) })
    await expect(cloud.switch(laptop.project, id, null, {}, signal)).resolves.toEqual({ outcome: 'done' })
    const { events } = await other.stored(child)
    expect((await laptop.stored(child)).events.slice(0, events.length)).toEqual(events)
    const family = [id, ...await laptop.transfer.children(id)]
    expect(family).toHaveLength(3)
    for (const one of family) expect(await modeOf(laptop, one)).toEqual({ mode: 'read-only' })
    for (const to of [elsewhere, place, null]) {
      await expect(cloud.switch(laptop.project, id, to, {}, signal)).resolves.toEqual({ outcome: 'done' })
    }
  })
})
