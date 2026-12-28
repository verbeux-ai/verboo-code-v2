import assert from 'node:assert/strict'
import { test } from 'node:test'
import { syncReleaseChangelog } from '../sync-release-changelog.mjs'

const tag = 'v0.2.2-alpha.56'
const url = 'https://github.com/verbeux-ai/verboo-code-v2/releases/tag/' + tag
const release = { tag_name: tag, html_url: url, published_at: '2026-12-15T18:26:07Z', draft: false, prerelease: true, body: 'Adiciona chat e avisos de atualização.', assets: ['SHA256SUMS', 'latest.json', 'manifest-Windows-x64.json'].map(name => ({ name, state: 'uploaded' })) }
const key = 'qb_test_only'
const reviewerKey = 'router_test_only'
const options = { release, tag, key, reviewerKey }
const english = 'Adds support chat and update notices.'

function fakeServices({ pages = [], failSearch = false, publishedStatus = 'published', reviewOutput = english, finishReason = 'stop' } = {}) {
  const calls = []
  let entry
  async function fetcher(endpoint, init) {
    assert.equal(init.redirect, 'error')
    const request = JSON.parse(init.body)
    if (endpoint === 'https://code.verboo.ai/router/v1/chat/completions') {
      assert.equal(init.headers.authorization, 'Bearer ' + reviewerKey)
      assert.equal(request.model, 'deepseek-v4.1-flash')
      assert.equal(request.tools, undefined)
      assert.equal(request.messages[0].role, 'system')
      assert.match(request.messages[0].content, /English/)
      assert.equal(request.messages[1].role, 'user')
      assert.deepEqual(JSON.parse(request.messages[1].content), {
        title: 'Verboo Code ' + tag + ' · Beta',
        notes: release.body,
        manifests: ['manifest-Windows-x64.json'],
      })
      calls.push({ name: 'review' })
      return Response.json({ choices: [{ message: { content: reviewOutput }, finish_reason: finishReason }] })
    }
    assert.equal(endpoint, 'https://verboo.quackback.io/api/mcp')
    assert.equal(init.headers.authorization, 'Bearer ' + key)
    const json = result => Response.json({ jsonrpc: '2.0', id: request.id, result })
    if (request.method === 'initialize') {
      return Response.json({
        jsonrpc: '2.0', id: request.id,
        result: { protocolVersion: '2025-11-25', capabilities: { tools: {} } },
      }, { headers: { 'mcp-session-id': 'test-session' } })
    }
    assert.equal(init.headers['mcp-session-id'], 'test-session')
    assert.equal(init.headers['mcp-protocol-version'], '2025-11-25')
    if (request.method === 'notifications/initialized') return new Response(null, { status: 202 })
    assert.equal(request.method, 'tools/call')
    const { name, arguments: args } = request.params
    calls.push({ name, args })
    if (name === 'search') {
      if (failSearch) return json({ isError: true })
      const result = pages.shift() ?? { changelogs: entry ? [entry] : [], hasMore: false, nextCursor: null }
      return new Response('event: message\r\ndata: ' + JSON.stringify({ id: request.id, result: {
        content: [{ type: 'text', text: JSON.stringify(result) }],
      } }) + '\r\n\r\n', { headers: { 'content-type': 'text/event-stream' } })
    }
    assert.ok(name === 'create_changelog' || name === 'update_changelog')
    entry = { ...args, id: args.changelogId ?? 'changelog_fixture', status: publishedStatus }
    return json({ structuredContent: { id: entry.id, status: entry.status } })
  }
  return { fetcher, calls }
}

test('publishes English notes for a beta after review and preserves the entry on a rerun', async () => {
  const services = fakeServices()
  assert.deepEqual(await syncReleaseChangelog(options, services.fetcher), { status: 'published' })
  assert.deepEqual(await syncReleaseChangelog(options, services.fetcher), { status: 'existing' })
  assert.deepEqual(services.calls[2].args, {
    title: 'Verboo Code ' + tag + ' · Beta',
    content: '[GitHub release](' + url + ')\n\n' + english,
    publish: true,
  })
  assert.deepEqual(services.calls.map(call => call.name), ['search', 'review', 'create_changelog', 'search'])
})

test('searches later pages and preserves an existing entry with edited title', async () => {
  const services = fakeServices({ pages: [
    { changelogs: [{ title: 'Verboo Code ' + tag + '1', excerpt: '[GitHub release](' + url + '1)' }], hasMore: true, nextCursor: 'page-two' },
    { changelogs: [{ title: 'Updated public notes', excerpt: '[GitHub release](' + url + ')', status: 'published' }], hasMore: false },
  ] })
  assert.deepEqual(await syncReleaseChangelog(options, services.fetcher), { status: 'existing' })
  assert.equal(services.calls[1].args.cursor, 'page-two')
  assert.deepEqual(services.calls.map(call => call.name), ['search', 'search'])
})

test('publishes an existing draft without creating another entry', async () => {
  const services = fakeServices({ pages: [
    { changelogs: [{ id: 'legacy_draft', title: 'Verboo Code ' + tag, status: 'draft' }], hasMore: false },
  ] })
  assert.deepEqual(await syncReleaseChangelog(options, services.fetcher), { status: 'published' })
  assert.deepEqual(services.calls.map(call => call.name), ['search', 'review', 'update_changelog'])
  assert.deepEqual(services.calls[2].args, {
    changelogId: 'legacy_draft',
    title: 'Verboo Code ' + tag + ' · Beta',
    content: '[GitHub release](' + url + ')\n\n' + english,
    publish: true,
  })
})

test('rejects unpublished and mismatched releases before contacting Quackback', async () => {
  const services = fakeServices()
  for (const invalid of [{ ...release, draft: true }, { ...release, tag_name: tag + '1' }]) {
    await assert.rejects(syncReleaseChangelog({ ...options, release: invalid }, services.fetcher), /must be public/)
  }
  assert.equal(services.calls.length, 0)
})

test('requires uploaded installer metadata before syncing a public release', async () => {
  const services = fakeServices()
  const incomplete = { ...release, assets: release.assets.slice(0, 1) }
  await assert.rejects(syncReleaseChangelog({ ...options, release: incomplete }, services.fetcher), /installer metadata is incomplete/)
  assert.equal(services.calls.length, 0)
})

test('a failed duplicate check blocks the write', async () => {
  const services = fakeServices({ failSearch: true })
  await assert.rejects(syncReleaseChangelog(options, services.fetcher), /did not confirm search/)
  assert.deepEqual(services.calls.map(call => call.name), ['search'])
})

test('a rejected or incomplete review performs no publication', async () => {
  for (const review of [
    { reviewOutput: 'NO_RELEASE_NOTES' },
    { reviewOutput: '[Download](https://example.com)' },
    { finishReason: 'length' },
  ]) {
    const services = fakeServices(review)
    await assert.rejects(syncReleaseChangelog(options, services.fetcher), /did not return complete publishable notes/)
    assert.deepEqual(services.calls.map(call => call.name), ['search', 'review'])
  }
})

test('preview returns the reviewed notes without contacting Quackback', async () => {
  const services = fakeServices()
  assert.deepEqual(await syncReleaseChangelog({ ...options, reviewOnly: true, key: undefined }, services.fetcher), {
    status: 'preview',
    content: '[GitHub release](' + url + ')\n\n' + english,
  })
  assert.deepEqual(services.calls.map(call => call.name), ['review'])
})

test('requires Quackback to confirm publication', async () => {
  const services = fakeServices({ publishedStatus: 'draft' })
  await assert.rejects(syncReleaseChangelog(options, services.fetcher), /did not confirm a published changelog entry/)
  assert.deepEqual(services.calls.map(call => call.name), ['search', 'review', 'create_changelog'])
})
