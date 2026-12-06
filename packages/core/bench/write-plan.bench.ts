/**
 * M17 bench — cost of the write verdict + the overwrite preview.
 *
 * M17 (milestones/M17.md) puts `validateWritePlan` in front of every write
 * (bridge and FS-Access) and `unifiedDiff` behind every overwrite preview.
 * This bench measures both on a representative 200-line source file so the
 * pipeline stays a measured number instead of an opinion.
 *
 * Budget: plan validation <= 0.25 ms p95 (the SEC-06 deny matrix is
 * compiled per call — validation runs once per user-visible write, not per
 * frame; if this ever matters, memoize the default matcher); the diff of a
 * one-line change in a 200-line file <= 2 ms p95 (LCS over full arrays).
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/write-plan.bench.ts`.
 */
import { makeWritePlan, unifiedDiff, validateWritePlan } from '../src/write-plan.ts'

const ITERATIONS = 400
const BEFORE =
  Array.from({ length: 200 }, (_, i) => 'export const line' + i + ' = ' + i).join('\n') + '\n'
const AFTER = BEFORE.replace('export const line100 = 100', 'export const line100 = 100 // patched')

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const plan = makeWritePlan('src/app.ts', AFTER, BEFORE)

// Warm-up.
for (let i = 0; i < 20; i++) {
  validateWritePlan(plan, { maxFileBytes: 1024 * 1024 })
  unifiedDiff(BEFORE, AFTER)
}

const validateSamples: number[] = []
const diffSamples: number[] = []
let verdict = ''
let diffBytes = 0
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const res = validateWritePlan(plan, { maxFileBytes: 1024 * 1024 })
  validateSamples.push(performance.now() - t0)
  verdict = res.verdict
  const t1 = performance.now()
  const diff = unifiedDiff(BEFORE, AFTER, { fromLabel: 'a/src/app.ts', toLabel: 'b/src/app.ts' })
  diffSamples.push(performance.now() - t1)
  diffBytes = diff.length
}

const vP95 = p95(validateSamples)
const dP95 = p95(diffSamples)
console.log('M17 write-plan bench (200-line file, one-line overwrite):')
console.log('  validateWritePlan p95 :', vP95.toFixed(4), 'ms  (verdict:', verdict + ')')
console.log('  unifiedDiff p95       :', dP95.toFixed(4), 'ms  (' + diffBytes + ' chars)')
console.log('  budgets               : <= 0.2500 ms / <= 2.0000 ms')

if (vP95 > 0.25)
  throw new Error('validateWritePlan p95 exceeded the 0.25 ms budget: ' + vP95.toFixed(4))
if (dP95 > 2) throw new Error('unifiedDiff p95 exceeded the 2 ms budget: ' + dP95.toFixed(4))
