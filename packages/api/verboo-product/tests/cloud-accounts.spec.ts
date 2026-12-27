/** The ChatGPT account of this computer on the servers where its projects work. */
import type { LentOpenAiAccess, OpenAiAccount } from '@deepseek-ai/dsh-openai-account'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, expect, it, vi } from 'vitest'
import { CloudProjects } from '../src/cloud-projects.ts'
import { CloudSessions } from '../src/cloud-sessions.ts'
import type { CloudServerId } from '../src/types.ts'
import { computer, Engine, EngineLink } from './cloud-fixture.ts'

vi.mock('../src/cloud-files.ts', async original => ({ ...await original<object>(), CloudFiles: (await import('./cloud-fixture.ts')).MemoryFiles }))

const HOUR = 3_600_000
const main = 'session-main' as SessionId
const second = 'session-second' as SessionId
const one = 'one' as CloudServerId
const shop = '/work/shop'
const signal = new AbortController().signal
const access = (accessToken: string): LentOpenAiAccess => ({ accessToken, accountId: 'acc-1', planType: 'plus', expiresAt: Date.now() + 240 * HOUR })
const turn = () => new Promise<void>((resolve) => { setImmediate(resolve) })

afterEach(() => { vi.useRealTimers() })

type Prepared = Awaited<ReturnType<typeof computer>> & { projects: CloudProjects; engine: Engine; account: ReturnType<typeof signedIn> }

/** Account service of a computer, which each test signs in and out. */
function signedIn() {
  return {
    lend: vi.fn<OpenAiAccount['lend']>(async () => access('first')),
    renewEarly: vi.fn<OpenAiAccount['renewEarly']>(async () => undefined),
  }
}

/** A project with two conversations, a server, and an account that is mounted unless the test does it later. */
async function fixture(prepare: (f: Prepared) => unknown = () => undefined, mounted = true) {
  const host = await computer()
  host.project(shop, main, second)
  const warn = vi.spyOn(host.ctx.logger, 'warn').mockImplementation(() => undefined)
  const engine = new Engine()
  const account = signedIn()
  const mount = () => { host.ctx.provide('openaiAccount', account as never) }
  if (mounted) mount()
  const projects = await CloudProjects.open(host.ctx)
  await prepare({ ...host, projects, engine, account })
  const connect = vi.fn((_place: string) => new EngineLink(engine))
  const cloud = new CloudSessions(host.ctx, projects, { connect, nameOf: () => undefined, filesProgram: '/program', filesData: '/data' })
  /** Let everything that already began end. */
  const settled = async () => {
    for (let round = 0; round < 10; round++) {
      await turn()
      await cloud.accounts.idle()
    }
  }
  const change = async (server: CloudServerId | null, how = {}) => {
    expect(await cloud.switch(shop, main, server, how, signal)).toEqual({ outcome: 'done' })
    await settled()
  }
  await settled()
  return { ...host, warn, engine, account, mount, projects, connect, change, cloud, settled }
}
/** The same, once its project works on the server. */
async function away() {
  const f = await fixture()
  await f.change(one)
  return f
}
const tokens = ({ engine }: { engine: Engine }) => engine.accounts.map(([, given]) => given?.accessToken ?? null)

it('is there before a conversation goes on, and is taken back once the last one returned', async () => {
  const f = await fixture()
  expect(f.engine.accounts).toEqual([])
  const early = vi.fn(() => tokens(f))
  f.engine.answers['sessionTransfer/open'] = ({ sessionId, directory }) => {
    early()
    return f.engine.transfer.open(sessionId, directory)
  }
  await f.change(one)
  expect(early.mock.results[0]?.value).toEqual(['first'])
  expect(tokens(f)).toEqual(['first'])
  await f.change(null)
  expect(tokens(f)).toEqual(['first', null])
  // Both name this computer in the same way, and nothing is left to take back.
  expect(new Set(f.engine.accounts.map(([from]) => from)).size).toBe(1)
  expect(f.projects.loans()).toEqual([])
  expect(f.warn).not.toHaveBeenCalled()
})

it('stays while a conversation is still there, although its project returned', async () => {
  const f = await away()
  await f.transfer.mark(second, { place: one, directory: '/root/shop' })
  f.transfer.busy.add(second)
  f.engine.leave()
  await f.change(null, { copied: true })
  expect(f.cloud.needs(one)).toBe(true)
  // Nothing brings it back once it belongs to no project.
  f.workspaces[0]!.sessionIds = [main]
  expect(f.cloud.needs(one)).toBe(false)
  expect(f.projects.loan(one)).toBeDefined()
})

it('is not taken back while this computer cannot tell, as when it starts or has no network', async () => {
  const f = await fixture(async ({ account, projects }) => {
    await projects.claim(shop, one)
    await projects.update(shop, { away: true, directory: '/root/shop' })
    await projects.lend(one, Date.now() + HOUR)
    account.lend.mockResolvedValue(undefined)
  }, false)
  expect(f.engine.accounts).toEqual([])
  f.mount()
  await f.settled()
  expect(f.account.lend).toHaveBeenCalled()
  expect(f.engine.accounts).toEqual([])
  // It is about to end, and the renewed one follows.
  expect(f.account.renewEarly).toHaveBeenCalled()
  f.account.lend.mockResolvedValue(access('first'))
  f.ctx.emit('openai-account/stored')
  await f.settled()
  expect(tokens(f)).toEqual(['first'])
})

it('is taken back when the user signs out, also from a server that did not answer then', async () => {
  const f = await away()
  f.account.lend.mockResolvedValue(null)
  f.engine.leave()
  await f.settled()
  f.ctx.emit('openai-account/signed-out')
  await f.settled()
  expect(tokens(f)).toEqual(['first'])
  f.engine.down = undefined
  await vi.waitFor(() => { expect(tokens(f)).toEqual(['first', null]) }, 5_000)
  await f.settled()
  expect(f.projects.loan(one)).toBeUndefined()
})

it('follows each access stored here, once, and is given again to a server that comes back', async () => {
  const f = await away()
  f.account.lend.mockResolvedValue(access('second'))
  f.ctx.emit('openai-account/stored')
  f.ctx.emit('openai-account/stored')
  await f.settled()
  f.ctx.emit('openai-account/stored')
  await f.settled()
  expect(tokens(f)).toEqual(['first', 'second'])
  f.engine.socket.terminate()
  await vi.waitFor(() => { expect(tokens(f)).toEqual(['first', 'second', 'second']) }, 5_000)
})

it('is renewed ahead of time, at most once an hour even when each access already looks old', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  const f = await fixture()
  const renewed = vi.fn()
  f.account.renewEarly.mockImplementation(async () => {
    renewed()
    f.account.lend.mockResolvedValue(access(`renewed ${String(renewed.mock.calls.length)}`))
    f.ctx.emit('openai-account/stored')
  })
  await f.change(one)
  expect(tokens(f)).toEqual(['first', 'renewed 1'])
  expect(f.account.renewEarly).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(HOUR)
  await f.settled()
  expect(tokens(f)).toEqual(['first', 'renewed 1', 'renewed 2'])
  // Nothing is renewed for a server that does not need it.
  await f.change(null)
  await vi.advanceTimersByTimeAsync(3 * HOUR)
  await f.settled()
  expect(renewed).toHaveBeenCalledTimes(2)
})

it('does not hold a project whose server takes long to receive it', async () => {
  const held = Promise.withResolvers<void>()
  const f = await fixture(({ engine }) => { engine.accept = () => held.promise })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const waits = vi.spyOn(f.cloud.accounts, 'arrived')
  const going = f.cloud.switch(shop, main, one, {}, signal)
  while (waits.mock.calls.length === 0) await turn()
  await vi.advanceTimersByTimeAsync(3_000)
  expect(await going).toEqual({ outcome: 'done' })
  held.resolve()
  await f.settled()
  expect(tokens(f)).toEqual(['first'])
})

it('reports a server that refuses it and a failed renewal, and the project works there anyway', async () => {
  const f = await fixture(({ engine }) => { engine.accept = () => { throw new Error('refused') } })
  await f.change(one)
  expect(f.warn).toHaveBeenCalledWith(expect.stringContaining('refused'))
  f.engine.accept = () => undefined
  f.account.renewEarly.mockRejectedValue(new Error('not renewed'))
  f.ctx.emit('openai-account/signed-out')
  await f.settled()
  expect(f.warn).toHaveBeenCalledWith(expect.stringContaining('not renewed'))
})

it('is taken back after a start from a server that no project uses, unless it already ended', async () => {
  const f = await fixture(async ({ projects }) => {
    await projects.lend(one, Date.now() + HOUR)
    await projects.lend('gone', Date.now() - 1)
  })
  expect(f.connect.mock.calls).toEqual([[one]])
  expect(tokens(f)).toEqual([null])
  expect(f.projects.loans()).toEqual([])
})
