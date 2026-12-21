/**
 * M189 bench — the bounty triage path.
 *
 * Every bounty report a live program receives walks the same pure path:
 * severity classification against the §6 definition classes, the SLA and
 * disclosure stamps, the M193 dedupe seam (pairwise Jaccard over the
 * intake), and the deterministic report render. Budgets keep a
 * program-scale intake (200 reports, the digest a maintainer re-renders
 * on every triage session) inside one pass — triage tooling must never
 * be the reason a report waits.
 */
import {
  BOUNTY_CORPUS,
  DRILL_NOW,
  renderBountyDrillMarkdown,
  severityFor,
  triageRows,
} from '../src/security/bounty-triage.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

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

const DAY = 86_400_000

/**
 * A program-scale corpus: the 7 rehearsal reports + 193 generated
 * intake reports (every severity class, some re-reported titles) — 200
 * reports, the scale a healthy program accumulates per quarter.
 */
function corpus200(): Array<{
  id: string
  title: string
  body?: string
  reportedAt: number
  fixedAt?: number
}> {
  const reports = BOUNTY_CORPUS(DRILL_NOW).map((entry) => entry.report)
  for (let i = 0; i < 193; i++) {
    const severityWord = [
      'escape',
      'exfiltration',
      'egress violation',
      'hardening gap',
      'defense-in-depth',
    ][i % 5]!
    const fixedAt = i % 3 === 0 ? DRILL_NOW - (i % 20) * DAY : undefined
    reports.push({
      id: 'R-' + String(i + 10).padStart(3, '0'),
      title: severityWord + ' report ' + String(i) + ' in surface ' + String(i % 9),
      body: 'reported ' + severityWord + ' from the drill generator, report ' + String(i),
      reportedAt: DRILL_NOW - (i % 40) * DAY,
      ...(fixedAt !== undefined ? { fixedAt } : {}),
    })
  }
  return reports
}

const corpus = corpus200()

// Severity classification: per-report, the intake hot path.
{
  const samples: number[] = []
  for (const report of corpus) {
    const t0 = performance.now()
    severityFor(report)
    samples.push(performance.now() - t0)
  }
  check('severityFor over 200 reports', percentile95(samples), 0.02)
}

// Triage rows: classification + stamps + the M193 dedupe seam over the
// full intake (pairwise Jaccard — O(n²) by design at intake scale).
// Measured on the CI-class runner (Node 24, linux x64): 32.6 ms p95 at
// 200 reports — the budget pins that scale with headroom.
{
  const samples: number[] = []
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now()
    const rows = triageRows(corpus)
    if (rows.length === 0) throw new Error('triageRows must produce rows')
    samples.push(performance.now() - t0)
  }
  check('triageRows over 200 reports (dedupe incl.)', percentile95(samples), 50)
}

// The committed report render: once per drill run, docs-match pinned.
{
  const drillRows = triageRows(BOUNTY_CORPUS(DRILL_NOW).map((entry) => entry.report))
  const samples: number[] = []
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now()
    const md = renderBountyDrillMarkdown({
      now: DRILL_NOW,
      legs: [
        { id: 'intake-severity', label: 'Intake', verdict: 'pass', detail: 'classified' },
        { id: 'dedupe', label: 'Dedupe', verdict: 'pass', detail: 'reports: 7, rows: 6' },
        { id: 'sla-clock', label: 'Stamps', verdict: 'pass', detail: 'stamped' },
        { id: 'closure', label: 'Closure', verdict: 'pass', detail: 'open S0/S1 rows: 0' },
        {
          id: 'harness-baseline',
          label: 'Harness',
          verdict: 'pass',
          detail: 'probes replayed: 27, failures: 0',
        },
      ],
      rows: drillRows,
      clusters: drillRows.length,
      reports: 7,
      openHighCritical: 0,
      passed: true,
    })
    if (!md.includes('# Bounty triage drill (M189)')) {
      throw new Error('render must produce the report header')
    }
    samples.push(performance.now() - t0)
  }
  check('renderBountyDrillMarkdown over the 6-row drill', percentile95(samples), 1)
}

console.log(ok ? 'M189 bounty bench: all budgets ok' : 'M189 bounty bench: BUDGET FAIL')
if (!ok) process.exit(1)
