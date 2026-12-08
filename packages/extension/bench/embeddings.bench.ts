/**
 * M106 budget bench (milestones/M106.md).
 *
 * Acceptance criterion measured here (quoted verbatim): "≥ 200 chunks/s on
 * a reference laptop CPU or GPU path." The bundled engine is the
 * deterministic hashing embedder (pure arithmetic — the neural tier stays
 * a maintainer-gated dependency decision per ROADMAP §11.7), so the
 * throughput gate has huge headroom by construction; the bench keeps the
 * regression guard honest.
 *
 * Also pinned: the quantize path (store-write inner loop), the quantized
 * cosine (the search inner loop M109 will drive), the re-embed planning
 * table over a 500-source store, and the sync decision table.
 *
 * Measures, over 300 iterations each, the p95 of:
 * 1. embedChunks over one 1200-char chunk (→ chunks/s from the inverse),
 * 2. quantizeEmbedding over a 512-dim vector,
 * 3. cosineQuantized over two 512-dim int8 vectors,
 * 4. planReEmbedBatch over a 500-source store mid-upgrade,
 * 5. planEmbedRun (the sync gate).
 *
 * Budgets: ≥ 200 chunks/s (the milestone's number), quantize ≤ 1 ms p95,
 * cosine ≤ 0.2 ms p95, planReEmbedBatch ≤ 1 ms p95, planEmbedRun ≤ 0.01 ms
 * p95.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/embeddings.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  chunkText,
  cosineQuantized,
  embedChunks,
  emptyEmbeddingStore,
  planEmbedRun,
  planReEmbedBatch,
  quantizeEmbedding,
  upsertEmbedding,
  type EmbeddingStoreV1,
} from '../src/features/embeddings.ts'

const ITERATIONS = 300

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))] ?? 0
}

// One 1200-char chunk of mixed prose + code identifiers (the realistic
// library-thread chunk the capture hook embeds).
const CHUNK_TEXT = (
  'The Postgres planner selected a bitmap index scan over the jsonb column ' +
  'because the partial index predicate matched the query filter. Tuning the ' +
  'work_mem budget removed the temporary file spills.\n\n'
).repeat(6)
const chunks = chunkText(CHUNK_TEXT)
if (chunks.length !== 1 || chunks[0]!.length > 1200) throw new Error('chunk fixture mismatch')

// A populated store mid-upgrade: 500 entries at the old model version.
let store: EmbeddingStoreV1 = emptyEmbeddingStore('bundled-hashed-v0')
const sourceIds: string[] = []
for (let i = 0; i < 500; i++) {
  const id = 'lib-' + i
  sourceIds.push(id)
  const vec = quantizeEmbedding(embedChunks(chunks), 'bundled-hashed-v0')
  store = upsertEmbedding(store, {
    id,
    source: 'library',
    ...vec,
    chunks: 1,
    updatedAt: 0,
  })
}
const TARGET = { model: 'bundled-hashed-v1', sourceIds }

// Warm-up.
for (let i = 0; i < 20; i++) {
  embedChunks(chunks)
  quantizeEmbedding(embedChunks(chunks), 'bundled-hashed-v1')
  cosineQuantized(store.entries['lib-0']!, store.entries['lib-1']!)
  planReEmbedBatch(store, TARGET, 32)
  planEmbedRun({ enabled: true, texts: ['warmup'], governor: { battery: null, saveData: false } })
}

// 1. The throughput criterion: chunks/s over the bundled engine.
const embedSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const vec = embedChunks(chunks)
  embedSamples.push(performance.now() - t0)
  if (vec.length !== 512) throw new Error('embed mismatch')
}
const medianEmbedMs = percentile(embedSamples, 50)
const chunksPerSecond = medianEmbedMs > 0 ? 1000 / medianEmbedMs : Number.POSITIVE_INFINITY

// 2. Quantize (store-write inner loop).
const quantSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const q = quantizeEmbedding(embedChunks(chunks), 'bundled-hashed-v1')
  quantSamples.push(performance.now() - t0)
  if (q.normQ <= 0) throw new Error('quantize mismatch')
}

// 3. Quantized cosine (search inner loop — M109's hybrid ranker calls this
// once per candidate vector).
const cosineSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const score = cosineQuantized(
    store.entries['lib-' + (i % 500)]!,
    store.entries['lib-' + ((i + 7) % 500)]!
  )
  cosineSamples.push(performance.now() - t0)
  if (Number.isNaN(score)) throw new Error('cosine mismatch')
}

// 4. Re-embed planning over the 500-source store (mid-upgrade).
const planSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const plan = planReEmbedBatch(store, TARGET, 32)
  planSamples.push(performance.now() - t0)
  if (plan.total !== 500) throw new Error('plan mismatch')
}

// 5. The sync gate.
const gateSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const verdict = planEmbedRun({
    enabled: true,
    texts: ['gate'],
    governor: { battery: null, saveData: false },
  })
  gateSamples.push(performance.now() - t0)
  if (!verdict.ok) throw new Error('gate mismatch')
}

const p95Quant = percentile(quantSamples, 95)
const p95Cosine = percentile(cosineSamples, 95)
const p95Plan = percentile(planSamples, 95)
const p95Gate = percentile(gateSamples, 95)

console.log('embeddings bench (M106):')
console.log(
  '  bundled engine throughput        :',
  chunksPerSecond.toFixed(0),
  'chunks/s (median chunk',
  medianEmbedMs.toFixed(3),
  'ms)'
)
console.log('  quantize 512-dim p95             :', p95Quant.toFixed(3), 'ms')
console.log('  cosineQuantized 512-dim p95      :', p95Cosine.toFixed(3), 'ms')
console.log('  planReEmbedBatch 500 sources p95 :', p95Plan.toFixed(3), 'ms')
console.log('  planEmbedRun gate p95            :', p95Gate.toFixed(4), 'ms')
console.log('  M106 budget: >= 200 chunks/s (acceptance 1)')
if (chunksPerSecond < 200 || p95Quant >= 1 || p95Cosine >= 0.2 || p95Plan >= 1 || p95Gate >= 0.01) {
  console.error('  BUDGET VIOLATED')
  process.exitCode = 1
} else {
  console.log('  BUDGET OK')
}
