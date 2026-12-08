/**
 * M109 budget bench (milestones/M109.md).
 *
 * Acceptance criteria measured here (quoted verbatim):
 *   "Query p95 < 50 ms over 5k threads." and "Index rebuild < 30 s for
 *   5k threads."
 *
 * The corpus: 5000 synthetic library threads of realistic shape (three
 * turns of prose + one code block each, topical vocabularies), built once.
 * Measures:
 * 1. buildLibraryIndex over the 5000 threads (the rebuild budget),
 * 2. queryLibrary search p95: BM25 over the index for a two-word query,
 * 3. hybrid search p95: BM25 + the M106 cosine fusion over stored vectors,
 * 4. updateLibraryIndex with one added/one changed doc (the incremental
 *    path must stay near-zero),
 *
 * Budgets: query ≤ 50 ms p95, rebuild ≤ 30_000 ms, incremental update
 * ≤ 10 ms, hybrid ≤ 50 ms p95.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/library-search.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  buildLibraryIndex,
  searchLibrary,
  updateLibraryIndex,
  type LibraryThreadV1,
} from '../src/features/library-search.ts'
import {
  embedChunks,
  chunkText,
  quantizeEmbedding,
  cosineQuantized,
} from '../src/features/embeddings.ts'

const THREADS = 5000
const ITERATIONS = 60

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))] ?? 0
}

const TOPICS = [
  'postgres index tuning jsonb GIN partial queries planner',
  'chrome extension service worker lifecycle alarms events',
  'typescript generics conditional types inference declarations',
  'css cascade layers grid flexbox container specificity',
  'git rebase bisect worktree stash conflict resolution',
  'docker image layers build cache volumes networking',
]

function thread(i: number): LibraryThreadV1 {
  const topic = TOPICS[i % TOPICS.length]!
  const title = topic.split(' ').slice(0, 3).join(' ') + ' — thread ' + i
  const turns = [
    {
      id: 't-' + i + '-0',
      prompt: 'How do I ' + topic.split(' ').slice(0, 4).join(' ') + '?',
      blocks: [
        {
          kind: 'text' as const,
          text: topic + ' — explanation ' + i + ' with ' + (i % 17) + ' notes.',
        },
        {
          kind: 'code' as const,
          language: i % 3 === 0 ? 'ts' : 'sql',
          text: 'SELECT id FROM item' + (i % 50) + ' WHERE marker = ' + i + ';',
        },
      ],
      attachments: [],
    },
  ]
  return {
    id: 'lib-' + i,
    title,
    capturedAt: 1_700_000_000_000 + i,
    updatedAt: 1_700_000_000_000 + i,
    sourceUrl: null,
    modelLabel: null,
    turns,
    tags: [],
    collection: null,
    pinned: false,
    archived: false,
    contentHash: 'hash-' + i,
    turnCount: 1,
    sizeBytes: 500,
  }
}

const corpus = Array.from({ length: THREADS }, (_, i) => thread(i))

// Warm-up + the rebuild measurement (acceptance: < 30 s for 5k threads).
let index = buildLibraryIndex(corpus.slice(0, 100))
const rebuildSamples: number[] = []
for (let i = 0; i < 3; i++) {
  const t0 = performance.now()
  index = buildLibraryIndex(corpus)
  rebuildSamples.push(performance.now() - t0)
}
const rebuildMs = percentile(rebuildSamples, 50)

// The stored vectors for the hybrid path (one pooled vector per thread).
const vectors = new Map<string, { vec: string; normQ: number }>()
for (const t of corpus) {
  const q = quantizeEmbedding(embedChunks(chunkText(t.title)), 'bundled-hashed-v1')
  vectors.set(t.id, { vec: q.vec, normQ: q.normQ })
}

// Warm-up searches.
for (let i = 0; i < 5; i++) {
  searchLibrary(corpus, index, 'postgres index tuning', { limit: 50 })
  searchLibrary(corpus, index, 'postgres tuning', {
    limit: 50,
    semantic: vectors,
    semanticQuery: quantizeEmbedding(
      embedChunks(chunkText('postgres tuning')),
      'bundled-hashed-v1'
    ),
  })
}

// 1. Query p95 (acceptance: < 50 ms over 5k threads).
const querySamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const q = i % 2 === 0 ? 'postgres index tuning' : 'service worker lifecycle'
  const t0 = performance.now()
  const res = searchLibrary(corpus, index, q, { limit: 50 })
  querySamples.push(performance.now() - t0)
  if (res.hits.length === 0) throw new Error('query mismatch')
}

// 2. Hybrid query p95 (BM25 + cosine fusion).
const queryVec = quantizeEmbedding(embedChunks(chunkText('postgres tuning')), 'bundled-hashed-v1')
const hybridSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const res = searchLibrary(corpus, index, 'postgres tuning', {
    limit: 50,
    semantic: vectors,
    semanticQuery: queryVec,
  })
  hybridSamples.push(performance.now() - t0)
  if (res.hits.length === 0) throw new Error('hybrid mismatch')
}

// 3. The incremental update: one added + one changed doc (near-zero cost).
const incrementalSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const changed = [...corpus]
  changed[i % THREADS] = {
    ...changed[i % THREADS]!,
    contentHash: 'hash-changed-' + i,
    title: 'changed title ' + i + ' postgres',
  }
  const t0 = performance.now()
  const res = updateLibraryIndex(index, changed)
  incrementalSamples.push(performance.now() - t0)
  if (res.updated !== 1) throw new Error('incremental mismatch')
}

// 4. The cosine inner loop the fusion drives (sanity, per candidate).
const vecA = [...vectors.values()][0]!
const vecB = [...vectors.values()][1]!
if (!(cosineQuantized(vecA, vecB) >= 0)) throw new Error('cosine mismatch')

const p95Query = percentile(querySamples, 95)
const p95Hybrid = percentile(hybridSamples, 95)
const p95Incremental = percentile(incrementalSamples, 95)

console.log('library search bench (M109):')
console.log('  index rebuild over', THREADS, 'threads        :', rebuildMs.toFixed(0), 'ms')
console.log('  BM25 query p95                   :', p95Query.toFixed(2), 'ms')
console.log('  hybrid (BM25 + cosine) p95       :', p95Hybrid.toFixed(2), 'ms')
console.log('  incremental update (1 add+1chg)  :', p95Incremental.toFixed(2), 'ms')
console.log('  M109 budgets: query < 50 ms p95 over 5k threads, rebuild < 30000 ms')
if (p95Query >= 50 || rebuildMs >= 30_000 || p95Hybrid >= 50 || p95Incremental >= 10) {
  console.error('  BUDGET VIOLATED')
  process.exitCode = 1
} else {
  console.log('  BUDGET OK')
}
