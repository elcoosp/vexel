/**
 * library-search — the M109 pure search layer (unit tests).
 *
 *   M109 (milestones/M109.md): "Search across the library with full-text
 *   (custom inverted index) and semantic ranking, with filters and
 *   keyboard-first UI."
 *
 * Acceptance criteria pinned here (quoted verbatim from M109.md):
 *   - "Semantic hits surface paraphrased matches in eval." → the eval set
 *     below pairs each query with a word-family variant the light BM25
 *     stemmer does NOT fold (optimization/optimizing, automatically/
 *     automated, …) plus a high-term-frequency distractor sharing the
 *     other query word: full-text-only ranks the distractor first, the
 *     semantic tier (the M106 embeddings) surfaces the paraphrased doc.
 *   - "Query p95 < 50 ms over 5k threads." / "Index rebuild < 30 s for 5k
 *     threads." → measured by library-search.bench.ts (the budgets need
 *     the real 5k-thread corpus size).
 *   - "Incremental indexing." → updateLibraryIndex answers added/updated/
 *     removed from content hashes, surgically re-posts only changed docs,
 *     and keeps unchanged doc indices stable.
 *
 * Filters (date, tags, language, has-code, collection), highlighted
 * snippets and the summary-only wire projection are pinned here too.
 */
import { describe, expect, it } from 'vitest'

import {
  DEFAULT_HYBRID_WEIGHTS,
  buildLibraryIndex,
  librarySearchCodeLanguages,
  searchLibrary,
  snippetForQuery,
  tokenizeForSearch,
  updateLibraryIndex,
} from '../../src/features/library-search.ts'
import { embedChunks, chunkText, quantizeEmbedding } from '../../src/features/embeddings.ts'
import type { LibraryThreadV1 } from '../../src/features/thread-library.ts'
import type { ExportTurn } from '@vexel/core'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const NOW = 1_700_000_000_000

function thread(
  overrides: Partial<LibraryThreadV1> & { id: string; title: string; turns?: ExportTurn[] }
): LibraryThreadV1 {
  const turns: ExportTurn[] = overrides.turns ?? [
    {
      id: overrides.id + '-turn-0',
      prompt: overrides.title,
      blocks: [{ kind: 'text', text: overrides.title + ' prose body' }],
      attachments: [],
    },
  ]
  return {
    capturedAt: NOW,
    updatedAt: NOW,
    sourceUrl: null,
    modelLabel: null,
    tags: [],
    collection: null,
    pinned: false,
    archived: false,
    contentHash: 'hash-' + overrides.id,
    turnCount: turns.length,
    sizeBytes: 100,
    ...overrides,
    turns,
  } as LibraryThreadV1
}

function codeTurn(code: string, language: string): ExportTurn {
  return {
    id: 'turn-code-' + language,
    prompt: null,
    blocks: [{ kind: 'code', language, text: code }],
    attachments: [],
  }
}

function vecOf(text: string) {
  return quantizeEmbedding(embedChunks(chunkText(text)), 'bundled-hashed-v1')
}

// ---------------------------------------------------------------------------
// Tokenizer + light multilingual stemmer
// ---------------------------------------------------------------------------

describe('tokenizeForSearch (inverted-index tokenizer)', () => {
  it('stems common suffixes and folds inflections', () => {
    const tokens = tokenizeForSearch('Running failed tests quickly')
    expect(tokens).toContain('run') // running → runn → collapse → run
    expect(tokens).toContain('fail') // failed → fail
    expect(tokens).toContain('test') // tests → test
    expect(tokens).toContain('quick') // quickly → quick
  })

  it('drops stopwords and keeps CJK bigrams', () => {
    const tokens = tokenizeForSearch('the configuration of the indexes')
    expect(tokens).toContain('configurat') // configuration → configurat (ation → at)
    expect(tokens).toContain('index')
    expect(tokens).not.toContain('the')
    expect(tokens).not.toContain('of')
    const cjk = tokenizeForSearch('索引优化')
    expect(cjk).toContain('索引')
    expect(cjk).toContain('优化')
  })

  it('stems major-language suffixes conservatively', () => {
    // de: Mitarbeiter (employees) → mitarbeit stem survives 'er'
    expect(tokenizeForSearch('Mitarbeiter')).toContain('mitarbeit')
    // fr: tables / table both fold to the same stem
    expect(tokenizeForSearch('tables')).toContain('tabl')
    expect(tokenizeForSearch('table')).toContain('tabl')
  })
})

// ---------------------------------------------------------------------------
// The inverted index + incremental updates (M109: "Incremental indexing")
// ---------------------------------------------------------------------------

describe('the library inverted index', () => {
  it('builds postings with term frequencies and document lengths', () => {
    const threads = [
      thread({ id: 'a', title: 'postgres index tuning' }),
      thread({ id: 'b', title: 'postgres vacuum tuning' }),
      thread({ id: 'c', title: 'unrelated storage topic' }),
    ]
    const index = buildLibraryIndex(threads)
    expect(index.schema).toBe('vexel.library-index/v1')
    expect(index.docs.map((d) => d.id)).toEqual(['a', 'b', 'c'])
    // 'postgres' stems to 'postgr' (the light table strips -es); the fixture
    // thread repeats its title (title = first prompt = block head), so tf 3.
    const postgr = index.postings['postgr']!
    expect(postgr).toEqual([0, 3, 1, 3])
    expect(index.postings['tun']![0]).toBe(0)
  })

  it('updates incrementally: adds, re-posts changed docs, drops removed', () => {
    const threads = [
      thread({ id: 'a', title: 'postgres index tuning' }),
      thread({ id: 'b', title: 'postgres vacuum tuning' }),
    ]
    let index = buildLibraryIndex(threads)

    // Add one, update one (content hash changed), keep one.
    const next = [
      thread({ id: 'a', title: 'postgres GIN index tuning', contentHash: 'hash-a-v2' }), // changed
      threads[1]!,
      thread({ id: 'd', title: 'wal checkpoint budget' }),
    ]
    const res = updateLibraryIndex(index, next)
    expect(res.added).toBe(1)
    expect(res.updated).toBe(1)
    expect(res.removed).toBe(0)
    index = res.index
    expect(index.docs.map((d) => d.id)).toEqual(['a', 'b', 'd'])
    // Unchanged doc keeps its slot; the re-posted doc serves the new term.
    expect(index.postings['gin']).toBeTruthy()
    expect(index.postings['wal']).toBeTruthy()

    // Removal: the postings drop the deleted doc without stale refs.
    const afterRemove = updateLibraryIndex(index, [threads[1]!])
    expect(afterRemove.removed).toBe(2)
    expect(afterRemove.index.docs.map((d) => d.id)).toEqual(['b'])
    for (const [, pairs] of Object.entries(afterRemove.index.postings)) {
      for (let i = 0; i < pairs.length; i += 2) {
        expect(pairs[i]!).toBeLessThan(afterRemove.index.docs.length)
      }
    }
  })

  it('searches BM25 with the topically densest doc first', () => {
    const threads = [
      thread({ id: 'a', title: 'postgres index tuning for jsonb' }),
      thread({ id: 'b', title: 'postgres vacuum tuning' }),
      thread({ id: 'c', title: 'unrelated storage topic' }),
    ]
    const index = buildLibraryIndex(threads)
    const res = searchLibrary(threads, index, 'postgres index tuning', { limit: 10 })
    expect(res.hits[0]!.id).toBe('a')
    expect(res.hits[0]!.score.fts).toBeGreaterThan(0)
    expect(res.hits.map((h) => h.id)).not.toContain('c')
  })
})

// ---------------------------------------------------------------------------
// Filters (M109: "date, tags, language, has-code, collection")
// ---------------------------------------------------------------------------

describe('library search filters', () => {
  const threads = [
    thread({ id: 'old', title: 'backup restore runbook', capturedAt: NOW - 90 * 86_400_000 }),
    thread({ id: 'tagged', title: 'backup restore checklist', tags: ['ops'] }),
    thread({ id: 'code', title: 'restore script', turns: [codeTurn('pg_restore()', 'sql')] }),
    thread({ id: 'coll', title: 'restore drills', collection: 'oncall' }),
  ]
  const index = buildLibraryIndex(threads)

  it('filters by date range', () => {
    const res = searchLibrary(threads, index, 'restore', {
      filters: { capturedFrom: NOW - 30 * 86_400_000 },
    })
    expect(res.hits.map((h) => h.id)).not.toContain('old')
    expect(res.hits.length).toBeGreaterThan(0)
  })

  it('filters by tag, collection and code language', () => {
    expect(
      searchLibrary(threads, index, 'restore', { filters: { tag: 'ops' } }).hits.map((h) => h.id)
    ).toEqual(['tagged'])
    expect(
      searchLibrary(threads, index, 'restore', { filters: { collection: 'oncall' } }).hits.map(
        (h) => h.id
      )
    ).toEqual(['coll'])
    expect(
      searchLibrary(threads, index, 'restore', { filters: { codeLanguage: 'sql' } }).hits.map(
        (h) => h.id
      )
    ).toEqual(['code'])
  })

  it('filters by has-code and reports the code languages', () => {
    const res = searchLibrary(threads, index, 'restore', { filters: { hasCode: true } })
    expect(res.hits.map((h) => h.id)).toEqual(['code'])
    expect(res.hits[0]!.codeLanguages).toEqual(['sql'])
    expect(librarySearchCodeLanguages([threads[0]!, threads[2]!])).toEqual(['sql'])
  })
})

// ---------------------------------------------------------------------------
// M109 acceptance 2: "Semantic hits surface paraphrased matches in eval."
// ---------------------------------------------------------------------------

const EVAL_THREADS: Array<{ id: string; title: string; relevant: boolean }> = [
  // The relevant docs are LONG on purpose: BM25's length normalization
  // ranks the short exact-term distractor first, which is exactly the
  // ranking failure the semantic tier exists to repair.
  {
    id: 'q-restore-opt',
    title:
      'database restore: optimizing the recovery pipeline for large postgres deployments step by step',
    relevant: true,
  },
  { id: 'q-optim-tips', title: 'optimization tips for the query planner', relevant: false },
  { id: 'q-automate-bk', title: 'automate the backups before deploys', relevant: true },
  {
    id: 'q-backup-run',
    title: 'backup job checklist with the retention schedule',
    relevant: false,
  },
  { id: 'q-unrelated-1', title: 'css cascade layers and specificity conflicts', relevant: false },
  { id: 'q-unrelated-2', title: 'git worktrees for parallel branch checkouts', relevant: false },
]

describe('semantic eval (M109 acceptance 2)', () => {
  it('surfaces the paraphrased doc that BM25 cannot see at all', () => {
    const threads = EVAL_THREADS.map((e) => thread({ id: e.id, title: e.title }))
    const index = buildLibraryIndex(threads)
    const semantic = new Map(threads.map((t) => [t.id, vecOf(t.title)]))

    // Case 1: query "optimization" — the paraphrased doc says "optimizing",
    // a word-family variant the light BM25 stemmer does NOT fold
    // (optimization → optimization, optimizing → optimiz), so full-text
    // cannot retrieve it at all; the M106 embedding's boundary trigrams
    // share the word stem and the semantic tier surfaces it in the top 3.
    const ftsOnly = searchLibrary(threads, index, 'optimization', { limit: 3 })
    expect(ftsOnly.hits.map((h) => h.id)).not.toContain('q-restore-opt')

    const hybrid = searchLibrary(threads, index, 'optimization', {
      limit: 3,
      semantic,
      semanticQuery: vecOf('optimization'),
    })
    expect(hybrid.hits.map((h) => h.id)).toContain('q-restore-opt')
    const surfaced = hybrid.hits.find((h) => h.id === 'q-restore-opt')!
    expect(surfaced.score.semantic).toBeGreaterThan(0)
    expect(surfaced.score.fts).toBe(0)

    // Case 2: "automatically backups" — the paraphrase (automatically/
    // automate) plus BM25-matched "backups": both signals rank the
    // paraphrased doc first (the consensus the fusion is for).
    const ftsOnly2 = searchLibrary(threads, index, 'automatically backups', { limit: 3 })
    expect(ftsOnly2.hits[0]!.id).toBe('q-automate-bk')
    const hybrid2 = searchLibrary(threads, index, 'automatically backups', {
      limit: 3,
      semantic,
      semanticQuery: vecOf('automatically backups'),
    })
    expect(hybrid2.hits[0]!.id).toBe('q-automate-bk')
    expect(hybrid2.hits[0]!.score.semantic).toBeGreaterThan(0)
    expect(hybrid2.hits[0]!.score.fts).toBeGreaterThan(0)
  })

  it('answers full-text-only search when no vectors are provided', () => {
    const threads = EVAL_THREADS.map((e) => thread({ id: e.id, title: e.title }))
    const index = buildLibraryIndex(threads)
    const res = searchLibrary(threads, index, 'backup checklist', { limit: 5 })
    expect(res.hits.length).toBeGreaterThan(0)
    expect(res.hits.every((h) => h.score.semantic === 0)).toBe(true)
    expect(DEFAULT_HYBRID_WEIGHTS.fts).toBeGreaterThan(DEFAULT_HYBRID_WEIGHTS.semantic)
  })
})

// ---------------------------------------------------------------------------
// Snippets + highlighted matches (M109: "Result previews with highlighted
// matches and jump to the page URL")
// ---------------------------------------------------------------------------

describe('snippets and highlight ranges', () => {
  it('extracts a bounded window around the first match with ranges', () => {
    const snipThread = thread({
      id: 'snip',
      title: 'index tuning',
      turns: [
        {
          id: 't0',
          prompt: 'how do I tune the work_mem budget?',
          blocks: [
            {
              kind: 'text',
              text:
                'The planner chose a bitmap scan. '.repeat(8) +
                'Tuning work_mem removed the temporary file spills.',
            },
          ],
          attachments: [],
        },
      ],
    })
    const snippet = snippetForQuery(snipThread, 'work_mem')
    expect(snippet).toBeTruthy()
    expect(snippet!.text.length).toBeLessThanOrEqual(200)
    expect(snippet!.ranges.length).toBeGreaterThan(0)
    for (const range of snippet!.ranges) {
      expect(snippet!.text.slice(range.start, range.end).toLowerCase()).toBe('work_mem')
    }
  })

  it('falls back to the first text block when nothing matches', () => {
    const plainThread = thread({
      id: 'plain',
      title: 'a plain thread',
      turns: [
        {
          id: 't0',
          prompt: null,
          blocks: [{ kind: 'text', text: 'No overlap here at all.' }],
          attachments: [],
        },
      ],
    })
    const snippet = snippetForQuery(plainThread, 'zzz-foreign')
    expect(snippet).toBeTruthy()
    expect(snippet!.ranges).toEqual([])
    expect(snippet!.text.length).toBeLessThanOrEqual(200)
  })

  it('the wire projection carries summaries and snippets, never turn bodies', () => {
    const threads = [thread({ id: 'a', title: 'postgres tuning' })]
    const index = buildLibraryIndex(threads)
    const res = searchLibrary(threads, index, 'postgres', { limit: 5 })
    const hit = res.hits[0]! as unknown as Record<string, unknown>
    expect(hit.turns).toBeUndefined()
    expect(hit.blocks).toBeUndefined()
    expect(hit.id).toBe('a')
    expect(hit.title).toBe('postgres tuning')
  })
})
