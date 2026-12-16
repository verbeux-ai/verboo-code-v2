/** Materialize the installed Intel SDK closure once per content hash. */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import { createBrotliDecompress } from 'node:zlib'

const resources = import.meta.dirname
const archive = join(resources, 'closure.tar.br')
const expected = (await readFile(join(resources, 'closure.sha256'), 'utf8')).trim()
if (!/^[a-f0-9]{64}$/u.test(expected)) throw new Error('The SDK closure checksum is invalid')
const cache = process.env.DSH_RESOURCE_CACHE ?? join(homedir(), '.cache', 'deepseek-harness', 'resources')
if (!isAbsolute(cache)) throw new Error('DSH_RESOURCE_CACHE must be an absolute directory')
const closures = join(cache, 'sdk-closures')
const destination = join(closures, expected)

async function isComplete(directory) {
  try {
    return await readFile(join(directory, 'complete'), 'utf8') === expected
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

async function extract(directory) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(archive)) hash.update(chunk)
  if (hash.digest('hex') !== expected) throw new Error('The installed SDK closure failed checksum verification')

  const tar = spawn('/usr/bin/tar', ['-xf', '-', '-C', directory], { stdio: ['pipe', 'ignore', 'inherit'] })
  const [completion, input] = await Promise.allSettled([
    once(tar, 'close'),
    pipeline(createReadStream(archive), createBrotliDecompress(), tar.stdin),
  ])
  if (completion.status === 'rejected') throw completion.reason
  if (completion.value[0] !== 0) throw new Error(`SDK closure extraction failed: ${completion.value.join(' ')}`)
  if (input.status === 'rejected') throw input.reason
}

if (!(await isComplete(destination))) {
  await mkdir(closures, { recursive: true, mode: 0o700 })
  const staging = await mkdtemp(join(closures, '.unpack-'))
  try {
    await extract(staging)
    await writeFile(join(staging, 'complete'), expected)
    try {
      await rename(staging, destination)
    } catch (error) {
      if (error.code !== 'EEXIST' && error.code !== 'ENOTEMPTY') throw error
      if (!(await isComplete(destination))) throw error
    }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

const bootstrap = join(destination, 'runtime-bootstrap.mjs')
process.argv[1] = bootstrap
const entry = pathToFileURL(bootstrap)
entry.searchParams.set('resources', resources)
await import(entry.href)
