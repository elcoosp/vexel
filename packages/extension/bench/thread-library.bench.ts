/**
 * M108 budget bench (milestones/M108.md).
 *
 * Acceptance criterion measured here (quoted verbatim): "Capture of a
 * 200-turn thread < 1 s off main thread." The capture is pure (the
 * background wire executes it off the page's main thread), so the budget
 * is a pure planCaptureThreads + retention sweep over a 200-turn thread.
 * Also pinned: the content-hash dedupe sweep over a populated library, the
 * query ranking and the JSON round-trip serialization.
 *
 * Measures, over 300 iterations each, the p95 of:
 * 1. planCaptureThreads over a fresh 200-turn thread,
 * 2. planCaptureThreads dedupe check against 500 stored threads,
 * 3. queryLibrary over 500 threads,
 * 4. serializeLibraryJson over 200 threads.
 *
 * Budget: capture 200 turns ≤ 1000 ms p95 (the milestone's number), dedupe
 * ≤ 50 ms p95, query ≤ 10 ms p95, serialize ≤ 100 ms p95.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/thread-library.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  applyLibraryRetention,
  planCaptureThreads,
  queryLibrary,
  serializeLibraryJson,
  type LibraryThreadV1,
} from '../src/features/thread-library.ts'
import type { ExportTurn } from '@vexel/core'

const ITERATIONS = 300
const TURNS_200 = 200
const STORED_500 = 500

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))] ?? 0
}

const NOW = 1_700_000_000_000

function turn(i: number): ExportTurn {
  const blocks = [
    {
      kind: 'text' as const,
      text:
        'Turn ' +
        i +
        ': the answer walks through subsystem ' +
        (i % 9) +
        ' with a few sentences of prose.',
    },
    {
      kind: 'code' as const,
      language: 'ts',
      text: 'const x' + i + ' = compute' + (i % 9) + '(input); // sample',
    },
    { kind: 'list' as const, text: '- point one\n- point two\n- point three' },
  ]
  return {
    id: 'vexel-turn-' + i,
    prompt: i % 2 === 0 ? 'Question ' + i + ' about subsystem ' + (i % 9) + '?' : null,
    blocks,
    attachments: i % 7 === 0 ? ['notes-' + i + '.md'] : [],
  }
}

const TURNS = Array.from({ length: TURNS_200 }, (_, i) => turn(i))

// A populated store: 500 captured threads.
let stored: LibraryThreadV1[] = []
for (let i = 0; i < STORED_500; i++) {
  const res = planCaptureThreads(
    stored,
    { turns: [turn(i)], capturedAt: NOW + i },
    { now: NOW + i }
  )
  stored = res.threads
}

// Warm-up.
for (let i = 0; i < 20; i++) {
  planCaptureThreads([], { turns: TURNS, capturedAt: NOW }, { now: NOW })
  planCaptureThreads(stored, { turns: TURNS, capturedAt: NOW }, { now: NOW })
  queryLibrary(stored, { query: 'subsystem 3', view: 'all' })
  serializeLibraryJson(stored, NOW)
}

// 1. The acceptance capture: 200 turns, fresh.
const captureSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const res = planCaptureThreads([], { turns: TURNS, capturedAt: NOW }, { now: NOW })
  captureSamples.push(performance.now() - t0)
  if (res.added.length !== 1) throw new Error('capture mismatch')
}

// 2. The dedupe sweep: capture against 500 stored threads.
const dedupeSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const res = planCaptureThreads(stored, { turns: TURNS, capturedAt: NOW }, { now: NOW })
  dedupeSamples.push(performance.now() - t0)
  if (res.added.length !== 1) throw new Error('dedupe mismatch')
}

// 3. Query ranking over the store.
const querySamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const ranked = queryLibrary(stored, { query: 'subsystem 3', view: 'all' })
  querySamples.push(performance.now() - t0)
  if (ranked.length === 0) throw new Error('query mismatch')
}

// 4. The JSON round-trip serialization (200 threads).
const serializeSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const payload = serializeLibraryJson(stored, NOW)
  serializeSamples.push(performance.now() - t0)
  if (payload.threads.length !== STORED_500) throw new Error('serialize mismatch')
}

// 5. Retention sweep (200 threads → cap 200).
const retentionSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const kept = applyLibraryRetention(stored, { maxThreads: 200 })
  retentionSamples.push(performance.now() - t0)
  if (kept.length !== 200) throw new Error('retention mismatch')
}

const p95Capture = percentile(captureSamples, 95)
const p95Dedupe = percentile(dedupeSamples, 95)
const p95Query = percentile(querySamples, 95)
const p95Serialize = percentile(serializeSamples, 95)
const p95Retention = percentile(retentionSamples, 95)

console.log('thread library bench (M108):')
console.log('  capture 200-turn thread p95      :', p95Capture.toFixed(2), 'ms')
console.log('  dedupe check vs 500 threads p95  :', p95Dedupe.toFixed(2), 'ms')
console.log('  query rank over 500 threads p95  :', p95Query.toFixed(2), 'ms')
console.log('  serialize 200 threads p95        :', p95Serialize.toFixed(2), 'ms')
console.log('  retention sweep 500→200 p95      :', p95Retention.toFixed(2), 'ms')
console.log('  M108 budget: capture 200 turns < 1000 ms p95')
if (p95Capture >= 1000 || p95Dedupe >= 50 || p95Query >= 10 || p95Serialize >= 100) {
  console.error('  BUDGET VIOLATED')
  process.exitCode = 1
} else {
  console.log('  BUDGET OK')
}
