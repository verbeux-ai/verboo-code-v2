import assert from 'node:assert/strict'
import { test } from 'node:test'
import { syncReleaseChangelog } from '../sync-release-changelog.mjs'

const tag = 'v0.2.2-alpha.56'
const url = 'https://github.com/verbeux-ai/verboo-code-v2/releases/tag/' + tag
const release = { tag_name: tag, html_url: url, published_at: '2026-12-15T18:26:07Z', draft: false, prerelease: true, body: 'Adds chat and release notices.', assets: ['SHA256SUMS', 'latest.json'].map(name => ({ name, state: 'uploaded' })) }
const key = 'qb_test_only'

function fakeMcp({ pages = [], failSearch = false, draftStatus = 'draft' } = {}) {
  const tools = []
  const created = []
  async function fetcher(endpoint, init) {
    assert.equal(endpoint, 'https://verboo.quackback.io/api/mcp')
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers.authorization, 'Bearer ' + key)
    const request = JSON.parse(init.body)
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
    tools.push({ name, args })
    if (name === 'search') {
      if (failSearch) return json({ isError: true })
      const result = pages.shift() ?? { changelogs: created, hasMore: false, nextCursor: null }
      return new Response('event: message\r\ndata: ' + JSON.stringify({ id: request.id, result: {
        content: [{ type: 'text', text: JSON.stringify(result) }],
      } }) + '\r\n\r\n', { headers: { 'content-type': 'text/event-stream' } })
    }
    assert.equal(name, 'create_changelog')
    created.push(args)
    return json({ structuredContent: { id: 'changelog_fixture', status: draftStatus } })
  }
  return { fetcher, tools, created }
}

test('creates one draft for a published beta and preserves it on a rerun', async () => {
  const mcp = fakeMcp()
  assert.equal(await syncReleaseChangelog({ release, tag, key }, mcp.fetcher), 'created')
  assert.equal(await syncReleaseChangelog({ release, tag, key }, mcp.fetcher), 'existing')
  assert.deepEqual(mcp.created, [{
    title: 'Verboo Code ' + tag + ' · Beta',
    content: '[GitHub release](' + url + ')\n\n' + release.body,
    publish: false,
  }])
  assert.deepEqual(mcp.tools.map(call => call.name), ['search', 'create_changelog', 'search'])
})

test('searches later pages and preserves an existing entry with edited title', async () => {
  const mcp = fakeMcp({ pages: [
    { changelogs: [{ title: 'Verboo Code ' + tag + '1' }], hasMore: true, nextCursor: 'page-two' },
    { changelogs: [{ title: 'Updated public notes', excerpt: url }], hasMore: false },
  ] })
  assert.equal(await syncReleaseChangelog({ release, tag, key }, mcp.fetcher), 'existing')
  assert.equal(mcp.tools[1].args.cursor, 'page-two')
  assert.equal(mcp.created.length, 0)
})

test('rejects unpublished and mismatched releases before contacting Quackback', async () => {
  const mcp = fakeMcp()
  for (const invalid of [{ ...release, draft: true }, { ...release, tag_name: tag + '1' }]) {
    await assert.rejects(syncReleaseChangelog({ release: invalid, tag, key }, mcp.fetcher), /must be public/)
  }
  assert.equal(mcp.tools.length, 0)
})

test('requires uploaded installer metadata before syncing a public release', async () => {
  const mcp = fakeMcp()
  const incomplete = { ...release, assets: release.assets.slice(0, 1) }
  await assert.rejects(syncReleaseChangelog({ release: incomplete, tag, key }, mcp.fetcher), /installer metadata is incomplete/)
  assert.equal(mcp.tools.length, 0)
})

test('a failed duplicate check blocks the write', async () => {
  const mcp = fakeMcp({ failSearch: true })
  await assert.rejects(syncReleaseChangelog({ release, tag, key }, mcp.fetcher), /did not confirm search/)
  assert.equal(mcp.created.length, 0)
})

test('requires the returned entry to be a draft', async () => {
  const mcp = fakeMcp({ draftStatus: 'published' })
  await assert.rejects(syncReleaseChangelog({ release, tag, key }, mcp.fetcher), /did not confirm a changelog draft/)
  assert.equal(mcp.created.length, 1)
})
