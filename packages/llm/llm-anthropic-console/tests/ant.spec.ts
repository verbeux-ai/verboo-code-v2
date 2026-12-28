/** How the route runs `ant`: which program, in which environment, and how often. */
import { delimiter } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AntCli } from '../src/ant.ts'
import type { AntOptions } from '../src/ant.ts'
import { ANT, APPROVAL_URL, FakeAnt } from './fake-ant.ts'

const TOKEN = 'sk-ant-oat01-fixture'
const cli = (ant: FakeAnt, options: Partial<AntOptions> = {}) =>
  new AntCli(ant, { executable: 'ant', directory: '/fixture/home/anthropic-console', commandTimeoutMs: 1_000, signInTimeoutMs: 300_000, ...options })
const never = new AbortController().signal

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('finding the program', () => {
  it('looks where installers put it when PATH has none, and identifies it once', async () => {
    const ant = new FakeAnt()
    const search = vi.spyOn(ant, 'resolveExecutable')
    ant.onPath = undefined
    ant.installed = ANT
    const client = cli(ant)
    await expect(client.locate()).resolves.toBe(ANT)
    await expect(client.locate()).resolves.toBe(ANT)
    expect(search.mock.calls[1]?.[1]?.PATH?.split(delimiter)).toContain('/opt/homebrew/bin')
    expect(ant.commands).toEqual(['--version'])
  })

  it.each([
    ['Apache Ant', { code: 0, stdout: 'Apache Ant(TM) version 1.10.15 compiled on August 25 2024\n' }],
    ['a program that refuses the question', { code: 1 }],
  ])('passes over %s', async (_name, reply) => {
    const ant = new FakeAnt()
    ant.onPath = '/fixture/other/ant'
    ant.versions['/fixture/other/ant'] = reply
    await expect(cli(ant).locate()).resolves.toBeUndefined()
    ant.installed = ANT
    await expect(cli(ant).locate()).resolves.toBe(ANT)
  })

  it('does not mistake a failed search for a missing program', async () => {
    const ant = new FakeAnt()
    ant.resolveExecutable = async () => { throw new Error('search failed') }
    await expect(cli(ant).locate()).rejects.toThrow('search failed')
  })
})

describe('reading the token', () => {
  it('runs in its own directory without a credential, profile, or endpoint from the environment', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'ambient')
    vi.stubEnv('ANTHROPIC_PROFILE', 'work')
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://other.invalid')
    vi.stubEnv('ANTHROPIC_CONFIG_DIR', '/ambient')
    const ant = new FakeAnt(TOKEN)
    await expect(cli(ant).accessToken()).resolves.toBe(TOKEN)
    expect(ant.commands).toEqual(['--version', 'auth print-credentials --access-token'])
    for (const { env, stdio } of ant.spawned) {
      expect(env).toMatchObject({ ANTHROPIC_CONFIG_DIR: '/fixture/home/anthropic-console' })
      for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_PROFILE', 'ANTHROPIC_BASE_URL']) {
        expect(env).toHaveProperty(name, undefined)
      }
      expect(stdio.stdin).toBe('ignore')
    }
  })

  it('shares one read between callers and asks again five seconds later', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const ant = new FakeAnt(TOKEN)
    const client = cli(ant)
    const reads = () => ant.commands.filter(command => command.startsWith('auth print-credentials')).length
    await expect(Promise.all([client.accessToken(), client.accessToken()])).resolves.toEqual([TOKEN, TOKEN])
    await client.accessToken()
    expect(reads()).toBe(1)
    vi.setSystemTime(Date.now() + 5_000)
    await client.accessToken()
    expect(reads()).toBe(2)
  })

  it.each([
    ['nobody is signed in', new FakeAnt()],
    ['ant prints nothing', new FakeAnt('')],
    ['ant is missing', Object.assign(new FakeAnt(TOKEN), { onPath: undefined })],
  ])('finds none when %s', async (_name, ant) => {
    await expect(cli(ant).accessToken()).resolves.toBeUndefined()
  })

  it('reports a command that does not answer, then tries again', async () => {
    const ant = new FakeAnt(TOKEN)
    ant.replies.set('auth print-credentials', () => new Promise(() => {}))
    const client = cli(ant, { commandTimeoutMs: 20 })
    await expect(client.accessToken()).rejects.toMatchObject({ code: 'ANTHROPIC_COMMAND_TIMEOUT' })
    ant.replies.clear()
    await expect(client.accessToken()).resolves.toBe(TOKEN)
  })
})

describe('signing in', () => {
  it('gives the approval page to the caller and lets the callback port and the browser alone', async () => {
    const ant = new FakeAnt()
    // The program's output can arrive in pieces.
    ant.loginOutput = ['Authorization URL:\n\n  ', APPROVAL_URL.slice(0, 60), APPROVAL_URL.slice(60), '\n\nWaiting']
    const client = cli(ant)
    const attempt = client.signIn(ANT, never)
    await expect(attempt.url).resolves.toBe(APPROVAL_URL)
    expect(ant.commands).toEqual(['auth login --no-browser --callback-port 0 --timeout 300000ms'])
    ant.answer(TOKEN)
    await expect(attempt.completed).resolves.toBe(true)
    expect(client.signIns).toBe(1)
    await expect(client.accessToken()).resolves.toBe(TOKEN)
  })

  it('counts no sign-in the user refused', async () => {
    const ant = new FakeAnt()
    const client = cli(ant)
    const attempt = client.signIn(ANT, never)
    await attempt.url
    ant.answer()
    await expect(attempt.completed).resolves.toBe(false)
    expect(client.signIns).toBe(0)
  })

  it('ends without a page when the program fails first', async () => {
    const ant = new FakeAnt()
    ant.replies.set('auth login', async () => { throw new Error('spawn failed') })
    const attempt = cli(ant).signIn(ANT, never)
    await expect(attempt.url).resolves.toBeUndefined()
    await expect(attempt.completed).resolves.toBe(false)
  })

  it('stops the program when the caller gives up', async () => {
    const stop = new AbortController()
    const attempt = cli(new FakeAnt()).signIn(ANT, stop.signal)
    await attempt.url
    stop.abort()
    await expect(attempt.completed).resolves.toBe(false)
  })
})

describe('signing out', () => {
  it('removes the sign-in together with its organization', async () => {
    const ant = new FakeAnt(TOKEN)
    const client = cli(ant)
    await client.accessToken()
    await client.signOut()
    expect(ant.commands).toContain('auth logout --all')
    await expect(client.accessToken()).resolves.toBeUndefined()
  })

  it.each([
    ['ant refuses', (ant: FakeAnt) => { ant.replies.set('auth logout', async () => ({ code: 1 })) }],
    ['ant is missing', (ant: FakeAnt) => { ant.onPath = undefined }],
  ])('fails when %s', async (_name, arrange) => {
    const ant = new FakeAnt(TOKEN)
    arrange(ant)
    await expect(cli(ant).signOut()).rejects.toThrow('did not remove the stored sign-in')
  })
})
