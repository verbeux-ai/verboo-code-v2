/** Create a Quackback changelog draft for a verified public desktop release. */
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { github } from './publish-release.mjs'

const repository = 'verbeux-ai/verboo-code-v2'
const endpoint = 'https://verboo.quackback.io/api/mcp'
const versionPattern = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

async function readRpc(response, id) {
  if (!response.headers.get('content-type')?.includes('text/event-stream')) return response.json()
  let pending = ''
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    pending += chunk
    const frames = pending.split(/\r?\n\r?\n/)
    pending = frames.pop()
    for (const frame of frames) {
      const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
      if (!data) continue
      const message = JSON.parse(data)
      if (message.id === id) return message
    }
  }
  throw new Error('Quackback MCP stream ended without a response')
}

async function connect(key, fetcher) {
  let nextId = 0
  let session
  let protocolVersion
  async function send(method, params, notify = false) {
    const id = notify ? undefined : ++nextId
    const response = await fetcher(endpoint, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + key,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        ...(protocolVersion && { 'mcp-protocol-version': protocolVersion }),
        ...(session && { 'mcp-session-id': session }),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('Quackback MCP ' + method + ' failed with HTTP ' + response.status)
    }
    if (notify) {
      await response.body?.cancel()
      return
    }
    session = response.headers.get('mcp-session-id') ?? session
    const message = await readRpc(response, id)
    if (message.id !== id || message.error || !message.result) throw new Error('Quackback MCP did not confirm ' + method)
    return message.result
  }

  const initialized = await send('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'Verboo Code release changelog', version: '1.0.0' },
  })
  protocolVersion = initialized.protocolVersion
  if (typeof protocolVersion !== 'string') throw new Error('Quackback MCP did not negotiate a protocol version')
  await send('notifications/initialized', undefined, true)
  return async (name, args) => {
    const result = await send('tools/call', { name, arguments: args })
    if (result.isError) throw new Error('Quackback MCP did not confirm ' + name)
    const payload = result.structuredContent ?? JSON.parse(result.content?.find(block => block.type === 'text')?.text ?? 'null')
    if (!payload || typeof payload !== 'object') throw new Error('Quackback MCP returned an invalid result for ' + name)
    return payload
  }
}

async function alreadyImported(call, title, url) {
  const cursors = new Set()
  let cursor
  for (;;) {
    const result = await call('search', { entity: 'changelogs', status: 'all', limit: 50, cursor })
    if (!Array.isArray(result.changelogs) || typeof result.hasMore !== 'boolean') throw new Error('Quackback changelog search returned an invalid page')
    if (result.changelogs.some(entry => entry.title === title
      || entry.title === title + ' · Beta'
      || [entry.content, entry.excerpt].some(text => typeof text === 'string' && text.includes(url)))) return true
    if (!result.hasMore) return false
    cursor = result.nextCursor
    if (!cursor || cursors.has(cursor)) throw new Error('Quackback changelog search returned an invalid cursor')
    cursors.add(cursor)
  }
}

/**
 * Use the release tag to preserve an existing draft or published entry on reruns.
 * @param options - Verified GitHub release, its tag, and the workspace MCP key.
 * @param fetcher - HTTP transport for Quackback MCP requests.
 * @returns Whether the changelog draft was created or already existed.
 */
export async function syncReleaseChangelog({ release, tag, key }, fetcher = fetch) {
  if (!versionPattern.test(tag)) throw new Error('A verified desktop release tag is required')
  const url = 'https://github.com/' + repository + '/releases/tag/' + tag
  if (release?.draft !== false || release.tag_name !== tag || release.html_url !== url || !release.published_at) {
    throw new Error('The desktop release must be public before creating a changelog draft')
  }
  const uploaded = new Set(release.assets?.filter(asset => asset.state === 'uploaded').map(asset => asset.name))
  if (!uploaded.has('SHA256SUMS') || !uploaded.has('latest.json')) throw new Error('Desktop release installer metadata is incomplete')
  if (!key) throw new Error('Missing QUACKBACK_CHANGELOG_MCP_KEY')
  const call = await connect(key, fetcher)
  const title = 'Verboo Code ' + tag
  if (await alreadyImported(call, title, url)) return 'existing'

  const body = typeof release.body === 'string' ? release.body.trim() : ''
  const draft = await call('create_changelog', {
    title: title + (release.prerelease ? ' · Beta' : ''),
    content: ['[GitHub release](' + url + ')', body].filter(Boolean).join('\n\n'),
    publish: false,
  })
  if (draft.status !== 'draft' || typeof draft.id !== 'string') throw new Error('Quackback MCP did not confirm a changelog draft')
  return 'created'
}

async function main() {
  const tag = process.env.VERBOO_CHANGELOG_RELEASE_TAG
  if (process.env.GITHUB_REPOSITORY !== repository || !versionPattern.test(tag ?? '')) throw new Error('Invalid Verboo Code release identity')
  if (!process.env.GH_TOKEN) throw new Error('GitHub release read token is required')
  const release = await github('GET', '/repos/' + repository + '/releases/tags/' + encodeURIComponent(tag))
  const result = await syncReleaseChangelog({ release, tag, key: process.env.QUACKBACK_CHANGELOG_MCP_KEY })
  console.log(result === 'created' ? 'Created a Quackback changelog draft for ' + tag : 'Quackback changelog entry already exists for ' + tag)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : 'Quackback changelog sync failed')
    process.exitCode = 1
  })
}
