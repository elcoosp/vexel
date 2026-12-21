/**
 * M189 example — the audit-#2 readiness and bug-bounty machinery without
 * an engagement: severity, SLAs, disclosure, dedupe and the drill, all
 * pure, headless.
 *
 * Walks the four seams the milestone added, with NO network, NO secrets
 * and NO clock reads beyond the drill's exported rehearsal clock:
 * 1. the severity vocabulary — threat-model §6 definition classes
 *    mapped onto a mixed intake (including the honest S2 answer for an
 *    unclassifiable report),
 * 2. the clocks — the §6 patch-SLA stamps (S0 72 h, S1 14 d, S2 60 d,
 *    S3 best effort) and the 90-day coordinated-disclosure window from
 *    SECURITY.md,
 * 3. the dedupe — re-reported vulnerabilities collapsed through the
 *    M193 `dedupeIssues` seam,
 * 4. the drill — intake → dedupe → stamps → fail-closed closure → the
 *    real M13 security-harness baseline, and the deterministic report
 *    the CLI commits at docs/releases/bounty-drill.md.
 *
 * Run: node examples/bounty-triage.mts
 */
import {
  BOUNTY_CORPUS,
  DISCLOSURE_DAYS,
  DRILL_NOW,
  SEVERITY_SLA_HOURS,
  disclosureDueAt,
  renderBountyDrillMarkdown,
  runBountyDrill,
  severityFor,
  triageRows,
  type BountyReport,
} from '../packages/testkit/src/security/bounty-triage.ts'
import { dedupeIssues } from '../packages/testkit/src/support/triage.ts'

const DAY = 86_400_000
const HOUR = 3_600_000
const now = DRILL_NOW

// 1. The severity vocabulary — the §6 table, one report per class.
const intake: BountyReport[] = [
  {
    id: 'R-1',
    title: 'Path traversal escapes the registered workspace',
    reportedAt: now - 30 * DAY,
  },
  {
    id: 'R-2',
    title: 'Prompt content sent to a third-party endpoint unredacted (secret exfiltration)',
    reportedAt: now - 22 * DAY,
  },
  {
    id: 'R-3',
    title: 'Content script opens an egress connection beyond loopback (egress violation)',
    reportedAt: now - 18 * DAY,
  },
  {
    id: 'R-4',
    title: 'Review-staging temp file lacks the hardened mode bits (hardening gap)',
    reportedAt: now - 9 * DAY,
  },
  {
    id: 'R-5',
    title: 'Add a second layer to the audit-chain verify loop (defense-in-depth)',
    reportedAt: now - 5 * DAY,
  },
  { id: 'R-6', title: 'Typo in a dialog string', reportedAt: now },
]

console.log('1. Severity vocabulary (threat-model §6 definition classes):')
for (const report of intake) {
  console.log(`   ${report.id}  ${severityFor(report)}  ${report.title}`)
}
console.log(`   (an unclassifiable report honestly lands in S2, never best-effort)`)

// 2. The clocks — the published numbers, stamped per report.
const escaped = intake[0]!
escaped.fixedAt = now - 20 * DAY
console.log('\n2. Clocks:')
console.log(
  `   SLA table: S0 ≤ ${SEVERITY_SLA_HOURS.S0} h, S1 ≤ ${SEVERITY_SLA_HOURS.S1} h, S2 ≤ ${SEVERITY_SLA_HOURS.S2} h, S3 best effort`
)
console.log(
  `   R-1 patch SLA due: ${new Date(escaped.reportedAt + SEVERITY_SLA_HOURS.S0! * HOUR).toISOString()}`
)
console.log(
  `   R-1 disclosure due: fix + ${DISCLOSURE_DAYS} days = ${new Date(disclosureDueAt(escaped)!).toISOString()}`
)

// 3. The dedupe — one more reporter pastes the same title.
const reReport: BountyReport = { ...escaped, id: 'R-1b', reportedAt: now - 25 * DAY }
const clusters = dedupeIssues(
  [escaped, reReport].map((r) => ({
    id: r.id,
    title: r.title,
    body: r.body,
    createdAt: r.reportedAt,
  }))
)
console.log('\n3. Dedupe (the M193 seam):')
console.log(
  `   2 reports → ${clusters.length} cluster(s); canonical ${clusters[0]!.canonical.id}, 1 duplicate collapsed`
)

// 4. The drill — the full machinery over the rehearsal corpus, with the
// real M13 harness baseline (a live loopback server it boots and stops).
const corpus = BOUNTY_CORPUS(now)
const drill = await runBountyDrill({ now })
console.log('\n4. Drill:')
for (const leg of drill.legs) {
  console.log(`   ${leg.verdict === 'pass' ? '✓' : '✗'} ${leg.id} — ${leg.detail}`)
}
console.log(
  `   verdict: ${drill.passed ? 'pass' : 'FAIL'} (${corpus.length} reports → ${drill.clusters} rows, open S0/S1: ${drill.openHighCritical})`
)
console.log('\n5. Report (deterministic — node scripts/bounty-drill.ts --write-docs commits it):')
console.log(
  triageRows(corpus.map((entry) => entry.report)).length +
    ' triage rows rendered by renderBountyDrillMarkdown()'
)
console.log(renderBountyDrillMarkdown(drill).split('\n')[2]!.replace('> ', ''))
