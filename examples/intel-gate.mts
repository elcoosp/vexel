/**
 * M140 example — the intelligence-suite gate and rollout drill without a
 * release.
 *
 * Drives the M140 machinery the way release day does, minus the tag: the
 * resource audit re-derives every CPU/GPU/RAM/disk budget from the
 * shipped enforcement constants, the defaults audit reads the real M4
 * controller, the library upgrade matrix runs the six era legs over the
 * real `createVexelStores` wiring, the rollout drill flips the suite
 * opt-ins through the governor and the egress guard, the M139 eval
 * harness runs live over the golden datasets, and the gate answers one
 * question: is v2.5.0 earned on this tree?
 *
 * Run: node examples/intel-gate.mts
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  INTELLIGENCE_CRITERIA,
  realTreePorts,
  renderIntelligenceGateReport,
  runIntelligenceGate,
} from '../packages/testkit/src/release-gate/intelligence-gate.ts'
import {
  INTELLIGENCE_ROLLOUT_STAGES,
  runIntelligenceRollout,
} from '../packages/testkit/src/release-gate/intelligence-rollout.ts'
import { runResourceAudit } from '../packages/testkit/src/release-gate/resource-audit.ts'
import { runLibraryUpgradeMatrix } from '../packages/testkit/src/extension-upgrade/library-upgrade-matrix.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// ---------------------------------------------------------------------------
// 1. The criteria table — every v2.5.0 row quotes its plan line.
// ---------------------------------------------------------------------------

console.log('== the intelligence-suite criteria (M140 / ROADMAP §5 P4) ==')
for (const row of INTELLIGENCE_CRITERIA) {
  console.log(`  ${row.id.padEnd(16)} [${row.kind}] ${row.criterion}`)
}

// ---------------------------------------------------------------------------
// 2. The resource audit — budgets re-derived from the real constants.
// ---------------------------------------------------------------------------

console.log(
  '\n== the resource audit (M140: "Resource audit (CPU/GPU/RAM/disk) with budgets and user controls.") =='
)
const audit = await runResourceAudit(realTreePorts(ROOT))
for (const row of audit.rows) {
  console.log(
    `  ${row.verdict.padEnd(4)} ${row.id.padEnd(16)} ${row.family.padEnd(7)} ${row.budget} — control: ${row.control}`
  )
}

// ---------------------------------------------------------------------------
// 3. The library upgrade matrix — six era legs over the real stores.
// ---------------------------------------------------------------------------

console.log('\n== the library upgrade matrix (M140: "Upgrade tests for library schema.") ==')
const matrix = await runLibraryUpgradeMatrix()
for (const leg of matrix.legs) {
  console.log(`  ${leg.verdict.padEnd(4)} ${leg.id} — ${leg.detail}`)
}

// ---------------------------------------------------------------------------
// 4. The rollout drill — opt-ins, governor, egress guard, rollback.
// ---------------------------------------------------------------------------

console.log(
  '\n== the rollout drill (plan ladder: ' + INTELLIGENCE_ROLLOUT_STAGES.join('% → ') + '%) =='
)
const drill = await runIntelligenceRollout()
for (const leg of drill.legs) {
  console.log(`  ${leg.verdict.padEnd(4)} ${leg.id} — ${leg.detail}`)
}
for (const stage of drill.stages) {
  console.log(`  ${stage.percent}% ${stage.entered ? 'entered' : 'held  '} ${stage.detail}`)
}

// ---------------------------------------------------------------------------
// 5. The gate over this tree — the shippable answer.
// ---------------------------------------------------------------------------

console.log('\n== the intelligence gate over the committed tree ==')
const report = await runIntelligenceGate(realTreePorts(ROOT))
console.log(renderIntelligenceGateReport(report))
