/**
 * M0.3 (milestones/M0.md, BUG-19) bench — the palette trigger matcher runs
 * on every input event in the composer, so it must stay far below any
 * perceptible budget. AGENTS.md §3C.5: "Benchmark before keeping
 * micro-optimizations". Budget: p95 <= 0.02 ms per evaluation on realistic
 * composer prefixes (the full 30-turn export budget is pinned by
 * test/dom/pruned-turns.test.ts).
 */
import { performance } from 'node:perf_hooks'
import { matchPaletteTrigger } from '../src/features/palette-trigger.ts'

const SAMPLES = [
  '/rev',
  '/review-pr',
  'Fix the login bug\n/refactor',
  'look at @src/index.ts',
  '@pack',
  ' /usr/bin/env node',
  'see /etc/hosts for details',
  '@old\n/new',
  'plain typing with no trigger at all in this string',
  '',
]

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]
}

const timings: number[] = []
const ITERATIONS = 20_000
// Warm-up
for (let i = 0; i < 2000; i++) {
  matchPaletteTrigger(SAMPLES[i % SAMPLES.length])
}
for (let i = 0; i < ITERATIONS; i++) {
  const text = SAMPLES[i % SAMPLES.length]
  const t0 = performance.now()
  matchPaletteTrigger(text)
  timings.push(performance.now() - t0)
}
timings.sort((a, b) => a - b)
const p95 = percentile(timings, 95)
const p50 = percentile(timings, 50)
console.log('M0.3 palette trigger bench (' + ITERATIONS + ' evaluations):')
console.log('  p50:', p50.toFixed(4), 'ms')
console.log('  p95:', p95.toFixed(4), 'ms')
const ok = p95 <= 0.02
console.log(
  ok ? 'BUDGET OK: trigger match <= 0.02 ms p95' : 'BUDGET FAIL: trigger match p95 > 0.02 ms'
)
process.exit(ok ? 0 : 1)
