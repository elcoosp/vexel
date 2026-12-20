/**
 * M64 example — the GA gate and the rollback drill without a release.
 *
 * Drives the M64 machinery the way release day does, minus the tag: the
 * GA gate reads every criterion's committed artifact (repair corpus,
 * a11y sweep, M0 ledger closure, budgets), runs the M12 upgrade matrix
 * over the real store wiring, executes the rollback drill over the real
 * M4 controller + M186 backup mirror, resolves the release workflow's
 * script references, and answers one question: is the tree shippable?
 * The one row no repo can answer (the store listing) surfaces as
 * external-pending — loudly, never silently.
 *
 * Run: node examples/ga-gate.mts
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  GA_CRITERIA,
  realTreePorts,
  renderGaGateReport,
  runGaGate,
} from '../packages/testkit/src/release-gate/ga-gate.ts'
import {
  ROLLOUT_STAGES,
  renderRolloutDrillMarkdown,
  runRolloutDrill,
} from '../packages/testkit/src/release-gate/rollout-drill.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// ---------------------------------------------------------------------------
// 1. The criteria table — every GA row quotes its plan line.
// ---------------------------------------------------------------------------

console.log('== the GA criteria (M64 / ROADMAP §5 P2) ==')
for (const row of GA_CRITERIA) {
  console.log(`  ${row.id.padEnd(14)} [${row.kind}] ${row.criterion}`)
}

// ---------------------------------------------------------------------------
// 2. The rollback drill — kill switch + restore over the REAL wiring.
// ---------------------------------------------------------------------------

console.log('\n== the rollback drill (plan ladder: ' + ROLLOUT_STAGES.join('% → ') + '%) ==')
const drill = await runRolloutDrill()
for (const leg of drill.legs) {
  console.log(`  ${leg.verdict.padEnd(4)} ${leg.id} — ${leg.detail}`)
}
for (const stage of drill.stages) {
  console.log(`  ${stage.percent}% ${stage.entered ? 'entered' : 'held  '} ${stage.detail}`)
}

// ---------------------------------------------------------------------------
// 3. The gate over this tree — the shippable answer.
// ---------------------------------------------------------------------------

console.log('\n== the GA gate over the committed tree ==')
const report = await runGaGate(realTreePorts(ROOT))
console.log(renderGaGateReport(report))

// The drill's deterministic report twin — what docs/releases/rollback-drill.md
// pins byte-for-byte.
console.log('\n== the drill report, first 6 lines (docs-match twin) ==')
for (const line of renderRolloutDrillMarkdown(drill).split('\n').slice(0, 6)) {
  console.log('  ' + line)
}
