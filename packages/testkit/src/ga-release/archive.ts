/**
 * M200 (milestones/M200.md) — archiving the roadmap state:
 *
 *   "Archive roadmap state and update AGENTS.md."
 *
 * The docs site keeps versioned snapshots in docs/site-archives/<version>
 * (the M175 platform); the roadmap gets the same treatment at GA: one
 * deterministic JSON snapshot recording the state every phase's ledger
 * carries — the plan's own spans and titles, the milestone files' Size
 * sums, the per-file tick counts and the M28 changeset coverage — the
 * identical computation the retrospective renders. The snapshot records
 * the ledger it can verify and ATTRIBUTES the residual (the rows whose
 * evidence is the module map and the git history) instead of silently
 * counting it; "update AGENTS.md" is the module-map line this milestone
 * adds (checked docs-match-code by convention, as every milestone
 * before it did).
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parsePhases } from '../release-cut/release-notes.ts'
import { retrospectiveSummary } from './retrospective.ts'

/** The committed archive file this builder owns. */
export const ROADMAP_ARCHIVE_PATH = 'docs/site-archives/roadmap-4.0.0.json'

export const ROADMAP_ARCHIVE_SCHEMA = 'vexel-roadmap-archive@1'

/** Render the roadmap archive snapshot (deterministic JSON + newline). */
export function buildRoadmapArchive(root: string): string {
  const roadmap = readFileSync(path.join(root, 'ROADMAP.md'), 'utf8')
  const spans = parsePhases(roadmap)
  const summary = retrospectiveSummary(root)
  const byPhase = new Map(summary.phases.map((p) => [p.phase, p]))
  const hasM0 = spans.some((s) => s.phase === 'P0')

  const phases = spans.map((span) => {
    const row = byPhase.get(span.phase)
    return {
      phase: span.phase,
      title: span.title,
      from: span.from,
      to: span.to,
      planned: row?.planned ?? 0,
      ledgerTicked: row?.ticked ?? 0,
      changesetRecorded: row?.changesetRecorded ?? 0,
      plannedAgentDays: row?.plannedAgentDays ?? 0,
    }
  })
  if (!hasM0 && byPhase.has('P0')) {
    const row = byPhase.get('P0')!
    phases.unshift({
      phase: 'P0',
      title: row.title,
      from: 0,
      to: 0,
      planned: row.planned,
      ledgerTicked: row.ticked,
      changesetRecorded: row.changesetRecorded,
      plannedAgentDays: row.plannedAgentDays,
    })
  }

  const snapshot = {
    schema: ROADMAP_ARCHIVE_SCHEMA,
    version: '4.0.0',
    archivedFrom: 'ROADMAP.md',
    plan: 'Vexel — Multi-Year Roadmap (2027–2030)',
    delivery: {
      claim: 'all 201 rows shipped',
      recordedBy:
        'AGENTS.md §1 module map + the release-record chain (docs/releases) + the git history',
      ledgerTicked: summary.tickedMilestones,
      changesetRecorded: summary.changesetRecordedMilestones,
      evidenceResidual: summary.evidenceResidual,
    },
    totals: {
      milestonesPlanned: summary.totalMilestones,
      plannedAgentDays: summary.plannedAgentDays,
      planClaimedAgentDays: summary.planClaimedDays,
    },
    phases,
  }
  return JSON.stringify(snapshot, null, 2)
}
