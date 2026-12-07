/**
 * M42 token-estimator bench (milestones/M42.md budgets):
 *   "Count 100 kB < 5 ms in Worker." — the p95 below is the exact function
 *   the extension's token Worker executes; node-to-worker message overhead
 *   is out of scope here and covered by the unit seams.
 *   "Meter updates < 50 ms after change." — the meter math is a ledger
 *   rebuild: 50 items re-counted must stay far below the update budget.
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/tokens.bench.ts`.
 */
import { createIncrementalEstimator, estimateTokens } from '../src/tokens.ts'

const ITERATIONS = 200

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

function buildSample(chars: number): string {
  const lines: string[] = []
  let size = 0
  let i = 0
  while (size < chars) {
    const line =
      'export function component' +
      i +
      '(props: RenderProps): string {\n  const label = "item ' +
      i +
      '";\n  return `<div class="row">item ' +
      i +
      '</div>`;\n}\n\n'
    lines.push(line)
    size += line.length
    i++
  }
  return lines.join('')
}
// 100 kB mixed code/prose workload (the Worker budget input).
const big = buildSample(100_000)
// Warm-up.
estimateTokens(big.slice(0, 10_000))

const samples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const tokens = estimateTokens(big)
  samples.push(performance.now() - t0)
  if (tokens <= 0) throw new Error('bench produced a non-positive estimate')
}

// The meter path: 50 attachment-sized items re-counted in one change.
const items: string[] = []
for (let i = 0; i < 50; i++) items.push(buildSample(2_000) + 'item ' + i + ' ')
const meterSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  let total = 0
  for (const item of items) total += estimateTokens(item)
  meterSamples.push(performance.now() - t0)
  if (total <= 0) throw new Error('bench meter produced a non-positive total')
}

// Incremental streaming: one 400-char suffix pushed onto a warm counter.
const inc = createIncrementalEstimator('stream.ts')
inc.push(big.slice(0, 50_000))
const incSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  inc.push('export const more = "appended streaming line"\n'.repeat(10))
  incSamples.push(performance.now() - t0)
}
inc.flush()

console.log('core token estimator bench:')
console.log('  count 100 kB p95        :', p95(samples).toFixed(3), 'ms (budget 5 ms in Worker)')
console.log('  meter rebuild (50 items) p95:', p95(meterSamples).toFixed(3), 'ms (budget 50 ms)')
console.log('  incremental 400-char push p95:', p95(incSamples).toFixed(4), 'ms')
console.log('  100 kB estimate         :', estimateTokens(big), 'tokens')
