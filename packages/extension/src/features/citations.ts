/**
 * citations — the M121 citations-and-sources extraction (pure layer).
 *
 *   M121 (milestones/M121.md): "Extract links and citations from answers
 *   into a panel with dedupe, domain grouping, reader view and
 *   bibliography export."
 *   Acceptance criteria pinned here (and in the unit suite):
 *   - "All citations in fixtures extracted." → collectCitations reads the
 *     M49 ResponseModel citation blocks (via the M60 ThreadTurnSource —
 *     the same pure seam the M62 copy model and the M60 rail feed) and
 *     dedupes by normalized URL (fragment stripped); fragment-only anchors
 *     and empty hrefs never become rows.
 *   - "No automatic network fetching." → this module has NO network
 *     dependency: building the panel data, grouping and both exports are
 *     pure; the action decision table marks ONLY the explicit user
 *     actions (reader view, dead-link check) as network ops — the panel
 *     wiring fetches exclusively behind those clicks (the scope task's
 *     "Reader view fetch only on user click").
 *   - "Export formats valid." → citationsToMarkdown is a numbered link
 *     list; citationsToBibtex emits @misc entries with required fields,
 *     balanced braces and stable ASCII keys (the unit suite pins the
 *     structure, not just the shape).
 *
 * Quality hints stay honest: the HTTPS flag rides the URL scheme, the
 * domain is parsed from the URL, and "domain age" is DECLARED NOT FETCHED
 * (the scope task explicitly lists "domain age not fetched" — this module
 * never fetches anything to embellish a hint).
 *
 * Pure logic only (no chrome.*, no DOM, no fetch, no logging) — the panel
 * wiring, the bench and the tests share one seam (the module-budget rule
 * of the M34 decomposition).
 */
import type { ThreadTurnSource } from './thread-model.ts'

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

export interface SourceCitation {
  /** Stable within a thread: the ASCII slug the BibTeX key derives from. */
  readonly id: string
  /** The normalized URL (fragment stripped — dedupe key). */
  readonly url: string
  readonly domain: string
  /** Quality hint: the URL scheme is HTTPS. */
  readonly https: boolean
  /** The first citation block's label (the link text the answer used). */
  readonly title: string
  /** How many citation blocks across the thread resolved to this URL. */
  readonly occurrences: number
  /** The 0-based turn ordinals that cited this URL, in thread order. */
  readonly turnOrdinals: readonly number[]
  /**
   * ALWAYS false — domain age would need a network lookup and the M121
   * acceptance criterion forbids automatic fetching ("domain age not
   * fetched" is the scope task's own honesty note).
   */
  readonly domainAgeChecked: false
}

export interface CitationGroup {
  readonly domain: string
  readonly citations: readonly SourceCitation[]
}

/** The explicit panel actions (the decision table below). */
export type CitationAction =
  | 'open'
  | 'copy'
  | 'export-markdown'
  | 'export-bibtex'
  | 'reader'
  | 'dead-link'

// ---------------------------------------------------------------------------
// Extraction (the M49 citation blocks through the M60 turn source)
// ---------------------------------------------------------------------------

/** Strip the fragment (the dedupe rule: `/fetch` ≡ `/fetch#section`). */
function normalizeUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed.startsWith('#')) return null
  if (!/^https?:\/\//i.test(trimmed)) return null
  const hash = trimmed.indexOf('#')
  return hash >= 0 ? trimmed.slice(0, hash) : trimmed
}

function domainOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

function slugOf(url: string, n: number): string {
  const ascii = url
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return (ascii === '' ? 'source' : ascii) + '-' + String(n)
}

/**
 * Extract + dedupe the thread's citations. The FIRST block's label is the
 * title; occurrences count every block (including repeats); turnOrdinals
 * records the citing turns in thread order. Deterministic — the same
 * thread always yields the same ids (the BibTeX key's stability).
 */
export function collectCitations(turns: readonly ThreadTurnSource[]): readonly SourceCitation[] {
  const byUrl = new Map<
    string,
    {
      id: string
      url: string
      domain: string
      https: boolean
      title: string
      occurrences: number
      ordinals: number[]
    }
  >()
  let seq = 0
  for (const turn of turns) {
    for (const block of turn.blocks) {
      if (block.kind !== 'citation') continue
      const url = normalizeUrl(block.href ?? '')
      if (url === null) continue
      const existing = byUrl.get(url)
      if (existing) {
        byUrl.set(url, {
          ...existing,
          occurrences: existing.occurrences + 1,
          ordinals:
            existing.ordinals[existing.ordinals.length - 1] === turn.ordinal
              ? existing.ordinals
              : [...existing.ordinals, turn.ordinal],
        })
        continue
      }
      seq += 1
      byUrl.set(url, {
        id: slugOf(url, seq),
        url,
        domain: domainOf(url),
        https: /^https:/i.test(url),
        title: block.text,
        occurrences: 1,
        ordinals: [turn.ordinal],
      })
    }
  }
  return [...byUrl.values()].map((c): SourceCitation => ({
    id: c.id,
    url: c.url,
    domain: c.domain,
    https: c.https,
    title: c.title,
    occurrences: c.occurrences,
    turnOrdinals: c.ordinals,
    domainAgeChecked: false,
  }))
}

// ---------------------------------------------------------------------------
// Grouping (the panel's domain sections)
// ---------------------------------------------------------------------------

/**
 * Group citations by domain, groups sorted by domain, citations within a
 * group in first-seen order (the extraction order IS the thread order).
 */
export function groupCitationsByDomain(
  citations: readonly SourceCitation[]
): readonly CitationGroup[] {
  const byDomain = new Map<string, SourceCitation[]>()
  for (const citation of citations) {
    const key = citation.domain === '' ? '(unknown)' : citation.domain
    const list = byDomain.get(key)
    if (list) list.push(citation)
    else byDomain.set(key, [citation])
  }
  return [...byDomain.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([domain, groupCitations]) => ({ domain, citations: groupCitations }))
}

/** The per-citation hint line (honest: no fetched embellishment). */
export function qualityHint(citation: SourceCitation): string {
  const scheme = citation.https ? 'HTTPS ok' : 'insecure HTTP'
  return scheme + ' · cited ×' + String(citation.occurrences) + ' · domain age not fetched'
}

// ---------------------------------------------------------------------------
// Export (the "Export as Markdown/BibTeX" task)
// ---------------------------------------------------------------------------

/**
 * The Markdown bibliography: a `## Sources` heading + one numbered link
 * line per citation (thread order). Empty input answers ''.
 */
export function citationsToMarkdown(citations: readonly SourceCitation[]): string {
  if (citations.length === 0) return ''
  const lines = ['## Sources']
  citations.forEach((c, i) => {
    const label = c.title === '' ? c.url : c.title
    lines.push(String(i + 1) + '. [' + label.replace(/\]/g, '\\]') + '](' + c.url + ')')
  })
  return lines.join('\n')
}

/** One ASCII-safe BibTeX key per citation (stable across regenerations). */
export function bibtexKey(citation: SourceCitation): string {
  return citation.id
}

/**
 * The BibTeX export: one @misc per citation with required fields (title,
 * url, note) and balanced braces (the structural validity pin). The label
 * is braces-escaped so a citation title can never break the entry.
 */
export function citationsToBibtex(citations: readonly SourceCitation[]): string {
  if (citations.length === 0) return ''
  const escape = (text: string): string => text.replace(/([{}])/g, '\\$1')
  return citations
    .map((c) => {
      const label = c.title === '' ? c.url : c.title
      return (
        '@misc{' +
        bibtexKey(c) +
        ',\n' +
        '  title = {' +
        escape(label) +
        '},\n' +
        '  url = {' +
        c.url +
        '},\n' +
        '  note = {' +
        escape(c.domain + (c.https ? ' (HTTPS)' : ' (insecure HTTP)') + ', cited via AI Mode') +
        '}\n' +
        '}'
      )
    })
    .join('\n\n')
}

// ---------------------------------------------------------------------------
// The action decision table ("No automatic network fetching.")
// ---------------------------------------------------------------------------

export interface CitationActionPlan {
  /** Whether the action performs a network request — ONLY the two
   * explicit on-demand checks do (reader view, dead-link detection). */
  readonly network: boolean
  /** Whether the action needs the optional per-origin host permission. */
  readonly permission: boolean
}

/**
 * The ONE decision every panel action consults. Open/copy/exports are
 * local by construction; the reader view and the dead-link check are the
 * ONLY network ops and ride the optional per-origin permission requested
 * on the click (the M121 risk mitigation: "optional permission requested
 * on demand").
 */
export function planCitationAction(action: CitationAction): CitationActionPlan {
  switch (action) {
    case 'reader':
      return { network: true, permission: true }
    case 'dead-link':
      return { network: true, permission: true }
    default:
      return { network: false, permission: false }
  }
}
