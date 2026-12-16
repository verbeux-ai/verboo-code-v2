/** Keep the legacy updater feed aligned with the GitHub release marked Latest. */

import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Commit the verified feed to its branch.
 * @param options.feed - The verified manifest for the release marked Latest.
 * @param options.repository - `owner/name` the release belongs to.
 * @param options.source - Exact source SHA the release was built from.
 * @param options.branch - Branch holding the feed.
 * @param options.github - GitHub API adapter.
 * @param options.confirmLatest - Recheck the selected release before updating the current branch.
 * @returns The published version, branch, commit and public URL.
 */
export async function publishFeed({ feed, repository, source, branch, github, confirmLatest }) {
  if (!/^[a-z0-9-]+\/[a-z0-9-]+$/.test(repository ?? '') || !/^[a-f0-9]{40}$/.test(source ?? '')) {
    throw new Error('update feed: repository and exact source SHA are required')
  }
  if (!/^[a-z0-9-]+$/.test(branch ?? '')) throw new Error('update feed: invalid branch name')
  const version = feed?.version
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version ?? '')) throw new Error('update feed: invalid version')
  if (feed?.platforms === null || typeof feed?.platforms !== 'object' || Object.keys(feed.platforms).length === 0) {
    throw new Error('update feed: no platforms')
  }
  const prefix = `/repos/${repository}`
  const reference = await github('GET', `${prefix}/git/ref/heads/${branch}`)
  if (reference === null) {
    const created = await github('POST', `${prefix}/git/refs`, { ref: `refs/heads/${branch}`, sha: source })
    if (created === null) throw new Error('update feed: branch was not created')
  }
  const path = `${prefix}/contents/latest.json`
  const current = await github('GET', `${path}?ref=${branch}`)
  if (current !== null && current.content !== undefined) {
    const published = JSON.parse(Buffer.from(current.content, 'base64').toString('utf8'))?.version ?? null
    if (published === version) return null
  }
  await confirmLatest()
  const written = await github('PUT', path, {
    message: `chore(update-feed): publish ${version}`,
    content: Buffer.from(`${JSON.stringify(feed, null, 2)}\n`).toString('base64'),
    branch,
    ...(current === null ? {} : { sha: current.sha }),
  })
  if (written === null) throw new Error('update feed: commit was not confirmed')
  return { version, branch, commit: written.commit?.sha ?? null, url: `https://raw.githubusercontent.com/${repository}/${branch}/latest.json` }
}

/** Sync the legacy endpoint only from the published GitHub Latest release.
 * @param options - GitHub release adapter, public asset reader and target branch.
 * @returns The published feed or null while Latest has no update manifest.
 */
export async function syncLatest({ repository, branch, github, download }) {
  if (!/^[a-z0-9-]+\/[a-z0-9-]+$/.test(repository ?? '')) throw new Error('update feed: invalid repository')
  const prefix = `/repos/${repository}`
  const latest = await github('GET', `${prefix}/releases/latest`)
  if (latest === null) return null
  if (latest.draft !== false || latest.prerelease !== false) throw new Error('update feed: GitHub Latest is not a published production release')
  const tag = latest.tag_name
  if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag ?? '')) throw new Error('update feed: invalid Latest tag')
  if (!latest.assets?.some(asset => asset.name === 'latest.json' && asset.state === 'uploaded')) return null
  const feed = await download(`https://github.com/${repository}/releases/download/${tag}/latest.json`)
  if (feed?.version !== tag.slice(1)) throw new Error('update feed: Latest manifest does not match the release tag')
  const source = (await github('GET', `${prefix}/commits/${tag}`))?.sha
  return publishFeed({
    feed, repository, source, branch, github,
    async confirmLatest() {
      const confirmed = await github('GET', `${prefix}/releases/latest`)
      if (confirmed?.id !== latest.id || confirmed?.tag_name !== tag || confirmed.draft !== false || confirmed.prerelease !== false) {
        throw new Error('update feed: GitHub Latest changed during publication')
      }
    },
  })
}

/** Read GitHub release metadata and publish the compatibility feed for older clients. */
async function main() {
  const token = process.env.GH_TOKEN
  if (!token) throw new Error('GitHub release token is required')
  const github = async (method, endpoint, body) => {
    const response = await fetch(`https://api.github.com${endpoint}`, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`update feed request failed: HTTP ${response.status}`)
    return response.json()
  }
  const download = async url => {
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000) })
    if (!response.ok) throw new Error(`update manifest request failed: HTTP ${response.status}`)
    return response.json()
  }
  const published = await syncLatest({
    repository: process.env.GITHUB_REPOSITORY,
    branch: process.env.VERBOO_UPDATE_FEED_BRANCH ?? 'update-feed',
    github,
    download,
  })
  console.log(JSON.stringify(published ?? { updated: false }))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error instanceof Error ? error.message : 'Update feed publication was not confirmed'); process.exitCode = 1 })
}
