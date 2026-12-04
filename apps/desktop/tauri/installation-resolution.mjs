/** The packaged Host can reuse the installation graph discovered during staging. */
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire, registerHooks } from 'node:module'
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'

const filename = 'installation-resolution.json'
const startupFilename = 'startup-sources.json.gz'
const sourceExtensions = new Set(['.js', '.mjs', '.cjs', '.json'])
const runtimeRoot = dirname(fileURLToPath(import.meta.url))
const applicationRoot = resolve(runtimeRoot, 'application')
const resolvedFormats = new Set(['module', 'commonjs', 'json', 'addon'])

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

/** Only cache imports between files owned by the packaged application. */
function applicationPath(url) {
  if (typeof url !== 'string' || !url.startsWith('file:')) return undefined
  const target = new URL(url)
  if (target.search || target.hash) return undefined
  const path = relative(applicationRoot, fileURLToPath(target))
  if (resolveInside(applicationRoot, path) === undefined) return undefined
  return path.split(sep).join('/')
}

function startupRequest(specifier, context) {
  if (specifier.includes(':') || specifier.startsWith('/') || specifier.startsWith('\\')
    || Object.keys(context.importAttributes ?? {}).length !== 0) return undefined
  const parent = applicationPath(context.parentURL)
  if (parent === undefined) return undefined
  return JSON.stringify([parent, specifier, context.conditions])
}

function readStartupRoutes(archive) {
  const routes = new Map()
  if (archive?.version !== 2 || archive.node !== process.versions.node || !Array.isArray(archive.routes)) return routes
  for (const entry of archive.routes) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string') return new Map()
    const [, target, format] = entry
    const path = resolveInside(applicationRoot, target)
    if (path === undefined || (format !== null && !resolvedFormats.has(format)) || routes.has(entry[0])) return new Map()
    routes.set(entry[0], { url: pathToFileURL(path).href, ...(format === null ? {} : { format }), shortCircuit: true })
  }
  return routes
}

/**
 * Load the shipped JavaScript used during an ordinary Windows Host boot from
 * one contiguous file, together with Node's successful resolution results for
 * the same packaged dependencies. Cordis still selects the profile's routing
 * layer and Node resolves every import outside the exact staged requests.
 * @param {boolean} capture Whether this is a packaging smoke launch.
 * @param {AbortSignal} signal The Host is ready or is stopping.
 * @returns {Promise<(() => Promise<void>) | undefined>} Optional staging recorder.
 */
export async function prepareWindowsStartupFiles(capture, signal) {
  const manifest = resolve(runtimeRoot, startupFilename)
  const raw = await readFile(manifest, { signal }).catch(() => undefined)
  if (signal.aborted) return undefined
  if (raw !== undefined) {
    let archive
    try { archive = JSON.parse(gunzipSync(raw).toString('utf8')) } catch { return undefined }
    const sources = Array.isArray(archive) ? archive : archive?.version === 2 ? archive.sources : undefined
    if (!Array.isArray(sources)) return undefined
    const routes = readStartupRoutes(archive)
    const files = new Map()
    const implicitFiles = new Map()
    for (const entry of sources) {
      if (!Array.isArray(entry) || typeof entry[2] !== 'string'
        || (entry[1] !== null && entry[1] !== 'module' && entry[1] !== 'commonjs' && entry[1] !== 'json')) return undefined
      const [relativePath, format, source] = entry
      const path = resolveInside(runtimeRoot, relativePath)
      if (path === undefined || !sourceExtensions.has(extname(path))) return undefined
      if (format === null) implicitFiles.set(path, { source, shortCircuit: true })
      else files.set(path, { format, source, shortCircuit: true })
    }
    const registration = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (routes.size > 0) {
          const key = startupRequest(specifier, context)
          if (key !== undefined) {
            const cached = routes.get(key)
            if (cached !== undefined) return cached
          }
        }
        return nextResolve(specifier, context)
      },
      load(url, context, nextLoad) {
        if (url.startsWith('file:') && Object.keys(context.importAttributes ?? {}).length === 0) {
          const path = fileURLToPath(url)
          // An untyped CJS load returns its bytes before Node detects the module format.
          // A typed ESM load of the same file must keep its own load path.
          if (context.format == null && context.conditions?.includes('require')) {
            const implicit = implicitFiles.get(path)
            if (implicit !== undefined) return implicit
          }
          const cached = files.get(path)
          if (cached !== undefined && (context.format == null || context.format === cached.format)) return cached
        }
        return nextLoad(url, context)
      },
    })
    signal.addEventListener('abort', () => { registration.deregister(); files.clear(); implicitFiles.clear(); routes.clear() }, { once: true })
    return undefined
  }
  if (!capture) return undefined

  const files = new Map()
  const implicitFiles = new Map()
  const routes = new Map()
  const registration = registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context)
      const key = startupRequest(specifier, context)
      if (key !== undefined && (result.format === undefined || resolvedFormats.has(result.format))
        && Object.keys(result.importAttributes ?? {}).length === 0) {
        const target = applicationPath(result.url)
        if (target !== undefined) routes.set(key, [target, result.format ?? null])
      }
      return result
    },
    load(url, context, nextLoad) {
      const result = nextLoad(url, context)
      const implicit = result.format == null && context.conditions?.includes('require')
      if (!url.startsWith('file:') || (!implicit && result.format !== 'commonjs'
        && result.format !== 'module' && result.format !== 'json')) return result
      const path = fileURLToPath(url)
      const portable = relative(runtimeRoot, path)
      if (sourceExtensions.has(extname(path)) && resolveInside(runtimeRoot, portable) !== undefined
        && result.source !== null && result.source !== undefined) {
        const source = typeof result.source === 'string' ? result.source : Buffer.from(result.source).toString('utf8')
        const key = portable.split(sep).join('/')
        if (implicit) implicitFiles.set(key, source)
        else files.set(key, [result.format, source])
      }
      return result
    },
  })
  return async () => {
    registration.deregister()
    const archive = {
      version: 2,
      node: process.versions.node,
      sources: [
        ...[...files].map(([path, [format, source]]) => [path, format, source]),
        ...[...implicitFiles].map(([path, source]) => [path, null, source]),
      ],
      routes: [...routes].map(([key, [target, format]]) => [key, target, format]),
    }
    await writeFile(manifest, gzipSync(JSON.stringify(archive)))
  }
}
