import assert from 'node:assert/strict'
import { test } from 'node:test'
import { publishFeed, syncLatest } from '../publish-feed.mjs'

const source = 'a'.repeat(40)
const feed = version => ({ version, platforms: { 'linux-x86_64': { signature: 'c2ln', url: 'https://example.test/x' } } })

/** GitHub API double recording every request and answering from a fixed state. */
function api({ reference = null, contents = null } = {}) {
  const calls = []
  async function github(method, path, body) {
    calls.push({ method, path, body })
    if (method === 'GET' && path.endsWith('/git/ref/heads/update-feed')) return reference
    if (method === 'GET' && path.startsWith('/repos/x/y/contents/latest.json')) return contents
    if (method === 'POST' && path.endsWith('/git/refs')) return { ref: body.ref }
    if (method === 'PUT') return { commit: { sha: 'c'.repeat(40) } }
    return null
  }
  return { calls, github }
}

test('creates the feed branch and commits the first feed', async () => {
  const { calls, github } = api()
  const result = await publishFeed({ feed: feed('0.2.2-alpha.8'), branch: 'update-feed', source, repository: 'x/y', github, confirmLatest: async () => {} })
  assert.deepEqual(result, {
    version: '0.2.2-alpha.8',
    branch: 'update-feed',
    commit: 'c'.repeat(40),
    url: 'https://raw.githubusercontent.com/x/y/update-feed/latest.json',
  })
  const branch = calls.find(call => call.method === 'POST')
  assert.deepEqual(branch.body, { ref: 'refs/heads/update-feed', sha: source })
  const write = calls.find(call => call.method === 'PUT')
  assert.equal(write.body.sha, undefined)
  assert.equal(JSON.parse(Buffer.from(write.body.content, 'base64').toString('utf8')).version, '0.2.2-alpha.8')
})

test('replaces an existing feed through its current blob', async () => {
  const contents = { sha: 'd'.repeat(40), content: Buffer.from(JSON.stringify(feed('0.2.2-alpha.7'))).toString('base64') }
  const { calls, github } = api({ reference: { object: { sha: source } }, contents })
  await publishFeed({ feed: feed('0.2.2-alpha.8'), branch: 'update-feed', source, repository: 'x/y', github, confirmLatest: async () => {} })
  assert.equal(calls.some(call => call.method === 'POST'), false)
  assert.equal(calls.find(call => call.method === 'PUT').body.sha, 'd'.repeat(40))
})

test('leaves an already-synced manifest untouched', async () => {
  const version = '0.2.2-alpha.8'
  const contents = { sha: 'd'.repeat(40), content: Buffer.from(JSON.stringify(feed(version))).toString('base64') }
  const { calls, github } = api({ reference: { object: { sha: source } }, contents })
  assert.equal(await publishFeed({ feed: feed(version), branch: 'update-feed', source, repository: 'x/y', github, confirmLatest: async () => {} }), null)
  assert.equal(calls.some(call => call.method === 'PUT'), false)
})

test('refuses a feed without platforms', async () => {
  const { github } = api()
  await assert.rejects(publishFeed({ feed: { version: '0.2.2-alpha.8', platforms: {} }, branch: 'update-feed', source, repository: 'x/y', github, confirmLatest: async () => {} }))
})

test('syncs only the manifest from GitHub Latest and excludes a prerelease', async () => {
  const calls = []
  const assets = [{ name: 'latest.json', state: 'uploaded' }]
  const latest = { id: 1, tag_name: 'v0.2.2-alpha.51', draft: false, prerelease: false, assets }
  const download = async url => {
    calls.push(url)
    return feed('0.2.2-alpha.51')
  }
  const contents = { sha: 'd'.repeat(40), content: Buffer.from(JSON.stringify(feed('0.2.2-alpha.52'))).toString('base64') }
  const adapter = api({ reference: { object: { sha: source } }, contents })
  const github = (method, path, body) => {
    if (path === '/repos/x/y/releases/latest') return latest
    if (path === '/repos/x/y/commits/v0.2.2-alpha.51') return { sha: source }
    return adapter.github(method, path, body)
  }
  const options = { repository: 'x/y', branch: 'update-feed', github, download }
  await syncLatest(options)
  assert.deepEqual(calls, ['https://github.com/x/y/releases/download/v0.2.2-alpha.51/latest.json'])
  assert.equal(adapter.calls.filter(call => call.method === 'PUT').length, 1)
  latest.prerelease = true
  await assert.rejects(syncLatest(options), /not a published production release/)
  latest.prerelease = false
  latest.assets = []
  assert.equal(await syncLatest(options), null)
  assert.equal(calls.length, 1)
  assert.equal(adapter.calls.filter(call => call.method === 'PUT').length, 1)
})

test('keeps the previous feed when GitHub Latest changes during the sync', async () => {
  const asset = { name: 'latest.json', state: 'uploaded' }
  const latest = { id: 1, tag_name: 'v0.2.2-alpha.51', draft: false, prerelease: false, assets: [asset] }
  const adapter = api({ reference: { object: { sha: source } } })
  let checks = 0
  const github = (method, path, body) => {
    if (path === '/repos/x/y/releases/latest') return ++checks === 1 ? latest : { ...latest, id: 2, tag_name: 'v0.2.2-alpha.52' }
    if (path === '/repos/x/y/commits/v0.2.2-alpha.51') return { sha: source }
    return adapter.github(method, path, body)
  }
  await assert.rejects(syncLatest({
    repository: 'x/y', branch: 'update-feed', github,
    download: async () => feed('0.2.2-alpha.51'),
  }), /GitHub Latest changed/)
  assert.equal(adapter.calls.some(call => call.method === 'PUT'), false)
})
