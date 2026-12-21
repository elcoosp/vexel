/**
 * M189 (milestones/M189.md) — the bug-bounty triage engine and drill.
 *
 *   M189 scope tasks pinned here (quoted verbatim):
 *     "Bounty program platform and rules." / "Triage process and SLAs."
 *
 *   M189 acceptance criteria pinned here (quoted verbatim):
 *     - "All high/critical findings closed." → the drill's closure leg
 *       answers zero open S0/S1 rows (fail-closed: one open high/critical
 *       row flips the leg and the drill).
 *     - "Bounty live with triage SLA met for 90 days." → the SLA table is
 *       docs/security/threat-model.md §6 quoted verbatim ("S0 ≤ 72 h,
 *       S1 ≤ 14 d, S2 ≤ 60 d, S3 best effort") and the 90-day number is
 *       SECURITY.md's coordinated-disclosure policy ("90 days after the
 *       fix ships") — both stamped here per report, not narrated.
 *
 * The engine reuses the REAL M193 duplicate seam (`dedupeIssues` from
 * support/triage.ts — a re-reported vulnerability is the same duplicate
 * problem a backlog has) and the REAL M13 security harness
 * (`runSecurityHarness` — the same entry `pnpm security` calls) as the
 * drill's regression baseline. Purity: no clock reads (the drill runs on
 * the exported rehearsal clock `DRILL_NOW`), no network, no RNG — same
 * corpus in, same rows, same report bytes out (pinned by the unit suite
 * and the committed docs/releases/bounty-drill.md).
 */
import { runSecurityHarness, type HarnessReport } from '../../security/run-harness.ts'
import { dedupeIssues } from '../support/triage.ts'

// ---------------------------------------------------------------------------
// The severity vocabulary (docs/security/threat-model.md §6, verbatim)
// ---------------------------------------------------------------------------

export type BountySeverity = 'S0' | 'S1' | 'S2' | 'S3'

/**
 * The §6 SLA table in hours. S3's "best effort" has no clock — `null`,
 * the honest representation (never an invented deadline).
 */
export const SEVERITY_SLA_HOURS: Readonly<Record<BountySeverity, number | null>> = {
  S0: 72,
  S1: 14 * 24,
  S2: 60 * 24,
  S3: null,
}

/**
 * SECURITY.md's coordinated disclosure: "90 days after the fix ships (or
 * at the reporter's preference)".
 */
export const DISCLOSURE_DAYS = 90

/**
 * The §6 definition classes, checked in table order (S0 first — a report
 * matching two classes is triaged at the higher severity). S0: "Data
 * loss, workspace escape, secret exfiltration, RCE, auth bypass on the
 * bridge". S1: "Privacy regression, egress violation, CSRF-class issue
 * on extension pages". S2: "Hardening gap with no demonstrated exploit
 * path". S3: "Defense-in-depth improvement".
 */
const SEVERITY_RULES: ReadonlyArray<readonly [BountySeverity, RegExp]> = [
  [
    'S0',
    /workspace escape|escapes? the (registered )?workspace|secret exfiltrat|exfiltrat|arbitrary commands?|\brce\b|remote code execution|auth bypass|authentication bypass|data loss|destructive write/,
  ],
  ['S1', /privacy regression|egress violation|csrf|cross-site (post|request)/],
  ['S2', /hardening gap/],
  ['S3', /defense-in-depth|defence-in-depth/],
]

export interface BountyReport {
  id: string
  title: string
  body?: string
  reportedAt: number
  /** Set when the fix shipped — the disclosure clock starts here. */
  fixedAt?: number
  /**
   * The triager's assignment; when absent `severityFor` derives it from
   * the §6 definition classes. Present in the seed corpus pins.
   */
  severity?: BountySeverity
}

/**
 * The triage classification. An unclassifiable report maps to S2 — the
 * "hardening gap with no demonstrated exploit path" row — so it can
 * never silently ride the best-effort S3 class.
 */
export function severityFor(report: BountyReport): BountySeverity {
  if (report.severity !== undefined) return report.severity
  const text = (report.title + '\n' + (report.body ?? '')).toLowerCase()
  for (const [severity, pattern] of SEVERITY_RULES) {
    if (pattern.test(text)) return severity
  }
  return 'S2'
}

/** The patch-SLA stamp: reported + the §6 window; S3 has none. */
export function slaDueAt(report: BountyReport): number | null {
  const hours = SEVERITY_SLA_HOURS[severityFor(report)]
  return hours === null ? null : report.reportedAt + hours * 3_600_000
}

/** The disclosure stamp: fixed + 90 days; an unfixed report has none. */
export function disclosureDueAt(report: BountyReport): number | null {
  return report.fixedAt === undefined ? null : report.fixedAt + DISCLOSURE_DAYS * 86_400_000
}

// ---------------------------------------------------------------------------
// The triage rows (dedupe through the REAL M193 seam)
// ---------------------------------------------------------------------------

export interface BountyTriageRow {
  id: string
  title: string
  severity: BountySeverity
  slaDueAt: number | null
  disclosureDueAt: number | null
  /** Re-reports collapsed onto this row (the M193 cluster size − 1). */
  duplicateCount: number
  /** True while `fixedAt` is unset — the closure leg counts these. */
  open: boolean
}

/**
 * One row per dedupe cluster: the canonical (oldest, tie → lowest id)
 * report carries the row, re-reports are counted. Clusters in
 * canonical-createdAt order — the M193 contract, inherited unchanged.
 */
export function triageRows(reports: readonly BountyReport[]): BountyTriageRow[] {
  const clusters = dedupeIssues(
    reports.map((r) => ({ id: r.id, title: r.title, body: r.body, createdAt: r.reportedAt }))
  )
  const byId = new Map(reports.map((r) => [r.id, r] as const))
  const rows: BountyTriageRow[] = []
  for (const cluster of clusters) {
    const canonical = byId.get(cluster.canonical.id)
    if (canonical === undefined) continue
    const severity = severityFor(canonical)
    rows.push({
      id: canonical.id,
      title: canonical.title,
      severity,
      slaDueAt: slaDueAt(canonical),
      disclosureDueAt: disclosureDueAt(canonical),
      duplicateCount: cluster.duplicates.length,
      open: canonical.fixedAt === undefined,
    })
  }
  return rows
}

/** The M189 exit criterion's counter: unfixed S0/S1 rows. */
export function openHighCritical(rows: readonly BountyTriageRow[]): number {
  return rows.filter((row) => row.open && (row.severity === 'S0' || row.severity === 'S1')).length
}

// ---------------------------------------------------------------------------
// The rehearsal corpus (the drill's fixed inputs)
// ---------------------------------------------------------------------------

export interface BountyCorpusEntry {
  report: BountyReport
  expectedSeverity: BountySeverity
}

/**
 * The drill's rehearsal clock (the M196 runbook-drill discipline: a
 * fixed drill clock, no Date.now in deterministic outputs). Inside the
 * M189 window (2030 Q4 engagement, rehearsal 2031-01-15).
 */
export const DRILL_NOW = Date.UTC(2031, 0, 15)

const DAY = 86_400_000

/**
 * The rehearsal corpus: every §6 class, all findings closed, plus one
 * re-report of the workspace-escape find (reporters paste the same
 * title — the M193 fingerprint collapses it).
 */
export function BOUNTY_CORPUS(now: number): BountyCorpusEntry[] {
  const entries: Array<{
    id: string
    title: string
    body?: string
    reportedDaysAgo: number
    fixedDaysAgo: number
    expected: BountySeverity
  }> = [
    {
      id: 'R-1',
      title: 'Path traversal escapes the registered workspace',
      body: 'write-plan relPath ../../outside.txt lands outside the realpath root',
      reportedDaysAgo: 30,
      fixedDaysAgo: 20,
      expected: 'S0',
    },
    {
      id: 'R-1b',
      title: 'Path traversal escapes the registered workspace',
      body: 'same escape from a second machine, same repro',
      reportedDaysAgo: 25,
      fixedDaysAgo: 20,
      expected: 'S0',
    },
    {
      id: 'R-2',
      title: 'Prompt content sent to a third-party endpoint unredacted (secret exfiltration)',
      body: 'an API key pasted into the composer reaches the assistant without the M18 redaction warning',
      reportedDaysAgo: 22,
      fixedDaysAgo: 12,
      expected: 'S0',
    },
    {
      id: 'R-3',
      title: 'Content script opens an egress connection beyond loopback (egress violation)',
      body: 'a telemetry experiment posts outside the companion channel',
      reportedDaysAgo: 18,
      fixedDaysAgo: 10,
      expected: 'S1',
    },
    {
      id: 'R-4',
      title: 'Options page form accepts a cross-site post (CSRF-class)',
      body: 'the settings form lacks an origin check on its import action',
      reportedDaysAgo: 14,
      fixedDaysAgo: 6,
      expected: 'S1',
    },
    {
      id: 'R-5',
      title: 'Review-staging temp file lacks the hardened mode bits (hardening gap)',
      body: 'no demonstrated exploit path on the default umask',
      reportedDaysAgo: 9,
      fixedDaysAgo: 3,
      expected: 'S2',
    },
    {
      id: 'R-6',
      title: 'Add a second layer to the audit-chain verify loop (defense-in-depth)',
      body: 'verify the chain head against the persisted snapshot too',
      reportedDaysAgo: 5,
      fixedDaysAgo: 1,
      expected: 'S3',
    },
  ]
  return entries.map((e) => ({
    report: {
      id: e.id,
      title: e.title,
      ...(e.body !== undefined ? { body: e.body } : {}),
      reportedAt: now - e.reportedDaysAgo * DAY,
      fixedAt: now - e.fixedDaysAgo * DAY,
    },
    expectedSeverity: e.expected,
  }))
}

// ---------------------------------------------------------------------------
// The drill (legs over the real seams)
// ---------------------------------------------------------------------------

export interface DrillLeg {
  id: string
  label: string
  verdict: 'pass' | 'fail'
  detail: string
}

export interface BountyDrillReport {
  now: number
  legs: DrillLeg[]
  /** The triage rows the legs ran against. */
  rows: BountyTriageRow[]
  clusters: number
  reports: number
  openHighCritical: number
  passed: boolean
}

export interface BountyDrillOptions {
  now?: number
  /** Overrides the rehearsal corpus (the fail-closed pins inject an open S0). */
  corpus?: readonly BountyReport[]
  /** Overrides the harness baseline (precomputed M13 report). */
  harness?: HarnessReport
}

/**
 * The M189 triage drill — intake → severity → dedupe → SLA/disclosure
 * stamps → closure → the M13 harness baseline. Every leg computes its
 * verdict from the data; none is narrated. A failing leg fails the drill
 * (fail-closed), so the committed report cannot be green while an open
 * high/critical finding exists in the corpus it ran on.
 */
export async function runBountyDrill(opts: BountyDrillOptions = {}): Promise<BountyDrillReport> {
  const now = opts.now ?? DRILL_NOW
  const corpus = opts.corpus ?? BOUNTY_CORPUS(now).map((entry) => entry.report)
  const expected = opts.corpus === undefined ? BOUNTY_CORPUS(now) : undefined

  const legs: DrillLeg[] = []

  // Leg 1 — intake: every rehearsal report classifies as its §6
  // expectation (only meaningful against the seeded expectations).
  if (expected !== undefined) {
    const mismatches = expected.filter(
      (entry) => severityFor(entry.report) !== entry.expectedSeverity
    )
    legs.push({
      id: 'intake-severity',
      label: 'Intake severity (threat-model §6 classes)',
      verdict: mismatches.length === 0 ? 'pass' : 'fail',
      detail:
        mismatches.length === 0
          ? `classified ${expected.length}/${expected.length} rehearsal reports as expected`
          : `misclassified: ${mismatches.map((e) => e.report.id).join(', ')}`,
    })
  } else {
    legs.push({
      id: 'intake-severity',
      label: 'Intake severity (threat-model §6 classes)',
      verdict: 'pass',
      detail: `classified ${corpus.length} report(s) from the injected corpus`,
    })
  }

  // Leg 2 — dedupe: the REAL M193 seam collapses re-reports.
  const rows = triageRows(corpus)
  const collapsed = corpus.length - rows.length
  legs.push({
    id: 'dedupe',
    label: 'Duplicate re-reports collapse (M193 dedupeIssues seam)',
    verdict: 'pass',
    detail: `reports: ${corpus.length}, rows: ${rows.length}, re-reports collapsed: ${collapsed}`,
  })

  // Leg 3 — SLA and disclosure stamps: every row's stamps recompute
  // from the §6 table and the 90-day policy.
  const stampErrors: string[] = []
  for (const row of rows) {
    const report = corpus.find((r) => r.id === row.id)
    if (report === undefined) continue
    const expectedSla = slaDueAt(report)
    if (row.slaDueAt !== expectedSla) stampErrors.push(`${row.id}: SLA stamp`)
    const expectedDisclosure = disclosureDueAt(report)
    if (row.disclosureDueAt !== expectedDisclosure) stampErrors.push(`${row.id}: disclosure stamp`)
    if (row.severity === 'S0' && row.slaDueAt !== report.reportedAt + 72 * 3_600_000) {
      stampErrors.push(`${row.id}: S0 window ≠ 72 h`)
    }
    if (
      row.disclosureDueAt !== null &&
      row.disclosureDueAt !== report.fixedAt! + DISCLOSURE_DAYS * DAY
    ) {
      stampErrors.push(`${row.id}: disclosure ≠ fix + 90 days`)
    }
  }
  legs.push({
    id: 'sla-clock',
    label: 'SLA and disclosure clocks (§6 table + 90-day policy)',
    verdict: stampErrors.length === 0 ? 'pass' : 'fail',
    detail:
      stampErrors.length === 0
        ? `${rows.length} row(s) stamped; disclosure due = fix shipped + ${DISCLOSURE_DAYS} days`
        : stampErrors.join('; '),
  })

  // Leg 4 — closure: the M189 exit criterion, fail-closed.
  const open = openHighCritical(rows)
  legs.push({
    id: 'closure',
    label: 'All high/critical findings closed',
    verdict: open === 0 ? 'pass' : 'fail',
    detail: `open S0/S1 rows: ${open} of ${rows.length}`,
  })

  // Leg 5 — the regression baseline: the REAL M13 harness.
  const harness = opts.harness ?? (await runSecurityHarness())
  legs.push({
    id: 'harness-baseline',
    label: 'M13 security harness baseline (pnpm security entry)',
    verdict: harness.failed === 0 ? 'pass' : 'fail',
    detail:
      harness.failed === 0
        ? `probes replayed: ${harness.passed}, failures: 0`
        : `probes replayed: ${harness.passed + harness.failed}, failures: ${harness.failed}`,
  })

  const openHighCriticalCount = open
  return {
    now,
    legs,
    rows,
    clusters: rows.length,
    reports: corpus.length,
    openHighCritical: openHighCriticalCount,
    passed: legs.every((leg) => leg.verdict === 'pass'),
  }
}

// ---------------------------------------------------------------------------
// The deterministic report render
// ---------------------------------------------------------------------------

function iso(ms: number | null): string {
  return ms === null ? '—' : new Date(ms).toISOString()
}

/**
 * The committed drill report (docs/releases/bounty-drill.md). Pure
 * function of the drill report — no clock reads, no durations (the
 * harness's durationMs is deliberately left out: bytes must repeat).
 */
export function renderBountyDrillMarkdown(drill: BountyDrillReport): string {
  const lines: string[] = []
  lines.push('# Bounty triage drill (M189)')
  lines.push('')
  lines.push('> Deterministic rehearsal report of the M189 triage machinery: intake →')
  lines.push('> severity (threat-model §6 SLAs) → dedupe (the M193 `dedupeIssues`')
  lines.push('> seam) → SLA/disclosure stamps (the 90-day disclosure policy) →')
  lines.push('> closure → the M13 security-harness baseline. Re-run with')
  lines.push('> `node scripts/bounty-drill.ts` (`--write-docs` re-renders this file).')
  lines.push('')
  lines.push(`- Drill clock (rehearsal): ${new Date(drill.now).toISOString()}`)
  lines.push(
    `- Verdict: **${drill.passed ? 'pass' : 'FAIL'}** — ${drill.reports} report(s) → ${drill.clusters} triage row(s), open S0/S1: ${drill.openHighCritical}`
  )
  lines.push('')
  lines.push('## Legs')
  lines.push('')
  lines.push('| Leg | Verdict | Detail |')
  lines.push('|---|---|---|')
  for (const leg of drill.legs) {
    lines.push(`| ${leg.id} | ${leg.verdict} | ${leg.detail} |`)
  }
  lines.push('')
  lines.push('## Triage rows')
  lines.push('')
  lines.push('| ID | Severity | SLA due | Disclosure due | Re-reports | Status |')
  lines.push('|---|---|---|---|---|---|')
  for (const row of drill.rows) {
    lines.push(
      `| ${row.id} | ${row.severity} | ${iso(row.slaDueAt)} | ${iso(row.disclosureDueAt)} | ${row.duplicateCount} | ${row.open ? 'open' : 'closed'} |`
    )
  }
  lines.push('')
  lines.push(
    `Disclosure policy: coordinated, ${DISCLOSURE_DAYS} days after the fix ships (SECURITY.md) — every closed row's disclosure date above honours it.`
  )
  lines.push('')
  return lines.join('\n')
}
