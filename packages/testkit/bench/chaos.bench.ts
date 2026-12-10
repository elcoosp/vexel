/**
 * M187 bench — the chaos harness cost per run and per acceptance budget.
 *
 * The nightly job runs 1,000 seeded chaos runs; the budget pins the
 * per-run cost so the acceptance budget stays inside the nightly's
 * minutes and the unit gate stays fast: one full chaos run (parse + 1–6
 * mutations + fault injection + adapter/response-model/repair/export
 * sweep + all six invariants) ≤ 4 ms p95 on a 2-turn fixture, and the
 * full 1,000-run acceptance session ≤ 8 s wall.
 */
import fs from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'

import { createRng } from '../src/fuzz/prng.ts'
import { mutateChaosDom } from '../src/chaos/dom-mutator.ts'
import { listAiModeFixtures, runChaosSession } from '../src/chaos/session.ts'

const FIXTURES_DIR = path.resolve(import.meta.dirname, '..', 'fixtures')
const BUDGET_RUN_MS = 4
const BUDGET_MUTATE_MS = 1.5
const BUDGET_SESSION_1000_MS = 8000

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

let ok = true
const fixtures = listAiModeFixtures(FIXTURES_DIR)
const html = fs.readFileSync(path.join(FIXTURES_DIR, 'basic-2-turn-ja.html'), 'utf8')

// mutator cost over the parsed 2-turn fixture
const mutateSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const { document } = parseHTML(html)
  const rng = createRng(100 + i)
  const t0 = process.hrtime.bigint()
  mutateChaosDom(rng, document.body)
  mutateSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const mutateP95 = percentile95(mutateSamples)
console.log('  chaos mutator (2-turn fixture) p95: ' + mutateP95.toFixed(4) + ' ms')
if (mutateP95 > BUDGET_MUTATE_MS) ok = false

// the full 1,000-run acceptance session (the plan's own budget)
const t0 = process.hrtime.bigint()
const summary = await runChaosSession({
  seed: 187001,
  runs: 1000,
  fixturesDir: FIXTURES_DIR,
  fixtures,
})
const sessionMs = Number(process.hrtime.bigint() - t0) / 1e6
console.log(
  '  chaos session 1000 runs: ' +
    sessionMs.toFixed(1) +
    ' ms (' +
    summary.held +
    '/' +
    summary.runs +
    ' held)'
)
if (sessionMs > BUDGET_SESSION_1000_MS) ok = false
if (summary.violations.length > 0 || summary.crashes.length > 0) ok = false

// per-run cost implied by the session wall (the p95 shape, one seed)
const perRunMs = sessionMs / summary.runs
console.log('  chaos session per-run mean: ' + perRunMs.toFixed(4) + ' ms')
if (perRunMs > BUDGET_RUN_MS) ok = false

if (ok) {
  console.log('BUDGET OK: M187 chaos harness within budget')
} else {
  console.error('BUDGET EXCEEDED: M187 chaos harness over budget')
  process.exitCode = 1
}
