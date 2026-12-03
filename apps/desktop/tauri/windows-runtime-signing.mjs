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
import { closeSync, globSync, openSync, readSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { join } from 'node:path'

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
 * Whether a file is a Windows PE image, which is the only kind Authenticode can sign.
 * @param file - Absolute path of a candidate binary.
 * @returns true for a PE image.
 */
export function isWindowsPe(file) {
  return readCertificateTable(file) !== undefined
}

/**
 * Whether a PE image already carries an Authenticode certificate table.
 * @param file - Absolute path of a PE image.
 * @returns true when the image is signed.
 */
export function hasAuthenticodeSignature(file) {
  const table = readCertificateTable(file)
  return table !== undefined && table.offset !== 0 && table.size !== 0
}

/**
 * List the Windows PE files under a directory that carry no Authenticode signature.
 * @param directory - Runtime root to scan.
 * @returns Absolute paths of unsigned PE images, sorted.
 */
export function listUnsignedRuntimeBinaries(directory) {
  return NATIVE_EXTENSIONS
    .flatMap(extension => globSync(`**/*.${extension}`, { cwd: directory }))
    .map(relative => join(directory, relative))
    .filter(file => isWindowsPe(file) && !hasAuthenticodeSignature(file))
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

/**
 * Run the signing command for one file and fail the build when it does not succeed.
 * @param command - Signing command and arguments.
 * @param file - Binary to sign.
 * @returns After the command exits successfully.
 */
function runSignCommand(command, file) {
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
 * @param options - Target platform, signing configuration, requirement and command runner.
 * @returns The signed file paths.
 */
export async function signWindowsRuntime(directory, {
  platform = process.platform,
  configPath = process.env.VERBOO_WINDOWS_ARTIFACT_SIGNING_CONFIG,
  required = process.env.VERBOO_REQUIRE_WINDOWS_SIGNING === 'true',
  run = runSignCommand,
} = {}) {
  if (platform !== 'win32') return []
  if (configPath === undefined || configPath === '') {
    if (required) throw new Error('Windows runtime signing is required but no signing configuration was provided')
    return []
  }
  const command = await readSignCommand(configPath)
  const files = listUnsignedRuntimeBinaries(directory)
  for (const file of files) await run(command, file)
  return files
}
