/** Assemble the Intel macOS wheel's runtime using Node's supported x64 Mach-O. */
import { createWriteStream } from 'node:fs'
import { chmod, copyFile, readdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { constants, createBrotliCompress } from 'node:zlib'
import { c as tar } from 'tar'
import { downloadStandaloneNode } from './primary-runtime/prepare.ts'

const NODE = {
  version: '24.24.0',
  archive: 'darwin-x64.tar.gz',
  sha256: '584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272',
}

/**
 * Preserve the wheel's launcher path while keeping the unsupported Intel SEA injection out of the build.
 * @param staging - Materialized SDK closure.
 * @param resources - Sibling runtime directory copied into the wheel.
 * @param product - Launcher executable path.
 * @param cache - Checksum-verified archive cache.
 * @returns Resolves when the standalone runtime, compressed closure, and launcher are ready.
 */
export async function buildIntelMacCarrier(staging: string, resources: string, product: string, cache: string): Promise<void> {
  const archive = join(resources, 'closure.tar.br')
  const digest = createHash('sha256')
  const modules = (await readdir(staging)).filter(name => name.endsWith('.mjs')).sort()
  const contents = tar({
    cwd: staging,
    portable: true,
    filter: path => !/(?:^|\/)node_modules\/@deepseek-ai\/libreoffice-kit(?:-[^/]+)?(?:\/|$)/u.test(path),
  }, ['package.json', ...modules, 'node_modules'])
  const checksum = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      digest.update(chunk)
      callback(null, chunk)
    },
  })
  const compression = createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 8 } })
  await pipeline(contents, compression, checksum, createWriteStream(archive))
  await downloadStandaloneNode(NODE, join(resources, 'node'), cache)
  await copyFile(join(import.meta.dirname, '../python/sdk-runtime/intel-macos-launcher.mjs'), join(resources, 'launch.mjs'))
  await writeFile(join(resources, 'closure.sha256'), `${digest.digest('hex')}\n`)
  await writeFile(product, '#!/bin/sh\ncase "$0" in */*) base=${0%/*} ;; *) base=. ;; esac\nexec "$base/macos-x64/node/bin/node" "$base/macos-x64/launch.mjs" "$@"\n')
  await chmod(product, 0o755)
}
