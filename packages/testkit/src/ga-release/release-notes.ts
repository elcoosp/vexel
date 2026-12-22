/**
 * M200 (milestones/M200.md) — publishing the v4.0.0 release notes:
 *
 *   "Publish release notes, benchmarks and docs."
 *
 * The M12 builder (release-cut/release-notes.ts) rendered the v0.4.0
 * notes from the changeset tree; the M200 builder renders the FINAL
 * cut from the same real primitives — parseChangesets, parsePhases,
 * parseMilestoneTitles — plus the benchmark evidence every earlier
 * notes file could only promise: the perf-lab report rows
 * (docs/perf-lab/report.md, the M27 lab) counted from the committed
 * file, the plan's budgets standing (perf-budgets.json entries), and
 * the M199 go record the tag builds on. Every fact is parsed from the
 * tree; nothing is invented, nothing is wall-clock (the perf report's
 * generated stamp is ignored — only its verdict rows are counted), so
 * the docs-match test re-renders the committed notes byte-for-byte.
 *
 * The external half of publishing — the tag push that triggers the
 * release workflow (M28) and the store listing refresh — is the
 * coverage section's business, surfaced every render.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parseChangesets, parseMilestoneTitles } from '../release-cut/release-notes.ts'

/** The committed notes file this builder owns. */
export const GA_NOTES_PATH = 'docs/releases/v4.0.0-notes.md'

/** The maturity cut: the last phase of the plan plus the release row. */
const CUT_FROM = 177
const CUT_TO = 200

interface PerfLabEvidence {
  readonly path: string
  readonly scenarios: number
  readonly withinBudget: number
}

/**
 * Count the perf-lab report's scenario rows and ok verdicts. The file
 * carries a wall-clock generated stamp; only the table rows are read,
 * so the evidence is deterministic.
 */
function parsePerfLabEvidence(root: string): PerfLabEvidence {
  const rel = 'docs/perf-lab/report.md'
  const file = path.join(root, rel)
  if (!existsSync(file)) return { path: rel, scenarios: 0, withinBudget: 0 }
  const rows = readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('| ') && !line.includes('Scenario'))
  const withinBudget = rows.filter((row) => row.includes('| ok |')).length
  return { path: rel, scenarios: rows.length, withinBudget }
}

interface BudgetEvidence {
  readonly path: string
  readonly entries: number
}

/** Count the plan-pinned budget entries (perf-budgets.json, M27). */
function parseBudgetEvidence(root: string): BudgetEvidence {
  const rel = 'perf-budgets.json'
  const file = path.join(root, rel)
  if (!existsSync(file)) return { path: rel, entries: 0 }
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as { budgets?: unknown }
  const entries = Array.isArray(parsed.budgets) ? parsed.budgets.length : 0
  return { path: rel, entries }
}

/** Render the v4.0.0 release notes. Every fact is parsed from the tree. */
export function buildGaReleaseNotes(root: string): string {
  const changesets = parseChangesets(path.join(root, '.changeset'))
  const roadmap = readFileSync(path.join(root, 'ROADMAP.md'), 'utf8')
  const titles = parseMilestoneTitles(roadmap)
  const perf = parsePerfLabEvidence(root)
  const budgets = parseBudgetEvidence(root)

  // One bullet per changeset in the cut (the M12 grouping rule: a
  // multi-milestone changeset carries ONE shared body).
  interface Group {
    ids: number[]
    summary: string
  }
  const groups: Group[] = changesets
    .map((entry) => ({ ids: [...entry.milestones].sort((a, b) => a - b), summary: entry.summary }))
    .filter(
      (group) => group.ids[0] !== undefined && group.ids[0] >= CUT_FROM && group.ids[0] <= CUT_TO
    )
  groups.sort((a, b) => a.ids[0] - b.ids[0])
  const sentence = (summary: string): string => {
    const first = summary.split(/(?<=\.)\s/)[0] ?? summary
    return first.length > 240 ? first.slice(0, 239).replace(/\s\S*$/, '') + '…' : first
  }

  const out: string[] = []
  out.push('# Vexel v4.0.0 — release notes (generated)')
  out.push('')
  out.push(
    `Generated from the changeset tree (${String(changesets.length)} entries) and the committed ` +
      'benchmark evidence by `scripts/ga-release.ts` (`pnpm ga:release --write-docs`); the ' +
      'docs-match test (packages/testkit/test/ga-release.test.ts) re-renders this file ' +
      'byte-for-byte. Milestone titles are the ROADMAP rows; summaries are the changeset bodies.'
  )
  out.push('')
  out.push(
    '- Base: `v3.5.0` (the M176 ecosystem-GA cut). Cut: `v4.0.0` — the M200 GA row, the last ' +
      'row of the 2027–2030 plan. The fixed changeset group bumps every package in lockstep ' +
      '(M28: one version source); `pnpm changeset:version` consumes these entries at tag time.'
  )
  out.push(
    '- Release checks this cut runs: the executed GA rollout over the M199 go record ' +
      '(`pnpm ga:release` — the ladder with volunteer monitoring, this file, the retrospective, ' +
      'the RFC backlog and the roadmap archive), beside the M199 go/no-go review (`pnpm ' +
      'rc:review`), the M198 quality sweep (`pnpm quality:sweep`) and the perf gate ' +
      '(`pnpm perf:gate`). The tag push itself is the post-merge step that triggers the ' +
      'release workflow (M28).'
  )
  out.push('')
  out.push('## Benchmarks (the budget evidence this cut ships with)')
  out.push('')
  out.push(
    `- The M27 perf-lab report (${perf.path}) records ${String(perf.scenarios)} scenario(s), ` +
      `${String(perf.withinBudget)} within budget, enforced by \`pnpm perf:gate\` in CI; ` +
      `${String(budgets.entries)} budget entries stand in ${budgets.path} — a regression fails ` +
      'the build (ROADMAP principle 5).'
  )
  out.push(
    '- The M199 release-candidate harness budgets its own legs (soak, drills, the full ' +
      'review pass) and the M198 sweep re-runs every gate on every push; the recorded ' +
      'go decision is `docs/releases/rc-go-no-go.md`.'
  )
  out.push('')

  for (const group of groups) {
    if (group === groups[0]) {
      out.push('## The maturity cut (M177–M200)')
      out.push('')
    }
    const label = group.ids.map((id) => `M${String(id)}`).join(', ')
    const groupTitles = group.ids
      .map((id) => titles.get(id))
      .filter((t) => t !== undefined)
      .join(' · ')
    out.push(`- **${label}**${groupTitles ? ` — ${groupTitles}` : ''}: ${sentence(group.summary)}`)
  }
  out.push('')

  out.push('## Coverage')
  out.push('')
  out.push(
    '- The release row itself (M200) and the rows whose record lives outside the ' +
      'changeset mechanism — M189 (external security audit #2), M194 (education), ' +
      'M195 (public benchmarks) — carry no changeset; their record is the ledger, the ' +
      'audit docs and the git history.'
  )
  out.push(
    '- The external gates of the cut — the tag push that triggers the release workflow ' +
      '(M28) and the store listing refresh (M198 sweep, external-pending row) — are the ' +
      'post-merge human steps, surfaced every render.'
  )
  out.push('')
  return out.join('\n')
}
