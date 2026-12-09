/**
 * M124 budget bench (milestones/M124.md).
 *
 * The model runs on every M60 rail refresh (observer-driven — the M10 hub
 * delivers on every streaming mutation) and on every panel open, so the
 * whole-thread rebuild must stay far under the ROADMAP outcome "INP p95
 * < 100 ms while streaming" and the warm refresh under one frame.
 *
 * Measures, over 200 iterations each, the p95 of:
 * 1. buildBudgetModel over a COLD 500-turn thread (~2 kB/turn — the M178
 *    soak shape) with the direct estimator,
 * 2. the WARM rail refresh: the memoized estimator re-costing a 500-turn
 *    thread where one new turn arrived (the memo serves 500, one scan),
 * 3. planBudgetWarnings over the built model (the panel's per-render
 *    table),
 * 4. the per-turn bars for the rail rows.
 *
 * Budgets: cold 500-turn build ≤ 25 ms p95, warm refresh ≤ 1 ms p95,
 * warnings ≤ 0.25 ms p95, bars ≤ 0.25 ms p95.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/context-budget.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  buildBudgetModel,
  budgetBarFractions,
  createBudgetEstimator,
  planBudgetWarnings,
  type BudgetTurnInput,
} from '../src/features/context-budget.ts'

const ITERATIONS = 200

/** 500 turns × ~2 kB of prose-ish text (the soak-thread shape). */
function soakThread(): BudgetTurnInput[] {
  const turns: BudgetTurnInput[] = []
  for (let i = 0; i < 500; i++) {
    turns.push({
      ordinal: i,
      prompt: 'Prompt ' + String(i) + ': how does the fix behave under load?',
      text:
        'Answer ' +
        String(i) +
        '. ' +
        'The conversation continues with a moderately sized answer block that measures like real prose. '.repeat(
          33
        ),
      attachmentTokens: i % 10 === 0 ? 400 : 0,
    })
  }
  return turns
}

const turns = soakThread()
const WINDOW = 128_000

// Warm-up.
for (let i = 0; i < 20; i++) buildBudgetModel(turns, { assumedContextTokens: WINDOW })

const coldSamples: number[] = []
const warmSamples: number[] = []
const warnSamples: number[] = []
const barSamples: number[] = []
const estimator = createBudgetEstimator()
for (const turn of turns) estimator.estimate(turn) // warm the memo
const warmTurn = turns[turns.length - 1]!

for (let i = 0; i < ITERATIONS; i++) {
  let t0 = performance.now()
  const model = buildBudgetModel(turns, { assumedContextTokens: WINDOW })
  coldSamples.push(performance.now() - t0)

  t0 = performance.now()
  // The rail-refresh path: the memo serves unchanged turns; the new turn
  // (a grown last turn) is the only scan.
  const rows = turns.map((turn, index) => ({
    ordinal: turn.ordinal,
    tokens: index === turns.length - 1 ? estimator.estimate(warmTurn) : estimator.estimate(turn),
    attachmentTokens: turn.attachmentTokens,
    cumulativeTokens: 0,
  }))
  budgetBarFractions({ turns: rows })
  warmSamples.push(performance.now() - t0)

  t0 = performance.now()
  planBudgetWarnings(model, { warn: 0.7, high: 0.9 }, new Set(['threshold-half']))
  warnSamples.push(performance.now() - t0)

  t0 = performance.now()
  budgetBarFractions(model)
  barSamples.push(performance.now() - t0)
}

const p95 = (samples: number[]): number => {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const coldP95 = p95(coldSamples)
const warmP95 = p95(warmSamples)
const warnP95 = p95(warnSamples)
const barP95 = p95(barSamples)

console.log('M124 context-budget bench:')
console.log('  cold 500-turn build   :', coldP95.toFixed(4), 'ms  (budget <= 25)')
console.log('  warm rail refresh     :', warmP95.toFixed(4), 'ms  (budget <= 1)')
console.log('  warnings table        :', warnP95.toFixed(4), 'ms  (budget <= 0.25)')
console.log('  per-turn bars         :', barP95.toFixed(4), 'ms  (budget <= 0.25)')

if (coldP95 > 25)
  throw new Error('cold 500-turn build p95 exceeded the 25 ms budget: ' + coldP95.toFixed(4))
if (warmP95 > 1)
  throw new Error('warm rail refresh p95 exceeded the 1 ms budget: ' + warmP95.toFixed(4))
if (warnP95 > 0.25)
  throw new Error('warnings p95 exceeded the 0.25 ms budget: ' + warnP95.toFixed(4))
if (barP95 > 0.25) throw new Error('bars p95 exceeded the 0.25 ms budget: ' + barP95.toFixed(4))
console.log('M124 context-budget bench: budgets OK')
