/**
 * Pack the engine that runs on a customer server for the current Linux architecture: the product
 * dependency closure, the official Node binary and the program that keeps project files the same.
 *
 * Usage: node scripts/cloud-engine.mjs <output directory>, after `pnpm run build:artifacts`.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { packRuntime } from '../apps/desktop/tauri/pack-runtime.mjs'
import { prepareCloudFiles } from '../apps/desktop/tauri/prepare-cloud-files.mjs'
import { discardRuntimeBuildInputs, selectRuntimeTarget, stageNode } from '../apps/desktop/tauri/prepare-runtime.mjs'

if (process.platform !== 'linux') throw new Error('the engine runs on Linux, so it is packed there')
if (process.argv[2] === undefined) throw new Error('usage: node scripts/cloud-engine.mjs <output directory>')
const output = resolve(process.argv[2])
const repository = resolve(import.meta.dirname, '..')
const run = promisify(execFile)
const staging = await mkdtemp(join(tmpdir(), 'verboo-engine-'))
try {
  const application = await packRuntime({
    repository, staging, packageManager: join(repository, 'node_modules/pnpm/bin/pnpm.mjs'),
    roots: ['@deepseek-ai/dsh', '@deepseek-ai/dsh-verboo-cloud'],
  })
  await discardRuntimeBuildInputs(application)
  await selectRuntimeTarget(application)
  await prepareCloudFiles(repository, join(staging, 'bin'))
  const fetched = join(staging, 'fetched')
  await mkdir(fetched)
  const node = await stageNode(repository, fetched)
  await mkdir(join(staging, 'node/bin'), { recursive: true })
  await rename(join(fetched, node), join(staging, 'node/bin', node))
  await rename(join(fetched, 'NODE-LICENSE'), join(staging, 'node/LICENSE'))
  // The packed command must start with the packed Node before a server ever receives it.
  await run(join(staging, 'node/bin', node), [join(application, 'node_modules/@deepseek-ai/dsh/lib/bin.js'), '--version'])
  await mkdir(output, { recursive: true })
  const name = `verboo-engine-linux-${process.arch}.tar.gz`
  await run('tar', ['-czf', join(output, name), '--sort=name', '--owner=0', '--group=0', '--numeric-owner', '-C', staging, 'application', 'bin', 'node'])
  const hash = createHash('sha256')
  for await (const part of createReadStream(join(output, name))) hash.update(part)
  const digest = hash.digest('hex')
  await writeFile(join(output, `${name}.sha256`), `${digest}  ${name}\n`)
  console.log(`${name} ${digest}`)
} finally {
  await rm(staging, { recursive: true, force: true })
}
