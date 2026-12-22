/**
 * M200 (milestones/M200.md) — the v4.0.0 GA release and retrospective,
 * fail-closed.
 *
 * Scope pinned (quoted verbatim):
 * - "Execute staged rollout and monitor local-diagnostic reports from volunteers."
 * - "Publish release notes, benchmarks and docs."
 * - "Retrospective: what worked, risks realized, estimate accuracy."
 * - "Next-horizon RFC backlog and priorities."
 * - "Archive roadmap state and update AGENTS.md."
 *
 * Acceptance criteria pinned (quoted verbatim):
 * - "Rollout completes without rollback."
 * - "Retrospective published."
 * - "Next-horizon RFCs opened."
 *
 * The harness mirrors the M199 release-candidate shape: the executed
 * rollout consumes the REAL committed go record (docs/releases/
 * rc-go-no-go.md) and monitors volunteer local-diagnostic reports
 * through the REAL seams — the M5 DiagnosticsBundle crash counters and
 * the M193 triage engine (classifyIssue/severityFor). A stage promotes
 * only while every monitored report is green; a red report ROLLS BACK
 * the ladder (never silently proceeds). Planted-bug controls in both
 * drift directions prove the monitoring is a gate: a rollout that
 * cannot roll back is not a rollout. The RFC backlog validates through
 * the M192 engine (the same code path a human proposal takes), and the
 * committed docs are byte-pinned docs-match like every generated report
 * before them.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  GA_ROLLOUT_STAGES,
  monitorVolunteerReport,
  parseRcGoRecord,
  runGaRollout,
} from '../src/ga-release/rollout.ts'
import { GA_NOTES_PATH, buildGaReleaseNotes } from '../src/ga-release/release-notes.ts'
import {
  GA_RETRO_PATH,
  buildGaRetrospective,
  retrospectiveSummary,
} from '../src/ga-release/retrospective.ts'
import { NEXT_HORIZON_RFC_PATHS, openNextHorizonRfcs } from '../src/ga-release/next-horizon.ts'
import { ROADMAP_ARCHIVE_PATH, buildRoadmapArchive } from '../src/ga-release/archive.ts'
import {
  GA_RECORD_PATH,
  GA_RELEASE_SCHEMA,
  renderGaReleaseMarkdown,
  runGaRelease,
} from '../src/ga-release/ga-release.ts'
import { GREEN_CORPUS as GREEN_REPORTS } from '../src/ga-release/volunteer-corpus.ts'
import { validateRfc } from '../src/governance/rfc.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

/** A bare fixture root: no committed record, no docs. */
function makeBareRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-ga-release-'))
  return dir
}

describe('M200 rollout: execute the staged ladder with volunteer monitoring', () => {
  it('parses the committed M199 go record and carries its conditions', () => {
    const record = parseRcGoRecord(ROOT)
    expect(record.decision).toBe('go')
    expect(record.conditions.length).toBeGreaterThanOrEqual(3)
  })

  it('the missing record holds the ladder at 0% — never a pass-by-absence', () => {
    const bare = makeBareRoot()
    const report = runGaRollout({ root: bare, reports: GREEN_REPORTS })
    expect(report.record.decision).toBe('missing')
    expect(report.passed).toBe(false)
    expect(report.stages.every((stage) => !stage.entered)).toBe(true)
    expect(report.stages[0]!.detail).toContain('go/no-go record')
  })

  it('executes the plan-pinned ladder green: "Rollout completes without rollback."', () => {
    expect(GA_ROLLOUT_STAGES).toEqual([1, 5, 25, 50, 100])
    const report = runGaRollout({ root: ROOT, reports: GREEN_REPORTS })
    expect(report.record.decision).toBe('go')
    expect(report.rolledBack).toBe(false)
    expect(report.monitoring.every((row) => row.verdict === 'green')).toBe(true)
    expect(report.stages.map((s) => s.percent)).toEqual([1, 5, 25, 50, 100])
    expect(report.stages.every((s) => s.entered)).toBe(true)
    expect(report.passed).toBe(true)
  })

  it('the crash-counter control rolls the ladder back (a rollout that cannot roll back is not a rollout)', () => {
    const report = runGaRollout({
      root: ROOT,
      reports: [
        GREEN_REPORTS[0]!,
        {
          id: 'vol-crash',
          stage: 5,
          summary: 'The composer went blank mid-stream.',
          // The M5 DiagnosticsBundle crash-counter shape: a non-zero
          // counter is a crash signal, and a crash is critical (M193).
          crashCounts: { 'content:TypeError:composer': 3 },
        },
      ],
    })
    const crashRow = report.monitoring.find((row) => row.reportId === 'vol-crash')
    expect(crashRow?.verdict).toBe('red')
    expect(crashRow?.signals.join(' ')).toContain('crash-counter')
    expect(report.rolledBack).toBe(true)
    expect(report.stages.find((s) => s.percent === 5)!.entered).toBe(false)
    expect(report.stages.find((s) => s.percent === 25)!.entered).toBe(false)
    expect(report.passed).toBe(false)
  })

  it('the S0-report control rolls the ladder back through the real M193 triage', () => {
    const report = runGaRollout({
      root: ROOT,
      reports: [
        {
          id: 'vol-s0',
          stage: 1,
          summary:
            'The bridge accepted a request from any origin — security hole, every workspace readable.',
          crashCounts: {},
        },
      ],
    })
    const row = report.monitoring.find((r) => r.reportId === 'vol-s0')!
    expect(row.verdict).toBe('red')
    expect(row.signals.join(' ')).toContain('severity:')
    expect(report.rolledBack).toBe(true)
    expect(report.passed).toBe(false)
  })

  it('monitorVolunteerReport answers green for a normal report through the M193 engine', () => {
    const row = monitorVolunteerReport({
      id: 'vol-2',
      stage: 5,
      summary: 'Everything works; the context meter matches my file sizes.',
      crashCounts: {},
    })
    expect(row.verdict).toBe('green')
    expect(row.signals).toEqual([])
  })
})

describe('M200 release notes: "Publish release notes, benchmarks and docs."', () => {
  it('re-renders the committed notes byte-for-byte (docs-match)', () => {
    const committed = fs.readFileSync(path.join(ROOT, GA_NOTES_PATH), 'utf8')
    expect(buildGaReleaseNotes(ROOT) + '\n').toBe(committed)
  })

  it('the notes cover the maturity cut from the changeset tree, not invented prose', () => {
    const notes = buildGaReleaseNotes(ROOT)
    expect(notes).toContain('# Vexel v4.0.0 — release notes (generated)')
    expect(notes).toContain('M199')
    expect(notes).toContain('shared worker pool')
    expect(notes).toContain('docs/perf-lab/report.md')
    expect(notes).toContain('## Coverage')
  })
})

describe('M200 retrospective: "Retrospective published."', () => {
  it('re-renders the committed retrospective byte-for-byte (docs-match)', () => {
    const committed = fs.readFileSync(path.join(ROOT, GA_RETRO_PATH), 'utf8')
    expect(buildGaRetrospective(ROOT) + '\n').toBe(committed)
  })

  it('computes the ledger rows from the real milestone files (not constants)', () => {
    const summary = retrospectiveSummary(ROOT)
    expect(summary.totalMilestones).toBe(201)
    // The sizing table held its shape: the summed headers equal the
    // plan's own ROADMAP §7 claim.
    expect(summary.plannedAgentDays).toBe(summary.planClaimedDays)
    expect(summary.plannedAgentDays).toBeGreaterThan(1000)
    expect(summary.phases.length).toBe(7)
    // The M0 ledger through the REAL release-cut parser: every finding
    // recorded, none open.
    expect(summary.ledger.total).toBeGreaterThanOrEqual(75)
    expect(summary.ledger.open).toBe(0)
    // The two ledger mechanisms are measured, not assumed.
    expect(summary.tickedMilestones).toBeGreaterThanOrEqual(80)
    expect(summary.changesetRecordedMilestones).toBeGreaterThanOrEqual(160)
    // The residual is surfaced and attributed, never silently counted:
    // the pre-M28 and doc-only rows (M1–M8, M13, M26–M28, M34–M35,
    // M65, M93, M95–M97, M128) — M194 and M195 left the residual when
    // their milestone docs recorded the delivered evidence (M194/M195).
    expect(summary.evidenceResidual.length).toBe(20)
  })
})

describe('M200 next horizon: "Next-horizon RFCs opened."', () => {
  it('opens the backlog through the REAL M192 engine: every draft validates ok', () => {
    const opened = openNextHorizonRfcs(ROOT)
    expect(opened.ok).toBe(true)
    expect(opened.opened.map((o) => o.record.id)).toEqual(['rfc-0002', 'rfc-0003', 'rfc-0004'])
    expect(opened.opened.every((o) => o.record.status === 'draft')).toBe(true)
    expect(opened.opened.every((o) => o.verdict.ok && o.verdict.violations.length === 0)).toBe(true)
  })

  it('every backlog RFC names its priority line (the priorities half of the task)', () => {
    for (const rel of NEXT_HORIZON_RFC_PATHS) {
      const body = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      expect(body).toMatch(/## Priority\n\n- \*\*P[123]\*\* — /)
    }
  })

  it('the M192 engine still rejects a malformed record (the gate can fail)', () => {
    const opened = openNextHorizonRfcs(ROOT)
    const good = opened.opened[0]!.record
    // Mutate the id shape and re-validate through the REAL engine —
    // a gate that cannot answer red is not a gate.
    const bad = { ...good, id: 'RFC-2' }
    const verdict = validateRfc(bad)
    expect(verdict.ok).toBe(false)
    expect(verdict.violations.map((v) => v.code)).toContain('id-format')
  })
})

describe('M200 archive: "Archive roadmap state."', () => {
  it('writes the roadmap archive next to the docs-site snapshots (docs-match)', () => {
    const committed = fs.readFileSync(path.join(ROOT, ROADMAP_ARCHIVE_PATH), 'utf8')
    expect(buildRoadmapArchive(ROOT) + '\n').toBe(committed)
  })

  it('every phase row records the delivered ledger, not an invented status', () => {
    const parsed = JSON.parse(fs.readFileSync(path.join(ROOT, ROADMAP_ARCHIVE_PATH), 'utf8')) as {
      schema: string
      version: string
      delivery: { claim: string; evidenceResidual: number[]; ledgerTicked: number }
      phases: { planned: number; ledgerTicked: number; plannedAgentDays: number }[]
    }
    expect(parsed.schema).toBe('vexel-roadmap-archive@1')
    expect(parsed.version).toBe('4.0.0')
    expect(parsed.delivery.claim).toContain('201')
    expect(parsed.delivery.evidenceResidual.length).toBe(20)
    expect(parsed.delivery.ledgerTicked).toBeGreaterThanOrEqual(80)
    expect(parsed.phases.every((p) => p.planned >= 1 && p.plannedAgentDays > 0)).toBe(true)
  })
})

describe('M200 record: the executed GA release, fail-closed', () => {
  it('re-renders the committed GA record byte-for-byte (docs-match)', async () => {
    const committed = fs.readFileSync(path.join(ROOT, GA_RECORD_PATH), 'utf8')
    const report = await runGaRelease({ root: ROOT, reports: GREEN_REPORTS })
    expect(renderGaReleaseMarkdown(report) + '\n').toBe(committed)
  })

  it('the released decision requires every in-repo row green', async () => {
    const report = await runGaRelease({ root: ROOT, reports: GREEN_REPORTS })
    expect(GA_RELEASE_SCHEMA).toBe('vexel-ga-release@1')
    expect(report.decision).toBe('released')
    expect(report.rows.every((r) => r.verdict !== 'fail')).toBe(true)
    // The external rows stay conditions of the tag — surfaced, never simulated.
    expect(report.conditions.length).toBeGreaterThanOrEqual(3)
  })
})
