/**
 * thread-library-sites — the M161 cross-site library semantics.
 *
 * ROADMAP.md §14 pins the milestone:
 *   "| [M161](milestones/M161.md) | Cross-site library and per-site
 *    feature matrix | THREAD | M | [M108], [M156], [M157], [M158] |
 *    v3.0.0 | 2030 Q1 |"
 * Acceptance criteria pinned here (quoted verbatim from milestones/M161.md):
 *   - "Library handles threads from all supported sites." → the schema
 *     carries the per-thread `siteId` (the AdapterId vocabulary — every
 *     M160-registered site included), the capture stamps it, the
 *     round-trip preserves it and the fail-closed import validates it
 *     (M108-era payloads without the field stay valid — additive,
 *     fail-closed, the M110 precedent).
 *   - "Search filters by site." → `queryLibrary` and the M109 hybrid
 *     `searchLibrary` both filter by the site dimension.
 * Scope pinned here (quoted verbatim):
 *   - "Site-aware thread schema extension." → LibraryThreadV1.siteId,
 *     additive and optional.
 *   - "Import adapters per site." → a library bundle captured across
 *     sites round-trips with every siteId intact.
 */
import { describe, expect, it } from 'vitest'

import {
  LIBRARY_SCHEMA,
  parseLibraryJson,
  planCaptureThreads,
  queryLibrary,
  serializeLibraryJson,
  threadSummary,
  type LibraryThreadV1,
} from '../../src/features/thread-library'
import { buildLibraryIndex, searchLibrary } from '../../src/features/library-search'
import type { ExportTurn } from '@vexel/core'

/** The AdapterId vocabulary — every site the library must handle. */
const ALL_SITES = [
  'google-ai-mode',
  'gemini',
  'chatgpt',
  'claude',
  'perplexity',
  'copilot',
  'mistral',
  'deepseek',
  'grok',
  'generic',
] as const

function turn(prompt: string): ExportTurn {
  return {
    id: 'turn-' + prompt,
    prompt,
    blocks: [{ kind: 'text', text: 'Answer to ' + prompt }],
    attachments: [],
  }
}

function capturedThread(
  siteId: string | null,
  prompt: string,
  capturedAt: number
): LibraryThreadV1 {
  const existing: LibraryThreadV1[] = []
  const result = planCaptureThreads(
    existing,
    { turns: [turn(prompt)], sourceUrl: null, modelLabel: null, capturedAt, siteId },
    { now: capturedAt }
  )
  if ('refused' in result) throw new Error('capture refused')
  return result.added[0]!
}

// ---------------------------------------------------------------------------
// AC — "Library handles threads from all supported sites."
// ---------------------------------------------------------------------------

describe('M161 — the site-aware thread schema', () => {
  it('stamps siteId at capture for every supported site', () => {
    for (const site of ALL_SITES) {
      const thread = capturedThread(site, 'Question for ' + site, 1_000 + site.length)
      expect(thread.siteId, site).toBe(site)
    }
  })

  it('keeps siteId null-able (an unknown-origin capture stays honest)', () => {
    const thread = capturedThread(null, 'Mystery origin', 5_000)
    expect(thread.siteId).toBeNull()
  })

  it('round-trips siteId through the exact serialize/parse inverse', () => {
    const threads = [
      capturedThread('gemini', 'From gemini', 1_000),
      capturedThread('grok', 'From grok', 2_000),
      capturedThread(null, 'From an unknown origin', 3_000),
    ]
    const doc = serializeLibraryJson(threads, 9_000)
    const parsed = parseLibraryJson(doc)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.threads.map((t) => t.siteId)).toEqual(['gemini', 'grok', null])
  })

  it('validates a hostile siteId fail-closed (the import refuses it)', () => {
    const thread = capturedThread('chatgpt', 'Legit', 1_000)
    const hostile = { ...serializeLibraryJson([thread], 9_000).threads[0]!, siteId: 42 }
    const result = parseLibraryJson({ schema: LIBRARY_SCHEMA, exportedAt: 1, threads: [hostile] })
    expect(result.ok).toBe(false)
  })

  it('accepts M108-era payloads without siteId (additive, fail-closed)', () => {
    const legacy = capturedThread('claude', 'Legacy', 1_000)
    delete (legacy as Partial<LibraryThreadV1>).siteId
    const result = parseLibraryJson({
      schema: LIBRARY_SCHEMA,
      exportedAt: 1,
      threads: [legacy],
    })
    expect(result.ok).toBe(true)
  })

  it('carries siteId in the wire summary (the panel badge input)', () => {
    const thread = capturedThread('perplexity', 'Cited', 1_000)
    expect(threadSummary(thread).siteId).toBe('perplexity')
  })
})

// ---------------------------------------------------------------------------
// AC — "Search filters by site."
// ---------------------------------------------------------------------------

describe('M161 — the library filters by site', () => {
  const store: LibraryThreadV1[] = [
    capturedThread('gemini', 'Gemini thread', 1_000),
    capturedThread('chatgpt', 'ChatGPT thread', 2_000),
    capturedThread('grok', 'Grok thread', 3_000),
    capturedThread(null, 'Unknown origin', 4_000),
  ]

  it('queryLibrary answers only the requested site', () => {
    expect(queryLibrary(store, { siteId: 'gemini' }).map((t) => t.title)).toEqual(['Gemini thread'])
    expect(queryLibrary(store, { siteId: 'grok' }).map((t) => t.title)).toEqual(['Grok thread'])
    expect(queryLibrary(store, { siteId: 'unknown-site' })).toEqual([])
  })

  it('queryLibrary without a siteId answers every site (the default view)', () => {
    expect(queryLibrary(store, {})).toHaveLength(4)
  })

  it('the M109 hybrid search honors the site filter', () => {
    const index = buildLibraryIndex(store)
    const outcome = searchLibrary(store, index, 'thread', { filters: { siteId: 'chatgpt' } })
    expect(outcome.hits.map((hit) => hit.id)).toEqual([store[1]!.id])
    const unfiltered = searchLibrary(store, index, 'thread')
    expect(unfiltered.hits).toHaveLength(3)
  })
})
