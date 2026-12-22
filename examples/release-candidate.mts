/**
 * M199 example — the v4.0 release-candidate go/no-go review without a
 * release manager in the room: the 72 h accelerated soak with its M5
 * diagnostics reviews, the timed rollback + kill-switch drills, the
 * 1% → 100% staged rollout simulation, the dogfood kit over the real
 * M6 kill-switch registry, the M12 upgrade matrix and the committed
 * M198 sweep evidence — all over the REAL extension wiring (the M4
 * controller, the M3 store aggregate, the M186 backup mirror), headless.
 *
 * Walks the seams the milestone added:
 * 1. the soak — the plan's "72 h soak with diagnostics review" over the
 *    deterministic session clock (crash-loop and data-loss detectors
 *    armed; the planted-bug controls live in the unit suite),
 * 2. the drills — the six legs over the real wiring, timed against the
 *    plan's 30-minute rollback budget,
 * 3. the rollout ladder — every stage promotes only while every gate is
 *    green; an unarmed kill switch aborts,
 * 4. the dogfood kit + the ingestion seam (the M193 triage rules),
 * 5. the upgrade matrix over the released v0.3.x eras,
 * 6. the recorded go/no-go decision with the conditions a human closes
 *    before the v4.0.0 tag (M200) — surfaced, never simulated.
 *
 * Run: node examples/release-candidate.mts
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runReleaseCandidateSoak } from '../packages/testkit/src/release-candidate/soak.ts'
import { runRollbackDrill } from '../packages/testkit/src/release-candidate/drills.ts'
import {
  gatesFromReports,
  runRolloutSimulation,
} from '../packages/testkit/src/release-candidate/rollout.ts'
import {
  buildDogfoodKit,
  ingestDogfoodIssues,
} from '../packages/testkit/src/release-candidate/dogfood.ts'
import {
  RC_REPORT_PATH,
  runGoNoGoReview,
} from '../packages/testkit/src/release-candidate/go-no-go.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// 1. The soak: 72 h accelerated window, 7 diagnostics review epochs.
const soak = await runReleaseCandidateSoak()
console.log('1. Soak (the plan window over the deterministic session clock):')
console.log(
  `   ${soak.hours} h × ${soak.ticks} ticks, ${soak.diagnosticsReviewed} diagnostics reviews — ` +
    `crash-loop ${soak.crashLoopDetected ? 'DETECTED' : 'none'}, data-loss ${soak.dataLossDetected ? 'DETECTED' : 'none'}`
)
for (const epoch of soak.epochs) {
  console.log(
    `   · hour ${String(epoch.hour)}: bridge dropped=${String(epoch.bridgeSectionDropped)}, canary purged=${String(!epoch.pathCanarySurvived)}, heal=${epoch.healVerdicts.join('|')}`
  )
}

// 2. The drills: six legs over the real M4/M3/M186 wiring, timed.
const drills = await runRollbackDrill()
console.log('\n2. Rollback and kill-switch drills:')
for (const l of drills.legs) {
  console.log(`   ${l.verdict === 'pass' ? '✓' : '✗'} ${l.id} — ${l.detail}`)
}
console.log(
  `   within the 30 min budget: ${String(drills.withinBudget)} (the duration lives in the CI logs)`
)

// 3. The rollout ladder: 1% → 100%, gated on the measured verdicts.
const rollout = runRolloutSimulation(gatesFromReports(soak, drills))
console.log('\n3. Staged rollout simulation (1% → 100%):')
for (const stage of rollout.stages) {
  console.log(`   ${stage.entered ? '→' : '·'} ${String(stage.percent)}% — ${stage.detail}`)
}

// 4. The dogfood kit + the ingestion seam over a sample issue set.
const kit = buildDogfoodKit({ version: 'example' })
const ingest = ingestDogfoodIssues([
  {
    surface: 'palette',
    severity: 'S1',
    summary: 'palette row duplicated after locale switch',
    repro: 'switch locale, open palette',
  },
  {
    surface: 'paste',
    severity: 'S3',
    summary: 'cosmetic flicker on the attach card',
    repro: 'paste a long log',
  },
])
console.log('\n4. Dogfood kit + ingestion (the M193 triage rules):')
console.log(
  `   ${kit.surfaces.length} surfaces from the real kill-switch registry; sample set: ${ingest.issues} issue(s), ${ingest.clusters.length} cluster(s), ${ingest.blocking} blocking`
)

// 5. The upgrade matrix over the released eras.
const review = await runGoNoGoReview({ root: ROOT })
console.log('\n5. Upgrade matrix (the M199 test plan row):')
console.log(
  `   ${String(review.upgradeMatrix.rows)} (profile, domain) rows, ${String(review.upgradeMatrix.failing)} failing`
)

// 6. The recorded decision + the conditions (the human steps).
const committed = fs.readFileSync(path.join(ROOT, RC_REPORT_PATH), 'utf8')
console.log('\n6. Go/no-go decision (the committed ' + RC_REPORT_PATH + '):')
for (const row of review.rows) {
  console.log(
    `   ${row.verdict === 'pass' ? '✓' : row.verdict === 'fail' ? '✗' : '·'} ${row.id} — ${row.verdict}`
  )
}
console.log('   decision: ' + review.decision + '; conditions: ' + review.conditions.join(' / '))
console.log(
  '   committed report: ' +
    String(committed.length) +
    ' bytes (the unit suite byte-matches it to a fresh review run)'
)

if (review.decision !== 'go') {
  console.error('   the release-candidate review is NO-GO on this tree')
  process.exit(1)
}
