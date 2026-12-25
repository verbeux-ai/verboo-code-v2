/** Add missing DMGs to the current stable release without replacing its assets. */
import { execFile } from 'node:child_process'
import { appendFile, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { github, requireReleaseE2E, tagSource, verifyAssets } from './publish-release.mjs'

const run = promisify(execFile)
const repository = 'verbeux-ai/verboo-code-v2'
const prefix = `/repos/${repository}`
const label = 'macOS-Apple-Silicon'

/** Resolve GitHub Latest and its tag together before building or publishing. */
export async function resolveAppleSiliconRelease(tag, read) {
  if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag ?? '')) throw new Error('Expected a Desktop release tag')
  const release = await read('GET', `${prefix}/releases/latest`)
  if (release?.tag_name !== tag || release.draft !== false || release.prerelease !== false || release.immutable
    || !Number.isSafeInteger(release.id) || release.id <= 0 || !Array.isArray(release.assets)
    || !release.assets.some(asset => asset.name === 'latest.json' && asset.state === 'uploaded')) {
    throw new Error('Expected the current published stable Desktop release')
  }
  const source = await tagSource(read, prefix, tag)
  if (!source) throw new Error('Missing published release tag')
  return { source, release }
}

/** Reconcile only the three DMGs, leaving the existing release and updater intact. */
export async function publishAppleSilicon({ tag, source, releaseId, directory, read, upload }) {
  const name = `Verboo-Code-v2-${tag.slice(1)}-${label}`
  const manifest = JSON.parse(await readFile(join(directory, `manifest-${label}.json`), 'utf8'))
  const [installer] = manifest.installers
  if (manifest.source !== source || manifest.productVersion !== tag.slice(1) || installer.name !== name + '.dmg') {
    throw new Error('Apple Silicon installer does not match the published source')
  }
  const files = new Map(['-site', '-dashboard', ''].map(suffix => {
    const filename = name + suffix + '.dmg'
    return [filename, { ...installer, path: join(directory, filename) }]
  }))
  const check = async complete => {
    const current = await resolveAppleSiliconRelease(tag, read)
    if (current.source !== source || current.release.id !== releaseId) throw new Error('Published release changed')
    const assets = current.release.assets.filter(asset => files.has(asset.name))
    return verifyAssets({ assets }, files, complete)
  }
  const missing = await check(false)
  if (missing.length) await upload(tag, missing.map(filename => files.get(filename).path))
  await check(true)
  return [...files.keys()]
}

async function main() {
  const { GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_REPOSITORY, GH_TOKEN, RELEASE_TAG: tag } = process.env
  if (GITHUB_EVENT_NAME !== 'workflow_dispatch' || GITHUB_REF !== 'refs/heads/master' || GITHUB_REPOSITORY !== repository || !GH_TOKEN) {
    throw new Error('Apple Silicon publication requires the manual release workflow on master')
  }
  if (process.argv[2] === '--prepare') {
    if (process.env.VERIFY_ONLY !== 'false' || process.env.VERIFY_WINDOWS_ONLY !== 'false') {
      throw new Error('An Apple Silicon publication cannot be combined with verification inputs')
    }
    const { source, release } = await resolveAppleSiliconRelease(tag, github)
    await run('git', ['merge-base', '--is-ancestor', source, process.env.GITHUB_SHA])
    const { stdout } = await run('git', ['show', source + ':apps/desktop/src-tauri/tauri.conf.json'])
    if ('v' + JSON.parse(stdout).version !== tag) throw new Error('Tag does not match the committed Desktop version')
    if (release.assets.some(asset => asset.name.endsWith('-macOS-Apple-Silicon.dmg'))) {
      throw new Error('The release already contains the Apple Silicon installer')
    }
    await requireReleaseE2E(source, github)
    await requireReleaseE2E(process.env.GITHUB_SHA, github)
    await appendFile(process.env.GITHUB_OUTPUT, `source=${source}\ntag=${tag}\nrelease_id=${release.id}\n`)
    console.log(`Building Apple Silicon for ${tag} at ${source}`)
    return
  }
  const directory = resolve(process.argv[2])
  const source = process.env.VERBOO_RELEASE_SOURCE
  await requireReleaseE2E(source, github)
  const verifier = fileURLToPath(new URL('./verify-release.mjs', import.meta.url))
  await run(process.execPath, [verifier, directory, '--apple-silicon-only'])
  const files = await publishAppleSilicon({
    tag, source, releaseId: Number(process.env.RELEASE_ID), directory, read: github,
    upload: (target, paths) => run('gh', ['release', 'upload', target, ...paths, '--repo', repository]),
  })
  console.log(JSON.stringify({ tag, source, files }))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
