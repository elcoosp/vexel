/**
 * M176 (milestones/M176.md) — the release-notes builder for the v3.5.0 cut.
 *
 * Scope line pinned here (quoted verbatim):
 *   "Release notes and demos."
 *
 * Deterministic: every input is the committed tree (.changeset/, the
 * ROADMAP titles) — the same discipline the M12 v0.4.0 builder brought
 * (`packages/testkit/src/release-cut/release-notes.ts`, whose parsers are
 * reused here). The v3.5.0 cut is the v3.0.0 → v3.5.0 delta: the P5-tail
 * changesets (M163–M176) grouped the way the changeset tree groups them,
 * one bullet per changeset with the ROADMAP titles. The docs-match test
 * (packages/testkit/test/ecosystem-gate.test.ts) re-renders the committed
 * docs/releases/v3.5.0-notes.md byte-for-byte and the M176-NOTES gate row
 * byte-compares the same render.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { parseChangesets, parseMilestoneTitles, type ChangesetEntry } from './release-notes.ts'

const ROOT = path.resolve(import.meta.dirname, '../../../..')

/** The delta this cut carries: everything after the v3.0.0 base (M162). */
const BASE_MILESTONE = 162

/** The M176 release row — the cut itself, not a feature changeset. */
const RELEASE_ROW = 176

const sentence = (summary: string, cap = 220): string => {
  const first = summary.split(/(?<=\.)\s/)[0] ?? summary
  const trimmed = first.length > cap ? first.slice(0, cap - 1).replace(/\s\S*$/, '') + '…' : first
  return trimmed
}

/**
 * Render the v3.5.0 release notes. Every fact is parsed from the tree;
 * nothing is hand-written prose.
 */
export function buildEcosystemReleaseNotes(): string {
  const changesets = parseChangesets(path.join(ROOT, '.changeset'))
  const roadmap = readFileSync(path.join(ROOT, 'ROADMAP.md'), 'utf8')
  const titles = parseMilestoneTitles(roadmap)

  // One bullet per changeset: a multi-milestone changeset carries ONE
  // shared body, so splitting it per milestone would repeat prose. The
  // bullet names every milestone the changeset cuts.
  interface Group {
    ids: number[]
    summary: string
  }
  const inDelta = (entry: ChangesetEntry): boolean =>
    entry.milestones.some((id) => id > BASE_MILESTONE)
  const groups: Group[] = changesets.filter(inDelta).map((entry) => ({
    ids: [...entry.milestones].sort((a, b) => a - b),
    summary: sentence(entry.summary),
  }))
  groups.sort((a, b) => a.ids[0] - b.ids[0])

  const out: string[] = []
  out.push('# Vexel v3.5.0 — release notes (generated)')
  out.push('')
  out.push(
    `Generated from the changeset tree (${String(changesets.length)} entries) over the ` +
      'v3.0.0 → v3.5.0 delta by `scripts/ecosystem-gate.ts` (`pnpm ecosystem:gate ' +
      '--write-docs`); the docs-match test (packages/testkit/test/ecosystem-gate.test.ts) ' +
      're-renders this file byte-for-byte. Milestone titles are the ROADMAP rows; ' +
      'summaries are the changeset bodies.'
  )
  out.push('')
  out.push(
    '- Base: `v3.0.0` (the M162 platform-GA cut). Cut: `v3.5.0` — the M176 ' +
      'ecosystem-GA row. The fixed changeset group bumps every package in ' +
      'lockstep (M28: one version source); `pnpm changeset:version` consumes ' +
      'these entries at tag time.'
  )
  out.push(
    '- Release checks this cut runs: the ecosystem-GA gate ' +
      '(`pnpm ecosystem:gate` — the P5 exit criteria, the health report, the ' +
      'partner program, the notes render, both upgrade matrices, the staged- ' +
      'rollout drill and the M0 ledger) beside the M64/M140/M162 gates, and ' +
      'the upgrade matrix + cross-browser smoke + perf/security gate legs in ' +
      'CI. The tag push itself is the post-merge step that triggers the ' +
      'release workflow (M28).'
  )
  out.push('')
  out.push('## The ecosystem cut (M163–M176)')
  out.push('')
  for (const group of groups) {
    const label = group.ids.map((id) => `M${String(id)}`).join(', ')
    const groupTitles = group.ids
      .map((id) => titles.get(id))
      .filter((t) => t !== undefined)
      .join(' · ')
    out.push(`- **${label}**${groupTitles ? ` — ${groupTitles}` : ''}: ${group.summary}`)
  }
  out.push('')
  out.push('## Coverage')
  out.push('')
  out.push(
    `- The base cut (M${String(BASE_MILESTONE)}, release v3.0.0) is the platform-GA ` +
      'record: docs/releases/platform-rollout.md and the M162 gate rows. Its ' +
      'changesets are the v3.0.0 notes, not this delta.'
  )
  out.push(
    `- The release row itself (M${String(RELEASE_ROW)}) carries the gate/dril` +
      'l/program/notes nouns of this cut; its own changeset is the release ' +
      'note above.'
  )
  out.push(
    '- The external gates beyond this cut (M189–M191) and the P6 rows ' +
      '(M177–M200) carry no changeset until their own milestones land.'
  )
  out.push('')
  return out.join('\n')
}
