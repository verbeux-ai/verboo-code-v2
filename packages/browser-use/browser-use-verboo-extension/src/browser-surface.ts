/** Explicit browser choices expressed in English or Portuguese. */
const CHROME_MENTIONS = [
  /\bextensao (?:d[eo] |(?:para|no) (?:o )?)?(?:google )?chrome\b/g,
  /\b(?:(?:google )?chrome (?:browser )?extension|extensao do navegador|browser extension)\b/g,
  /\b(?:use|usa|utilize|utiliza|pela|na|com) (?:(?:a|the) )?(?:extensao|extension)\b(?= (?:para|pra|to|e|and)\b|[.,!?]|$)/g,
  /\b(?:navegador conectado|connected (?:chrome|browser)|(?:pelo|no|meu|in|via|my) (?:google )?chrome)\b/g,
  /\bchrome (?:ja )?(?:conectado|logado|autenticado)\b/g,
]
const SIDEBAR = /\b(?:sidebar|barra lateral|navegador (?:integrado|embutido)|(?:embedded|built-in) browser)\b/g
const NEGATED = /\b(?:nao|not|never|don['’]t|sem)\b(?: +[a-z]+){0,4} *$/

/**
 * Select a browser only when the request names one surface unambiguously.
 * @param text - text from a claimed user message, without page or tool content.
 * @returns the requested surface, if present.
 */
export function requestedBrowserSurface(text: string): 'chrome' | 'sidebar' | undefined {
  const normalized = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/https?:\/\/[^\s]+/g, ' ').replace(/\s+/g, ' ')
  const selects = (pattern: RegExp) => [...normalized.matchAll(pattern)].some(match =>
    !NEGATED.test(normalized.slice(Math.max(0, match.index - 100), match.index)))
  const chrome = CHROME_MENTIONS.some(selects)
  const sidebar = selects(SIDEBAR)
  if (chrome === sidebar) return undefined
  return chrome ? 'chrome' : 'sidebar'
}
