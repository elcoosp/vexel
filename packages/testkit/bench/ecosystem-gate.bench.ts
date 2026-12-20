/**
 * M176 bench — the ecosystem-GA gate, the rollout drill, the health
 * report and the release-notes render are release-day and push-day
 * machinery: the gate runs beside `ga:gate`/`intel:gate`/`platform:gate`
 * on every CI push and as a required release step, and the drill re-runs
 * inside it. Budgets keep them inside a blink — the release pipeline
 * must never wait on its own readiness check.
 *
 * Run: pnpm bench (root) or `node packages/testkit/bench/ecosystem-gate.bench.ts`.
 */
import { performance } from 'node:perf_hooks'
import path from 'node:path'
import { runExtensionUpgradeMatrix } from '../src/extension-upgrade/upgrade-matrix.ts'
import { runLibraryUpgradeMatrix } from '../src/extension-upgrade/library-upgrade-matrix.ts'
import { buildEcosystemHealthReport } from '../src/release-gate/ecosystem-health.ts'
import { realTreePorts, runEcosystemGate } from '../src/release-gate/ecosystem-gate.ts'
import { runEcosystemRollout } from '../src/release-gate/ecosystem-rollout.ts'
import { buildEcosystemReleaseNotes } from '../src/release-cut/ecosystem-release-notes.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const ROOT = path.resolve(import.meta.dirname, '../../..')

// The gate runs over the REAL committed tree (the same way release day
// runs it): its artifact rows byte-compare the generated docs, the
// computed rows run the real wiring — the conformance sweep over the
// fixture corpus, both upgrade matrices, the drill and the health/notes
// renders. The bench budgets the ENGINE, not verdicts: a stale artifact
// changes the verdict, never the budget.
const BUDGET_GATE_MS = 600
const BUDGET_DRILL_MS = 200
const BUDGET_HEALTH_MS = 250
// The notes render parses the full changeset tree (~150 files) from disk
// per call — the M12 builder's own cost class. Measured ~6 ms p95 locally;
// 10 ms keeps the headroom without pretending it is a memory-only render.
const BUDGET_NOTES_MS = 10
const BUDGET_MATRIX_EXT_MS = 150
const BUDGET_MATRIX_LIB_MS = 100

let ok = true

const gateSamples: number[] = []
for (let i = 0; i < 10; i++) {
  const t0 = performance.now()
  await runEcosystemGate(realTreePorts(ROOT))
  gateSamples.push(performance.now() - t0)
}
const gateP95 = percentile95(gateSamples)
console.log(`ecosystem gate p95 ${gateP95.toFixed(1)} ms (budget ${BUDGET_GATE_MS} ms)`)
if (gateP95 > BUDGET_GATE_MS) ok = false

const drillSamples: number[] = []
for (let i = 0; i < 10; i++) {
  const t0 = performance.now()
  await runEcosystemRollout()
  drillSamples.push(performance.now() - t0)
}
const drillP95 = percentile95(drillSamples)
console.log(`ecosystem drill p95 ${drillP95.toFixed(1)} ms (budget ${BUDGET_DRILL_MS} ms)`)
if (drillP95 > BUDGET_DRILL_MS) ok = false

const healthSamples: number[] = []
for (let i = 0; i < 10; i++) {
  const t0 = performance.now()
  await buildEcosystemHealthReport()
  healthSamples.push(performance.now() - t0)
}
const healthP95 = percentile95(healthSamples)
console.log(
  `ecosystem health render p95 ${healthP95.toFixed(1)} ms (budget ${BUDGET_HEALTH_MS} ms)`
)
if (healthP95 > BUDGET_HEALTH_MS) ok = false

const notesSamples: number[] = []
for (let i = 0; i < 50; i++) {
  const t0 = performance.now()
  buildEcosystemReleaseNotes()
  notesSamples.push(performance.now() - t0)
}
const notesP95 = percentile95(notesSamples)
console.log(`release-notes render p95 ${notesP95.toFixed(1)} ms (budget ${BUDGET_NOTES_MS} ms)`)
if (notesP95 > BUDGET_NOTES_MS) ok = false

const extSamples: number[] = []
for (let i = 0; i < 10; i++) {
  const t0 = performance.now()
  await runExtensionUpgradeMatrix()
  extSamples.push(performance.now() - t0)
}
const extP95 = percentile95(extSamples)
console.log(
  `extension upgrade matrix p95 ${extP95.toFixed(1)} ms (budget ${BUDGET_MATRIX_EXT_MS} ms)`
)
if (extP95 > BUDGET_MATRIX_EXT_MS) ok = false

const libSamples: number[] = []
for (let i = 0; i < 10; i++) {
  const t0 = performance.now()
  await runLibraryUpgradeMatrix()
  libSamples.push(performance.now() - t0)
}
const libP95 = percentile95(libSamples)
console.log(
  `library upgrade matrix p95 ${libP95.toFixed(1)} ms (budget ${BUDGET_MATRIX_LIB_MS} ms)`
)
if (libP95 > BUDGET_MATRIX_LIB_MS) ok = false

console.log(ok ? 'ecosystem-gate bench: OK' : 'ecosystem-gate bench: BUDGET EXCEEDED')
process.exit(ok ? 0 : 1)
