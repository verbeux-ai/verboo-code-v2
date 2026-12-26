/** Prepare a portable, host-target Node installation and the production profile dependency closure. */
import { createHash } from 'node:crypto'
import { globSync } from 'node:fs'
import { chmod, copyFile, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { packRuntime } from './pack-runtime.mjs'
import { prepareCloudFiles } from './prepare-cloud-files.mjs'
import { prepareCuaDriver } from './prepare-cua-driver.mjs'
import { writeInstallationResolution } from './installation-resolution.mjs'
import { signWindowsRuntime } from './windows-runtime-signing.mjs'

async function run(command, args, cwd) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`runtime preparation exited ${code}`)))
  })
}

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) })
  if (!response.ok) throw new Error(`Node download failed: HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

/**
 * Resolve the native binding used by the packaged sign-in credential store.
 * @param cliManifest - Path to the CLI manifest in the staged runtime.
 * @returns The absolute path to the Windows keyring binding.
 */
export function resolveWindowsKeyring(cliManifest) {
  const app = createRequire(cliManifest).resolve('@deepseek-ai/dsh-verboo-app/package.json')
  const account = createRequire(app).resolve('@deepseek-ai/dsh-verboo-account/package.json')
  const keyring = createRequire(account).resolve('@napi-rs/keyring')
  return createRequire(keyring).resolve(`@napi-rs/keyring-win32-${process.arch}-msvc`)
}

/**
 * Stage the Microsoft CRT alongside the keyring binding. Node loads addons
 * with an altered Windows search path that starts in the addon's directory.
 * @param directory - Directory containing the packaged .node binding.
 * @param redist - Visual Studio redistributable directory, when supplied by the developer shell.
 */
export async function stageWindowsCrt(directory, redist = process.env.VCToolsRedistDir) {
  if (!redist) {
    const vswhere = join(process.env['ProgramFiles(x86)'], 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
    const { stdout } = await promisify(execFile)(vswhere, [
      '-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
      '-property', 'installationPath', '-utf8',
    ], { windowsHide: true })
    const install = stdout.trim()
    if (!install) throw new Error('Visual Studio C++ Build Tools are required for Windows packaging')
    const root = join(install, 'VC', 'Redist', 'MSVC')
    const versions = (await readdir(root)).filter(name => /^14\.\d+(?:\.\d+)*$/.test(name))
      .sort((left, right) => right.localeCompare(left, 'en', { numeric: true }))
    if (versions.length === 0) throw new Error('Microsoft Visual C++ Redistributable files are missing')
    redist = join(root, versions[0])
  }
  const target = join(redist, process.arch)
  const family = (await readdir(target, { withFileTypes: true }))
    .find(entry => entry.isDirectory() && /^Microsoft\.VC14\d\.CRT$/i.test(entry.name))
  if (!family) throw new Error('Microsoft Visual C++ CRT directory is missing for this architecture')
  const source = join(target, family.name)
  const files = (await readdir(source, { withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith('.dll'))
  if (!files.some(entry => entry.name.toLowerCase() === 'vcruntime140.dll')) {
    throw new Error('Microsoft Visual C++ vcruntime140.dll is missing')
  }
  for (const file of files) await copyFile(join(source, file.name), join(directory, file.name))
}

/**
 * Select the GNU/Linux addons required by the official Linux Node runtime before AppImage scans ELF files.
 * @param application - Private, installed production dependency closure.
 * @param target - Native carrier platform and architecture; Linux desktop targets use glibc.
 * @returns After retaining the glibc addon and the static Landlock sandbox launcher.
 */
export async function selectRuntimeTarget(application, { platform = process.platform, arch = process.arch } = {}) {
  if (platform !== 'linux') return
  if (!['x64', 'arm64'].includes(arch)) throw new Error('unsupported Linux desktop runtime target')
  const binaries = join(application, 'node_modules', `@deepseek-ai/node-addon-system-linux-${arch}`, 'bin')
  for (const required of ['glibc/system.node', 'landlock-run']) {
    const file = await stat(join(binaries, required))
    if (!file.isFile() || file.size === 0) throw new Error('required Linux desktop runtime binary is missing')
  }
  // The upstream package ships both libc variants. The Tauri GNU carrier and
  // official Node distribution cannot load musl; linuxdeploy's ldd cannot scan it.
  // Keep the independently linked Landlock launcher byte-for-byte, including its mode.
  await rm(join(binaries, 'musl'), { recursive: true, force: true })
  for (const relative of globSync(`node_modules/**/@koromix/koffi-linux-${arch}`, { cwd: application })) {
    const directory = join(application, relative)
    const gnu = await stat(join(directory, `linux_${arch}`, 'koffi.node'))
    if (!gnu.isFile() || gnu.size === 0) throw new Error('required glibc FFI binary is missing')
    await rm(join(directory, `musl_${arch}`), { recursive: true, force: true })
  }
  for (const relative of globSync('node_modules/**/node-pty/prebuilds', { cwd: application })) {
    const directory = join(application, relative)
    const addon = await stat(join(directory, `linux-${arch}`, 'pty.node'))
    if (!addon.isFile() || addon.size === 0) throw new Error('required Linux terminal addon is missing')
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name !== `linux-${arch}`) await rm(join(directory, entry.name), { recursive: true })
    }
  }
}

/**
 * Remove workspace package archives after the locked dependency graph has been installed.
 * @param application - Materialized private application; installed modules remain intact.
 * @returns After discarding build inputs that can contain additional unsigned native binaries.
 */
export async function discardRuntimeBuildInputs(application) {
  await rm(join(application, 'packages'), { recursive: true, force: true })
  await rm(join(application, '.pnpmfile.cjs'), { force: true })
}

/**
 * Stage the official Node binary of this process's version for the build target, with its license.
 * @param repository - Workspace root supplying the archive extractor.
 * @param staging - Directory that receives the binary.
 * @returns Name of the staged binary.
 */
export async function stageNode(repository, staging) {
  const { platform } = process
  if (!['darwin', 'linux', 'win32'].includes(platform)) throw new Error('unsupported Node runtime platform')
  const target = platform === 'win32' ? 'win' : platform
  const stem = `node-${process.version}-${target}-${process.arch}`
  const archiveName = `${stem}.${platform === 'win32' ? 'zip' : 'tar.gz'}`
  const base = `https://nodejs.org/dist/${process.version}`
  const checksums = (await download(`${base}/SHASUMS256.txt`)).toString('utf8')
  const expected = checksums.split('\n').map(line => line.trim().split(/\s+/))
    .find(([, name]) => name === archiveName)?.[0]
  if (!expected || !/^[a-f0-9]{64}$/.test(expected)) throw new Error('official Node checksum is missing')
  const bytes = await download(`${base}/${archiveName}`)
  if (createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error('Node archive integrity check failed')
  const archive = join(staging, archiveName)
  await writeFile(archive, bytes)
  const extracted = join(staging, 'node-source')
  await mkdir(extracted)
  if (platform === 'win32') {
    const require = createRequire(join(repository, 'package.json'))
    await require('extract-zip')(archive, { dir: extracted })
  } else {
    await run('tar', ['-xzf', archive, '-C', extracted], repository)
  }
  const node = platform === 'win32' ? 'node.exe' : 'node'
  await rename(join(extracted, stem, ...(platform === 'win32' ? [] : ['bin']), node), join(staging, node))
  await chmod(join(staging, node), 0o755)
  await copyFile(join(extracted, stem, 'LICENSE'), join(staging, 'NODE-LICENSE'))
  await rm(extracted, { recursive: true, force: true })
  await rm(archive)
  return node
}

/**
 * Publish a checked runtime without modifying the development home or an earlier valid runtime.
 * @param options - Build paths and optional Windows signing command owned by the launcher.
 * @returns The published runtime directory.
 */
export async function prepareRuntime({ repository, desktop, output, packageManager, windowsSignCommand }) {
  const runtime = join(output, 'runtime')
  const staging = join(output, 'runtime-staging')
  const previous = join(output, 'runtime-previous')
  await rm(staging, { recursive: true, force: true })
  await mkdir(staging, { recursive: true })
  try {
    const application = await packRuntime({ repository, staging, packageManager })
    await discardRuntimeBuildInputs(application)
    await selectRuntimeTarget(application)
    const { platform } = process
    if (await prepareCuaDriver(repository, output, staging) !== undefined) {
      await copyFile(join(desktop, 'tauri/CUA-DRIVER-LICENSE'), join(staging, 'CUA-DRIVER-LICENSE'))
    }
    await prepareCloudFiles(repository, staging)
    const node = await stageNode(repository, staging)
    const cliManifest = 'application/node_modules/@deepseek-ai/dsh/package.json'
    if (platform === 'win32') {
      await stageWindowsCrt(dirname(resolveWindowsKeyring(join(staging, cliManifest))))
    }
    await writeInstallationResolution(staging, join(staging, cliManifest))
    await copyFile(join(desktop, 'tauri/host.mjs'), join(staging, 'host.mjs'))
    await copyFile(join(desktop, 'tauri/installation-resolution.mjs'), join(staging, 'installation-resolution.mjs'))
    await copyFile(join(desktop, 'tauri/desktop.patch.yml'), join(staging, 'desktop.patch.yml'))
    // Smart App Control blocks unsigned DLLs and Node addons even inside a
    // signed process, so every PE file the runtime loads is signed before the
    // bundle is sealed. macOS signs its embedded Mach-O binaries the same way.
    const signed = await signWindowsRuntime(staging, windowsSignCommand)
    if (signed.length > 0) {
      console.log(`Verboo Code: signed ${signed.length} embedded Windows native binaries`)
    }
    await writeFile(join(staging, 'manifest.json'), JSON.stringify({
      node, host: 'host.mjs', cliManifest, workingDirectory: 'application', home: null,
    }, null, 2) + '\n')
    // Exercise the exact standalone Node binary and production dependency closure before publishing them.
    await new Promise((resolve, reject) => {
      const child = spawn(join(staging, node), ['--test', join(desktop, 'tauri/tests/host.test.mjs')], {
        cwd: repository, stdio: 'inherit',
        env: { ...process.env,
          VERBOO_TEST_CLI_MANIFEST: join(staging, cliManifest),
          VERBOO_TEST_HOST_MODULE: join(staging, 'host.mjs'),
          ...(platform === 'win32' ? { VERBOO_TAURI_CAPTURE_STARTUP_FILES: '1' } : {}),
        },
      })
      child.once('error', reject)
      child.once('exit', code => code === 0 ? resolve() : reject(new Error('packaged profile smoke failed')))
    })
    await rm(previous, { recursive: true, force: true })
    let moved = false
    try { await rename(runtime, previous); moved = true } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    try { await rename(staging, runtime) } catch (error) {
      if (moved) await rename(previous, runtime)
      throw error
    }
    await rm(previous, { recursive: true, force: true })
    return runtime
  } catch (error) {
    await rm(staging, { recursive: true, force: true })
    throw error
  }
}
