/**
 * M0.3 (milestones/M0.md, BUG-30) — AI-Mode conversation URL gate.
 *
 *   "Tour opens on every Google **search** page, not only AI Mode." →
 *   "Gate by AI-Mode detection."
 *
 * One structural predicate shared by the onboarding tour and the preview
 * cache: a Google AI Mode conversation is a /search URL carrying `udm=50`
 * (AI Mode) or `atvm=1` (answer thread view). No host page markup, no
 * obfuscated classes — just the URL the browser already parsed.
 */

export function isAiModeConversationUrl(href: string): boolean {
  try {
    const url = new URL(href)
    if (!url.pathname.startsWith('/search')) return false
    return url.searchParams.get('udm') === '50' || url.searchParams.get('atvm') === '1'
  } catch {
    return false
  }
}

/**
 * M124 (milestones/M124.md) — "start new thread with carry-over": the
 * fresh AI-Mode conversation URL (the same `udm=50` carrier the adapter
 * detects, without a query). The carry-over prompt travels on the
 * clipboard, never in a URL parameter — prompts are user content, and the
 * address bar is not a storage key.
 */
export function newAiModeThreadUrl(): string {
  return 'https://www.google.com/search?udm=50'
}
