/**
 * M178 (milestones/M178.md) bench — the memory governance primitives.
 *
 * M178.md acceptance criteria pinned here (quoted verbatim):
 *   "8 h soak: heap growth < 5%/h after warm-up." /
 *   "500 turns keep Vexel memory < 40 MB."
 *
 * The primitives run on hot paths (per-turn cache writes, per-allocation
 * governor reports), so their own cost must be noise against the budgets:
 * BoundedLruCache set/get at 500-entry working set, the governor report
 * and the WeakValueCache round trip are the hot operations. Budgets carry
 * measured-run headroom (perf-budgets.json bumpPolicy):
 *   - LRU set (500-entry working set) <= 0.10 ms p95 per op-batch;
 *   - LRU get (recency refresh) <= 0.10 ms p95 per op-batch;
 *   - governor pressure() report <= 0.05 ms p95;
 *   - WeakValueCache set/get round <= 0.10 ms p95.
 */
import { performance } from 'node:perf_hooks'
import { BoundedLruCache, MemoryGovernor, WeakValueCache } from '../src/memory.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]!
}

function batch(fn: (i: number) => void, ops: number): number {
  const t0 = performance.now()
  for (let i = 0; i < ops; i++) fn(i)
  return performance.now() - t0
}

const PAYLOAD = 'x'.repeat(1024)

// 1. LRU set at the 500-entry working set (the keep-N window shape).
{
  const cache = new BoundedLruCache<number, string>({ capacity: 500, sizeOf: (v) => v.length })
  for (let i = 0; i < 500; i++) cache.set(i, PAYLOAD)
  const timings: number[] = []
  for (let i = 0; i < 200; i++) timings.push(batch((n) => cache.set(n % 600, PAYLOAD), 100))
  const p95 = percentile(
    timings.slice().sort((a, b) => a - b),
    95
  )
  console.log(`memory lru set x100 (500-entry set): p95 ${p95.toFixed(4)} ms (budget 0.10)`)
  if (p95 > 0.1) {
    console.error('FAIL: memory lru set over budget')
    process.exit(1)
  }
}

// 2. LRU get with recency refresh.
{
  const cache = new BoundedLruCache<number, string>({ capacity: 500, sizeOf: (v) => v.length })
  for (let i = 0; i < 500; i++) cache.set(i, PAYLOAD)
  const timings: number[] = []
  for (let i = 0; i < 200; i++) timings.push(batch((n) => cache.get(n % 500), 100))
  const p95 = percentile(
    timings.slice().sort((a, b) => a - b),
    95
  )
  console.log(`memory lru get x100 (recency refresh): p95 ${p95.toFixed(4)} ms (budget 0.10)`)
  if (p95 > 0.1) {
    console.error('FAIL: memory lru get over budget')
    process.exit(1)
  }
}

// 3. Governor pressure() report (the Worker governance seam).
{
  const governor = new MemoryGovernor({})
  governor.setConsumer('turn-state', 20 * 1024 * 1024)
  governor.setConsumer('highlight', 4 * 1024 * 1024)
  const timings: number[] = []
  for (let i = 0; i < 200; i++) {
    timings.push(
      batch(() => {
        const pressure = governor.pressure()
        if (pressure.level === 'over') throw new Error('governor sanity failed')
      }, 100)
    )
  }
  const p95 = percentile(
    timings.slice().sort((a, b) => a - b),
    95
  )
  console.log(`memory governor pressure x100: p95 ${p95.toFixed(4)} ms (budget 0.05)`)
  if (p95 > 0.05) {
    console.error('FAIL: memory governor over budget')
    process.exit(1)
  }
}

// 4. WeakValueCache set/get round (registry registration + deref).
{
  const cache = new WeakValueCache<number, { body: string }>()
  const values = Array.from({ length: 100 }, (_, i) => ({ body: PAYLOAD + i }))
  const timings: number[] = []
  for (let i = 0; i < 200; i++) {
    timings.push(
      batch((n) => {
        const v = values[n % 100]
        cache.set(n % 100, v)
        if (cache.get(n % 100) === undefined) throw new Error('weak sanity failed')
      }, 50)
    )
  }
  const p95 = percentile(
    timings.slice().sort((a, b) => a - b),
    95
  )
  console.log(`memory weak set/get x50: p95 ${p95.toFixed(4)} ms (budget 0.10)`)
  if (p95 > 0.1) {
    console.error('FAIL: memory weak cache over budget')
    process.exit(1)
  }
}

console.log('memory bench: all budgets within limits')
