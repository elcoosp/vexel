/**
 * M200 (milestones/M200.md) — executing the staged rollout with
 * volunteer monitoring:
 *
 *   "Execute staged rollout and monitor local-diagnostic reports from
 *    volunteers."
 *
 * M199 rehearsed the ladder (runRolloutSimulation gated on the measured
 * soak + drill verdicts); M200 EXECUTES it: the ladder consumes the
 * committed go record (`docs/releases/rc-go-no-go.md`) as its
 * precondition and, at every stage, monitors the volunteer
 * local-diagnostic reports through the REAL seams —
 *
 *   - the M5 DiagnosticsBundle crash counters (a non-zero counter is a
 *     crash signal, never a vibe), and
 *   - the M193 triage engine (classifyIssue → severityFor): a report
 *     that triages critical or high blocks the stage exactly like an
 *     S0/S1 blocks the dogfood ingestion.
 *
 * A stage promotes only while every report monitored at that stage is
 * green; a red report ROLLS THE LADDER BACK to 0% and every later
 * stage answers `not entered — the ladder rolled back from N%`. The
 * one blind spot a rollout may never run with — a stage with no
 * monitored report — is a hold with the stage named, never a silent
 * promotion. The external half of the row (the wall-clock volunteer
 * cohort itself) is the conditions list carried from the go record:
 * surfaced every run, never simulated.
 *
 * Pure decision over parsed artifacts and the real triage rules — the
 * orchestrator (ga-release.ts) wires the tree, the unit suite drives
 * the planted-bug controls through the same entry point.
 */
import fs from 'node:fs'
import path from 'node:path'
import { classifyIssue, severityFor, type TriageIssue } from '../support/triage.ts'
import { RC_REPORT_PATH } from '../release-candidate/go-no-go.ts'

/** The plan-pinned execution ladder (the M199 simulation stages). */
export const GA_ROLLOUT_STAGES = [1, 5, 25, 50, 100] as const

export type GaStagePercent = (typeof GA_ROLLOUT_STAGES)[number]

/** One volunteer local-diagnostic report, monitored at one stage. */
export interface VolunteerReport {
  readonly id: string
  /** The ladder stage the report arrived at. */
  readonly stage: GaStagePercent
  /** The volunteer's free-text summary (the M193 triage input). */
  readonly summary: string
  /** The M5 DiagnosticsBundle crash counters, verbatim. */
  readonly crashCounts: Readonly<Record<string, number>>
}

/** The committed M199 record the ladder consumes as its precondition. */
export interface RcGoRecord {
  readonly path: string
  readonly decision: 'go' | 'no-go' | 'missing'
  /** The external rows the record carries (surfaced, never simulated). */
  readonly conditions: readonly string[]
}

/** One monitored report: the verdict and the signals that produced it. */
export interface MonitoringRow {
  readonly reportId: string
  readonly stage: GaStagePercent
  readonly verdict: 'green' | 'red'
  /** Empty for green; every red signal names its source. */
  readonly signals: readonly string[]
}

export interface GaRolloutStage {
  readonly percent: GaStagePercent
  readonly entered: boolean
  readonly detail: string
}

export interface GaRolloutReport {
  readonly record: RcGoRecord
  readonly monitoring: readonly MonitoringRow[]
  readonly stages: readonly GaRolloutStage[]
  readonly rolledBack: boolean
  /** The stage the ladder rolled back from (undefined while green). */
  readonly rolledBackFrom?: GaStagePercent
  readonly passed: boolean
  /** The go record's conditions, carried onto the GA record. */
  readonly conditions: readonly string[]
}

/**
 * Parse the committed M199 go record: the decision line and the
 * external-pending list. Never throws — a missing or malformed record
 * answers `missing` and the ladder holds.
 */
export function parseRcGoRecord(root: string): RcGoRecord {
  const rel = RC_REPORT_PATH
  const file = path.join(root, rel)
  if (!fs.existsSync(file)) {
    return { path: rel, decision: 'missing', conditions: [] }
  }
  const body = fs.readFileSync(file, 'utf8')
  const decisionMatch = /Go\/no-go decision: \*\*(go|no-go)\*\*/.exec(body)
  const decision = decisionMatch === null ? 'missing' : (decisionMatch[1] as 'go' | 'no-go')
  const externalSection = body.split('## External-pending')[1] ?? ''
  const conditions = externalSection
    .split('\n')
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2).trim())
    .filter((line) => line.length > 0)
  return { path: rel, decision, conditions }
}

/**
 * Monitor one volunteer report through the real seams: the M5 crash
 * counters and the M193 triage severity. Green means — no counter
 * non-zero, the summary triages normal.
 */
export function monitorVolunteerReport(report: VolunteerReport): MonitoringRow {
  const signals: string[] = []
  for (const [key, count] of Object.entries(report.crashCounts)) {
    if (count > 0) signals.push(`crash-counter:${key}=${String(count)}`)
  }
  const issue: TriageIssue = {
    id: report.id,
    title: report.summary,
    body: `stage=${String(report.stage)}%`,
    createdAt: report.stage,
  }
  const severity = severityFor(issue)
  if (severity === 'critical' || severity === 'high') {
    signals.push(`severity:${severity} (labels: ${classifyIssue(issue).join(', ')})`)
  }
  return {
    reportId: report.id,
    stage: report.stage,
    verdict: signals.length === 0 ? 'green' : 'red',
    signals,
  }
}

/**
 * Execute the staged rollout over the committed go record and the
 * monitored volunteer reports. The ladder never runs without its
 * precondition (the go record) and never promotes past a red signal.
 */
export function runGaRollout(ports: {
  root: string
  reports: readonly VolunteerReport[]
}): GaRolloutReport {
  const record = parseRcGoRecord(ports.root)
  const monitoring = ports.reports.map(monitorVolunteerReport)

  const recordOk = record.decision === 'go'
  let rolledBack = false
  let rolledBackFrom: GaStagePercent | undefined
  const stages: GaRolloutStage[] = GA_ROLLOUT_STAGES.map((percent) => {
    if (!recordOk) {
      return {
        percent,
        entered: false,
        detail: `held — the go/no-go record (${record.path}) is ${record.decision}; the RC gate is the rollout's precondition`,
      }
    }
    if (rolledBack) {
      return {
        percent,
        entered: false,
        detail: `not entered — the ladder rolled back from ${String(rolledBackFrom)}%`,
      }
    }
    const atStage = monitoring.filter((row) => row.stage === percent)
    if (atStage.length === 0) {
      return {
        percent,
        entered: false,
        detail: `held — no volunteer report monitored at ${String(percent)}% (a blind spot never promotes)`,
      }
    }
    const red = atStage.filter((row) => row.verdict === 'red')
    if (red.length > 0) {
      rolledBack = true
      rolledBackFrom = percent
      return {
        percent,
        entered: false,
        detail: `rolled back from ${String(percent)}% — red report(s) ${red.map((r) => r.reportId).join(', ')}: ${red
          .flatMap((r) => r.signals)
          .join('; ')}`,
      }
    }
    return {
      percent,
      entered: true,
      detail: `entered — ${String(atStage.length)} report(s) monitored, all green`,
    }
  })

  return {
    record,
    monitoring,
    stages,
    rolledBack,
    rolledBackFrom,
    passed: recordOk && !rolledBack && stages.every((s) => s.entered),
    conditions: record.conditions,
  }
}
