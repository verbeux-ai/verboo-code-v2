/** Bounded store of highlighted HTML for code that mounts again. */

/** Keeps what was read last, up to a number of characters over sources and HTML together. */
export class RecentHtml {
  private readonly limit: number
  private readonly entries = new Map<string, string>()
  private size = 0

  /** @param limit - characters kept; an entry larger than this is returned and not kept. */
  constructor(limit: number) {
    this.limit = limit
  }

  /**
   * Read the HTML of one source, building it when it is not kept.
   * @param source - everything that the HTML depends on.
   * @param build - produces the HTML.
   * @returns the HTML.
   */
  read(source: string, build: () => string): string {
    const kept = this.entries.get(source)
    const html = kept ?? build()
    const added = source.length + html.length
    if (added > this.limit) return html
    this.entries.delete(source)
    this.entries.set(source, html)
    if (kept === undefined) this.size += added
    for (const [oldest, { length }] of this.entries) {
      if (this.size <= this.limit) break
      this.entries.delete(oldest)
      this.size -= oldest.length + length
    }
    return html
  }
}
