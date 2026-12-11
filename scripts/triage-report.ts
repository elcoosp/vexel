/**
 * M193 (milestones/M193.md) — the triage digest CLI ("Triage
 * dashboards." / "automated labeling/dup detection." / "Response SLAs.").
 *
 * Reads a JSON file of issues (`[{id, title, body?, createdAt}]` — the
 * shape the issue exporter writes) and prints the deterministic triage
 * digest: labels against the `.github/ISSUE_TEMPLATE` vocabulary, the
 * duplicate clusters (fingerprint + Jaccard ≥ 0.6), the severity/SLA
 * due stamps. Offline, deterministic, no GitHub client.
 *
 * Run: node scripts/triage-report.ts <issues.json> [--now ISO]
 * Exit 0 always on a parseable input (an empty backlog prints the empty
 * digest); a missing/unparseable file exits 2 with the reason.
 */
import { readFileSync } from 'node:fs'
import { buildTriageDigest } from '../packages/testkit/src/support/triage.ts'
import type { TriageIssue } from '../packages/testkit/src/support/triage.ts'

const args = process.argv.slice(2)
const file = args[0]
const nowFlag = args.indexOf('--now')
const nowArg = nowFlag >= 0 ? args[nowFlag + 1] : undefined

if (file === undefined) {
  console.error('usage: node scripts/triage-report.ts <issues.json> [--now ISO]')
  process.exit(2)
}

let issues: TriageIssue[]
try {
  issues = JSON.parse(readFileSync(file, 'utf8')) as TriageIssue[]
} catch (error) {
  console.error('triage-report: cannot read ' + file + ' — ' + String(error))
  process.exit(2)
}

const now = nowArg !== undefined ? Date.parse(nowArg) : undefined
console.log(buildTriageDigest(issues, { now: Number.isFinite(now) ? now : undefined }))
