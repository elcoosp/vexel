/**
 * M200 example — the final row of the plan, executed headless: the v4.0.0
 * GA release gate without a release manager in the room. The staged
 * rollout runs over the committed M199 go record and monitors the
 * shipped volunteer corpus through the REAL seams (the M5 crash
 * counters, the M193 triage); the release notes and the retrospective
 * are rendered from the real changeset tree, the milestone files and
 * the M0 ledger; the next-horizon RFC backlog validates through the
 * M192 engine; the roadmap state is archived beside the docs-site
 * snapshots. Every byte the run renders is byte-pinned by the unit
 * suite — the walkthrough is the same code path CI drives.
 *
 * Walks the seams the milestone added:
 * 1. the executed rollout — the plan's "Execute staged rollout and
 *    monitor local-diagnostic reports from volunteers" over the
 *    committed go record (a missing record holds the ladder; a red
 *    report rolls it back — the controls live in the unit suite),
 * 2. the release notes — "Publish release notes, benchmarks and
 *    docs" from the changeset tree + the perf-lab evidence,
 * 3. the retrospective — "what worked, risks realized, estimate
 *    accuracy", computed, not remembered,
 * 4. the next-horizon backlog — "Next-horizon RFCs opened" through
 *    the M192 engine with the priority ranking,
 * 5. the archive — "Archive roadmap state" as the versioned snapshot,
 * 6. the recorded decision with the conditions only humans close.
 *
 * Run: node examples/ga-release.mts
 */
import {
  GA_RECORD_PATH,
  renderGaReleaseMarkdown,
  runGaRelease,
} from '../packages/testkit/src/ga-release/ga-release.ts'
import {
  buildGaReleaseNotes,
  GA_NOTES_PATH,
} from '../packages/testkit/src/ga-release/release-notes.ts'
import {
  GA_RETRO_PATH,
  retrospectiveSummary,
} from '../packages/testkit/src/ga-release/retrospective.ts'
import { openNextHorizonRfcs } from '../packages/testkit/src/ga-release/next-horizon.ts'
import {
  buildRoadmapArchive,
  ROADMAP_ARCHIVE_PATH,
} from '../packages/testkit/src/ga-release/archive.ts'
import { parseRcGoRecord, runGaRollout } from '../packages/testkit/src/ga-release/rollout.ts'
import { GREEN_CORPUS } from '../packages/testkit/src/ga-release/volunteer-corpus.ts'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

console.log('1. the executed rollout (the committed go record is the precondition)')
const record = parseRcGoRecord(ROOT)
console.log(
  `   record ${record.path}: decision ${record.decision}, ${String(record.conditions.length)} condition(s) carried`
)
const rollout = runGaRollout({ root: ROOT, reports: GREEN_CORPUS })
for (const stage of rollout.stages) {
  console.log(
    `   ${String(stage.percent)}% → ${stage.entered ? 'entered' : 'held'}: ${stage.detail}`
  )
}
console.log(
  `   monitoring: ${String(rollout.monitoring.length)} report(s), all ${rollout.monitoring.every((row) => row.verdict === 'green') ? 'green' : 'RED'}`
)

console.log('2. the release notes (the changeset tree + the benchmark evidence)')
const notes = buildGaReleaseNotes(ROOT)
console.log(`   ${GA_NOTES_PATH}: ${String(notes.length)} bytes, deterministic`)

console.log('3. the retrospective (computed from the milestone files, the ledger, the sweep)')
const summary = retrospectiveSummary(ROOT)
console.log(
  `   delivered ${String(summary.deliveredMilestones)}/${String(summary.totalMilestones)} milestones, ` +
    `planned ~${String(summary.plannedAgentDays)} agent-days (plan claim ~${String(summary.planClaimedDays)}), ` +
    `M0 ledger ${String(summary.ledger.total)} findings / open ${String(summary.ledger.open)}`
)

console.log('4. the next-horizon backlog (through the M192 engine)')
const horizon = openNextHorizonRfcs(ROOT)
for (const opened of horizon.opened) {
  console.log(`   ${opened.record.id} (${opened.record.status}): ${opened.record.title}`)
}
console.log(`   ok: ${String(horizon.ok)}`)

console.log('5. the roadmap archive (the versioned snapshot)')
const archive = buildRoadmapArchive(ROOT)
console.log(
  `   ${ROADMAP_ARCHIVE_PATH}: ${String(archive.length)} bytes, schema vexel-roadmap-archive@1`
)

console.log('6. the recorded decision')
const report = await runGaRelease({ root: ROOT, reports: GREEN_CORPUS })
console.log(renderGaReleaseMarkdown(report))
console.log(
  `   artifacts: ${report.artifacts.join(', ')} — see ${GA_RECORD_PATH}, ${GA_NOTES_PATH}, ${GA_RETRO_PATH}`
)
if (report.decision !== 'released') process.exit(1)
