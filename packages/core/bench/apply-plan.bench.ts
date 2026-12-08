/**
 * M54 bench — cost of Apply: ranked inference, three-way merge, symbol extent.
 *
 * M54 (milestones/M54.md) turns Save into Apply: `inferApplyPaths` ranks a
 * candidate list on every drawer open, `merge3` runs when a Vexel-written
 * base diverged, and `symbolExtent` bounds the patch-in-place splice. The
 * budgets keep the drawer interaction invisible (quoted bar: budgets are
 * features, ROADMAP §9).
 *
 * Budgets: the full labeled corpus sweep (24 realistic blocks, header /
 * nearby / workspace / default rankers + outline extraction) <= 2 ms p95;
 * a three-way merge over three 1000-line files <= 10 ms p95 (two LCS
 * passes, the whole-file worst case the drawer can see); symbol extent on
 * a 1000-line file <= 1 ms p95.
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/apply-plan.bench.ts`.
 */
import { APPLY_PATH_CORPUS } from '../test/apply-plan-corpus.ts'
import { inferApplyPaths, merge3, symbolExtent } from '../src/apply-plan.ts'

const ITERATIONS = 200

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

function line(n: number, tag: string): string {
  return 'export const item' + n + ' = "' + tag + n + '" // padding to keep lines realistic'
}

function buildLines(count: number, tag: string): string[] {
  return Array.from({ length: count }, (_, i) => line(i, tag))
}

function buildModified(base: readonly string[], tag: string): string[] {
  // Scatter ~20 single-line replacements — a realistic user/AI divergence.
  const out = [...base]
  for (let i = 0; i < out.length; i += 50) {
    out[i] = line(i, tag)
  }
  return out
}

// Warm-up.
inferApplyPaths(APPLY_PATH_CORPUS[0].code, APPLY_PATH_CORPUS[0].ctx)
const bigBase = buildLines(1000, 'base')
const bigOurs = buildModified(bigBase, 'ours')
const bigTheirs = buildModified(bigBase, 'theirs')
merge3(bigBase.join('\n'), bigOurs.join('\n'), bigTheirs.join('\n'))

const inferSamples: number[] = []
let candidateCount = 0
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  for (const c of APPLY_PATH_CORPUS) {
    candidateCount += inferApplyPaths(c.code, c.ctx).length
  }
  inferSamples.push(performance.now() - t0)
  if (candidateCount <= 0) throw new Error('bench inference produced no candidates')
}

const mergeSamples: number[] = []
let mergedLength = 0
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const m = merge3(bigBase.join('\n'), bigOurs.join('\n'), bigTheirs.join('\n'))
  mergeSamples.push(performance.now() - t0)
  mergedLength = m.merged.length
  if (mergedLength <= 0) throw new Error('bench merge produced an empty result')
}

const extentTarget = bigBase.join('\n')
const extentSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const end = symbolExtent(extentTarget, 1, 'typescript')
  extentSamples.push(performance.now() - t0)
  if (end < 1) throw new Error('bench symbol extent returned a non-positive line')
}

const iP95 = p95(inferSamples)
const mP95 = p95(mergeSamples)
const eP95 = p95(extentSamples)
console.log('M54 apply-plan bench:')
console.log('  inferApplyPaths corpus sweep p95 :', iP95.toFixed(4), 'ms  (24 blocks, budget 2 ms)')
console.log(
  '  merge3 3x1000-line files p95     :',
  mP95.toFixed(4),
  'ms  (budget 10 ms, merged ' + mergedLength + ' chars)'
)
console.log('  symbolExtent 1000-line file p95  :', eP95.toFixed(4), 'ms  (budget 1 ms)')

if (iP95 > 2)
  throw new Error('inferApplyPaths corpus sweep p95 exceeded the 2 ms budget: ' + iP95.toFixed(4))
if (mP95 > 10) throw new Error('merge3 p95 exceeded the 10 ms budget: ' + mP95.toFixed(4))
if (eP95 > 1) throw new Error('symbolExtent p95 exceeded the 1 ms budget: ' + eP95.toFixed(4))
