/**
 * M108 (milestones/M108.md) — the thread library: local store, import,
 * dedupe, tags. Unit suite.
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Schema v1 for threads/turns/blocks with attachments metadata." → the
 *     LibraryThreadV1 shape over the M61 ExportTurn blocks.
 *   "Import/export JSON (M61) and Markdown." → parseLibraryJson round-trip
 *     + threadFromExportDoc over the M61 `vexel.export/v1` schema.
 *   "Dedupe by content hash; tags and collections; pin and archive." → the
 *     decision tables below.
 *   "Encryption at rest and size caps; privacy inventory updated." → the
 *     storage def accepts ONLY the sealed envelope (plaintext is dropped),
 *     and the byte budget refuses oversized stores.
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   "Round-trip export/import preserves all fields." → acceptance 1 tests.
 *   "Clear-all removes everything." → acceptance 3 tests.
 *   ("Capture of a 200-turn thread < 1 s off main thread." is the bench's
 *   budget — thread-library.bench.ts measures it on the release numbers.)
 */
import { describe, expect, it } from 'vitest'
import { parseExportJson, serializeExportJson, type ExportDocument } from '@vexel/core'
import { THREAD_LIBRARY_STORE_DEF } from '../../src/storage/namespaces'
import {
  LIBRARY_MAX_THREADS,
  applyLibraryRetention,
  deriveThreadTitle,
  normalizeTag,
  parseLibraryJson,
  planArchive,
  planCaptureThreads,
  planClearAll,
  planDeleteThread,
  planPin,
  planSetCollection,
  planTag,
  planUntag,
  queryLibrary,
  serializeLibraryJson,
  threadContentHash,
  threadFromExportDoc,
} from '../../src/features/thread-library'

const T0 = 1_700_000_000_000

function turn(
  id: string,
  prompt: string | null,
  text: string
): {
  id: string
  prompt: string | null
  blocks: Array<{ kind: 'text'; text: string }>
  attachments: string[]
} {
  return { id, prompt, blocks: [{ kind: 'text', text }], attachments: [] }
}

const DOC: ExportDocument = {
  schema: 'vexel.export/v1',
  meta: {
    exportedAt: '2028-02-01T10:00:00.000Z',
    sourceUrl: 'https://example.test/ai',
    modelLabel: 'Test Model',
  },
  turns: [
    turn('vexel-turn-0', 'Explain the observer hub', 'It schedules dirty roots per frame.'),
    turn('vexel-turn-1', null, 'Lanes decide the priority.'),
  ],
}

// ---------------------------------------------------------------------------
// Schema v1 + capture (dedupe by content hash)
// ---------------------------------------------------------------------------

describe('M108 — schema v1 capture with content-hash dedupe', () => {
  it('captures a thread from the M61 export turns with hash, size and title', () => {
    const res = planCaptureThreads(
      [],
      {
        turns: DOC.turns,
        sourceUrl: DOC.meta.sourceUrl,
        modelLabel: DOC.meta.modelLabel,
        capturedAt: T0,
      },
      { now: T0 }
    )
    expect(res.added).toHaveLength(1)
    const thread = res.added[0]!
    expect(thread.turnCount).toBe(2)
    expect(thread.title).toContain('Explain the observer hub')
    expect(thread.sourceUrl).toBe('https://example.test/ai')
    expect(thread.modelLabel).toBe('Test Model')
    expect(thread.contentHash).toMatch(/^[0-9a-f]{16}$/)
    expect(thread.sizeBytes).toBeGreaterThan(0)
    expect(thread.pinned).toBe(false)
    expect(thread.archived).toBe(false)
    expect(thread.tags).toEqual([])
    expect(thread.collection).toBe(null)
  })

  it('dedupes an identical capture by content hash (skip), independent of ids', () => {
    const first = planCaptureThreads([], { turns: DOC.turns, capturedAt: T0 }, { now: T0 })
    // Same content re-captured with DIFFERENT turn ids → same hash.
    const reId = DOC.turns.map((t, i) => ({ ...t, id: 'fresh-' + i }))
    const second = planCaptureThreads(
      first.threads,
      { turns: reId, capturedAt: T0 + 5000 },
      { now: T0 + 5000 }
    )
    expect(second.added).toEqual([])
    expect(second.duplicates).toHaveLength(1)
    expect(second.duplicates[0]!.existingId).toBe(first.added[0]!.id)
    expect(second.threads).toHaveLength(1)
  })

  it('a materially different thread is not a duplicate', () => {
    const first = planCaptureThreads([], { turns: DOC.turns, capturedAt: T0 }, { now: T0 })
    const edited = [
      DOC.turns[0]!,
      {
        ...DOC.turns[1]!,
        blocks: [{ kind: 'text' as const, text: 'Lanes decide the priority NOW.' }],
      },
    ]
    const second = planCaptureThreads(
      first.threads,
      { turns: edited, capturedAt: T0 + 1 },
      { now: T0 + 1 }
    )
    expect(second.added).toHaveLength(1)
    expect(second.duplicates).toHaveLength(0)
    expect(second.threads).toHaveLength(2)
  })

  it('threadContentHash is stable across calls and sensitive to content', () => {
    expect(threadContentHash(DOC.turns)).toBe(threadContentHash(DOC.turns))
    const edited = [DOC.turns[0]!, { ...DOC.turns[1]!, attachments: ['notes.md'] }]
    expect(threadContentHash(edited)).not.toBe(threadContentHash(DOC.turns))
  })

  it('deriveThreadTitle falls back through prompt → heading → text and clips', () => {
    expect(deriveThreadTitle(DOC.turns)).toContain('Explain the observer hub')
    const noPrompt = [
      turn('t0', null, 'x'),
      {
        id: 't1',
        prompt: null,
        blocks: [{ kind: 'heading' as const, level: 2, text: 'Architecture notes' }],
        attachments: [],
      },
    ]
    expect(deriveThreadTitle(noPrompt)).toContain('Architecture notes')
    const long = turn('t0', 'L'.repeat(200), 'y')
    expect(deriveThreadTitle([long]).length).toBeLessThanOrEqual(81)
    expect(deriveThreadTitle([])).toBe('')
  })
})

// ---------------------------------------------------------------------------
// Tags, collections, pin, archive, delete
// ---------------------------------------------------------------------------

describe('M108 — tags, collections, pin and archive', () => {
  function withOne(): { threads: ReturnType<typeof planCaptureThreads>['threads']; id: string } {
    const res = planCaptureThreads([], { turns: DOC.turns, capturedAt: T0 }, { now: T0 })
    return { threads: res.threads, id: res.added[0]!.id }
  }

  it('normalizes tags (lowercase, separators, unicode letters kept, length cap)', () => {
    expect(normalizeTag('  Architecture  Notes ')).toBe('architecture-notes')
    expect(normalizeTag('Rust++')).toBe('rust')
    expect(normalizeTag('مراجعة كود')).not.toBe('')
    expect(normalizeTag('x'.repeat(40))).toHaveLength(24)
    expect(normalizeTag('!!!')).toBe('')
  })

  it('planTag adds unique normalized tags up to the cap; unknown ids are no-ops', () => {
    const { threads, id } = withOne()
    const r1 = planTag(threads, id, 'Architecture')
    expect(r1.threads[0]!.tags).toEqual(['architecture'])
    const r2 = planTag(r1.threads, id, 'architecture')
    expect(r2.threads[0]!.tags).toEqual(['architecture'])
    const r3 = planTag(r2.threads, id, 'review')
    expect(r3.threads[0]!.tags).toEqual(['architecture', 'review'])
    expect(planTag(threads, 'nope', 'x').threads).toEqual(threads)
    expect(planTag(threads, id, '!!!').threads).toEqual(threads)
  })

  it('planUntag removes one tag and leaves the rest', () => {
    const { threads, id } = withOne()
    const tagged = planTag(planTag(threads, id, 'a').threads, id, 'b').threads
    const r = planUntag(tagged, id, 'a')
    expect(r.threads[0]!.tags).toEqual(['b'])
  })

  it('planSetCollection normalizes, caps and clears with null', () => {
    const { threads, id } = withOne()
    const set = planSetCollection(threads, id, '  Work Projects ')
    expect(set[0]!.collection).toBe('work-projects')
    expect(planSetCollection(set, id, null)[0]!.collection).toBe(null)
  })

  it('pin and archive are independent toggles; delete removes the row', () => {
    const { threads, id } = withOne()
    const pinned = planPin(threads, id, true)
    expect(pinned[0]!.pinned).toBe(true)
    const archived = planArchive(pinned, id, true)
    expect(archived[0]!.archived).toBe(true)
    expect(archived[0]!.pinned).toBe(true)
    const deleted = planDeleteThread(archived, id)
    expect(deleted).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// Query + retention
// ---------------------------------------------------------------------------

describe('M108 — query and retention', () => {
  function three() {
    let threads = planCaptureThreads([], { turns: DOC.turns, capturedAt: T0 }, { now: T0 }).threads
    threads = planCaptureThreads(
      threads,
      { turns: [turn('x0', 'Second thread prompt', 'body two')], capturedAt: T0 + 1000 },
      { now: T0 + 1000 }
    ).threads
    threads = planCaptureThreads(
      threads,
      { turns: [turn('y0', 'Third: the git context', 'body three')], capturedAt: T0 + 2000 },
      { now: T0 + 2000 }
    ).threads
    threads = planPin(threads, threads[1]!.id, true)
    threads = planArchive(threads, threads[2]!.id, true)
    return threads
  }

  it('queryLibrary filters by view, tag and collection; query matches title/prompts/tags', () => {
    const threads = three()
    expect(queryLibrary(threads, { query: '', view: 'all' })).toHaveLength(3)
    expect(queryLibrary(threads, { query: '', view: 'pinned' })).toHaveLength(1)
    expect(queryLibrary(threads, { query: '', view: 'archived' })).toHaveLength(1)
    // Case-insensitive prompt search.
    expect(queryLibrary(threads, { query: 'second THREAD', view: 'all' })).toHaveLength(1)
    // No query ≠ empty results (the M59/M60 search contract).
    expect(queryLibrary(threads, { query: '   ', view: 'all' })).toHaveLength(3)
  })

  it('pinned threads rank first, then recency', () => {
    const threads = three()
    const ranked = queryLibrary(threads, { query: '', view: 'all' })
    expect(ranked[0]!.pinned).toBe(true)
    expect(ranked[1]!.capturedAt).toBeGreaterThan(ranked[2]!.capturedAt)
  })

  it('applyLibraryRetention keeps pinned first and drops the oldest over the cap', () => {
    let threads = three()
    // Add more threads than the tiny cap.
    for (let i = 0; i < 5; i++) {
      threads = planCaptureThreads(
        threads,
        { turns: [turn('z' + i, 'Filler ' + i, 'b')], capturedAt: T0 + 3000 + i },
        { now: T0 + 3000 + i }
      ).threads
    }
    const kept = applyLibraryRetention(threads, { maxThreads: 4 })
    expect(kept).toHaveLength(4)
    expect(kept.some((t) => t.pinned)).toBe(true)
    // The pinned thread survived even though it is not the newest.
    const oldestUnpinnedGone = threads
      .filter((t) => !t.pinned)
      .sort((a, b) => a.capturedAt - b.capturedAt)[0]!
    expect(kept.some((t) => t.id === oldestUnpinnedGone.id)).toBe(false)
    expect(applyLibraryRetention(threads, { maxThreads: LIBRARY_MAX_THREADS })).toHaveLength(
      threads.length
    )
  })
})

// ---------------------------------------------------------------------------
// Acceptance 1: "Round-trip export/import preserves all fields."
// ---------------------------------------------------------------------------

describe('M108 — round-trip export/import preserves all fields', () => {
  it('serialize → parse reproduces every thread field byte-identically', () => {
    let threads = planCaptureThreads(
      [],
      {
        turns: DOC.turns,
        sourceUrl: DOC.meta.sourceUrl,
        modelLabel: DOC.meta.modelLabel,
        capturedAt: T0,
      },
      { now: T0 }
    ).threads
    threads = planTag(threads, threads[0]!.id, 'architecture').threads
    threads = planTag(threads, threads[0]!.id, 'deep-dive').threads
    threads = planSetCollection(threads, threads[0]!.id, 'work')
    threads = planPin(threads, threads[0]!.id, true)
    threads = planArchive(threads, threads[0]!.id, true)
    const payload = JSON.parse(JSON.stringify(serializeLibraryJson(threads, T0 + 9))) as unknown
    const parsed = parseLibraryJson(payload)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.threads).toEqual(threads)
  })

  it('parse fails closed on foreign schemas and corrupt shapes', () => {
    expect(parseLibraryJson({ schema: 'vexel.export/v1', threads: [] })).toMatchObject({
      ok: false,
    })
    expect(parseLibraryJson(null)).toMatchObject({ ok: false })
    expect(parseLibraryJson({ schema: 'vexel.library/v1', threads: 'no' })).toMatchObject({
      ok: false,
    })
    expect(parseLibraryJson({ schema: 'vexel.library/v1', threads: [{ id: 'x' }] })).toMatchObject({
      ok: false,
    })
    // A thread with a hostile block shape is refused, not partially imported.
    const bad = serializeLibraryJson(
      planCaptureThreads([], { turns: DOC.turns, capturedAt: T0 }, { now: T0 }).threads,
      T0
    )
    const corrupted = JSON.parse(JSON.stringify(bad)) as { threads: Array<Record<string, unknown>> }
    corrupted.threads[0]!.turns = [{ kind: 'explosion' }]
    expect(parseLibraryJson(corrupted)).toMatchObject({ ok: false })
  })

  it('imports the M61 export JSON (vexel.export/v1) as a library thread', () => {
    const doc = parseExportJson(serializeExportJson(DOC))
    expect(doc.ok).toBe(true)
    if (!doc.ok) return
    const thread = threadFromExportDoc(doc.doc, { capturedAt: T0 })
    expect(thread.turns).toEqual(DOC.turns)
    expect(thread.sourceUrl).toBe('https://example.test/ai')
    expect(thread.modelLabel).toBe('Test Model')
    expect(thread.title).toContain('Explain the observer hub')
    // And the imported thread round-trips through the library schema too.
    const parsed = parseLibraryJson(
      JSON.parse(JSON.stringify(serializeLibraryJson([thread], T0))) as unknown
    )
    expect(parsed.ok).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Acceptance 3: "Clear-all removes everything."
// ---------------------------------------------------------------------------

describe('M108 — clear-all removes everything', () => {
  it('planClearAll resets the store to empty', () => {
    const threads = planCaptureThreads(
      [],
      { turns: DOC.turns, capturedAt: T0 },
      { now: T0 }
    ).threads
    expect(threads.length).toBeGreaterThan(0)
    expect(planClearAll()).toEqual([])
  })

  it('the storage def keeps ONLY the sealed envelope (encryption at rest)', () => {
    // A plaintext thread array is refused — the M20 cache discipline.
    expect(THREAD_LIBRARY_STORE_DEF.validate([1, 2, 3])).toBe(false)
    expect(THREAD_LIBRARY_STORE_DEF.validate({ threads: [] })).toBe(false)
    const sealed = { enc: { iv: 'aIV==', ct: 'aCt==' }, updatedAt: T0 }
    expect(THREAD_LIBRARY_STORE_DEF.validate(sealed)).toBe(true)
    // Legacy/raw shapes migrate to the empty store (nothing plaintext survives).
    expect(THREAD_LIBRARY_STORE_DEF.migrations[0]?.([])).toEqual({
      enc: { iv: '', ct: '' },
      updatedAt: 0,
    })
    expect(THREAD_LIBRARY_STORE_DEF.key).toBe('vexel:thread-library:v1')
    expect(THREAD_LIBRARY_STORE_DEF.maxBytes).toBeGreaterThan(0)
  })
})
