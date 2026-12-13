/**
 * M178 (milestones/M178.md) bench — the memory soak harness.
 *
 * M178.md scope pinned here (quoted verbatim):
 *   "Heap snapshot diffing across 8 h simulated sessions."
 *
 * The soak simulator is what the nightly and the CI gate run, so its own
 * overhead must stay noise against the session it models: a full modelled
 * 8 h session (2 400 turns, 32 heap samples) and a heap-diff pair are the
 * hot operations. Budgets carry measured-run headroom
 * (perf-budgets.json bumpPolicy):
 *   - modelled 8 h soak run <= 25 ms p95;
 *   - heap diff pair <= 0.05 ms p95.
 */
import { performance } from 'node:perf_hooks'
import { BoundedLruCache } from '../../core/src/memory.ts'
import { diffHeap, runMemorySoak } from '../src/memory-soak/soak.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]!
}

function turnPayload(turn: number): string {
  return 'turn ' + turn + ' ' + 'x'.repeat(48 * 1024)
}

// 1. Full modelled 8 h session (2 400 turns + 32 samples + verdicts).
for (let i = 0; i < 5; i++) {
  const cache = new BoundedLruCache<number, string>({ capacity: 500, sizeOf: (v) => v.length })
  const result = runMemorySoak({
    totalHours: 8,
    warmupHours: 2,
    turnsPerHour: 300,
    consumerTurn: (turn) => cache.set(turn, turnPayload(turn)),
    retainedBytes: () => cache.stats().retainedBytes,
  })
  if (!result.withinBudget) throw new Error('soak sanity failed')
}
const soakTimings: number[] = []
for (let i = 0; i < 20; i++) {
  const t0 = performance.now()
  const cache = new BoundedLruCache<number, string>({ capacity: 500, sizeOf: (v) => v.length })
  const result = runMemorySoak({
    totalHours: 8,
    warmupHours: 2,
    turnsPerHour: 300,
    consumerTurn: (turn) => cache.set(turn, turnPayload(turn)),
    retainedBytes: () => cache.stats().retainedBytes,
  })
  soakTimings.push(performance.now() - t0)
  if (!result.withinBudget || result.turnsAtEnd !== 2400) throw new Error('soak sanity failed')
}
const soakP95 = percentile(
  soakTimings.slice().sort((a, b) => a - b),
  95
)
console.log(`memory-soak modelled 8 h run: p95 ${soakP95.toFixed(2)} ms (budget 25)`)
if (soakP95 > 25) {
  console.error('FAIL: modelled soak run over budget')
  process.exit(1)
}

// 2. Heap snapshot diff pair.
for (let i = 0; i < 200; i++) {
  const d = diffHeap({ Map: 40, HTMLElement: 120 }, { Map: 55, HTMLElement: 118 })
  if (!d.leakSuspect) throw new Error('diff sanity failed')
}
const diffTimings: number[] = []
for (let i = 0; i < 1000; i++) {
  const t0 = performance.now()
  const d = diffHeap({ Map: 40, HTMLElement: 120 }, { Map: 55, HTMLElement: 118 })
  diffTimings.push(performance.now() - t0)
  if (!d.leakSuspect) throw new Error('diff sanity failed')
}
const diffP95 = percentile(
  diffTimings.slice().sort((a, b) => a - b),
  95
)
console.log(`memory-soak heap diff: p95 ${diffP95.toFixed(4)} ms (budget 0.05)`)
if (diffP95 > 0.05) {
  console.error('FAIL: heap diff over budget')
  process.exit(1)
}

console.log('memory-soak bench: all budgets within limits')
