/**
 * M200 (milestones/M200.md) — the GA release orchestrator: the last row
 * of the 2027–2030 plan, executed fail-closed.
 *
 *   Goal: "Ship v4.0 GA with staged rollout, publish the retrospective
 *   and seed the next-horizon RFC backlog for 2031+."
 *
 * One pass over the real tree runs every noun of the row and records
 * the result in `docs/releases/v4.0.0-rollout.md` (schema
 * vexel-ga-release@1):
 *
 *   - the staged rollout EXECUTED over the committed M199 go record,
 *     with the volunteer local-diagnostic reports monitored through the
 *     M5 crash counters and the M193 triage (rollout.ts),
 *   - the release notes + benchmark evidence rendered from the real
 *     changeset tree and the perf-lab report (release-notes.ts →
 *     docs/releases/v4.0.0-notes.md),
 *   - the retrospective computed from the milestone files, the M0
 *     ledger and the M198 sweep (retrospective.ts →
 *     docs/releases/v4.0.0-retrospective.md),
 *   - the next-horizon RFC backlog opened through the REAL M192 engine
 *     (next-horizon.ts → docs/governance/rfc/rfc-0002…0004),
 *   - the roadmap state archived beside the docs-site snapshots
 *     (archive.ts → docs/site-archives/roadmap-4.0.0.json).
 *
 * `released` requires every in-repo row green — a red signal, a stale
 * doc or an invalid RFC blocks the record (exit 1 from the CLI). The
 * rows only humans can answer (the wall-clock volunteer cohort, the
 * tag push, the store refresh) are the conditions list: surfaced every
 * run, never simulated.
 */
import fs from 'node:fs'
import path from 'node:path'
import { readVersionSources } from '../version.ts'
import { buildRoadmapArchive, ROADMAP_ARCHIVE_PATH } from './archive.ts'
import { NEXT_HORIZON_RFC_PATHS, openNextHorizonRfcs } from './next-horizon.ts'
import { buildGaReleaseNotes, GA_NOTES_PATH } from './release-notes.ts'
import { buildGaRetrospective, GA_RETRO_PATH } from './retrospective.ts'
import { runGaRollout, type GaRolloutReport, type VolunteerReport } from './rollout.ts'

/** The committed GA record the docs-match test re-renders. */
export const GA_RECORD_PATH = 'docs/releases/v4.0.0-rollout.md'

export const GA_RELEASE_SCHEMA = 'vexel-ga-release@1'

export interface GaRow {
  readonly id: string
  readonly label: string
  readonly verdict: 'pass' | 'fail' | 'external-pending'
  readonly detail: string
}

export interface GaReleaseReport {
  readonly schema: typeof GA_RELEASE_SCHEMA
  /** The root package.json version (the M28 single source). */
  readonly version: string
  readonly rollout: GaRolloutReport
  readonly rfcsOk: boolean
  readonly rfcPaths: readonly string[]
  readonly rfcBoard: string
  readonly rows: readonly GaRow[]
  readonly decision: 'released' | 'blocked'
  /** The rows only humans can close (carried from the go record). */
  readonly conditions: readonly string[]
  /** The committed artifacts this record owns (rendered by --write-docs). */
  readonly artifacts: readonly string[]
}

export interface GaReleasePorts {
  /** The repo root every leg reads (default: cwd). */
  readonly root?: string
  /** The volunteer reports the rollout monitors this run. */
  readonly reports: readonly VolunteerReport[]
}

/** Run every leg and record the decision. */
export async function runGaRelease(ports: GaReleasePorts): Promise<GaReleaseReport> {
  const root = ports.root ?? process.cwd()

  const rollout = runGaRollout({ root, reports: ports.reports })
  const horizon = openNextHorizonRfcs(root)

  let version = ''
  try {
    version = readVersionSources(root).root
  } catch {
    version = ''
  }

  const notesOk = existsAndMatches(root, GA_NOTES_PATH, buildGaReleaseNotes(root))
  const retroOk = existsAndMatches(root, GA_RETRO_PATH, buildGaRetrospective(root))
  const archiveOk = existsAndMatches(root, ROADMAP_ARCHIVE_PATH, buildRoadmapArchive(root))

  const rows: GaRow[] = [
    {
      id: 'rc-record',
      label: 'The M199 go/no-go record is the precondition',
      verdict: rollout.record.decision === 'go' ? 'pass' : 'fail',
      detail:
        rollout.record.decision === 'go'
          ? `${rollout.record.path}: decision go, ${String(rollout.record.conditions.length)} condition(s) carried`
          : `${rollout.record.path}: ${rollout.record.decision}`,
    },
    {
      id: 'staged-rollout',
      label: 'Staged rollout executed (1% → 100%) with volunteer monitoring',
      verdict: rollout.passed ? 'pass' : 'fail',
      detail: rollout.rolledBack
        ? `rolled back from ${String(rollout.rolledBackFrom)}% — every red signal named its source`
        : `${rollout.stages.length}/${rollout.stages.length} stages entered, ${String(rollout.monitoring.length)} report(s) monitored`,
    },
    {
      id: 'volunteer-cohort',
      label: 'The wall-clock volunteer cohort and its reports',
      verdict: 'external-pending',
      detail:
        'the monitoring seam and the shipped corpus run here; the cohort itself is the human step (AGENTS.md §4.1.7)',
    },
    {
      id: 'release-notes',
      label: 'Release notes, benchmarks and docs published (docs-match)',
      verdict: notesOk ? 'pass' : 'fail',
      detail: `${GA_NOTES_PATH} — the changeset tree + the perf-lab evidence, byte-pinned`,
    },
    {
      id: 'retrospective',
      label: 'Retrospective published (docs-match)',
      verdict: retroOk ? 'pass' : 'fail',
      detail: `${GA_RETRO_PATH} — delivery, risks realized, estimate accuracy, all computed`,
    },
    {
      id: 'next-horizon',
      label: 'Next-horizon RFCs opened through the M192 engine',
      verdict: horizon.ok ? 'pass' : 'fail',
      detail: `${String(NEXT_HORIZON_RFC_PATHS.length)} draft(s) validate ok: ${NEXT_HORIZON_RFC_PATHS.join(', ')}`,
    },
    {
      id: 'roadmap-archive',
      label: 'Roadmap state archived beside the docs-site snapshots',
      verdict: archiveOk ? 'pass' : 'fail',
      detail: `${ROADMAP_ARCHIVE_PATH} — the delivered state of every phase`,
    },
    {
      id: 'version-source',
      label: 'Single version source (M28)',
      verdict: version === '' ? 'fail' : 'pass',
      detail:
        version === '' ? 'root package.json unreadable' : `root package.json version ${version}`,
    },
    {
      id: 'tag-push',
      label: 'The v4.0.0 tag push triggers the release workflow (M28)',
      verdict: 'external-pending',
      detail: 'the post-merge human step; this record gates it',
    },
  ]

  const anyFail = rows.some((r) => r.verdict === 'fail')
  return {
    schema: GA_RELEASE_SCHEMA,
    version,
    rollout,
    rfcsOk: horizon.ok,
    rfcPaths: [...NEXT_HORIZON_RFC_PATHS],
    rfcBoard: horizon.board,
    rows,
    decision: anyFail ? 'blocked' : 'released',
    conditions: rollout.conditions,
    artifacts: [GA_RECORD_PATH, GA_NOTES_PATH, GA_RETRO_PATH, ROADMAP_ARCHIVE_PATH],
  }
}

/** A committed artifact is green when its bytes equal the fresh render. */
function existsAndMatches(root: string, rel: string, fresh: string): boolean {
  const file = path.join(root, rel)
  if (!fs.existsSync(file)) return false
  return fs.readFileSync(file, 'utf8') === fresh + '\n'
}

/** The deterministic renderer (docs-match pinned). */
export function renderGaReleaseMarkdown(report: GaReleaseReport): string {
  const out: string[] = []
  out.push('# Vexel v4.0.0 — GA rollout record (generated)')
  out.push('')
  out.push(
    `Schema ${report.schema}, rendered by \`pnpm ga:release\` (scripts/ga-release.ts); the ` +
      'docs-match test (packages/testkit/test/ga-release.test.ts) re-renders this file ' +
      'byte-for-byte. The M200 row, executed over the M199 go record — every in-repo row ' +
      'green or the record blocks the tag.'
  )
  out.push('')
  out.push('## The staged rollout (executed, monitored)')
  out.push('')
  out.push('| Stage | Verdict | Detail |')
  out.push('|---|---|---|')
  for (const stage of report.rollout.stages) {
    out.push(
      `| ${String(stage.percent)}% | ${stage.entered ? 'entered' : 'held'} | ${stage.detail} |`
    )
  }
  out.push('')
  out.push('## Volunteer monitoring (the M5 counters + the M193 triage)')
  out.push('')
  out.push('| Report | Stage | Verdict | Signals |')
  out.push('|---|---|---|---|')
  for (const row of report.rollout.monitoring) {
    out.push(
      `| ${row.reportId} | ${String(row.stage)}% | ${row.verdict} | ${
        row.signals.length === 0 ? '(none)' : row.signals.join('; ')
      } |`
    )
  }
  out.push('')
  out.push('## The GA gate rows')
  out.push('')
  out.push('| Row | Verdict | Detail |')
  out.push('|---|---|---|')
  for (const row of report.rows) {
    out.push(`| ${row.label} | ${row.verdict} | ${row.detail} |`)
  }
  out.push('')
  out.push('## External-pending (surfaced, never simulated)')
  out.push('')
  for (const condition of report.conditions) {
    out.push(`- ${condition}`)
  }
  for (const row of report.rows.filter((r) => r.verdict === 'external-pending')) {
    out.push(`- ${row.detail}`)
  }
  out.push('')
  out.push('## Next-horizon backlog (the M192 board)')
  out.push('')
  out.push('```')
  out.push(...report.rfcBoard.split('\n'))
  out.push('```')
  out.push('')
  out.push(
    `GA decision: **${report.decision}** — ` +
      (report.decision === 'released'
        ? `every in-repo row is green; ${String(report.conditions.length)} external condition(s) + the tag push remain the human steps (M200)`
        : 'a red row blocks the v4.0.0 tag; fix and re-run `pnpm ga:release`') +
      '.'
  )
  return out.join('\n')
}
