/**
 * Sign every Windows PE file the packaged runtime loads.
 *
 * Smart App Control blocks unsigned DLLs and Node addons even when the loading
 * process is signed, so the runtime's `.node` and `.dll` files need their own
 * Authenticode signature before the bundle is sealed. The Tauri `signCommand`
 * only covers the files the bundler knows about, which is why the runtime is
 * signed here, before packaging, the same way macOS signs its embedded Mach-O
 * binaries in `macos-signing.mjs`.
 */
import { closeSync, existsSync, globSync, openSync, readSync, readdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { delimiter, extname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** DOS header field holding the offset of the PE signature. */
const PE_OFFSET_FIELD = 0x3c
/** Optional-header magic values that select the data-directory layout. */
const PE32_MAGIC = 0x10b
const PE32_PLUS_MAGIC = 0x20b
/** Data-directory index of the Authenticode certificate table. */
const CERTIFICATE_TABLE_INDEX = 4
/** Bytes from the optional header to its data directories, per magic. */
const DATA_DIRECTORIES_OFFSET = { [PE32_MAGIC]: 96, [PE32_PLUS_MAGIC]: 112 }
/** Bytes read from the start of a file to locate the PE header. */
const DOS_HEADER_BYTES = 64
/** Bytes read from the PE signature to the end of the data directories. */
const PE_HEADER_BYTES = 264
/** Extensions a Windows runtime can load as native code. */
const NATIVE_EXTENSIONS = ['node', 'dll', 'exe']

/**
 * Read the Authenticode certificate table location from a PE image.
 * @param file - Absolute path of a candidate binary.
 * @returns The table's file offset and size, or undefined when the file is not a PE image.
 */
export function readCertificateTable(file) {
  const descriptor = openSync(file, 'r')
  try {
    const dos = Buffer.alloc(DOS_HEADER_BYTES)
    if (readSync(descriptor, dos, 0, DOS_HEADER_BYTES, 0) !== DOS_HEADER_BYTES) return undefined
    if (dos.toString('latin1', 0, 2) !== 'MZ') return undefined
    const offset = dos.readUInt32LE(PE_OFFSET_FIELD)
    const header = Buffer.alloc(PE_HEADER_BYTES)
    if (readSync(descriptor, header, 0, PE_HEADER_BYTES, offset) !== PE_HEADER_BYTES) return undefined
    if (header.toString('latin1', 0, 4) !== 'PE\0\0') return undefined
    const magic = header.readUInt16LE(24)
    const directories = DATA_DIRECTORIES_OFFSET[magic]
    if (directories === undefined) return undefined
    const entry = 24 + directories + CERTIFICATE_TABLE_INDEX * 8
    return { offset: header.readUInt32LE(entry), size: header.readUInt32LE(entry + 4) }
  } finally {
    closeSync(descriptor)
  }
}

/**
 * List the Windows PE files under a directory that carry no Authenticode signature.
 * @param directory - Runtime root to scan.
 * @returns Absolute paths of unsigned PE images, sorted.
 */
export function listUnsignedRuntimeBinaries(directory) {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && NATIVE_EXTENSIONS.includes(extname(entry.name).slice(1).toLowerCase()))
    .map(entry => join(entry.parentPath, entry.name))
    .filter(file => {
      const table = readCertificateTable(file)
      return table !== undefined && (table.offset === 0 || table.size === 0)
    })
    .sort()
}

/**
 * Read the signing command Tauri would use, so the runtime is signed by the
 * same identity and timestamp service as the application itself.
 * @param configPath - Tauri signing configuration written by windows-artifact-signing.ps1.
 * @returns The command and its arguments, with `%1` marking the file placeholder.
 */
async function readSignCommand(configPath) {
  const configuration = JSON.parse(await readFile(configPath, 'utf8'))
  const command = configuration?.bundle?.windows?.signCommand
  if (typeof command?.cmd !== 'string' || command.cmd.length === 0
    || !Array.isArray(command.args) || !command.args.every(argument => typeof argument === 'string')
    || !command.args.includes('%1')) {
    throw new Error('Windows Artifact Signing requires a command path and string arguments with a file placeholder')
  }
  return command
}

function locateWindowsSignTool() {
  const programFiles = process.env['ProgramFiles(x86)'] ?? process.env.ProgramFiles
  if (programFiles) {
    const sdk = join(programFiles, 'Windows Kits', '10', 'bin')
    const architectures = { x64: ['x64', 'x86'], arm64: ['arm64', 'x64', 'x86'], ia32: ['x86'] }[process.arch] ?? []
    for (const architecture of architectures) {
      const candidates = globSync(`10.*/${architecture}/signtool.exe`, { cwd: sdk })
        .sort((left, right) => right.localeCompare(left, 'en', { numeric: true }))
      if (candidates[0]) return join(sdk, candidates[0])
    }
  }
  const path = (process.env.PATH ?? '').split(delimiter)
    .filter(isAbsolute)
    .map(directory => join(directory, 'signtool.exe'))
    .find(existsSync)
  if (!path) throw new Error('Install Windows SDK SignTool or make signtool.exe available on PATH')
  return path
}

/** Resolve one signing command for the Tauri installer, helper and embedded runtime. */
export async function resolveWindowsSigning({
  platform = process.platform,
  configPath = process.env.VERBOO_WINDOWS_ARTIFACT_SIGNING_CONFIG,
  thumbprint = process.env.VERBOO_WINDOWS_SIGNING_THUMBPRINT,
  required = process.env.VERBOO_REQUIRE_WINDOWS_SIGNING === 'true',
  locateSignTool = locateWindowsSignTool,
} = {}) {
  if (platform !== 'win32') {
    if (configPath) throw new Error('Artifact Signing requires a Windows desktop build on Windows')
    return undefined
  }
  if (configPath) return { command: await readSignCommand(configPath), tauriConfig: configPath }
  if (thumbprint) {
    if (!/^[a-f0-9]{40}$/i.test(thumbprint)) throw new Error('Invalid Windows code signing certificate thumbprint')
    const signer = fileURLToPath(new URL('./windows-sign-artifact.mjs', import.meta.url))
    const command = { cmd: process.execPath, args: [signer, locateSignTool(), '--thumbprint', thumbprint, '%1'] }
    return { command, tauriConfig: JSON.stringify({ bundle: { windows: { signCommand: command } } }) }
  }
  if (required) throw new Error('Windows runtime signing is required but no signing configuration was provided')
  return undefined
}

/**
 * Run the signing command for one file and fail the build when it does not succeed.
 * @param command - Signing command and arguments.
 * @param file - Binary to sign.
 * @returns After the command exits successfully.
 */
export function runSignCommand(command, file) {
  return new Promise((resolve, reject) => {
    const child = spawn(command.cmd, command.args.map(argument => argument === '%1' ? file : argument), {
      stdio: 'inherit',
      windowsHide: true,
    })
    child.once('error', reject)
    child.once('exit', code => (code === 0
      ? resolve()
      : reject(new Error(`Authenticode signing failed for ${file}`))))
  })
}

/**
 * Sign every unsigned Windows PE file the packaged runtime loads.
 *
 * Files that already carry a signature (official Node, the Microsoft CRT,
 * third-party signed addons) are left untouched, and non-PE files (the macOS
 * and Linux prebuilds that ship inside the same tree) are ignored.
 *
 * @param directory - Staged runtime root.
 * @param command - Optional signing command resolved for this build.
 * @param run - Signing subprocess runner.
 * @returns The signed file paths.
 */
export async function signWindowsRuntime(directory, command, run = runSignCommand) {
  if (command === undefined) return []
  const files = listUnsignedRuntimeBinaries(directory)
  for (const file of files) await run(command, file)
  return files
}
