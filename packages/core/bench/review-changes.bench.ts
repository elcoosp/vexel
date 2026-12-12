/**
 * M83 bench — the review change-set gates.
 *
 * M83 (milestones/M83.md): "Review of 100 files stays responsive." The
 * change-set build (parse + per-file hunk rows) runs on every diff
 * refresh; the commit suggestion and the partial-stage plan run per
 * click. Budgets: the 100-file change-set build <= 10 ms p95, the commit
 * suggestion over 100 files <= 0.5 ms p95, the hunk-limited stage patch
 * over 100 files <= 5 ms p95.
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/review-changes.bench.ts`.
 */
import { buildReviewChangeSet, planPartialStage, suggestCommitMessage } from '../src/index.ts'

const ITERATIONS = 200

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

// A 100-file diff (one changed line each) — the review scale the plan pins.
const parts: string[] = []
for (let i = 0; i < 100; i++) {
  parts.push(
    [
      'diff --git a/mod' + i + '.ts b/mod' + i + '.ts',
      'index 1111111..2222222 100644',
      '--- a/mod' + i + '.ts',
      '+++ b/mod' + i + '.ts',
      '@@ -1,1 +1,2 @@',
      ' export const value' + i + ' = ' + i,
      '+export const extra' + i + ' = true',
    ].join('\n')
  )
}
const diffText = parts.join('\n')

// Warm-up + correctness guard.
const warm = buildReviewChangeSet(diffText)
if (warm.fileCount !== 100)
  throw new Error('bench change set lost files: ' + String(warm.fileCount))

const buildSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const cs = buildReviewChangeSet(diffText)
  buildSamples.push(performance.now() - t0)
  if (cs.fileCount !== 100) throw new Error('bench change set regressed')
}

const suggestSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const s = suggestCommitMessage(warm)
  suggestSamples.push(performance.now() - t0)
  if (!s.message.match(/^[a-z]+(\([^)]*\))?: /)) throw new Error('bench suggestion regressed')
}

const accepted = new Map<string, Set<number>>(warm.files.map((f) => [f.path, new Set([0])]))
const stageSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const plan = planPartialStage(warm, accepted)
  stageSamples.push(performance.now() - t0)
  if (!plan.ok || plan.files.length !== 100) throw new Error('bench stage plan regressed')
}

const bP95 = p95(buildSamples)
const sP95 = p95(suggestSamples)
const gP95 = p95(stageSamples)
console.log('M83 review-changes bench:')
console.log(
  '  change-set build (100 files) p95                  :',
  bP95.toFixed(4),
  'ms  (budget 10 ms)'
)
console.log(
  '  commit suggestion (100 files) p95                 :',
  sP95.toFixed(4),
  'ms  (budget 0.5 ms)'
)
console.log(
  '  partial-stage patch (100 files) p95               :',
  gP95.toFixed(4),
  'ms  (budget 5 ms)'
)

if (bP95 > 10) throw new Error('change-set build p95 exceeded the 10 ms budget: ' + bP95.toFixed(4))
if (sP95 > 0.5) throw new Error('suggestion p95 exceeded the 0.5 ms budget: ' + sP95.toFixed(4))
if (gP95 > 5) throw new Error('stage plan p95 exceeded the 5 ms budget: ' + gP95.toFixed(4))
