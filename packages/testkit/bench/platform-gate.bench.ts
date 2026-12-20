/**
 * M162 bench — the platform-GA gate, the rollout drill, the conformance
 * sweep, the channel resolver and the compat render are release-day and
 * push-day machinery: the gate runs beside `ga:gate`/`intel:gate` on
 * every CI push and as a required release step, and the drills re-run
 * inside it. Budgets keep them inside a blink — the release pipeline
 * must never wait on its own readiness check.
 *
 * Run: pnpm bench (root) or `node packages/testkit/bench/platform-gate.bench.ts`.
 */
import { performance } from 'node:perf_hooks'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { runExtensionUpgradeMatrix } from '../src/extension-upgrade/upgrade-matrix.ts'
import { runLibraryUpgradeMatrix } from '../src/extension-upgrade/library-upgrade-matrix.ts'
import { buildApiStabilityDoc, buildCompatibilityDoc } from '../src/compat-doc.ts'
import { resolveReleaseChannel } from '../src/release-cut/channel.ts'
import { realTreePorts, runPlatformGate } from '../src/release-gate/platform-gate.ts'
import {
  runAdapterConformanceSweep,
  runPlatformRollout,
} from '../src/release-gate/platform-rollout.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const ROOT = path.resolve(import.meta.dirname, '../../..')

// The gate runs over the REAL committed tree (the same way release day
// runs it): its artifact rows parse the committed docs, the channel row
// re-resolves the pinned train, and the computed rows run the real
// wiring — the conformance sweep over the fixture corpus, both upgrade
// matrices, the two drills and the byte-compares. The bench budgets the
// ENGINE, not verdicts: a stale artifact changes the verdict, never the
// budget.
const BUDGET_GATE_MS = 600
const BUDGET_DRILL_MS = 200
const BUDGET_SWEEP_MS = 250
const BUDGET_MATRIX_EXT_MS = 150
const BUDGET_MATRIX_LIB_MS = 100
const BUDGET_COMPAT_MS = 5
const BUDGET_CHANNEL_MS = 0.5

let ok = true

const gateSamples: number[] = []
for (let i = 0; i < 10; i++) {
  const t0 = performance.now()
  await runPlatformGate(realTreePorts(ROOT))
  gateSamples.push(performance.now() - t0)
}
const gateP95 = percentile95(gateSamples)
console.log(`platform gate p95 ${gateP95.toFixed(1)} ms (budget ${BUDGET_GATE_MS} ms)`)
if (gateP95 > BUDGET_GATE_MS) ok = false

const drillSamples: number[] = []
for (let i = 0; i < 10; i++) {
  const t0 = performance.now()
  await runPlatformRollout()
  drillSamples.push(performance.now() - t0)
}
const drillP95 = percentile95(drillSamples)
console.log(`platform drill p95 ${drillP95.toFixed(1)} ms (budget ${BUDGET_DRILL_MS} ms)`)
if (drillP95 > BUDGET_DRILL_MS) ok = false

const sweepSamples: number[] = []
for (let i = 0; i < 10; i++) {
  const t0 = performance.now()
  await runAdapterConformanceSweep(realTreePorts(ROOT))
  sweepSamples.push(performance.now() - t0)
}
const sweepP95 = percentile95(sweepSamples)
console.log(`conformance sweep p95 ${sweepP95.toFixed(1)} ms (budget ${BUDGET_SWEEP_MS} ms)`)
if (sweepP95 > BUDGET_SWEEP_MS) ok = false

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

const compatSamples: number[] = []
for (let i = 0; i < 50; i++) {
  const t0 = performance.now()
  buildCompatibilityDoc()
  buildApiStabilityDoc()
  compatSamples.push(performance.now() - t0)
}
const compatP95 = percentile95(compatSamples)
console.log(
  `compat + stability renders p95 ${compatP95.toFixed(2)} ms (budget ${BUDGET_COMPAT_MS} ms)`
)
if (compatP95 > BUDGET_COMPAT_MS) ok = false

const channelSamples: number[] = []
for (let i = 0; i < 2000; i++) {
  const t0 = performance.now()
  resolveReleaseChannel('v3.0.0-rc.1')
  channelSamples.push(performance.now() - t0)
}
const channelP95 = percentile95(channelSamples)
console.log(`channel resolution p95 ${channelP95.toFixed(3)} ms (budget ${BUDGET_CHANNEL_MS} ms)`)
if (channelP95 > BUDGET_CHANNEL_MS) ok = false

// The committed docs stay byte-identical renders inside the gate run —
// re-assert here so the bench fails loudly when a render drifts without
// a regeneration (the gate test pins the same byte-for-byte).
const compatCommitted = readFileSync(path.join(ROOT, 'docs/compatibility-v3.md'), 'utf8')
const stabilityCommitted = readFileSync(path.join(ROOT, 'docs/api-stability.md'), 'utf8')
if (compatCommitted !== buildCompatibilityDoc()) {
  console.error('docs/compatibility-v3.md drifted from the live render — run pnpm docs:compat')
  ok = false
}
if (stabilityCommitted !== buildApiStabilityDoc()) {
  console.error('docs/api-stability.md drifted from the live render — run pnpm docs:compat')
  ok = false
}

if (!ok) {
  console.error('M162 bench: budget or freshness breach')
  process.exit(1)
}
console.log('M162 bench: every budget inside its bar, docs fresh')
