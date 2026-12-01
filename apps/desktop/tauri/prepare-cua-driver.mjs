import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { promisify } from 'node:util'

const version = '0.56.9'
const mac = ['darwin-universal', '0ba9da18c5b782fd1ef6d30c64674a349a188dcc5fa2dffc8b52fbabfc511bdf']
const archives = {
  'darwin-arm64': mac,
  'darwin-x64': mac,
  'linux-x64': ['linux-x86_64', 'b5605436262e7ceaaea45d138f6794d952a01d2c91c9ab94ba083071610c56d5'],
  'linux-arm64': ['linux-arm64', '02e8f77174bf50a5f3c1bb6cabeb9eb11bc1380aac0f6197e62fadff98fb193a'],
  'win32-x64': ['windows-x86_64', '405b4c8ea06a570bb233181d75899c5c9d01d8dd42d13dba5b6d0c080e71a59e'],
  'win32-arm64': ['windows-arm64', 'bc96322825cab4624b6696d921f0085527d5d9ca2c0923cf502af66caef6cd6d'],
}

/**
 * Stage the pinned helper from its verified release archive.
 * @param repository - Workspace root supplying the archive extractor.
 * @param output - Desktop build directory for downloaded archives.
 * @param destination - Directory that will contain the executable.
 * @returns Path to the staged helper on supported desktop targets.
 */
export async function prepareCuaDriver(repository, output, destination) {
  const release = archives[process.platform + '-' + process.arch]
  if (release === undefined) return undefined
  const [target, expected] = release
  const windows = process.platform === 'win32'
  const binary = windows ? 'cua-driver.exe' : 'cua-driver'
  const name = `cua-driver-rs-${version}-${target}-binary.${windows ? 'zip' : 'tar.gz'}`
  await mkdir(output, { recursive: true })
  await mkdir(destination, { recursive: true })
  const staging = await mkdtemp(join(destination, 'cua-driver-staging-'))
  try {
    const cache = join(output, name)
    let bytes = await readFile(cache).catch(error => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    const digest = data => createHash('sha256').update(data).digest('hex')
    if (bytes === undefined || digest(bytes) !== expected) {
      const origin = 'https://github.com/trycua/cua/releases/download/'
      const response = await fetch(`${origin}cua-driver-rs-v${version}/${name}`, { signal: AbortSignal.timeout(120_000) })
      if (!response.ok) throw new Error(`Computer Use helper download failed: HTTP ${response.status}`)
      bytes = Buffer.from(await response.arrayBuffer())
      if (digest(bytes) !== expected) throw new Error('Computer Use helper archive checksum mismatch')
      await writeFile(cache, bytes)
    }
    const verified = join(staging, name)
    await writeFile(verified, bytes)
    if (windows) {
      const require = createRequire(join(repository, 'package.json'))
      await require('extract-zip')(verified, { dir: staging })
    } else {
      await promisify(execFile)('tar', ['-xzf', verified, '-C', staging, binary])
    }
    const extracted = join(staging, binary)
    // The launchers only consume the verified executable, never other archive members.
    await chmod(extracted, 0o755)
    const executable = join(destination, binary)
    if (windows) await copyFile(extracted, executable)
    else await rename(extracted, executable)
    return executable
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
