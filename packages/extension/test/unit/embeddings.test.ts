/**
 * embeddings — the M106 pure embedding layer (unit tests).
 *
 *   M106 (milestones/M106.md): "Run a small quantized embedding model
 *   locally with batching, caching and versioned embeddings for text and
 *   code."
 *
 * Acceptance criteria pinned here (quoted verbatim from M106.md):
 *   - "Model upgrade triggers background re-embed with progress." —
 *     planReEmbedBatch flips EVERY stored entry to todo when the target
 *     model version changes, hands out bounded batches, and answers
 *     done/total/percent progress that marches to `complete`; the manager
 *     drives the same plan end-to-end over injected ports (fake worker +
 *     memory store) across multiple calls until the store carries the new
 *     model version.
 *   - "Retrieval recall@10 ≥ target on the eval set." — runRetrievalEval
 *     over the topical corpus pins recall@10 ≥ 0.8 for the bundled engine.
 *   - "Unit: store versioning." — the `vexel.embeddings/v1` store parses
 *     fail-closed and round-trips.
 *
 * The ≥ 200 chunks/s throughput criterion (M106.md) is measured by
 * embeddings.bench.ts; the governor/idle seams ride the M105 tables.
 */
import { describe, expect, it } from 'vitest'

import {
  EMBEDDING_BATCH_MAX_CHARS,
  EMBEDDING_BATCH_MAX_ITEMS,
  EMBEDDING_CHUNK_CHARS,
  EMBEDDING_DIM,
  EMBEDDING_IDLE_UNLOAD_MS,
  EMBEDDING_SCHEMA,
  chunkText,
  cosineQuantized,
  embedChunks,
  embedText,
  emptyEmbeddingStore,
  parseEmbeddingsJson,
  planEmbedBatch,
  planEmbedRun,
  planReEmbedBatch,
  quantizeEmbedding,
  runRetrievalEval,
  threadEmbeddingText,
  tokenizeForEmbedding,
  upsertEmbedding,
  type EmbeddingStoreV1,
} from '../../src/features/embeddings.ts'
import { createEmbeddingsManager } from '../../src/features/embeddings-manager.ts'
import type { LibraryThreadV1 } from '../../src/features/thread-library.ts'
import { shouldIdleUnload } from '../../src/features/ai-capability.ts'

const MODEL = 'bundled-hashed-v1'

// ---------------------------------------------------------------------------
// Pinned acceptance: "Model upgrade triggers background re-embed with
// progress." (M106.md acceptance criterion 3)
// ---------------------------------------------------------------------------

function storeWith(ids: string[], model: string = MODEL): EmbeddingStoreV1 {
  let store = emptyEmbeddingStore(model)
  for (const id of ids) {
    store = upsertEmbedding(store, {
      id,
      source: 'library',
      model,
      dim: EMBEDDING_DIM,
      normQ: 100,
      scale: 0.01,
      vec: '',
      chunks: 1,
      updatedAt: 0,
    })
  }
  return store
}

describe('planReEmbedBatch (M106 acceptance 3: re-embed with progress)', () => {
  it('flips every entry to todo on a model upgrade and marches progress', () => {
    const store = storeWith(['a', 'b', 'c', 'd', 'e'])
    const target = { model: 'bundled-hashed-v2' as const, sourceIds: ['a', 'b', 'c', 'd', 'e'] }

    const first = planReEmbedBatch(store, target, 2)
    expect(first.needsUpgrade).toBe(true)
    expect(first.total).toBe(5)
    expect(first.done).toBe(0)
    expect(first.percent).toBe(0)
    expect(first.complete).toBe(false)
    expect(first.batch).toEqual(['a', 'b'])

    // Simulate the manager having processed two entries at the new model.
    let next = upsertEmbedding(store, { ...store.entries['a']!, model: 'bundled-hashed-v2' })
    next = upsertEmbedding(next, { ...next.entries['b']!, model: 'bundled-hashed-v2' })
    const second = planReEmbedBatch(next, target, 2)
    expect(second.done).toBe(2)
    expect(second.percent).toBeCloseTo(0.4)
    expect(second.batch).toEqual(['c', 'd'])
    expect(second.complete).toBe(false)
  })

  it('completes at done === total and flips needsUpgrade off afterwards', () => {
    const store = storeWith(['a', 'b'])
    const target = { model: 'bundled-hashed-v2' as const, sourceIds: ['a', 'b'] }
    let upgraded = upsertEmbedding(store, { ...store.entries['a']!, model: 'bundled-hashed-v2' })
    upgraded = upsertEmbedding(upgraded, {
      ...upgraded.entries['b']!,
      model: 'bundled-hashed-v2',
    })
    const final = planReEmbedBatch(upgraded, target, 8)
    expect(final.done).toBe(2)
    expect(final.total).toBe(2)
    expect(final.percent).toBe(1)
    expect(final.complete).toBe(true)
    expect(final.batch).toEqual([])
  })

  it('embeds NEW sources too (missing entries are todo) and drops stale ones', () => {
    const store = storeWith(['a'])
    const plan = planReEmbedBatch(store, { model: MODEL, sourceIds: ['a', 'new'] }, 8)
    expect(plan.todo).toEqual(['new'])
    expect(plan.staleIds).toEqual([])
    const drifted = planReEmbedBatch(store, { model: MODEL, sourceIds: ['a', 'b'] }, 8)
    expect(drifted.todo).toEqual(['b'])
    const shrunk = planReEmbedBatch(store, { model: MODEL, sourceIds: [] }, 8)
    expect(shrunk.staleIds).toEqual(['a'])
    expect(shrunk.todo).toEqual([])
    expect(shrunk.complete).toBe(true)
  })
})

describe('embeddings manager drives the re-embed end-to-end', () => {
  it('re-embeds an upgraded store in batches with progress until complete', async () => {
    // The fake worker embeds synchronously through the pure engine — the
    // manager must not know or care that there is no real Worker here.
    const fakeWorkerFactory = () => {
      const listeners = new Set<(ev: MessageEvent<unknown>) => void>()
      const worker = {
        postMessage(msg: unknown) {
          const task = msg as { id: number; req: { texts: string[] } }
          // Reply on a microtask, like a real Worker would.
          queueMicrotask(() => {
            let reply: unknown
            try {
              const vectors = task.req.texts.map((text) => {
                const vec = embedChunks(chunkText(text))
                return quantizeEmbedding(vec, MODEL)
              })
              reply = { id: task.id, reply: { ok: true, vectors } }
            } catch (err) {
              reply = { id: task.id, reply: { ok: false, reason: String(err) } }
            }
            for (const listener of listeners) {
              listener(new MessageEvent('message', { data: reply }))
            }
          })
        },
        terminate() {
          listeners.clear()
        },
        addEventListener(_type: 'message', cb: (ev: MessageEvent<unknown>) => void) {
          listeners.add(cb)
        },
      }
      return worker
    }

    const saved: EmbeddingStoreV1[] = []
    let current = storeWith(['t0', 't1', 't2'], 'bundled-hashed-v0')
    const manager = createEmbeddingsManager({
      engineWorkerFactory: fakeWorkerFactory,
      loadStore: async () => current,
      saveStore: async (store) => {
        current = store
        saved.push(store)
        return true
      },
      battery: async () => null,
      saveData: () => false,
    })

    const sources = [
      { id: 't0', text: 'Postgres index tuning: partial and GIN indexes for JSONB queries.' },
      { id: 't1', text: 'Vitest workspace projects: unit, dom and contracts configuration.' },
      { id: 't2', text: 'Chrome MV3 service worker lifecycle: alarms, idle and event pages.' },
    ]

    const first = await manager.syncSources(sources, { enabled: true, maxBatches: 1, batchSize: 2 })
    expect(first.ok).toBe(true)
    expect(first.embedded).toBe(2)
    expect(first.total).toBe(3)
    expect(first.complete).toBe(false)

    const second = await manager.syncSources(sources, {
      enabled: true,
      maxBatches: 4,
      batchSize: 2,
    })
    expect(second.complete).toBe(true)
    expect(second.embedded).toBe(1)
    expect(second.done).toBe(3)
    expect(second.percent).toBe(1)

    // The store now carries the target model version and real vectors.
    const final = current
    expect(final.model).toBe(MODEL)
    const rec = final.entries['t0']!
    expect(rec.vec).not.toBe('')
    expect(rec.normQ).toBeGreaterThan(0)
    expect(rec.model).toBe(MODEL)
    expect(Object.keys(final.entries).sort()).toEqual(['t0', 't1', 't2'])

    // Stale cleanup: a source that disappeared is dropped on the next sync.
    const third = await manager.syncSources([sources[0]!], { enabled: true })
    expect(third.staleRemoved).toBe(2)
    expect(Object.keys(current.entries)).toEqual(['t0'])

    manager.dispose()
    void saved
  })

  it('refuses to sync while the opt-in is off or the governor blocks', async () => {
    let current = emptyEmbeddingStore(MODEL)
    const manager = createEmbeddingsManager({
      loadStore: async () => current,
      saveStore: async (store) => {
        current = store
        return true
      },
      battery: async () => ({ level: 0.1, charging: false }),
      saveData: () => false,
    })
    const disabled = await manager.syncSources([{ id: 'a', text: 'hello' }], { enabled: false })
    expect(disabled.ok).toBe(false)
    expect(disabled.reason).toBe('disabled')
    const governed = await manager.syncSources([{ id: 'a', text: 'hello' }], { enabled: true })
    expect(governed.ok).toBe(false)
    expect(governed.reason).toBe('governor-blocked')
    manager.dispose()
  })
})

// ---------------------------------------------------------------------------
// The pure engine: tokenizer, hashing embedder, quantization
// ---------------------------------------------------------------------------

describe('tokenizeForEmbedding', () => {
  it('emits word tokens plus boundary trigrams, CJK bigrams', () => {
    const tokens = tokenizeForEmbedding('Postgres tuning')
    expect(tokens).toContain('postgres')
    expect(tokens).toContain('tuning')
    expect(tokens).toContain('^po')
    expect(tokens).toContain('ng$')

    const cjk = tokenizeForEmbedding('索引优化')
    expect(cjk).toContain('索引')
    expect(cjk).toContain('引优')
    expect(cjk).toContain('优化')
  })

  it('caps feature emissions at the token budget', () => {
    const tokens = tokenizeForEmbedding('word '.repeat(5000))
    expect(tokens.length).toBeLessThanOrEqual(1024 + 8)
  })
})

describe('embedText / embedChunks', () => {
  it('is deterministic, dimension-locked and L2-normalized', () => {
    const a = embedText('delta encoding for integers')
    const b = embedText('delta encoding for integers')
    expect(a.length).toBe(EMBEDDING_DIM)
    expect(Array.from(a)).toEqual(Array.from(b))
    let norm = 0
    for (const v of a) norm += v * v
    expect(Math.sqrt(norm)).toBeCloseTo(1, 5)
  })

  it('ranks related texts above unrelated ones', () => {
    const anchor = embedChunks(chunkText('Postgres partial index tuning for JSONB queries'))
    const related = embedChunks(chunkText('Tuning Postgres indexes: partial and GIN for JSONB'))
    const unrelated = embedChunks(chunkText('Chrome MV3 service worker alarms lifecycle'))
    const dot = (x: Float32Array, y: Float32Array) => {
      let s = 0
      for (let i = 0; i < x.length; i++) s += x[i]! * y[i]!
      return s
    }
    expect(dot(anchor, related)).toBeGreaterThan(dot(anchor, unrelated))
  })

  it('chunks long texts below the chunk char budget', () => {
    const long = ('Paragraph one about database indexes.\n\n' + 'Paragraph two. ').repeat(80)
    const chunks = chunkText(long)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(EMBEDDING_CHUNK_CHARS)
    }
    const pooled = embedChunks(chunks)
    expect(pooled.length).toBe(EMBEDDING_DIM)
  })
})

describe('quantization (M106 scope: "quantization (int8)")', () => {
  it('round-trips with bounded error and cancels scale in cosine', () => {
    const vec = embedText('encoder heap compaction and gc pauses')
    const q = quantizeEmbedding(vec, MODEL)
    expect(q.vec.length).toBeGreaterThan(0)
    expect(q.dim).toBe(EMBEDDING_DIM)
    const de = new Float32Array(EMBEDDING_DIM)
    // Manual dequantize for the error bound check.
    const bytes = Uint8Array.from(atob(q.vec), (c) => c.charCodeAt(0))
    for (let i = 0; i < EMBEDDING_DIM; i++) {
      de[i] = (bytes[i]! - 128) * q.scale
    }
    let err = 0
    for (let i = 0; i < EMBEDDING_DIM; i++) err = Math.max(err, Math.abs(de[i]! - vec[i]!))
    expect(err).toBeLessThan(q.scale * 0.5 + 1e-12)

    const other = embedText('postgres index tuning for jsonb queries')
    const qOther = quantizeEmbedding(other, MODEL)
    const viaQuant = cosineQuantized(q, qOther)
    let dot = 0
    for (let i = 0; i < EMBEDDING_DIM; i++) dot += vec[i]! * other[i]!
    expect(Math.abs(viaQuant - dot)).toBeLessThan(0.02)
  })

  it('answers 0 for empty/zero vectors instead of NaN', () => {
    const empty = quantizeEmbedding(new Float32Array(EMBEDDING_DIM), MODEL)
    expect(cosineQuantized(empty, empty)).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// The store (M106 acceptance: "Unit: store versioning")
// ---------------------------------------------------------------------------

describe('the vexel.embeddings/v1 store', () => {
  it('round-trips serialize → parse', () => {
    const vec = quantizeEmbedding(embedText('round trip'), MODEL)
    let store = emptyEmbeddingStore(MODEL)
    store = upsertEmbedding(store, {
      id: 'lib-1',
      source: 'library',
      ...vec,
      chunks: 2,
      updatedAt: 5,
    })
    const parsed = parseEmbeddingsJson(JSON.parse(JSON.stringify(store)))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.store.entries['lib-1']).toEqual(store.entries['lib-1'])
      expect(parsed.store.model).toBe(MODEL)
    }
  })

  it('refuses a foreign schema or a corrupt row (fail-closed)', () => {
    expect(parseEmbeddingsJson({ schema: 'vexel.library/v1', model: MODEL, entries: {} }).ok).toBe(
      false
    )
    expect(parseEmbeddingsJson(null).ok).toBe(false)
    const bad = { schema: EMBEDDING_SCHEMA, model: MODEL, entries: { x: { nope: true } } }
    expect(parseEmbeddingsJson(bad).ok).toBe(false)
  })
})

describe('planEmbedBatch', () => {
  it('groups texts under item and char caps', () => {
    const texts = Array.from({ length: 100 }, (_, i) => 'text number ' + i + ' '.repeat(50))
    const batches = planEmbedBatch(texts)
    expect(batches.length).toBeGreaterThan(1)
    for (const batch of batches) {
      expect(batch.length).toBeLessThanOrEqual(EMBEDDING_BATCH_MAX_ITEMS)
      const chars = batch.reduce((sum, t) => sum + t.length, 0)
      expect(chars).toBeLessThanOrEqual(EMBEDDING_BATCH_MAX_CHARS)
    }
    const flat = batches.flat()
    expect(flat).toEqual(texts)
  })

  it('splits a single oversized text into its own batch', () => {
    const huge = 'x'.repeat(EMBEDDING_BATCH_MAX_CHARS + 1)
    const batches = planEmbedBatch([huge])
    expect(batches).toEqual([[huge]])
  })
})

describe('planEmbedRun + idle unload (thermal safeguards, 60 s budget)', () => {
  it('gates on opt-in, empties and the M105 governor', () => {
    expect(
      planEmbedRun({ enabled: false, texts: ['a'], governor: { battery: null, saveData: false } })
    ).toEqual({ ok: false, reason: 'disabled' })
    expect(
      planEmbedRun({ enabled: true, texts: [], governor: { battery: null, saveData: false } })
    ).toEqual({ ok: false, reason: 'empty' })
    expect(
      planEmbedRun({
        enabled: true,
        texts: ['a'],
        governor: { battery: null, saveData: true },
      })
    ).toEqual({ ok: false, reason: 'governor-blocked' })
    expect(
      planEmbedRun({ enabled: true, texts: ['a'], governor: { battery: null, saveData: false } })
    ).toEqual({ ok: true })
  })

  it('releases idle memory within the 60 s budget', () => {
    expect(EMBEDDING_IDLE_UNLOAD_MS).toBe(60_000)
    expect(
      shouldIdleUnload({
        lastUsedAt: 0,
        now: EMBEDDING_IDLE_UNLOAD_MS,
        idleUnloadMs: EMBEDDING_IDLE_UNLOAD_MS,
        busy: false,
      })
    ).toBe(true)
    expect(
      shouldIdleUnload({
        lastUsedAt: 0,
        now: EMBEDDING_IDLE_UNLOAD_MS - 1,
        idleUnloadMs: EMBEDDING_IDLE_UNLOAD_MS,
        busy: false,
      })
    ).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Retrieval quality (M106 acceptance 2: "Retrieval recall@10 ≥ target on
// the eval set")
// ---------------------------------------------------------------------------

const EVAL_CORPUS: Array<{ id: string; text: string }> = [
  { id: 'db-1', text: 'Postgres partial index tuning for JSONB queries with GIN indexes' },
  { id: 'db-2', text: 'SQLite WAL checkpoint tuning and page cache sizing' },
  { id: 'db-3', text: 'MySQL query planner statistics and ANALYZE TABLE' },
  { id: 'net-1', text: 'TCP congestion control: cubic vs bbr window growth' },
  { id: 'net-2', text: 'HTTP/2 multiplexing and head-of-line blocking' },
  { id: 'net-3', text: 'DNS resolution caching and negative TTL behavior' },
  { id: 'ts-1', text: 'TypeScript conditional types and template literal inference' },
  { id: 'ts-2', text: 'TypeScript declaration files and ambient module declarations' },
  { id: 'ts-3', text: 'JavaScript event loop microtasks and macrotask ordering' },
  { id: 'css-1', text: 'CSS cascade layers and specificity conflict resolution' },
  { id: 'css-2', text: 'Flexbox and grid layout alignment properties' },
  { id: 'css-3', text: 'Container queries for responsive component styling' },
  { id: 'sec-1', text: 'Content Security Policy nonce-based script allowlists' },
  { id: 'sec-2', text: 'CORS preflight requests and credential modes' },
  { id: 'sec-3', text: 'Subresource integrity hashes for script tags' },
  { id: 'git-1', text: 'Git rebase vs merge workflows and conflict resolution' },
  { id: 'git-2', text: 'Git bisect for regression hunting across commits' },
  { id: 'git-3', text: 'Git worktrees for parallel branch checkouts' },
  { id: 'perf-1', text: 'Benchmark methodology: p95 latency and warmup iterations' },
  { id: 'perf-2', text: 'Memory profiling heap snapshots and allocation timelines' },
  { id: 'perf-3', text: 'CPU flame graphs and sampling profiler interpretation' },
  { id: 'mv3-1', text: 'Chrome MV3 service worker lifecycle and event-driven wakeups' },
  { id: 'mv3-2', text: 'Chrome extension content script isolation and world types' },
  { id: 'mv3-3', text: 'Chrome storage quota budgets for extension-local state' },
]

const EVAL_CASES = [
  { query: 'tuning indexes for json queries', relevantIds: ['db-1'] },
  { query: 'congestion control algorithms compared', relevantIds: ['net-1'] },
  { query: 'conditional types inference rules', relevantIds: ['ts-1'] },
  { query: 'cascade layers specificity', relevantIds: ['css-1'] },
  { query: 'content security policy nonces', relevantIds: ['sec-1'] },
  { query: 'rebase merge conflicts', relevantIds: ['git-1'] },
  { query: 'latency benchmark warmup', relevantIds: ['perf-1'] },
  { query: 'service worker lifecycle wakeups', relevantIds: ['mv3-1'] },
  { query: 'heap snapshot memory profiling', relevantIds: ['perf-2'] },
  { query: 'extension storage quota budgets', relevantIds: ['mv3-3'] },
  { query: 'flexbox grid alignment', relevantIds: ['css-2'] },
  { query: 'cors preflight credentials', relevantIds: ['sec-2'] },
  { query: 'event loop microtask ordering', relevantIds: ['ts-3'] },
  { query: 'worktrees parallel checkouts', relevantIds: ['git-3'] },
  { query: 'dns caching ttl', relevantIds: ['net-3'] },
  { query: 'wal checkpoint cache sizing', relevantIds: ['db-2'] },
]

describe('runRetrievalEval (M106 acceptance 2)', () => {
  it('pins recall@10 ≥ 0.8 on the eval set', () => {
    const report = runRetrievalEval(EVAL_CASES, EVAL_CORPUS, 10)
    expect(report.possible).toBeGreaterThan(0)
    expect(report.recall).toBeGreaterThanOrEqual(0.8)
  })

  it('ranks the relevant doc first for exact-topic queries', () => {
    const report = runRetrievalEval(
      [{ query: 'postgres jsonb index tuning', relevantIds: ['db-1'] }],
      EVAL_CORPUS,
      1
    )
    expect(report.recall).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// The thread → text seam (library threads are the first embedding source)
// ---------------------------------------------------------------------------

describe('threadEmbeddingText', () => {
  it('flattens title, prompts and block texts under the doc cap', () => {
    const thread = {
      id: 'lib-1',
      title: 'Fix the flaky integration suite',
      turns: [
        {
          id: 'turn-1',
          prompt: 'Why does the integration suite flake on CI?',
          blocks: [
            { kind: 'text' as const, text: 'The suite shares a database between workers.' },
            { kind: 'code' as const, language: 'ts', text: 'await db.migrate()' },
          ],
          attachments: [],
        },
      ],
      tags: ['ci'],
      collection: null,
      pinned: false,
      archived: false,
      contentHash: 'x',
      turnCount: 1,
      sizeBytes: 10,
      capturedAt: 0,
      updatedAt: 0,
      sourceUrl: null,
      modelLabel: null,
    } as unknown as LibraryThreadV1
    const text = threadEmbeddingText(thread)
    expect(text).toContain('Fix the flaky integration suite')
    expect(text).toContain('integration suite flake on CI')
    expect(text).toContain('database between workers')
    expect(text).toContain('db.migrate()')
    expect(text.length).toBeLessThanOrEqual(12_500)
  })
})
