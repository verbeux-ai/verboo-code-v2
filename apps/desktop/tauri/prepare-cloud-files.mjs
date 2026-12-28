/** Build the program that keeps project files the same on a computer and on a customer server. */
import { spawn } from 'node:child_process'
import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const systems = { darwin: 'darwin', linux: 'linux', win32: 'windows' }
const architectures = { arm64: 'arm64', x64: 'amd64' }

/**
 * Compile the program for this computer from the locked modules, with the licenses it must carry.
 * @param repository - Workspace root holding `native/cloud-files`.
 * @param destination - Directory that receives both files.
 * @returns Path to the executable.
 */
export async function prepareCloudFiles(repository, destination) {
  const source = join(repository, 'native/cloud-files')
  const executable = join(destination, process.platform === 'win32' ? 'verboo-files.exe' : 'verboo-files')
  await mkdir(destination, { recursive: true })
  await new Promise((resolve, reject) => {
    const child = spawn('go', ['build', '-trimpath', '-buildvcs=false', '-ldflags=-s -w', '-o', executable, '.'], {
      cwd: source, stdio: 'inherit',
      env: {
        ...process.env, GOWORK: 'off', GOFLAGS: '-mod=readonly',
        GOOS: systems[process.platform], GOARCH: architectures[process.arch],
        // Only macOS needs C code, to be told about changes instead of looking for them.
        CGO_ENABLED: process.platform === 'darwin' ? '1' : '0',
      },
    })
    child.once('error', error => reject(new Error('Go is required to build the cloud files program', { cause: error })))
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`cloud files build exited ${code}`)))
  })
  await copyFile(join(source, 'THIRD-PARTY-LICENSES'), join(destination, 'VERBOO-FILES-LICENSES'))
  return executable
}
