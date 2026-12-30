import { EventEmitter, on } from 'node:events'
import { text } from 'node:stream/consumers'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { DeepSeekAccount } from '@deepseek-ai/dsh-deepseek-account'
import type { AccountSessionId } from '@deepseek-ai/dsh-deepseek-account/types'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { CloudProjects } from '../src/cloud-projects.ts'
import { CloudSessions } from '../src/cloud-sessions.ts'
import { VerbooProduct, type Config } from '../src/index.ts'
import type { CloudServerId } from '../src/types.ts'
import { computer, Engine, MemoryFiles, row } from './cloud-fixture.ts'
import { answer, serve, serveCloud } from './server-fixture.ts'

vi.mock('../src/cloud-files.ts', async original => ({ ...await original<object>(), CloudFiles: (await import('./cloud-fixture.ts')).MemoryFiles }))

class FixtureAccount extends DeepSeekAccount {
  getState = vi.fn<DeepSeekAccount['getState']>()
  getProfile = vi.fn<DeepSeekAccount['getProfile']>()
  getBalance = vi.fn<DeepSeekAccount['getBalance']>()
  getUnnotifiedBonuses = vi.fn<DeepSeekAccount['getUnnotifiedBonuses']>()
  ackBonusNotified = vi.fn<DeepSeekAccount['ackBonusNotified']>()
  startSignIn = vi.fn<DeepSeekAccount['startSignIn']>()
  cancelSignIn = vi.fn<DeepSeekAccount['cancelSignIn']>()
  signOut = vi.fn<DeepSeekAccount['signOut']>()
  watch = vi.fn<DeepSeekAccount['watch']>()
  resolveToken = vi.fn<DeepSeekAccount['resolveToken']>()
  rejectToken = vi.fn<DeepSeekAccount['rejectToken']>()
  getPlatformSession = vi.fn<DeepSeekAccount['getPlatformSession']>()
  getDeviceIdentity = vi.fn<DeepSeekAccount['getDeviceIdentity']>()
}

const contexts: Context[] = []
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  while (contexts.length) await contexts.pop()!.fiber.dispose()
})

const id = '00000000-0000-4000-8000-000000000401' as CloudServerId
const period = '00000000-0000-4000-8000-000000000402'
const expiresAt = '2027-01-24T12:00:00Z'
const machine = {
  id, entitlementId: period, name: 'Loja', planCode: 'start', state: 'ready', guestState: 'running',
  ipv4: '203.0.113.7', expiresAt,
}
const account = {
  enabled: true, canBuy: true, offers: [], bindings: [],
  plans: [{ code: 'start', name: 'Start', vcpu: 2, memoryMb: 3072, diskGb: 30, priceUsdCents: 1463 }],
  entitlements: [{ id: period, planCode: 'start', quantity: 2, expiresAt, renewable: true, available: 1 }],
  machines: [machine],
}

function fixture(data: unknown = account, config: Config = {}, ctx = new Context()) {
  contexts.push(ctx)
  const host = new FixtureAccount(ctx)
  const login = (session: string | undefined) => host.getPlatformSession.mockResolvedValue(session === undefined ? null : {
    origin: 'https://code.verboo.ai', token: 'fixture-token', userId: null, sessionId: session as AccountSessionId,
  })
  login('login-a')
  host.resolveToken.mockResolvedValue('fixture-token')
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ data }))
  vi.stubGlobal('fetch', fetch)
  const watch = (states: DeepSeekAccount['watch']) => { host.watch.mockImplementation(states) }
  return { product: new VerbooProduct(ctx, config), account: host, fetch, login, watch, signal: new AbortController().signal }
}

describe('customer servers', () => {
  it('projects the account without provider or internal period details', async () => {
    const f = fixture({ ...account, machines: [{ ...machine, provider: 'never-return', failureCode: 'never-return' }] })
    const result = await f.product.getServers(f.signal)
    expect(result).toEqual({ ok: true, data: { enabled: true, canBuy: true, waiting: 1, servers: [{
      id, name: 'Loja', plan: { name: 'Start', vcpu: 2, memoryGb: 3, diskGb: 30 }, status: 'running',
      address: '203.0.113.7', expiresAt, renewable: true,
    }] } })
    expect(f.fetch.mock.calls[0]![0]).toBe('https://code.verboo.ai/api/me/vps')
  })

  it.each([
    ['ready', 'stopped', 'stopped'], ['ready', 'installing', 'reinstalling'], ['creating', '', 'creating'],
    ['suspended', 'running', 'suspended'], ['terminating', '', 'terminating'], ['terminated', '', 'terminated'],
    ['a-later-state', 'running', 'unknown'],
  ])('reads %s with the environment "%s" as %s', async (state, guestState, status) => {
    const { ipv4: _address, ...unaddressed } = machine
    const f = fixture({ ...account, plans: [], entitlements: [], machines: [{ ...unaddressed, state, guestState }] })
    const result = await f.product.getServers(f.signal)
    expect(result.ok && result.data.servers[0]).toMatchObject({ status, plan: null, address: null, renewable: false })
  })

  it('sends the server name only to erase it and never sends an unknown command', async () => {
    const f = fixture()
    expect(await f.product.controlServer(id, 'stop', null, f.signal)).toEqual({ ok: true, data: null })
    expect(await f.product.controlServer(id, 'reinstall', 'Loja', f.signal)).toEqual({ ok: true, data: null })
    expect(f.fetch.mock.calls.map(([url, init]) => [url, init?.method, init?.body])).toEqual([
      [`https://code.verboo.ai/api/me/vps/${id}/commands`, 'POST', '{"kind":"stop"}'],
      [`https://code.verboo.ai/api/me/vps/${id}/commands`, 'POST', '{"kind":"reinstall","confirmName":"Loja"}'],
    ])
    expect(await f.product.controlServer('../admin' as CloudServerId, 'stop', null, f.signal)).toEqual({ ok: false, code: 'contract_error' })
    expect(await f.product.controlServer(id, 'delete' as 'stop', null, f.signal)).toEqual({ ok: false, code: 'contract_error' })
    expect(f.fetch).toHaveBeenCalledTimes(2)
  })

  it('changes only the name of an owned server', async () => {
    const f = fixture()
    expect(await f.product.renameServer(id, 'Loja nova', f.signal)).toEqual({ ok: true, data: null })
    expect(f.fetch.mock.calls.map(([url, init]) => [url, init?.method, init?.body])).toEqual([
      [`https://code.verboo.ai/api/me/vps/${id}`, 'PATCH', '{"name":"Loja nova"}'],
    ])
    expect(await f.product.renameServer('../admin' as CloudServerId, 'Loja', f.signal)).toEqual({ ok: false, code: 'contract_error' })
    expect(f.fetch).toHaveBeenCalledOnce()
  })

  it('refuses to read or command without a signed-in account', async () => {
    const f = fixture()
    f.login(undefined)
    expect(await f.product.renameServer(id, 'Loja', f.signal)).toEqual({ ok: false, code: 'signed_out' })
    expect(await f.product.getServerUsage(id, f.signal)).toEqual({ ok: false, code: 'signed_out' })
    expect(await f.product.getServers(f.signal)).toEqual({ ok: false, code: 'signed_out' })
    expect(await f.product.controlServer(id, 'start', null, f.signal)).toEqual({ ok: false, code: 'signed_out' })
    expect(await f.product.hasServers()).toBe(false)
    expect(f.fetch).not.toHaveBeenCalled()
  })

  it('points purchases at the official servers page', () => {
    expect(fixture().product.serversURL()).toBe('https://code.verboo.ai/dashboard/vps')
  })
})

describe('work on a server', () => {
  const command = { command: 'true', directory: '/root', timeoutSeconds: 5 }
  // Nothing listens on the discard port of this computer.
  const connection = { address: '127.0.0.1:9', fingerprint: 'a'.repeat(64), ticket: 'fixture.ticket', expiresAt }

  it('asks the account for a ticket of that server before connecting', async () => {
    const f = fixture(connection)
    expect(await f.product.runOnServer(id, command, f.signal)).toEqual({ ok: false, code: 'server_unreachable' })
    expect(await f.product.uploadToServer(id, { root: import.meta.dirname, files: ['vps.spec.ts'], directory: '/root' }, f.signal)).toEqual({ ok: false, code: 'server_unreachable' })
    expect(f.fetch.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      [`https://code.verboo.ai/api/me/vps/${id}/connection`, 'POST'], [`https://code.verboo.ai/api/me/vps/${id}/connection`, 'POST'],
    ])
  })

  it('never connects to an address or certificate it cannot check', async () => {
    for (const wrong of [{ address: 'example.com:7443' }, { fingerprint: '' }, { ticket: 'a\r\nb: c' }]) {
      const f = fixture({ ...connection, ...wrong })
      expect(await f.product.runOnServer(id, command, f.signal)).toEqual({ ok: false, code: 'contract_error' })
    }
    const f = fixture(connection)
    f.login(undefined)
    expect(await f.product.runOnServer(id, command, f.signal)).toEqual({ ok: false, code: 'signed_out' })
    expect(f.fetch).not.toHaveBeenCalled()
  })
})

describe('what a server is using', () => {
  const run = (stdout: string, exitCode = 0) => ({ exitCode, stdout, stderr: '', truncated: false, timedOut: false })
  const read = async (finished: unknown, status = 200) => {
    const { server } = await serve((_request, response) => { answer(response, status, finished) })
    const f = fixture({ ...server, expiresAt })
    return f.product.getServerUsage(id, f.signal)
  }

  it('measures over one connection of its own and ignores what the profile of the customer prints', async () => {
    let command: unknown
    const { server, seen } = await serve(async (request, response) => {
      command = JSON.parse(await text(request))
      answer(response, 200, run('Bem-vindo\nverboo-usage [1,1,1,1,1,1,1]\nverboo-usage [2000000,1000000,4,3221225472,6442450944,30000000000,70000000000]\nbye\n'))
    })
    const f = fixture({ ...server, expiresAt })
    expect(await f.product.getServerUsage(id, f.signal)).toEqual({ ok: true, data: {
      cpu: { percent: 50, cores: 4 },
      memory: { usedBytes: 3221225472, totalBytes: 6442450944 },
      disk: { usedBytes: 30000000000, totalBytes: 100000000000 },
    } })
    expect(seen).toHaveBeenCalledOnce()
    expect(command).toMatchObject({ directory: '/', timeoutSeconds: 5 })
  })

  it('keeps each share within its limit', async () => {
    expect(await read(run('verboo-usage [9000000,1000000,2,-4096,1000,0,10]\n'))).toMatchObject({ ok: true, data: {
      cpu: { percent: 100 }, memory: { usedBytes: 0 }, disk: { usedBytes: 0, totalBytes: 10 },
    } })
    expect(await read(run('verboo-usage [0,1000000,2,5000,1000,0,10]\n'))).toMatchObject({ ok: true, data: {
      cpu: { percent: 0 }, memory: { usedBytes: 1000, totalBytes: 1000 },
    } })
  })

  it.each([
    ['nothing marked', run('hello')], ['a failed command', run('verboo-usage [1,1,1,1,1,1,1]', 1)], ['no JSON', run('verboo-usage [1,,]')],
    ['no processors', run('verboo-usage [1,1,0,1,1,1,1]')], ['no memory limit', run('verboo-usage [1,1,1,1,"max",1,1]')],
  ])('gives no numbers for %s', async (_name, finished) => {
    expect(await read(finished)).toEqual({ ok: false, code: 'command_not_run' })
  })

  it('says why a server that is off has no reading', async () => {
    expect(await read({ error: 'server_stopped' }, 409)).toEqual({ ok: false, code: 'server_stopped' })
  })
})

describe('whether the account has servers', () => {
  it('answers at once and learns in the background, separately for each login', async () => {
    const f = fixture()
    expect(await f.product.hasServers()).toBe(false)
    await vi.waitFor(async () => { expect(await f.product.hasServers()).toBe(true) })
    expect(f.fetch).toHaveBeenCalledOnce()
    f.login('login-b')
    expect(await f.product.hasServers()).toBe(false)
  })

  it('stays off for an account without servers and does not ask again for a minute', async () => {
    vi.useFakeTimers()
    const f = fixture({ ...account, machines: [] })
    await f.product.getServers(f.signal)
    expect(await f.product.hasServers()).toBe(false)
    expect(f.fetch).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(60_000)
    await f.product.hasServers()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.fetch).toHaveBeenCalledTimes(2)
  })

  it('keeps the last answer when a refresh fails, and off when nothing was ever read', async () => {
    vi.useFakeTimers()
    const f = fixture()
    await f.product.getServers(f.signal)
    f.fetch.mockImplementation(async () => Response.json({ data: { enabled: 'invalid' } }))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await f.product.hasServers()).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(await f.product.hasServers()).toBe(true)
    f.login('login-b')
    expect(await f.product.hasServers()).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(await f.product.hasServers()).toBe(false)
  })
})

describe('projects on a server', () => {
  const main = 'session-main' as SessionId
  const shop = '/work/shop'
  const ticketURL = `https://code.verboo.ai/api/me/vps/${id}/connection`

  /** The account of this file with a server that runs an engine, and this computer with one project that was there before. */
  async function cloudFixture() {
    vi.stubEnv('DSH_HOME', '/fixture-home')
    const engine = new Engine()
    const { server, requests } = await serveCloud({ engine: async (request, response) => {
      const { method, payload } = JSON.parse(await text(request)) as { method: string; payload: unknown }
      answer(response, 200, { result: await engine.call(method, payload) })
    } })
    const host = await computer()
    host.project(shop, main)
    const projects = await CloudProjects.open(host.ctx)
    await projects.claim(shop, id)
    await projects.leave({ id: main, server: id })
    await projects.close()
    engine.transfer.add(main, ['one', 'two', 'three', 'four, there'])
    engine.rows = [row(main, { projections: { kind: 'cached', asOfSeq: 1, values: { title: 'Relatório' } } })]

    const f = fixture(account, { cloudFilesProgram: '/program' }, host.ctx)
    f.fetch.mockImplementation(async url => Response.json({ data: url === ticketURL ? server : account }))
    const states = new EventEmitter()
    f.watch(async function* (signal) {
      try {
        for await (const _state of on(states, 'state', { signal })) yield { status: 'signed-out' } as never
      } catch (error) {
        if (!signal.aborted) throw error
      }
    })
    /** How many times the server was entered with a ticket of the account. */
    const entered = () => requests.filter(request => request.startsWith('POST /v1/cloud/session')).length
    return { ...f, host, engine, states, entered }
  }

  it('need the program that copies files', async () => {
    const f = fixture()
    expect(await f.product.switchCloud(shop, main, id, {}, f.signal)).toEqual({ outcome: 'failed' })
    expect(await f.product.resolveCloudConflict(shop, 'a.ts', 'both')).toBeNull()
    expect(await f.product.restoreCloudFiles(shop)).toBe(false)
    expect(await f.product.allowCloudSecrets(shop, true)).toBe(false)
    await expect(f.product.abandonCloud(shop)).resolves.toBeUndefined()
    for (const leavesFirst of [false, true]) {
      const page = new AbortController()
      const places = f.product.watchCloud(page.signal)[Symbol.asyncIterator]()
      expect(await places.next()).toEqual({ done: false, value: { available: false, projects: [], servers: [] } })
      if (leavesFirst) page.abort()
      const ended = places.next()
      page.abort()
      expect(await ended).toEqual({ done: true, value: undefined })
    }
  })

  it('go there with a ticket of the account, and what the server kept takes its name', async () => {
    const f = await cloudFixture()
    const places = f.product.watchCloud(f.signal)[Symbol.asyncIterator]()
    expect((await places.next()).value).toMatchObject({ available: false })
    await f.product.getServers(f.signal)
    expect((await places.next()).value).toMatchObject({ available: true, projects: [{ path: shop, server: id, away: false }] })

    expect(await f.product.switchCloud(shop, main, id, {}, f.signal)).toEqual({ outcome: 'done' })
    expect(f.engine.transfer.texts(main)).toEqual(['one', 'two', 'three'])
    expect(f.host.sessionController.rename).toHaveBeenCalledExactlyOnceWith({ sessionId: expect.any(String) as string, title: 'Relatório · Loja' })
    expect(f.fetch.mock.calls.filter(([url]) => url === ticketURL)).toHaveLength(f.entered())

    const files = MemoryFiles.created.at(-1)
    expect(files?.options).toMatchObject({ program: '/program', data: dshHomePath('cloud-files') })
    files?.resolve.mockResolvedValueOnce(['a (server).ts'])
    expect(await f.product.resolveCloudConflict(shop, 'a.ts', 'both')).toEqual(['a (server).ts'])
    expect(await f.product.restoreCloudFiles(shop)).toBe(true)
    expect(await f.product.allowCloudSecrets(shop, true)).toBe(true)
    const abandon = vi.spyOn(CloudSessions.prototype, 'abandon')
    await f.product.abandonCloud(shop)
    expect(abandon).toHaveBeenCalledExactlyOnceWith(shop)
    for await (const value of f.product.watchCloud(f.signal)) {
      expect(value).toMatchObject({ available: true, projects: [{ path: shop, away: true, secrets: true }], servers: [{ id, state: 'ready' }] })
      break
    }
  })

  it('keep following the login after it could not be read, and tell when it can no longer be followed', async () => {
    const reset = vi.spyOn(CloudSessions.prototype, 'reset')
    onTestFinished(() => { reset.mockRestore() })
    const f = await cloudFixture()
    const warn = vi.spyOn(f.host.ctx.logger, 'warn').mockImplementation(() => undefined)
    await vi.waitFor(() => { expect([f.entered(), f.states.listenerCount('state')]).toEqual([1, 1]) })
    f.account.getPlatformSession.mockRejectedValueOnce(new Error('keychain locked'))
    f.states.emit('state')
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledExactlyOnceWith('Verboo cloud: the login could not be read: Error: keychain locked')
    })
    expect(reset).not.toHaveBeenCalled()
    f.login('login-b')
    f.states.emit('state')
    await vi.waitFor(() => { expect(reset).toHaveBeenCalledOnce() })
    f.states.emit('error', new Error('watch failed'))
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('cloud conversations: Error: watch failed')) })
  })

  it('enter the server again only with another login, until the product ends', async () => {
    const reset = vi.spyOn(CloudSessions.prototype, 'reset')
    onTestFinished(() => { reset.mockRestore() })
    const f = await cloudFixture()
    await vi.waitFor(() => { expect([f.entered(), f.states.listenerCount('state')]).toEqual([1, 1]) })
    const asked = f.account.getPlatformSession.mock.calls.length
    f.states.emit('state')
    await vi.waitFor(() => { expect(f.account.getPlatformSession.mock.calls.length).toBeGreaterThan(asked) })
    f.login('login-b')
    f.states.emit('state')
    await vi.waitFor(() => { expect(f.entered()).toBe(2) }, { timeout: 5_000 })
    expect(reset).toHaveBeenCalledOnce()

    const answering = Promise.withResolvers<null>()
    const reading = f.account.getPlatformSession.mockReturnValue(answering.promise).mock.calls.length
    f.states.emit('state')
    await vi.waitFor(() => { expect(f.account.getPlatformSession.mock.calls.length).toBeGreaterThan(reading) })
    await f.host.ctx.fiber.dispose()
    answering.resolve(null)
    await vi.waitFor(() => { expect(f.states.listenerCount('state')).toBe(0) })
    expect(reset).toHaveBeenCalledOnce()
    expect(await f.product.switchCloud(shop, main, id, {}, f.signal)).toEqual({ outcome: 'failed' })
  })
})
