/**
 * M193 bench — the triage engine's pure path.
 *
 * The classifier runs per issue ingest, the dedupe union-find runs per
 * digest build over the whole open backlog, and the dashboard render
 * runs per report. Budgets keep a maintainer-scale backlog (500 open
 * issues) inside one digest invocation — the tool must never become the
 * reason triage is slow.
 */
import {
  buildTriageDigest,
  classifyIssue,
  dedupeIssues,
  issueFingerprint,
} from '../src/support/triage.ts'
import type { TriageIssue } from '../src/support/triage.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

// Measured baselines on the CI-class runner (Node 24, linux x64): the
// classifier is a handful of regexes, the fingerprint is a normalize pass,
// and the O(n²) union-find over 500 issues with token sets lands in tens
// of milliseconds — the budgets pin that scale with headroom.
const BUDGET_CLASSIFY_MS = 0.2
const BUDGET_FINGERPRINT_MS = 0.05
const BUDGET_DEDUPE_MS = 120
const BUDGET_DIGEST_MS = 150

let ok = true
function check(label: string, value: number, budget: number): void {
  const pass = value <= budget
  if (!pass) ok = false
  console.log(
    '  ' +
      label +
      ': ' +
      value.toFixed(4) +
      ' ms p95 (budget ≤ ' +
      budget +
      ' ms) — ' +
      (pass ? 'ok' : 'FAIL')
  )
}

// A maintainer-scale backlog: 500 issues over 25 fingerprints (heavy
// duplication) with marker-rich bodies.
const NOW = Date.UTC(2029, 6, 14, 10, 0, 0)
const backlog: TriageIssue[] = []
for (let i = 0; i < 500; i++) {
  const kind = i % 25
  backlog.push({
    id: 'issue-' + String(i),
    title:
      'Repair crashes: render failed at turn ' +
      (i % 97) +
      ' (' +
      ['TypeError', 'RangeError', 'Error'][kind % 3] +
      ')',
    body:
      kind % 3 === 0
        ? 'TypeError: render failed while repairing a broken code block — stack exhausted'
        : kind % 3 === 1
          ? 'the paste never lands in the composer and the attachment fails'
          : 'bridge unreachable after sleep, loopback refused, storage quota warning shows',
    createdAt: NOW + i * 60_000,
  })
}

// 1. the classifier (per issue at ingest)
const classifySamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const labels = classifyIssue(backlog[i % backlog.length]!)
  if (labels.length === 0) throw new Error('classify regression')
  classifySamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const classifyP95 = percentile95(classifySamples)

// 2. the fingerprint (per issue at ingest)
const fingerprintSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const fp = issueFingerprint(backlog[i % backlog.length]!)
  if (fp.length === 0) throw new Error('fingerprint regression')
  fingerprintSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const fingerprintP95 = percentile95(fingerprintSamples)

// 3. the dedupe over the 500-issue backlog
const dedupeSamples: number[] = []
let clusterCount = 0
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  const clusters = dedupeIssues(backlog)
  clusterCount = clusters.length
  if (clusters.length > 25) throw new Error('dedupe acceptance regression')
  dedupeSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const dedupeP95 = percentile95(dedupeSamples)

// 4. the full dashboard render
const digestSamples: number[] = []
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  const digest = buildTriageDigest(backlog, { now: NOW })
  if (!digest.includes('# Vexel triage digest')) throw new Error('digest regression')
  digestSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const digestP95 = percentile95(digestSamples)

check('classifyIssue (marker rules over title+body)', classifyP95, BUDGET_CLASSIFY_MS)
check('issueFingerprint (normalize pass)', fingerprintP95, BUDGET_FINGERPRINT_MS)
check(
  'dedupeIssues over 500 issues (' + String(clusterCount) + ' clusters)',
  dedupeP95,
  BUDGET_DEDUPE_MS
)
check('buildTriageDigest over 500 issues', digestP95, BUDGET_DIGEST_MS)

console.log(
  ok ? 'M193 support-triage bench: all budgets ok' : 'M193 support-triage bench: BUDGET FAIL'
)
if (!ok) process.exit(1)
