/** The packaged Host can reuse the installation graph discovered during staging. */
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire, registerHooks } from 'node:module'
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'

const filename = 'installation-resolution.json'
const startupFilename = 'startup-sources.json.gz'
const sourceExtensions = new Set(['.js', '.mjs', '.cjs'])
const runtimeRoot = dirname(fileURLToPath(import.meta.url))

function resolveInside(root, path) {
  if (typeof path !== 'string' || path === '' || isAbsolute(path)) return undefined
  const absolute = resolve(root, path)
  const fromRoot = relative(root, absolute)
  return fromRoot === '' || fromRoot === '..' || fromRoot.startsWith('..' + sep) || isAbsolute(fromRoot)
    ? undefined : absolute
}

/** Stage the shipped resolution using paths that survive moving the runtime. */
export async function writeInstallationResolution(root, cliManifest) {
  const require = createRequire(cliManifest)
  const { createRuntimeResolution } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')).href)
  // The standalone application declares Desktop-only plugins alongside the CLI.
  // The CLI keeps its own narrower dependency graph for other distributions.
  const { entries } = await createRuntimeResolution({ installAnchor: resolve(root, 'application/package.json') })
  const encode = (path) => {
    const portable = relative(root, path)
    return resolveInside(root, portable) === undefined ? undefined : portable.split(sep).join('/')
  }
  const anchor = encode(cliManifest)
  if (anchor === undefined) throw new Error('The CLI manifest is outside the packaged runtime')
  // Staging beneath the repository can expose ancestor node_modules during discovery.
  const shipped = []
  for (const entry of entries) {
    const packageDir = encode(entry.packageDir)
    const declarer = encode(entry.declarer)
    if (packageDir !== undefined && declarer !== undefined) {
      shipped.push({ name: entry.name, packageDir, version: entry.version, declarer })
    }
  }
  await writeFile(resolve(root, filename), JSON.stringify({
    version: 1,
    anchor,
    entries: shipped,
  }) + '\n')
}

/** Old runtimes and dev workspaces fall back to live discovery. */
export async function readInstallationResolution(cliManifest, root = runtimeRoot) {
  let contents
  try {
    contents = JSON.parse(await readFile(resolve(root, filename), 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return undefined
    throw error
  }
  if (contents?.version !== 1 || resolveInside(root, contents.anchor) !== resolve(cliManifest)
    || !Array.isArray(contents.entries) || contents.entries.length === 0) return undefined

  const entries = []
  const names = new Set()
  for (const entry of contents.entries) {
    if (typeof entry?.name !== 'string' || names.has(entry.name)
      || (entry.version !== undefined && typeof entry.version !== 'string')) return undefined
    const packageDir = resolveInside(root, entry.packageDir)
    const declarer = resolveInside(root, entry.declarer)
    if (packageDir === undefined || declarer === undefined) return undefined
    names.add(entry.name)
    entries.push({ name: entry.name, packageDir, version: entry.version, declarer, scope: 'installation' })
  }
  return entries
}

/**
 * Load the shipped JavaScript used during an ordinary Windows Host boot from
 * one contiguous file. Module resolution still belongs to Node and Cordis.
 * @param {boolean} capture Whether this is a packaging smoke launch.
 * @param {AbortSignal} signal The Host is ready or is stopping.
 * @returns {Promise<(() => Promise<void>) | undefined>} Optional staging recorder.
 */
export async function prepareWindowsStartupFiles(capture, signal) {
  const manifest = resolve(runtimeRoot, startupFilename)
  const raw = await readFile(manifest, { signal }).catch(() => undefined)
  if (signal.aborted) return undefined
  if (raw !== undefined) {
    let sources
    try { sources = JSON.parse(gunzipSync(raw).toString('utf8')) } catch { return undefined }
    if (!Array.isArray(sources)) return undefined
    const files = new Map()
    for (const entry of sources) {
      if (!Array.isArray(entry) || typeof entry[2] !== 'string'
        || (entry[1] !== 'module' && entry[1] !== 'commonjs')) return undefined
      const path = resolveInside(runtimeRoot, entry[0])
      if (path === undefined || !sourceExtensions.has(extname(path))) return undefined
      files.set(path, { format: entry[1], source: entry[2], shortCircuit: true })
    }
    const registration = registerHooks({
      load(url, context, nextLoad) {
        if (url.startsWith('file:') && Object.keys(context.importAttributes ?? {}).length === 0) {
          const cached = files.get(fileURLToPath(url))
          if (cached !== undefined && (context.format == null || context.format === cached.format)) return cached
        }
        return nextLoad(url, context)
      },
    })
    signal.addEventListener('abort', () => { registration.deregister(); files.clear() }, { once: true })
    return undefined
  }
  if (!capture) return undefined

  const files = new Map()
  const registration = registerHooks({
    load(url, context, nextLoad) {
      const result = nextLoad(url, context)
      if (!url.startsWith('file:') || (result.format !== 'commonjs' && result.format !== 'module')) return result
      const path = fileURLToPath(url)
      const portable = relative(runtimeRoot, path)
      if (sourceExtensions.has(extname(path)) && resolveInside(runtimeRoot, portable) !== undefined
        && result.source !== null && result.source !== undefined) {
        const source = typeof result.source === 'string' ? result.source : Buffer.from(result.source).toString('utf8')
        files.set(portable.split(sep).join('/'), [result.format, source])
      }
      return result
    },
  })
  return async () => {
    registration.deregister()
    await writeFile(manifest, gzipSync(JSON.stringify([...files].map(([path, [format, source]]) => [path, format, source]))))
  }
}
