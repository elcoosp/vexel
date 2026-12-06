/**
 * M27 example — the performance lab (tinybench harness, budgets, baselines,
 * noise-aware gate verdicts).
 *
 * Walks the seam M27 adds, dependency-free: lab scenarios wrap hot seams,
 * the harness reduces repeated tinybench runs into samples, the verdict math
 * compares against absolute budgets and stored baselines with a noise-aware
 * tolerance, and the gate fails with a readable report when a regression
 * exceeds the plan's 10% bar. The real lab (`pnpm perf`, `pnpm perf:gate`)
 * runs the same math over `packages/testkit/src/perf-lab/` with budgets in
 * `perf-budgets.json` and baselines in `docs/perf-lab/baselines.json`.
 *
 * Run: node examples/perf-lab.mts
 */
import {
  runMicroLab,
  listLabScenarios,
  SCENARIOS,
} from '../packages/testkit/src/perf-lab/harness.ts'
import { compareAgainstBaseline, type Sample } from '../packages/testkit/src/perf-lab/stats.ts'
import {
  evaluateBudgets,
  loadBudgets,
  type PerfBudgets,
} from '../packages/testkit/src/perf-lab/budgets.ts'

// 1. The registered hot seams (each has an absolute budget in perf-budgets.json).
console.log('lab scenarios:', listLabScenarios().join(', '))

// 2. Measure one scenario live (median of 5 tinybench runs).
const sample: Sample = (
  await runMicroLab({
    scenarioNames: ['loader-url-gate'],
    warmupIterations: 50,
    iterationsPerSample: 200,
    timeMsPerRun: 20,
    samples: 5,
  })
)[0] as Sample
console.log(
  'loader-url-gate: median ' +
    sample.medianMs.toFixed(4) +
    ' ms, p95 ' +
    sample.p95Ms.toFixed(4) +
    ' ms'
)

// 3. The gate math against the real budgets file: absolute bar + noise-aware baseline.
const budgets = loadBudgets(
  new URL('../perf-budgets.json', import.meta.url).pathname
) as PerfBudgets
const budgetReport = evaluateBudgets([sample], budgets)
for (const entry of budgetReport.entries) console.log('[budget] ' + entry.readable)

// The baseline here is yesterday's recorded number — a +60% synthetic bump
// must fail the gate with the readable verdict.
const baseline: Sample = { ...sample, medianMs: sample.medianMs / 1.6 }
const verdict = compareAgainstBaseline(sample, baseline)
console.log('[baseline] ' + verdict.readable)
console.log('gate verdict on a simulated 60% regression:', verdict.verdict)

// 4. A quick look at one scenario's shape (what the harness actually times).
console.log('scenario under test:', SCENARIOS['loader-url-gate']?.description)
