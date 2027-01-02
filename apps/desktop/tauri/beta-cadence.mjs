const desktopTag = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
const betaInterval = 72 * 60 * 60 * 1_000
/** Releases that the product owner chose to publish before their window. Every other Beta waits for it. */
const earlyTags = new Set(['v0.2.2-alpha.68'])

/** Return the next Desktop Beta window using the most recent installer publication.
 * @param github - GitHub API adapter.
 * @param repository - Repository owning the Desktop installers.
 * @param options - Clock and optional release being resumed.
 * @returns Latest published Desktop tag and the earliest next publication time.
 */
export async function betaWindow(github, repository, { now = Date.now(), excludeTag } = {}) {
  let latest
  let publishedAt = -Infinity
  for (let page = 1; page <= 100; page++) {
    const releases = await github('GET', '/repos/' + repository + '/releases?per_page=100&page=' + page)
    if (!Array.isArray(releases)) throw new Error('Desktop release history is unavailable')
    for (const release of releases) {
      if (release.draft || release.tag_name === excludeTag || !desktopTag.test(release.tag_name ?? '')
        || !release.assets?.some(asset => asset.name === 'latest.json' && asset.state === 'uploaded')) continue
      const published = Date.parse(release.published_at)
      if (!Number.isFinite(published)) throw new Error('Invalid Desktop release publication date')
      if (published <= publishedAt) continue
      latest = release.tag_name
      publishedAt = published
    }
    if (releases.length < 100) {
      const next = latest ? publishedAt + betaInterval : now
      return { latest, next: new Date(next).toISOString(), ready: now >= next || earlyTags.has(excludeTag) }
    }
  }
  throw new Error('Desktop release history exceeded the pagination limit')
}

/** Allocate an alpha number above both the product version and any reserved build.
 * @param current - Desktop product version from master.
 * @param tags - Existing release tags and scheduled build tags.
 * @returns Next Desktop alpha version in the committed version series.
 */
export function nextBetaVersion(current, tags) {
  const match = /^(\d+\.\d+\.\d+)-alpha\.(\d+)$/.exec(current)
  if (!match) throw new Error('Set the Desktop version on master to the intended alpha series')
  const [, base, currentNumber] = match
  let next = BigInt(currentNumber)
  for (const tag of tags) {
    if (!tag.startsWith('v' + base + '-alpha.')) continue
    const reserved = /^(\d+)(?:-(?:scheduled|qa)\.[1-9]\d*)?$/.exec(tag.slice(('v' + base + '-alpha.').length))
    if (reserved && BigInt(reserved[1]) >= next) next = BigInt(reserved[1]) + 1n
  }
  return base + '-alpha.' + next
}
