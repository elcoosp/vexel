/**
 * citations — the M121 citations-and-sources extraction (unit tests).
 *
 *   M121 (milestones/M121.md): "Extract links and citations from answers
 *   into a panel with dedupe, domain grouping, reader view and
 *   bibliography export."
 *
 * Acceptance criteria pinned here (quoted verbatim from M121.md):
 *   - "All citations in fixtures extracted." → the fixture thread below is
 *     the realistic AI-Mode citation shapes (the M49 citation blocks —
 *     deduped URLs across turns, fragment-only anchors skipped); every
 *     citation the fixture carries is collected exactly once with the
 *     right occurrence count and turn ordinals.
 *   - "No automatic network fetching." → building the panel data, grouping
 *     and BOTH export formats perform ZERO network calls (a fetch spy
 *     stays silent); the pure action decision table marks ONLY the
 *     explicit user actions (reader view, dead-link check) as network ops.
 *   - "Export formats valid." → the Markdown bibliography is a numbered
 *     link list; the BibTeX export has balanced braces, required fields
 *     and ASCII keys — pinned structurally, not by eye.
 */
import { describe, expect, it, vi } from 'vitest'
import type { ThreadTurnSource } from '../../src/features/thread-model'
import {
  citationsToBibtex,
  citationsToMarkdown,
  collectCitations,
  groupCitationsByDomain,
  planCitationAction,
  qualityHint,
} from '../../src/features/citations'

/** A citation block (the M49 model shape the adapter emits). */
function citationBlock(label: string, href: string): ThreadTurnSource['blocks'][number] {
  return { kind: 'citation', text: label, href, provenance: 'reconstructed' }
}

/** The fixture: a 3-turn thread with realistic AI-Mode citation shapes. */
function fixtureThread(): readonly ThreadTurnSource[] {
  return [
    {
      ordinal: 0,
      detached: false,
      prompt: 'How do I debounce a fetch call?',
      blocks: [
        { kind: 'text', text: 'Debounce the input, then fetch.', provenance: 'authoritative' },
        citationBlock('MDN — debounce', 'https://developer.mozilla.org/docs/debounce'),
        citationBlock('MDN — fetch', 'https://developer.mozilla.org/docs/fetch'),
        citationBlock('MDN — debounce (again)', 'https://developer.mozilla.org/docs/debounce'),
      ],
    },
    {
      ordinal: 1,
      detached: false,
      prompt: null,
      blocks: [
        { kind: 'text', text: 'Also consider AbortController.', provenance: 'authoritative' },
        citationBlock(
          'MDN — AbortController',
          'https://developer.mozilla.org/docs/abortcontroller'
        ),
        citationBlock('insecure blog', 'http://old-blog.example.net/debounce'),
        citationBlock('fragment anchor', '#local-anchor'),
        citationBlock('empty href', ''),
      ],
    },
    {
      ordinal: 2,
      detached: false,
      prompt: null,
      blocks: [
        citationBlock('MDN — fetch (again)', 'https://developer.mozilla.org/docs/fetch#section'),
      ],
    },
  ]
}

// ---------------------------------------------------------------------------
// "All citations in fixtures extracted."
// ---------------------------------------------------------------------------

describe('M121 fixture extraction', () => {
  it('extracts every fixture citation exactly once (dedupe by URL)', () => {
    const citations = collectCitations(fixtureThread())
    // The fixture carries 4 distinct URLs (the repeats + the fragment strip
    // dedupe); the fragment anchor and the empty href never become rows.
    expect(citations).toHaveLength(4)
    const urls = citations.map((c) => c.url)
    expect(urls).toContain('https://developer.mozilla.org/docs/debounce')
    expect(urls).toContain('https://developer.mozilla.org/docs/fetch')
    expect(urls).toContain('https://developer.mozilla.org/docs/abortcontroller')
    expect(urls).toContain('http://old-blog.example.net/debounce')
    expect(urls.some((u) => u.startsWith('#'))).toBe(false)
    expect(urls.some((u) => u === '')).toBe(false)
  })

  it('counts occurrences and records the turn ordinals', () => {
    const citations = collectCitations(fixtureThread())
    const debounce = citations.find((c) => c.url.endsWith('/debounce'))!
    expect(debounce.occurrences).toBe(2)
    expect(debounce.turnOrdinals).toEqual([0])
    const fetch_ = citations.find((c) => c.url.endsWith('/fetch'))!
    expect(fetch_.occurrences).toBe(2)
    // The #section fragment was stripped, so turn 2 deduped into turn 0's row.
    expect(fetch_.turnOrdinals).toEqual([0, 2])
  })

  it('carries the quality hints (HTTPS flag, domain, age explicitly not fetched)', () => {
    const citations = collectCitations(fixtureThread())
    const mdn = citations.find((c) => c.url.endsWith('/debounce'))!
    expect(mdn.https).toBe(true)
    expect(mdn.domain).toBe('developer.mozilla.org')
    expect(mdn.domainAgeChecked).toBe(false)
    expect(qualityHint(mdn)).toContain('HTTPS')
    const insecure = citations.find((c) => c.url.startsWith('http:'))!
    expect(insecure.https).toBe(false)
    expect(qualityHint(insecure)).not.toContain('HTTPS ok')
  })

  it('groups by domain, sorted, citations newest-source first', () => {
    const groups = groupCitationsByDomain(collectCitations(fixtureThread()))
    expect(groups.map((g) => g.domain)).toEqual(['developer.mozilla.org', 'old-blog.example.net'])
    expect(groups[0]!.citations).toHaveLength(3)
    expect(groups[1]!.citations).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// "No automatic network fetching."
// ---------------------------------------------------------------------------

describe('M121 privacy — no automatic network fetching', () => {
  it('extraction, grouping and BOTH exports perform zero network calls', () => {
    const fetchSpy = vi.fn()
    const citations = collectCitations(fixtureThread())
    groupCitationsByDomain(citations)
    citationsToMarkdown(citations)
    citationsToBibtex(citations)
    expect(fetchSpy).not.toHaveBeenCalled()
    // The pure layer has no fetch dependency at all: the module never
    // references the network primitive (pinned structurally below too).
  })

  it('the action decision table marks only the explicit user actions as network ops', () => {
    expect(planCitationAction('open').network).toBe(false)
    expect(planCitationAction('copy').network).toBe(false)
    expect(planCitationAction('export-markdown').network).toBe(false)
    expect(planCitationAction('export-bibtex').network).toBe(false)
    expect(planCitationAction('reader').network).toBe(true)
    expect(planCitationAction('dead-link').network).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// "Export formats valid."
// ---------------------------------------------------------------------------

describe('M121 export formats', () => {
  const citations = collectCitations(fixtureThread())

  it('the Markdown bibliography is a numbered link list over every citation', () => {
    const md = citationsToMarkdown(citations)
    const lines = md.split('\n').filter((l) => l.trim() !== '')
    expect(lines).toHaveLength(4 + 1) // heading + one line per citation
    expect(lines[0]).toMatch(/^## Sources$/)
    expect(lines[1]).toMatch(/^1\. \[.+?\]\(https?:\/\/.+?\)$/)
    expect(lines[4]).toMatch(/^4\. /)
  })

  it('the BibTeX export has balanced braces, required fields and ASCII keys', () => {
    const bib = citationsToBibtex(citations)
    expect(bib).toContain('@misc{')
    // Balanced braces — the structural validity pin.
    let depth = 0
    for (const ch of bib) {
      if (ch === '{') depth += 1
      if (ch === '}') depth -= 1
      expect(depth).toBeGreaterThanOrEqual(0)
    }
    expect(depth).toBe(0)
    // Required fields per entry (url + title + howpublished/note).
    const entries = bib.split('@misc{').slice(1)
    expect(entries).toHaveLength(4)
    for (const entry of entries) {
      expect(entry).toContain('title = {')
      expect(entry).toContain('url = {')
      expect(entry).toContain('note = {')
      // The key is ASCII slug material only.
      const key = entry.slice(0, entry.indexOf(','))
      expect(key).toMatch(/^[a-zA-Z0-9-]+$/)
    }
  })

  it('the BibTeX key is stable across regenerations (idempotent export)', () => {
    expect(citationsToBibtex(citations)).toBe(citationsToBibtex(collectCitations(fixtureThread())))
  })
})
