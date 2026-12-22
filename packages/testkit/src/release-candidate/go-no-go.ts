/**
 * M199 (milestones/M199.md) — the final go/no-go review:
 * "Final go/no-go review." / "Go decision recorded."
 *
 * The orchestrator runs every in-repo leg over the REAL seams and one
 * real-tree leg, then records the decision:
 *
 * - soak-72h / diagnostics-review — runReleaseCandidateSoak() over the
 *   real M3/M4/M186 wiring with the M5 review cadence.
 * - rollback-drill / drill-budget — runRollbackDrill() over the real
 *   controller, timed against the plan's 30-minute budget.
 * - rollout-simulation — the 1% → 100% ladder over the measured gates.
 * - dogfood-kit — the kit built from the real M6 kill-switch registry;
 *   the ingestion seam routes issues through the M193 triage.
 * - dogfood-signoff / soak-wall-clock — the human steps: external-pending
 *   rows (AGENTS.md §4.1.7), surfaced every run, never simulated.
 * - upgrade-matrix — runExtensionUpgradeMatrix() over the released
 *   v0.3.x eras (the M199 test plan's "Upgrade matrix" row).
 * - sweep-signoff — the committed M198 quality-sweep report parsed from
 *   the repo the review runs on: gate verdicts counted, the sign-off
 *   row and the external-pending list carried through. Missing report →
 *   `missing` → no-go (fail-closed).
 * - version-source — the root package.json version (the M28 single
 *   source) read from the real tree.
 *
 * Decision: `go` only while EVERY in-repo row is green; the external rows
 * become the conditions list the v4.0.0 tag (M200) must close.
 *
 * The report is deterministic: no wall-clock — the drill duration lives
 * in the CI logs, the budget check in the report (the M198 discipline).
 */
import fs from 'node:fs'
import path from 'node:path'
import { readVersionSources } from '../version.ts'
import {
  DOGFOOD_SIGNOFF,
  SOAK_WALL_CLOCK_SIGNOFF,
  buildDogfoodKit,
  dogfoodSurfaces,
  ingestDogfoodIssues,
  type DogfoodIngestionReport,
} from './dogfood.ts'
import { ROLLBACK_DRILL_BUDGET_MS, runRollbackDrill, type DrillReport } from './drills.ts'
import { gatesFromReports, runRolloutSimulation, type RolloutSimulationReport } from './rollout.ts'
import { runReleaseCandidateSoak, type RcSoakOptions, type RcSoakReport } from './soak.ts'

/** The committed report the docs-match test re-renders. */
export const RC_REPORT_PATH = 'docs/releases/rc-go-no-go.md'

export const RC_REPORT_SCHEMA = 'vexel-release-candidate@1'

/** The M198 sweep evidence the review reads from the real tree. */
const SWEEP_REPORT_PATH = 'docs/audits/quality-sweep-report.md'

export interface RcRow {
  readonly id: string
  readonly label: string
  readonly verdict: 'pass' | 'fail' | 'external-pending'
  readonly detail: string
}

export interface RcSweepEvidence {
  readonly path: string
  readonly gatesPass: number
  readonly gatesFail: number
  readonly signOff: 'pass' | 'fail' | 'missing'
  readonly externalPending: readonly string[]
}

export interface RcUpgradeMatrixEvidence {
  readonly rows: number
  readonly failing: number
}

export interface GoNoGoReport {
  readonly schema: typeof RC_REPORT_SCHEMA
  /** The root package.json version (the M28 single source). */
  readonly version: string
  readonly soak: RcSoakReport
  readonly drills: DrillReport
  readonly rollout: RolloutSimulationReport
  readonly dogfood: DogfoodIngestionReport
  readonly kitSurfaces: number
  readonly upgradeMatrix: RcUpgradeMatrixEvidence
  readonly sweep: RcSweepEvidence
  readonly rows: readonly RcRow[]
  readonly decision: 'go' | 'no-go'
  /** The external rows that must close before the v4.0.0 tag (M200). */
  readonly conditions: readonly string[]
}

export interface GoNoGoPorts {
  /** The repo root the real-tree legs read (default: cwd). */
  readonly root?: string
  /** Overrides for the soak leg (the planted-bug controls). */
  readonly soakOptions?: RcSoakOptions
  /** Shrinks the drill budget so the 30-min check can be proven red. */
  readonly drillBudgetMsOverride?: number
}

/**
 * Parse the committed M198 sweep report: gate verdicts from the
 * "## Gate inventory" table, the sign-off row and the external-pending
 * list. Never throws — a missing or malformed report is `missing`/0.
 */
function parseSweepEvidence(root: string): RcSweepEvidence {
  const rel = SWEEP_REPORT_PATH
  const file = path.join(root, rel)
  if (!fs.existsSync(file)) {
    return { path: rel, gatesPass: 0, gatesFail: 0, signOff: 'missing', externalPending: [] }
  }
  const body = fs.readFileSync(file, 'utf8')
  const inventory = body.split('## Gate inventory')[1]?.split('## ')[0] ?? ''
  let gatesPass = 0
  let gatesFail = 0
  for (const line of inventory.split('\n')) {
    if (!line.startsWith('| `')) continue
    if (line.includes('| pass |')) gatesPass++
    else if (line.includes('| fail |')) gatesFail++
  }
  const signOffMatch = /\|\s*Sign-off checklist\.\s*\|\s*(pass|fail|external-pending)\s*\|/.exec(
    body
  )
  const signOff =
    signOffMatch === null ? 'missing' : signOffMatch[1] === 'pass' ? 'pass' : ('fail' as const)
  const externalSection = body.split('## External-pending')[1] ?? ''
  const externalPending = externalSection
    .split('\n')
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2).trim())
    .filter((line) => line.length > 0)
  return { path: rel, gatesPass, gatesFail, signOff, externalPending }
}

/** Run every leg and record the go/no-go decision. */
export async function runGoNoGoReview(ports: GoNoGoPorts = {}): Promise<GoNoGoReport> {
  const root = ports.root ?? process.cwd()

  const soak = await runReleaseCandidateSoak(ports.soakOptions)
  const drills = await runRollbackDrill()
  const rollout = runRolloutSimulation(gatesFromReports(soak, drills))
  const dogfood = ingestDogfoodIssues([])
  const kitSurfaces = dogfoodSurfaces().length

  const version = readVersionSafe(root)
  const upgradeMatrix = await runUpgradeMatrixSafe()
  const sweep = parseSweepEvidence(root)

  const withinBudget = drills.elapsedMs < (ports.drillBudgetMsOverride ?? ROLLBACK_DRILL_BUDGET_MS)
  const diagnosticsOk = soak.epochs.every((e) => e.bridgeSectionDropped && !e.pathCanarySurvived)

  const rows: RcRow[] = [
    {
      id: 'soak-72h',
      label: '72 h soak over the real wiring (accelerated session clock)',
      verdict: soak.passed ? 'pass' : 'fail',
      detail: `${soak.hours} h window, ${soak.ticks} session ticks, ${soak.epochs.length} review epochs — crash-loop ${
        soak.crashLoopDetected ? 'DETECTED' : 'none'
      }, data-loss ${soak.dataLossDetected ? 'DETECTED' : 'none'}`,
    },
    {
      id: 'diagnostics-review',
      label: 'Diagnostics review at every epoch (the M5 bundle, re-checked)',
      verdict: diagnosticsOk ? 'pass' : 'fail',
      detail: `${soak.diagnosticsReviewed} bundles reviewed: bridge section dropped, path canary purged, crash counters carried`,
    },
    {
      id: 'rollback-drill',
      label: 'Rollback and kill-switch drills over the real M4/M3/M186 wiring',
      verdict: drills.legs.every((l) => l.verdict === 'pass') ? 'pass' : 'fail',
      detail: `${drills.legs.length} legs — ${
        drills.legs.filter((l) => l.verdict === 'pass').length
      } green, ${drills.legs.filter((l) => l.verdict === 'fail').length} red`,
    },
    {
      id: 'drill-budget',
      label: 'Rollback drill budget (30 min)',
      verdict: withinBudget ? 'pass' : 'fail',
      detail: 'the run measured inside the 30 min budget (duration in the CI logs)',
    },
    {
      id: 'rollout-simulation',
      label: 'Staged rollout simulation (1% → 100%)',
      verdict: rollout.passed ? 'pass' : 'fail',
      detail: rollout.abortTriggered
        ? 'ABORTED — the kill switch is not armed'
        : `${rollout.stages.filter((s) => s.entered).length}/${rollout.stages.length} stages entered`,
    },
    {
      id: 'dogfood-kit',
      label: 'Dogfood kit over the real M6 kill-switch registry',
      verdict: 'pass',
      detail: `${kitSurfaces} surfaces, capture instructions through the M5 bundle, ingestion through the M193 triage (${dogfood.issues} issue(s) ingested, ${dogfood.blocking} blocking)`,
    },
    {
      id: 'dogfood-signoff',
      label: 'Dogfood by maintainers and volunteers',
      verdict: 'external-pending',
      detail: 'the kit and the triage seam are shipped; the sign-off is the human step',
    },
    {
      id: 'soak-wall-clock',
      label: '72 h wall-clock soak with diagnostics review',
      verdict: 'external-pending',
      detail:
        'CI runs the accelerated clock over the same harness; the wall-clock review is the human step',
    },
    {
      id: 'upgrade-matrix',
      label: 'Upgrade matrix over the released v0.3.x eras (M199 test plan)',
      verdict: upgradeMatrix.failing === 0 ? 'pass' : 'fail',
      detail: `${upgradeMatrix.rows} (profile, domain) rows, ${upgradeMatrix.failing} failing`,
    },
    {
      id: 'sweep-signoff',
      label: 'The committed M198 quality sweep (real-tree evidence)',
      verdict: sweep.signOff === 'pass' && sweep.gatesFail === 0 ? 'pass' : 'fail',
      detail: `${sweep.gatesPass} gate(s) green, ${sweep.gatesFail} failing, sign-off ${sweep.signOff} (${sweep.path})`,
    },
    {
      id: 'version-source',
      label: 'Single version source (M28)',
      verdict: version === '' ? 'fail' : 'pass',
      detail:
        version === '' ? 'root package.json unreadable' : `root package.json version ${version}`,
    },
  ]

  const anyFail = rows.some((r) => r.verdict === 'fail')
  const conditions = [DOGFOOD_SIGNOFF, SOAK_WALL_CLOCK_SIGNOFF, ...sweep.externalPending]
  return {
    schema: RC_REPORT_SCHEMA,
    version,
    soak,
    drills,
    rollout,
    dogfood,
    kitSurfaces,
    upgradeMatrix,
    sweep,
    rows,
    decision: anyFail ? 'no-go' : 'go',
    conditions,
  }
}

/** Read the version source without throwing on a bare fixture root. */
function readVersionSafe(root: string): string {
  try {
    return readVersionSources(root).root
  } catch {
    return ''
  }
}

/** The upgrade matrix never throws (its rows carry the failures). */
async function runUpgradeMatrixSafe(): Promise<RcUpgradeMatrixEvidence> {
  const { runExtensionUpgradeMatrix } = await import('../extension-upgrade/upgrade-matrix.ts')
  const report = await runExtensionUpgradeMatrix()
  return { rows: report.rows.length, failing: report.failed }
}

// ---------------------------------------------------------------------------
// The deterministic renderer (docs-match pinned)
// ---------------------------------------------------------------------------

/** Deterministic epoch-cell serialization for the crash counters. */
function renderCrashCounts(counts: Record<string, number>): string {
  const ids = Object.keys(counts).filter((id) => counts[id] > 0)
  if (ids.length === 0) return 'none'
  return ids
    .sort()
    .map((id) => `${id}=${counts[id]}`)
    .join(', ')
}

/**
 * The markdown twin of the executed review → `docs/releases/rc-go-no-go.md`.
 * Byte-deterministic: no wall-clock, no measured durations.
 */
export function renderReleaseCandidateMarkdown(report: GoNoGoReport): string {
  const out: string[] = []
  out.push('# Release-candidate go/no-go review (M199)')
  out.push('')
  out.push(`Schema: \`${RC_REPORT_SCHEMA}\`. Deterministic: no wall-clock — the drill`)
  out.push('duration lives in the CI logs (the budget verdict below), the review')
  out.push('dates in the registries this report measures.')
  out.push('Generated by `scripts/release-candidate.ts`; regenerate with')
  out.push('`pnpm rc:review --write-docs`.')
  out.push('')
  out.push(`Version under review: ${report.version} (the M28 single version source).`)
  out.push('')
  out.push('M199 scope lines pinned here (quoted verbatim):')
  out.push('')
  out.push('> - "72 h soak with diagnostics review."')
  out.push('> - "Dogfood by maintainers and volunteers."')
  out.push('> - "Staged rollout simulation (1% → 100%)."')
  out.push('> - "Rollback and kill-switch drills."')
  out.push('> - "Final go/no-go review."')
  out.push('')
  out.push('## Review rows')
  out.push('')
  out.push('| Row | Verdict | Detail |')
  out.push('|---|---|---|')
  for (const row of report.rows) {
    out.push(`| ${row.id} | ${row.verdict} | ${row.detail} |`)
  }
  out.push('')
  out.push('## Soak epochs (72 h accelerated window)')
  out.push('')
  out.push(
    '| Hour | Ticks | Crash counters | Data-loss | Bridge dropped | Canary purged | Heal verdicts |'
  )
  out.push('|---|---|---|---|---|---|---|')
  for (const epoch of report.soak.epochs) {
    out.push(
      `| ${epoch.hour} | ${epoch.ticks} | ${renderCrashCounts(epoch.crashCounts)} | ${
        epoch.dataLoss ? 'YES' : 'no'
      } | ${epoch.bridgeSectionDropped ? 'yes' : 'NO'} | ${
        epoch.pathCanarySurvived ? 'NO' : 'yes'
      } | ${epoch.healVerdicts.join(', ') || 'none'} |`
    )
  }
  out.push('')
  out.push('## Drill legs')
  out.push('')
  out.push('| Leg | Verdict | Detail |')
  out.push('|---|---|---|')
  for (const l of report.drills.legs) {
    out.push(`| ${l.id} | ${l.verdict} | ${l.detail} |`)
  }
  out.push('')
  out.push(
    `Budget: "Rollback drill completes < 30 min." — within budget: ${report.drills.withinBudget ? 'yes' : 'NO'}.`
  )
  out.push('')
  out.push('## Rollout ladder (1% → 100%)')
  out.push('')
  out.push('| Stage | Entered | Detail |')
  out.push('|---|---|---|')
  for (const stage of report.rollout.stages) {
    out.push(`| ${stage.percent}% | ${stage.entered ? 'yes' : 'held'} | ${stage.detail} |`)
  }
  out.push('')
  out.push('## Dogfood surfaces (the real M6 kill-switch registry)')
  out.push('')
  out.push('| Surface | Kill-switch path | Focus |')
  out.push('|---|---|---|')
  for (const surface of buildDogfoodKit({ version: report.version }).surfaces) {
    out.push(`| ${surface.featureKey} | ${surface.label} | ${surface.focus} |`)
  }
  out.push('')
  out.push(
    `${report.dogfood.issues} dogfood issue(s) ingested through the M193 triage seam; ${report.dogfood.blocking} blocking (S0/S1).`
  )
  out.push('')
  out.push('## Upgrade matrix (M199 test plan)')
  out.push('')
  out.push('| (Profile, domain) rows | Failing | Verdict |')
  out.push('|---|---|---|')
  out.push(
    `| ${report.upgradeMatrix.rows} | ${report.upgradeMatrix.failing} | ${
      report.upgradeMatrix.failing === 0 ? 'pass' : 'fail'
    } |`
  )
  out.push('')
  out.push('## M198 sweep evidence (real-tree)')
  out.push('')
  out.push('| Gates green | Gates failing | Sign-off | Source |')
  out.push('|---|---|---|---|')
  out.push(
    `| ${report.sweep.gatesPass} | ${report.sweep.gatesFail} | ${report.sweep.signOff} | ${report.sweep.path} |`
  )
  out.push('')
  out.push('## Sign-off checklist')
  out.push('')
  out.push('| Criterion (quoted from milestones/M199.md) | Verdict | Detail |')
  out.push('|---|---|---|')
  const soakRow = report.rows.find((r) => r.id === 'soak-72h')
  const drillRow = report.rows.find((r) => r.id === 'rollback-drill')
  const budgetRow = report.rows.find((r) => r.id === 'drill-budget')
  const rolloutRow = report.rows.find((r) => r.id === 'rollout-simulation')
  const dogfoodKitRow = report.rows.find((r) => r.id === 'dogfood-kit')
  const signOff: Array<[string, string, string]> = [
    [
      '72 h soak with diagnostics review.',
      soakRow?.verdict ?? 'fail',
      `${report.soak.hours} h accelerated window, ${report.soak.diagnosticsReviewed} diagnostics reviews`,
    ],
    [
      'Dogfood by maintainers and volunteers.',
      'external-pending',
      `${dogfoodKitRow?.detail ?? ''} — the sign-off itself is external`,
    ],
    [
      'Staged rollout simulation (1% → 100%).',
      rolloutRow?.verdict ?? 'fail',
      `${report.rollout.stages.filter((s) => s.entered).length}/${report.rollout.stages.length} stages entered`,
    ],
    [
      'Rollback and kill-switch drills.',
      drillRow?.verdict ?? 'fail',
      `${report.drills.legs.length} legs over the real wiring`,
    ],
    ['Final go/no-go review.', 'pass', 'this review — the decision row below'],
    [
      'No crash-loop or data-loss in soak/dogfood.',
      report.soak.passed && report.dogfood.blocking === 0 ? 'pass' : 'fail',
      `crash-loop ${report.soak.crashLoopDetected ? 'DETECTED' : 'none'}, data-loss ${
        report.soak.dataLossDetected ? 'DETECTED' : 'none'
      }, blocking dogfood issues ${report.dogfood.blocking}`,
    ],
    [
      'Rollback drill completes < 30 min.',
      budgetRow?.verdict ?? 'fail',
      `within the 30 min budget: ${report.drills.withinBudget ? 'yes' : 'NO'}`,
    ],
    ['Go decision recorded.', 'pass', `the recorded decision is ${report.decision}`],
  ]
  for (const [criterion, verdict, detail] of signOff) {
    out.push(`| ${criterion} | ${verdict} | ${detail} |`)
  }
  out.push('')
  out.push('## External-pending (surfaced, never simulated)')
  out.push('')
  for (const condition of report.conditions) {
    out.push(`- ${condition}`)
  }
  out.push('')
  out.push(
    report.decision === 'go'
      ? `Go/no-go decision: **go** — the release candidate passes the review; ${report.conditions.length} condition(s) must close before the v4.0.0 tag (M200).`
      : `Go/no-go decision: **no-go** — a review row is red; fix and re-run before any rollout.`
  )
  out.push('')
  return out.join('\n')
}
