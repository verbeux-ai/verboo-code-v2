/** A visit retained by the conversation's own sidebar browser. */
export interface BrowserVisit {
  readonly url: string
  readonly title: string
  readonly visitedAt: number
}

const retention = 30 * 24 * 60 * 60 * 1000

/**
 * Store one canonical visit and cap retained history.
 * @param previous - Current conversation's visits.
 * @param raw - Just-loaded address and display title.
 * @param now - Time of the completed navigation.
 * @returns Most recent entries with credentials, query and fragment removed.
 */
export function recordBrowserVisit(previous: readonly BrowserVisit[], raw: { url: string; title: string },
  now: number): readonly BrowserVisit[] {
  const parsed = new URL(raw.url)
  const url = parsed.origin + parsed.pathname
  if (url.length > 2048) return previous
  const title = raw.title.slice(0, 256)
  return [{ url, title, visitedAt: now }, ...previous.filter(entry => entry.url !== url && entry.visitedAt > now - retention)].slice(0, 100)
}

/**
 * Filter this conversation's recent sidebar history.
 * @param visits - Retained navigation entries.
 * @param query - Address bar text.
 * @param now - Current time for the retention check.
 * @returns At most eight results, newest first.
 */
export function searchBrowserVisits(visits: readonly BrowserVisit[], query: string, now: number): readonly BrowserVisit[] {
  const terms = query.trim().toLowerCase().split(/\s+/u)
  if (!terms[0]) return []
  return visits.filter((entry) => {
    const text = `${entry.title} ${entry.url}`.toLowerCase()
    return entry.visitedAt > now - retention && terms.every(term => text.includes(term))
  }).slice(0, 8)
}
