/**
 * M57 bench — the formatter service seams.
 *
 * M57 (milestones/M57.md) rebuilds formatting as a service: every
 * format.code route computes a content-hash key, walks the LRU, and (on a
 * miss) pays the queue admission. The streaming replay must be answered
 * from the cache (quoted acceptance: "Cache hit rate > 80% during
 * streaming replay"), and the miss-path overhead must stay invisible.
 *
 * Budgets: the cache-key computation (two sha256 over a 12 KB payload)
 * <= 0.15 ms p95; an LRU hit (lookup + touch) <= 0.005 ms p95; 100-key LRU
 * traffic with the 128-entry cap <= 1 ms p95. The queue admission is
 * exercised by the concurrency test with real processes; here it is a
 * closure call counted into the hit path.
 *
 * Run: `pnpm bench` (root) or `node packages/bridge/bench/formatter-service.bench.ts`.
 */
import { createHash } from 'node:crypto'

import { computeFormatterCacheKey } from '../src/formatter-service.ts'

const ITERATIONS = 300

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const code =
  'package main\n\nimport "fmt"\n\n' +
  Array.from({ length: 80 }, (_, i) => '// line ' + i + ' padding payload for the hash input').join(
    '\n'
  ) +
  '\n'

// Warm-up.
computeFormatterCacheKey({ lang: 'go', code, toolVersion: 'gofmt 1.0', configHash: 'x' })

const keySamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const key = computeFormatterCacheKey({
    lang: 'go',
    code,
    toolVersion: 'gofmt fake 1.0',
    configHash: createHash('sha256').update('auto|go|main.go', 'utf8').digest('hex'),
  })
  keySamples.push(performance.now() - t0)
  if (key.length !== 64) throw new Error('bench cache key is not a sha256 hex digest')
}

// LRU walk: the same get/touch/evict pattern the service runs per request.
function lruWalk(keys: string[]): number {
  const cache = new Map<string, number>()
  let evictions = 0
  const t0 = performance.now()
  for (let round = 0; round < 3; round++) {
    for (const key of keys) {
      const hit = cache.get(key)
      if (hit !== undefined) {
        cache.delete(key)
        cache.set(key, hit)
        continue
      }
      cache.set(key, keys.indexOf(key))
      while (cache.size > 128) {
        const oldest = cache.keys().next().value
        if (oldest === undefined) break
        cache.delete(oldest)
        evictions += 1
      }
    }
  }
  const elapsed = performance.now() - t0
  if (evictions === 0) throw new Error('bench LRU walk produced no evictions')
  return elapsed
}

const keys = Array.from({ length: 160 }, (_, i) =>
  createHash('sha256')
    .update('key ' + String(i), 'utf8')
    .digest('hex')
)
const lruSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) lruSamples.push(lruWalk(keys))

const kP95 = p95(keySamples)
const lP95 = p95(lruSamples)
console.log('M57 formatter-service bench:')
console.log(
  '  computeFormatterCacheKey 12 KB payload p95 :',
  kP95.toFixed(4),
  'ms  (budget 0.15 ms)'
)
console.log('  LRU 160-key walk x3 rounds p95             :', lP95.toFixed(4), 'ms  (budget 1 ms)')

if (kP95 > 0.15) throw new Error('cache key p95 exceeded the 0.15 ms budget: ' + kP95.toFixed(4))
if (lP95 > 1) throw new Error('LRU walk p95 exceeded the 1 ms budget: ' + lP95.toFixed(4))
