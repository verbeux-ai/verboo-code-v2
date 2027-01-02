import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { publishRelease, releaseSpec, requireReleaseE2E } from '../publish-release.mjs'
import { publishAppleSilicon, resolveAppleSiliconRelease } from '../publish-apple-silicon.mjs'
import { betaWindow, nextBetaVersion } from '../beta-cadence.mjs'

const source = 'a'.repeat(40)
const repository = 'verbeux-ai/verboo-code-v2'
const spec = releaseSpec({ eventName: 'workflow_dispatch', event: {}, version: '0.2.2-alpha.3', source, repository })

test('publication requires the successful Verboo Code E2E run for the exact master source', async () => {
  const run = {
    id: 42, head_sha: source, head_branch: 'master', head_repository: { full_name: repository },
    path: '.github/workflows/e2e.yml', event: 'push', status: 'completed', conclusion: 'success',
  }
  const check = (...workflow_runs) => requireReleaseE2E(source, async (method, path) => {
    assert.equal(method, 'GET')
    assert.equal(path, `/repos/${repository}/actions/workflows/e2e.yml/runs?head_sha=${source}`)
    return { workflow_runs }
  })
  await check(run)
  await assert.rejects(check(), /E2E must pass/)
  for (const change of [
    { head_sha: 'b'.repeat(40) }, { event: 'pull_request' }, { head_branch: 'other' },
    { head_repository: { full_name: 'other/fork' } }, { path: '.github/workflows/ci.yml' },
    { status: 'queued' }, { conclusion: 'failure' }, { conclusion: 'skipped' },
  ]) {
    await assert.rejects(check({ ...run, ...change }), /E2E must pass/)
  }
  await assert.rejects(check({ ...run, conclusion: 'failure' }, run), /E2E must pass/)
})

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'verboo-publish-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const directory = join(root, 'installers')
  const manifest = join(root, 'latest.json')
  await mkdir(directory)
  await writeFile(manifest, JSON.stringify({ version: spec.version, platforms: {} }))
  for (const name of ['RELEASE.md', 'SHA256SUMS', 'installer.dmg']) await writeFile(join(directory, name), `verified:${name}`)
  const state = { release: null, tag: null, writes: [], uploads: [], failUpload: false, deferTag: false, annotatedTag: false, history: [] }
  const github = async (method, path, body) => {
    if (method === 'GET') {
      if (path.includes('/git/ref/')) return state.tag === null ? null : { object: { type: state.annotatedTag ? 'tag' : 'commit', sha: state.annotatedTag ? 'b'.repeat(40) : state.tag } }
      if (path.includes('/git/tags/')) return { object: { type: 'commit', sha: state.tag } }
      if (path.includes('/releases?')) return state.release === null ? state.history : [structuredClone(state.release), ...state.history]
      return structuredClone(state.release)
    }
    state.writes.push({ method, path, body })
    if (method === 'POST') {
      state.tag = state.deferTag ? null : body.target_commitish
      state.release = { id: 1, tag_name: body.tag_name, draft: true, prerelease: body.prerelease, target_commitish: source, assets: [], html_url: `https://github.com/${repository}/releases/tag/${spec.tag}` }
    } else if (method === 'PATCH') { state.release.draft = body.draft; state.tag = source }
    return structuredClone(state.release)
  }
  const upload = async (tag, files) => {
    state.uploads.push({ tag, files: files.map(path => basename(path)) })
    for (const path of files) {
      const bytes = await readFile(path)
      state.release.assets.push({ name: basename(path), size: bytes.length, digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`, state: 'uploaded' })
      if (state.failUpload) throw new Error('upload result unconfirmed')
    }
  }
  const publish = (input = spec) => publishRelease({ spec: input, directory, manifest, github, upload })
  return { state, publish, directory, github, upload }
}
test('attaches only missing Apple Silicon DMGs and verifies their digests on the exact stable release', async t => {
  const f = await fixture(t)
  const name = `Verboo-Code-v2-${spec.version}-macOS-Apple-Silicon`
  const bytes = Buffer.from('verified dmg')
  const installer = { name: name + '.dmg', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  const filenames = ['-site', '-dashboard', ''].map(suffix => name + suffix + '.dmg')
  await writeFile(join(f.directory, 'manifest-macOS-Apple-Silicon.json'), JSON.stringify({
    source, productVersion: spec.version, installers: [installer],
  }))
  for (const filename of filenames) await writeFile(join(f.directory, filename), bytes)
  f.state.tag = source
  f.state.release = { id: 42, tag_name: spec.tag, draft: false, prerelease: false, assets: [{ name: 'latest.json', state: 'uploaded' }] }
  const options = { tag: spec.tag, source, releaseId: 42, directory: f.directory, read: f.github, upload: f.upload }
  await assert.rejects(publishAppleSilicon({ ...options, source: 'b'.repeat(40) }), /published source/)
  await assert.rejects(publishAppleSilicon({ ...options, releaseId: 43 }), /release changed/)
  await assert.rejects(publishAppleSilicon({ ...options, upload: async () => {} }), /Incomplete uploaded/)
  assert.equal(f.state.uploads.length, 0)
  assert.deepEqual(await publishAppleSilicon(options), filenames)
  assert.deepEqual(f.state.uploads, [{ tag: spec.tag, files: filenames }])
  await publishAppleSilicon(options)
  assert.equal(f.state.uploads.length, 1)
  assert.deepEqual(f.state.writes, [])
  f.state.release.assets.at(-1).digest = 'sha256:' + '0'.repeat(64)
  await assert.rejects(publishAppleSilicon(options), /differs/)
  assert.equal(f.state.uploads.length, 1)
})

test('rejects a moved release, a prerelease and an immutable release before provisioning the Mac', async t => {
  const f = await fixture(t)
  f.state.tag = source
  const stable = { id: 42, tag_name: spec.tag, draft: false, prerelease: false, assets: [{ name: 'latest.json', state: 'uploaded' }] }
  for (const change of [{ tag_name: 'v0.2.2-alpha.5' }, { draft: true }, { prerelease: true }, { immutable: true }, { assets: [] }]) {
    f.state.release = { ...stable, ...change }
    await assert.rejects(resolveAppleSiliconRelease(spec.tag, f.github), /published stable/)
  }
  assert.deepEqual(f.state.writes, [])
})

test('accepts published releases and rejects an unrelated tag, source or repository before a build', () => {
  const event = { action: 'published', release: { tag_name: spec.tag, draft: false } }
  assert.equal(releaseSpec({ eventName: 'release', event, version: spec.version, source, repository }).tag, spec.tag)
  for (const input of [
    { eventName: 'push', event, version: spec.version, source, repository },
    { eventName: 'release', event: { ...event, release: { tag_name: 'v9.0.0', draft: false } }, version: spec.version, source, repository },
    { eventName: 'release', event, version: spec.version, source: 'branch', repository },
    { eventName: 'release', event, version: spec.version, source, repository: 'deepseek-ai/deepseek-harness' },
  ]) assert.throws(() => releaseSpec(input))
})
test('a manual build makes a draft public only after every digest is confirmed', async t => {
  const f = await fixture(t)
  const result = await f.publish()
  assert.equal(result.url, `https://github.com/${repository}/releases/tag/${spec.tag}`)
  assert.equal(result.prerelease, true)
  assert.equal(f.state.release.draft, false)
  assert.deepEqual(f.state.writes.map(write => write.method), ['POST', 'PATCH'])
  assert.equal(f.state.writes[0].body.prerelease, true)
  assert.equal(f.state.writes[0].body.make_latest, 'false')
  assert.ok(result.assets.includes('latest.json'))
  assert.equal(f.state.uploads.length, 1)
  await f.publish()
  assert.equal(f.state.writes.length, 2)
  assert.equal(f.state.uploads.length, 1)
})
test('a release event attaches to the existing public release without creating another one', async t => {
  const f = await fixture(t)
  await f.publish()
  f.state.release.assets = []
  f.state.release.prerelease = false
  f.state.writes = []
  const result = await f.publish({ ...spec, eventName: 'release' })
  assert.equal(result.prerelease, false)
  assert.equal(f.state.writes.length, 0)
  assert.equal(f.state.uploads.length, 2)
  assert.equal(f.state.release.draft, false)
})
test('an unconfirmed upload is inspected and only its missing files are retried on another run', async t => {
  const f = await fixture(t)
  f.state.failUpload = true
  await assert.rejects(f.publish(), /unconfirmed/)
  assert.equal(f.state.release.draft, true)
  assert.equal(f.state.writes.length, 1)
  assert.equal(f.state.release.assets.length, 1)
  const first = f.state.release.assets[0].name
  f.state.failUpload = false
  await f.publish()
  assert(!f.state.uploads[1].files.includes(first))
  assert.equal(f.state.release.draft, false)
})
test('a missing published release is not recreated', async t => {
  const f = await fixture(t)
  await assert.rejects(f.publish({ ...spec, eventName: 'release' }), /disappeared/)
  assert.equal(f.state.writes.length, 0)
  assert.equal(f.state.uploads.length, 0)
})
for (const failure of ['different tag source', 'different bytes', 'unexpected asset', 'missing upload']) {
  test(`does not replace published content or report success after ${failure}`, async t => {
    const f = await fixture(t)
    await f.publish()
    f.state.writes = []
    if (failure === 'different tag source') f.state.tag = 'b'.repeat(40)
    if (failure === 'different bytes') f.state.release.assets[0].digest = `sha256:${'0'.repeat(64)}`
    if (failure === 'unexpected asset') f.state.release.assets.push({ name: 'foreign.zip', size: 1, state: 'uploaded', digest: `sha256:${'0'.repeat(64)}` })
    if (failure === 'missing upload') { f.state.release.assets.pop(); f.state.failUpload = true }
    await assert.rejects(f.publish())
    assert.equal(f.state.writes.length, 0)
    assert.equal(f.state.release.draft, false)
  })
}

test('supports a new draft whose exact-source tag is created only when it becomes public', async t => {
 const f=await fixture(t)
 f.state.deferTag=true
 await f.publish()
 assert.equal(f.state.release.draft,false)
 assert.equal(f.state.tag,source)
})

test('resolves an annotated tag to the exact manifest source', async t => {
 const f=await fixture(t)
 f.state.annotatedTag=true
 await f.publish()
 assert.equal(f.state.release.draft,false)
})

function published(tag, date, overrides = {}) {
  return { tag_name: tag, draft: false, prerelease: true, published_at: date,
    assets: [{ name: 'latest.json', state: 'uploaded' }], ...overrides }
}

test('opens the next Beta at 72 hours even when the previous version was promoted', async () => {
  const history = [
    published('v0.2.2-alpha.65', '2026-12-23T11:00:00Z', { draft: true }),
    published('v0.2.2-alpha.64', '2026-12-22T11:00:00Z', { assets: [] }),
    published('v0.2.2-alpha.63', '2026-12-21T16:17:26Z', { prerelease: false }),
    published('v0.2.2-alpha.62', '2026-12-21T14:12:24Z'),
  ]
  const github = async () => history
  const edge = Date.parse('2026-12-24T16:17:26Z')
  assert.deepEqual(await betaWindow(github, repository, { now: edge - 1 }), {
    latest: 'v0.2.2-alpha.63', next: '2026-12-24T16:17:26.000Z', ready: false,
  })
  assert.equal((await betaWindow(github, repository, { now: edge })).ready, true)
  // One release may go out early. Its exception opens the window for no other tag, nor for the scheduler.
  const early = async excludeTag => (await betaWindow(github, repository, { now: edge - 1, excludeTag })).ready
  assert.deepEqual(await Promise.all(['v0.2.2-alpha.68', 'v0.2.2-alpha.69', 'v0.2.2', undefined].map(early)), [true, false, false, false])
})

test('reserves the next version when master still carries the last published version', () => {
  assert.equal(nextBetaVersion('0.2.2-alpha.63', ['v0.2.2-alpha.63', 'v0.2.2-alpha.64-scheduled.1234', 'v0.2.2-alpha.65-qa.1']), '0.2.2-alpha.66')
  assert.equal(nextBetaVersion('0.2.3-alpha.1', ['v0.2.2-alpha.65']), '0.2.3-alpha.1')
})

test('the publication guard applies to scheduled and operator-driven Beta releases', async t => {
  const f = await fixture(t)
  f.state.history.push(published('v0.2.2-alpha.2', new Date().toISOString()))
  const scheduled = releaseSpec({ ...spec, eventName: 'schedule', event: {} })
  await assert.rejects(f.publish(scheduled), /next Desktop Beta/)
  await assert.rejects(f.publish(), /next Desktop Beta/)
  assert.deepEqual(f.state.writes, [])
  assert.deepEqual(f.state.uploads, [])
})
