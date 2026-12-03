/** Sign one Windows binary and commit it only after a verified RFC 3161 timestamp. */
import { spawnSync } from 'node:child_process'
import { createReadStream, createWriteStream } from 'node:fs'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const azureTimestampUrl = 'http://timestamp.acs.microsoft.com/'
const localTimestampUrl = 'http://timestamp.digicert.com'
const maxTimestampAttempts = 3

function runSignTool(executable, args) {
  const result = spawnSync(executable, args, { encoding: 'utf8', timeout: 45_000, windowsHide: true })
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
  return {
    ok: result.status === 0,
    retryable: result.error?.code === 'ETIMEDOUT' || /timestamp server either could not be reached/i.test(output),
  }
}

/**
 * Sign once, retry timestamp service failures on fresh copies, then write and verify the bundled file.
 * @param options - SignTool, the Azure profile or local certificate thumbprint, and the binary path.
 * @param run - SignTool command runner.
 * @param pause - Delay between timestamp attempts.
 */
export async function signWindowsArtifact({ signTool, library, metadata, thumbprint, file }, run = runSignTool, pause = delay) {
  const name = basename(file)
  const local = thumbprint !== undefined
  if (local && !/^[a-f0-9]{40}$/i.test(thumbprint)) throw new Error('Invalid Windows code signing certificate thumbprint')
  const identity = local ? ['/sha1', thumbprint] : ['/dlib', library, '/dmdf', metadata]
  const timestampUrl = local ? localTimestampUrl : azureTimestampUrl
  const staging = await mkdtemp(join(local ? tmpdir() : dirname(metadata), 'verboo-sign-'))
  try {
    const signed = join(staging, `signed${extname(file)}`)
    const stamped = join(staging, `timestamped${extname(file)}`)
    await copyFile(file, signed)
    if (!run(signTool, ['sign', '/fd', 'SHA256', ...identity, signed]).ok) {
      throw new Error(`${local ? 'Local Windows signing' : 'Azure Artifact Signing'} failed for ${name}`)
    }

    for (let attempt = 1; attempt <= maxTimestampAttempts; attempt++) {
      await copyFile(signed, stamped)
      const timestamp = run(signTool, ['timestamp', '/tr', timestampUrl, '/td', 'SHA256', stamped])
      if (timestamp.ok) {
        if (!run(signTool, ['verify', '/pa', '/all', '/tw', stamped]).ok) {
          throw new Error(`Authenticode signature or timestamp verification failed for ${name}`)
        }
        // Tauri may keep the destination open without sharing deletion on Windows.
        // Preserve the existing file while installing the verified bytes.
        await pipeline(createReadStream(stamped), createWriteStream(file))
        if (!run(signTool, ['verify', '/pa', '/all', '/tw', file]).ok) {
          throw new Error(`Bundled Authenticode signature or timestamp verification failed for ${name}`)
        }
        return
      }
      if (!timestamp.retryable || attempt === maxTimestampAttempts) {
        throw new Error(`RFC 3161 timestamp failed for ${name} on attempt ${attempt}`)
      }
      console.warn(`Verboo Code: retrying the timestamp for ${name} (attempt ${attempt + 1}/${maxTimestampAttempts})`)
      await pause(attempt * 1000)
    }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [signTool, libraryOrFlag, metadataOrThumbprint, file] = process.argv.slice(2)
  if (!signTool || !libraryOrFlag || !metadataOrThumbprint || !file || process.argv.length !== 6) {
    throw new Error('Expected SignTool, a signing profile or certificate thumbprint, and the binary path')
  }
  const identity = libraryOrFlag === '--thumbprint'
    ? { thumbprint: metadataOrThumbprint }
    : { library: libraryOrFlag, metadata: metadataOrThumbprint }
  await signWindowsArtifact({ signTool, ...identity, file })
}
