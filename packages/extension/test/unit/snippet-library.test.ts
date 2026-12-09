/**
 * snippet-library — the M127 snippet-library semantics (unit tests).
 *
 *   M127 (milestones/M127.md): "Save code blocks and prompt fragments into
 *   a tagged library and insert them via `/snippet` with variables."
 *
 * Acceptance criteria pinned here (quoted verbatim from M127.md, per the
 * ROADMAP.md §5 P4 milestone list "M127 Snippet library: extract and reuse
 * code and prompts"):
 *   - "Insert preserves exact content." → expansion is all-or-nothing: an
 *     unexpanded snippet returns the stored bytes VERBATIM (the palette's
 *     inline insert rides the stored string), and an expansion that would
 *     be partial (a missing variable) refuses instead of emitting a
 *     half-substituted payload.
 *   - "Duplicates flagged." → the save decision table answers an identical
 *     content hash with the EXISTING snippet's id (a duplicate verdict,
 *     never a silent second row) unless the caller forces it.
 *   - "Search p95 < 30 ms." → the ranking's correctness is pinned here
 *     (title > tags > auto-tags > content precedence, usage recency on an
 *     empty query); the number is MEASURED by
 *     packages/extension/bench/snippet-library.bench.ts over the 200-entry
 *     store cap.
 *
 * Test plan line "Unit: store/search." → the suites below.
 */
import { describe, expect, it } from 'vitest'
import {
  SNIPPET_CONTENT_MAX,
  SNIPPET_MAX_ENTRIES,
  autoTagSnippet,
  deriveSnippetTitle,
  expandSnippet,
  normalizeSnippetTag,
  parseSnippetsJson,
  planSaveSnippet,
  planSnippetAct,
  searchSnippets,
  serializeSnippetsJson,
  snippetContentHash,
  snippetVariables,
  snippetSkillItems,
  type SnippetV1,
} from '../../src/features/snippet-library'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function stored(overrides: Partial<SnippetV1> = {}): SnippetV1 {
  const content = overrides.content ?? 'const a = 1;'
  return {
    id: overrides.id ?? 'snip-1',
    title: overrides.title ?? 'constant demo',
    content,
    kind: overrides.kind ?? 'code',
    language: overrides.language ?? 'ts',
    tags: overrides.tags ?? [],
    autoTags: overrides.autoTags ?? ['ts'],
    sourceUrl: overrides.sourceUrl ?? null,
    createdAt: overrides.createdAt ?? 1_700_000_000_000,
    updatedAt: overrides.updatedAt ?? 1_700_000_000_000,
    contentHash: overrides.contentHash ?? snippetContentHash(content),
    usageCount: overrides.usageCount ?? 0,
    lastUsedAt: overrides.lastUsedAt ?? null,
  }
}

// ---------------------------------------------------------------------------
// "Insert preserves exact content." (acceptance criterion 1)
// ---------------------------------------------------------------------------

describe('M127 exact content (acceptance: "Insert preserves exact content.")', () => {
  it('returns stored bytes verbatim when no variables exist', () => {
    const content = 'SELECT 1; -- trailing spaces kept   \n\tkeep this'
    expect(expandSnippet(content, {}).text).toBe(content)
    expect(expandSnippet(content, {}).missing).toEqual([])
  })

  it('substitutes every {{variable}} and keeps unknown text byte-identical', () => {
    const content = 'Hello {{name}}, port {{port}} for {{name}}.'
    const res = expandSnippet(content, { name: 'vexel', port: '49152' })
    expect(res.ok).toBe(true)
    expect(res.text).toBe('Hello vexel, port 49152 for vexel.')
    expect(res.missing).toEqual([])
  })

  it('refuses a partial expansion (missing variables never emit half-payloads)', () => {
    const res = expandSnippet('Use {{a}} and {{b}}', { a: 'x' })
    expect(res.ok).toBe(false)
    expect(res.missing).toEqual(['b'])
  })

  it('lists variables in first-appearance order, deduped', () => {
    expect(snippetVariables('{{b}} then {{a}} then {{b}}')).toEqual(['b', 'a'])
    expect(snippetVariables('no placeholders')).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// "Duplicates flagged." (acceptance criterion 2)
// ---------------------------------------------------------------------------

describe('M127 duplicates (acceptance: "Duplicates flagged.")', () => {
  it('flags an identical content hash with the existing id, adding nothing', () => {
    const existing = [stored()]
    const res = planSaveSnippet(
      existing,
      { content: 'const a = 1;', kind: 'code', language: 'ts', now: 1_700_000_000_500 },
      { now: 1_700_000_000_500 }
    )
    expect(res.added).toEqual([])
    expect(res.duplicates).toEqual([
      { existingId: 'snip-1', contentHash: snippetContentHash('const a = 1;') },
    ])
    expect(res.snippets).toHaveLength(1)
  })

  it('force-adds past the duplicate verdict when the caller decides', () => {
    const res = planSaveSnippet(
      [stored()],
      { content: 'const a = 1;', kind: 'code', language: 'ts', now: 1_700_000_000_500 },
      { now: 1_700_000_000_500, force: true }
    )
    expect(res.added).toHaveLength(1)
    expect(res.duplicates).toEqual([])
  })

  it('refuses oversized content and an over-cap store (fail-closed caps)', () => {
    const big = planSaveSnippet(
      [],
      { content: 'x'.repeat(SNIPPET_CONTENT_MAX + 1), kind: 'code', now: 1 },
      { now: 1 }
    )
    expect(big).toEqual({ refused: 'over-content-cap' })
    const full = Array.from({ length: SNIPPET_MAX_ENTRIES }, (_, i) =>
      stored({ id: 's' + i, content: 'body ' + i })
    )
    const over = planSaveSnippet(full, { content: 'new content', kind: 'code', now: 1 }, { now: 1 })
    expect(over).toEqual({ refused: 'over-entry-cap' })
  })

  it('hashes equal content identically and different content differently', () => {
    expect(snippetContentHash('abc')).toBe(snippetContentHash('abc'))
    expect(snippetContentHash('abc')).not.toBe(snippetContentHash('abd'))
  })
})

// ---------------------------------------------------------------------------
// "Search p95 < 30 ms." (acceptance criterion 3 — correctness half)
// ---------------------------------------------------------------------------

describe('M127 search (acceptance: "Search p95 < 30 ms." — ranking tables)', () => {
  const library = [
    stored({
      id: 'a',
      title: 'debounce handler',
      content: 'const t = debounce(fn, 300);',
      tags: ['utils'],
    }),
    stored({
      id: 'b',
      title: 'retry fetch',
      content: 'await fetch(url).retry(3)',
      tags: [],
      autoTags: ['http'],
    }),
    stored({ id: 'c', title: 'SQL pivot', content: 'SELECT pivot FROM data', language: 'sql' }),
  ]

  it('ranks title matches above content matches', () => {
    const hits = searchSnippets(library, 'debounce')
    expect(hits[0]?.id).toBe('a')
  })

  it('matches tags and auto-tags too', () => {
    const hits = searchSnippets(library, 'http')
    expect(hits.map((s) => s.id)).toEqual(['b'])
    const tagged = searchSnippets(library, 'utils')
    expect(tagged[0]?.id).toBe('a')
  })

  it('matches the content body when the title does not carry the needle', () => {
    const hits = searchSnippets(library, 'pivot')
    expect(hits.map((s) => s.id)).toEqual(['c'])
  })

  it('empty queries return everything ranked by usage recency (no query ≠ no results)', () => {
    const used = stored({ id: 'used', usageCount: 5, lastUsedAt: 1_700_000_100_000 })
    const fresh = stored({ id: 'fresh', usageCount: 0 })
    const hits = searchSnippets([fresh, used], '')
    expect(hits.map((s) => s.id)).toEqual(['used', 'fresh'])
  })
})

// ---------------------------------------------------------------------------
// Auto-tagging, titles and the act table (scope task 1)
// ---------------------------------------------------------------------------

describe('M127 auto-tagging (scope: "auto-tag by language and content")', () => {
  it('tags the language and detects content shapes', () => {
    const code = autoTagSnippet('const url = "https://api.example.com";', 'ts', 'code')
    expect(code).toContain('ts')
    expect(code).toContain('url')

    const json = autoTagSnippet('{"name": "vexel"}', null, 'code')
    expect(json).toContain('json')

    const templated = autoTagSnippet('Deploy {{service}} to {{env}}', null, 'prompt')
    expect(templated).toContain('variables')
  })

  it('derives the title from the first meaningful line', () => {
    expect(deriveSnippetTitle('# Deploy script\nset -e')).toBe('# Deploy script')
    expect(deriveSnippetTitle('   \n\nsecond line wins')).toBe('second line wins')
  })

  it('normalizes tags like the library (lowercase, dash-collapsed, capped)', () => {
    expect(normalizeSnippetTag('  Hello World!! ')).toBe('hello-world')
    expect(normalizeSnippetTag('')).toBe('')
  })
})

describe('M127 act table (store mutations)', () => {
  it('rename clamps and re-hashes nothing (title is not identity)', () => {
    const next = planSnippetAct([stored()], 'snip-1', 'rename', 'New title', 1_700_000_001_000)
    expect(next[0]!.title).toBe('New title')
    expect(next[0]!.contentHash).toBe(stored().contentHash)
  })

  it('use bumps the recency ledger (the palette insert ranking input)', () => {
    const next = planSnippetAct([stored()], 'snip-1', 'use', undefined, 1_700_000_002_000)
    expect(next[0]!.usageCount).toBe(1)
    expect(next[0]!.lastUsedAt).toBe(1_700_000_002_000)
  })

  it('delete removes only the target; unknown ids are a no-op', () => {
    const two = [stored(), stored({ id: 'snip-2', content: 'other' })]
    expect(planSnippetAct(two, 'snip-1', 'delete')).toHaveLength(1)
    expect(planSnippetAct(two, 'missing', 'delete')).toHaveLength(2)
  })
})

// ---------------------------------------------------------------------------
// Round-trip + the palette projection
// ---------------------------------------------------------------------------

describe('M127 round-trip (export/import)', () => {
  it('serializes and parses back to the exact same rows', () => {
    const rows = [
      stored(),
      stored({ id: 'snip-2', kind: 'prompt', language: null, content: 'Summarize {{x}}' }),
    ]
    const doc = serializeSnippetsJson(rows, 1_700_000_003_000)
    const parsed = parseSnippetsJson(JSON.parse(JSON.stringify(doc)))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.snippets).toEqual(rows)
  })

  it('refuses a foreign schema or a corrupt row (fail-closed)', () => {
    expect(parseSnippetsJson({ schema: 'other/v1', snippets: [] }).ok).toBe(false)
    expect(
      parseSnippetsJson({ schema: 'vexel.snippets/v1', snippets: [{ broken: true }] }).ok
    ).toBe(false)
    expect(parseSnippetsJson('nope').ok).toBe(false)
  })
})

describe('M127 palette projection (scope: "Search and preview in palette.")', () => {
  it('projects snippets as /snippet-namespace skill rows with local content', () => {
    const rows = snippetSkillItems([
      stored({ title: 'debounce handler', content: 'const t = debounce(fn);' }),
    ])
    expect(rows).toHaveLength(1)
    const row = rows[0]!
    expect(row.name.startsWith('snippet:')).toBe(true)
    expect(row.smartContent).toBe('const t = debounce(fn);')
    expect(row.description.length).toBeGreaterThan(0)
    expect(row.fullLength).toBe(row.smartContent.length)
  })
})
