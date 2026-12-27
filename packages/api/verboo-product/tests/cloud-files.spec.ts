/** The files controller with a real child process that speaks the protocol of the program. */
import type * as ChildProcessModule from 'node:child_process'
import { ChildProcess, type SpawnOptions } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { CloudFiles, CloudFilesError, type CloudFilesOptions } from '../src/cloud-files.ts'

// Windows does not start scripts by themselves, so Node starts this one everywhere.
vi.mock('node:child_process', async (load) => {
  const actual = await load<typeof ChildProcessModule>()
  const spawn = (file: string, args: readonly string[], options: SpawnOptions) =>
    file.endsWith('.cjs') ? actual.spawn(process.execPath, [file, ...args], options) : actual.spawn(file, args, options)
  return { ...actual, spawn }
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

/** Answers by project, and writes what it received next to its state. */
const program = String.raw`
const { appendFileSync } = require('node:fs')
const log = value => appendFileSync(process.env.MUTAGEN_DATA_DIRECTORY + '/received', JSON.stringify(value) + '\n')
const say = value => process.stdout.write(JSON.stringify(value) + '\n')
const same = project => ({ project, state: 'same', conflicts: [], problems: [] })
let asked
log({ arguments: process.argv.slice(2), environment: Object.keys(process.env) })
require('node:readline').createInterface({ input: process.stdin }).on('line', (text) => {
  const { id, ...rest } = JSON.parse(text)
  log(rest)
  if (rest.do === 'access') say({ id: asked, secrets: [JSON.stringify(rest)] })
  else if (rest.do === 'keep') {
    say({ projects: [same(rest.project)] })
    say({ id: 999 })
    say({ id, directory: '/root/' + rest.name })
  } else if (rest.do === 'secrets') {
    if (!rest.root.startsWith('need ')) return say({ id, secrets: ['.env'] })
    asked = id
    say({ need: 7, server: rest.root.slice(5), rejected: true })
  } else if (rest.do === 'resolve') say({ id, copies: ['a (server).ts'] })
  else if (rest.project === 'nonsense') say({ projects: 'all' })
  else if (rest.project === 'ends') process.exit(1)
  else if (rest.project === 'refuses') say({ id, error: 'full' })
  else if (rest.do === 'cut') return
  else say({ id })
}).on('close', () => { if (process.env.HOME === 'stays') setInterval(() => undefined, 1000) })
`

async function fixture(options: Partial<CloudFilesOptions> = {}) {
  const data = await mkdtemp(join(tmpdir(), 'dsh-verboo-files-'))
  const file = join(data, 'program.cjs')
  await writeFile(file, program)
  const changed = vi.fn()
  const warn = vi.fn()
  const access = vi.fn<CloudFilesOptions['access']>()
  const files = new CloudFiles({ program: file, data, access, changed, warn, ...options })
  onTestFinished(async () => {
    await files.close()
    await rm(data, { recursive: true, force: true })
  })
  const received = async () => (await readFile(join(data, 'received'), 'utf8')).trim().split('\n').map((line): unknown => JSON.parse(line))
  return { files, changed, warn, access, received }
}

const shop = { identity: 'shop', root: '/work/shop', server: 'one', name: 'shop', secrets: false }
const stopped = new CloudFilesError('stopped')

describe('files of projects used in the cloud', () => {
  it('starts one program with the first project and asks everything of it', async () => {
    vi.stubEnv('DSH_FIXTURE_SECRET', 'never-pass')
    const f = await fixture()
    f.files.cut('one')
    expect(f.files.stateOf('shop')).toBeUndefined()
    expect(await f.files.keep(shop)).toBe('/root/shop')
    expect(f.files.stateOf('shop')).toEqual({ state: 'same', files: 0, allFiles: 0, size: 0, copied: 0, received: 0, expected: 0, conflicts: [], problems: [], more: 0 })
    expect(f.changed).toHaveBeenCalledOnce()
    expect(await f.files.secrets('shop', '/work/shop')).toEqual(['.env'])
    expect(await f.files.resolve('shop', 'a.ts', 'both')).toEqual(['a (server).ts'])
    await f.files.restore('shop')
    f.files.cut('one')
    await f.files.commits('shop', 'server')
    await f.files.flush('shop')
    f.files.cut('one', true)
    await f.files.flush('shop', true)
    await f.files.pause('shop')

    const [started, ...asked] = await f.received()
    expect(started).toEqual({ arguments: ['host'], environment: expect.not.arrayContaining(['DSH_FIXTURE_SECRET']) as string[] })
    expect(asked).toEqual([
      { do: 'keep', project: 'shop', root: '/work/shop', server: 'one', name: 'shop', secrets: false },
      { do: 'secrets', project: 'shop', root: '/work/shop' },
      { do: 'resolve', project: 'shop', path: 'a.ts', keep: 'both' },
      { do: 'restore', project: 'shop' },
      { do: 'cut', server: 'one' },
      { do: 'git', project: 'shop', from: 'server' },
      { do: 'flush', project: 'shop' },
      { do: 'cut', server: 'one', all: true },
      { do: 'flush', project: 'shop', patient: true },
      { do: 'pause', project: 'shop' },
    ])
    expect(f.warn).not.toHaveBeenCalled()
  })

  it('tells the program how to reach a server, or that nobody knows', async () => {
    const f = await fixture()
    const access = { address: '127.0.0.1:9', fingerprint: 'a'.repeat(64), session: 'fixture-session' }
    f.access.mockResolvedValueOnce(access).mockRejectedValueOnce(new Error('no connection'))
    expect(await f.files.secrets('shop', 'need one')).toEqual([JSON.stringify({ do: 'access', need: 7, access })])
    expect(await f.files.secrets('shop', 'need two')).toEqual([JSON.stringify({ do: 'access', need: 7 })])
    expect(f.access.mock.calls).toEqual([['one', true], ['two', true]])
  })

  it('reports the reason of a refusal and goes on', async () => {
    const f = await fixture()
    await expect(f.files.flush('refuses')).rejects.toEqual(new CloudFilesError('full'))
    await f.files.flush('shop')
  })

  it.each(['nonsense', 'ends'])('ends every request of a program that %s, and starts it again', async (project) => {
    const f = await fixture()
    await f.files.keep(shop)
    await expect(f.files.flush(project)).rejects.toEqual(stopped)
    expect(f.files.stateOf('shop')).toBeUndefined()
    expect(f.changed).toHaveBeenCalledTimes(2)
    expect(f.warn).toHaveBeenCalledTimes(project === 'nonsense' ? 1 : 0)
    expect(await f.files.keep(shop)).toBe('/root/shop')
  })

  it('reports a program that cannot start', async () => {
    const f = await fixture({ program: join(tmpdir(), 'dsh-no-such-program') })
    await expect(f.files.flush('shop')).rejects.toEqual(stopped)
    expect(f.warn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'ENOENT' }))
  })

  it('answers nothing once it is closing', async () => {
    const f = await fixture()
    await f.files.keep(shop)
    f.changed.mockClear()
    const closing = f.files.close()
    await expect(f.files.flush('shop')).rejects.toEqual(stopped)
    await closing
    expect(f.changed).not.toHaveBeenCalled()
    await expect(f.files.flush('shop')).rejects.toEqual(stopped)
  })

  it('ends a program that does not leave in time', async () => {
    vi.stubEnv('HOME', 'stays')
    const f = await fixture()
    await f.files.keep(shop)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const kill = vi.spyOn(ChildProcess.prototype, 'kill')
    const closing = f.files.close()
    vi.advanceTimersByTime(9_999)
    expect(kill).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    await closing
    expect(kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
  })
})
