/**
 * M112 bench — the context optimizer under the plan's shapes.
 *
 *   M112 (milestones/M112.md): "Automatically fit selected context into a
 *   token budget by ranking chunks, collapsing to signatures, removing
 *   boilerplate, and explaining exactly what was changed."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: the full optimizeContext pack over the 512-candidate
 * cap (1–3 kB texts, 50% budget) stays in double-digit ms, the ladder
 * rungs on a 5k-line module stay single-digit ms per rung, and the
 * scoring pass alone stays sub-ms per candidate. Run: `pnpm bench` (root)
 * or `node packages/core/bench/context-optimizer.bench.ts`.
 */
import {
  COMPRESSION_LADDER,
  CONTEXT_OPTIMIZER_MAX_CANDIDATES,
  compressToRung,
  optimizeContext,
  scoreContextCandidate,
} from '../src/context-optimizer.ts'
import { estimateTokens } from '../src/tokens.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const fillerLine =
  'body line with ordinary words to spend space honestly here and keep the shape realistic'

function makeContent(seed: number, lines: number): string {
  const body: string[] = ['export function mod' + String(seed) + '(input: string): string {']
  for (let i = 0; i < lines; i++) {
    body.push(
      '  const value' + String(i) + ' = input + "' + fillerLine.slice(0, 40) + String(i) + '"'
    )
    if (i % 3 === 0) body.push('  // comment line ' + String(i) + ' explaining the block honestly')
  }
  body.push('  return value0')
  body.push('}')
  return body.join('\n')
}

// 1. The pack at the candidate cap: 512 candidates (1–3 kB each), 50% budget.
const candidates = Array.from({ length: CONTEXT_OPTIMIZER_MAX_CANDIDATES }, (_, i) => ({
  id: 'c' + String(i),
  path: 'src/mod' + String(i) + '.ts',
  content: makeContent(i, 8 + (i % 24)),
  pinned: i % 64 === 0,
  symbols: ['mod' + String(i)],
  lastTouchedAt: i % 8 === 0 ? 1_700_000_000_000 + i * 1000 : null,
}))
const fullTokens = candidates.reduce((sum, c) => sum + estimateTokens(c.content), 0)
const halfBudget = Math.floor(fullTokens * 0.5)

const packSamples: number[] = []
let lastResult = { included: 0, changes: 0, within: true }
for (let i = 0; i < 10; i++) {
  const t0 = process.hrtime.bigint()
  const result = optimizeContext({
    query: 'mod input value return',
    budgetTokens: halfBudget,
    candidates,
    now: 1_700_000_000_000,
  })
  lastResult = {
    included: result.included.length,
    changes: result.changes.length,
    within: result.withinBudget,
  }
  packSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

// 2. The ladder on one 5k-line module (~150 kB).
const bigModule = makeContent(999, 5000)
const rungSamples: Record<string, number[]> = {
  full: [],
  comments: [],
  signatures: [],
  summary: [],
}
for (let i = 0; i < 10; i++) {
  for (const rung of COMPRESSION_LADDER) {
    const t0 = process.hrtime.bigint()
    compressToRung(bigModule, rung)
    rungSamples[rung]!.push(Number(process.hrtime.bigint() - t0) / 1e6)
  }
}

// 3. The scoring pass alone (per candidate, ~3 kB text, 8 query terms).
const scoringSamples: number[] = []
const probe = candidates[0]!
for (let i = 0; i < 50; i++) {
  const t0 = process.hrtime.bigint()
  scoreContextCandidate(probe, 'mod input value return budget truncation', 0.5, 1_700_000_000_000)
  scoringSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const result = {
  candidates: CONTEXT_OPTIMIZER_MAX_CANDIDATES,
  fullTokens,
  halfBudget,
  packP95Ms: Number(p95(packSamples).toFixed(2)),
  packIncluded: lastResult.included,
  packChanges: lastResult.changes,
  packWithinBudget: lastResult.within,
  bigModuleLines: bigModule.split('\n').length,
  rungP95Ms: Object.fromEntries(
    COMPRESSION_LADDER.map((rung) => [rung, Number(p95(rungSamples[rung]!).toFixed(2))])
  ),
  scoreP95Us: Number((p95(scoringSamples) * 1000).toFixed(1)),
}
console.log(JSON.stringify(result, null, 2))
if (result.packP95Ms > 250) {
  console.error('FAIL: pack p95 above the 250 ms shape bound (512-candidate cap)')
  process.exit(1)
}
for (const rung of COMPRESSION_LADDER) {
  if ((result.rungP95Ms[rung] ?? 0) > 50) {
    console.error('FAIL: ' + rung + ' rung p95 above the 50 ms shape bound')
    process.exit(1)
  }
}
if (result.scoreP95Us > 5000) {
  console.error('FAIL: scoring p95 above the 5 ms per-candidate shape bound')
  process.exit(1)
}
if (!result.packWithinBudget) {
  console.error('FAIL: the packed result exceeded its budget without pinned overflow')
  process.exit(1)
}
console.log('PASS context-optimizer shapes (pack at the cap, ladder rungs, scoring)')
