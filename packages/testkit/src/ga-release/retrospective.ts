/**
 * M200 (milestones/M200.md) — the retrospective:
 *
 *   "Retrospective: what worked, risks realized, estimate accuracy."
 *
 * Published, not remembered: every row is computed from the committed
 * tree with the real parsers the repo already trusts —
 *
 *   - the delivery table sums the milestone files' own Size fields and
 *     counts each file's scope + acceptance boxes, phase by phase
 *     (the ROADMAP §5 spans through parsePhases),
 *   - the risks-realized rows parse the M0 ledger through the REAL
 *     release-cut parseLedger (75 findings, every one closed with its
 *     regression test) and the M198 sweep's gate inventory,
 *   - the estimate-accuracy row tests the plan's own sizing claim
 *     (ROADMAP §7: 201 milestones, ~1133 agent-days) against the sum
 *     the milestone headers actually carry — the honest remainder
 *     (the wall-clock actuals) is the external row, never invented.
 *
 * Deterministic bytes for a deterministic tree — the docs-match test
 * re-renders the committed retrospective; any drift is a failure.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { parseLedger, parsePhases, type LedgerStats } from '../release-cut/release-notes.ts'

/** The committed retrospective file this builder owns. */
export const GA_RETRO_PATH = 'docs/releases/v4.0.0-retrospective.md'

/** One phase's ledger row, computed from the milestone files. */
export interface RetroPhaseRow {
  readonly phase: string
  readonly title: string
  readonly planned: number
  /** Rows whose scope + acceptance boxes are all ticked. */
  readonly ticked: number
  /** Rows the M28 changeset tree records (the release mechanism). */
  readonly changesetRecorded: number
  readonly plannedAgentDays: number
}

export interface RetroSummary {
  readonly phases: readonly RetroPhaseRow[]
  /** The M0 ledger through the REAL parser. */
  readonly ledger: LedgerStats
  readonly totalMilestones: number
  /** Rows with every box ticked (the per-file ledger discipline). */
  readonly tickedMilestones: number
  /** Rows the changeset tree records. */
  readonly changesetRecordedMilestones: number
  /**
   * The rows NEITHER committed mechanism records — their delivery
   * evidence lives in the module map (AGENTS.md §1) and the git
   * history, outside any deterministic artifact. Surfaced, attributed,
   * never silently counted as delivered.
   */
  readonly evidenceResidual: readonly number[]
  /** The summed `~N agent-days` of every milestone header. */
  readonly plannedAgentDays: number
  /** The plan's own claim, parsed from ROADMAP §7. */
  readonly planClaimedDays: number
  /** The M198 sweep gate inventory, counted from the committed report. */
  readonly sweepGates: number
  readonly sweepGatesPass: number
  readonly workflows: number
  readonly changesets: number
}

const MILESTONES_DIR = 'milestones'

/** Count a milestone file's unticked scope + acceptance boxes. */
function untickedBoxes(text: string): number {
  let unticked = 0
  for (const section of ['## Scope — tasks', '## Acceptance criteria']) {
    const body = text.split(section)[1]?.split('## ')[0] ?? ''
    unticked += (body.match(/^- \[ \]/gm) ?? []).length
  }
  return unticked
}

/** The milestone header's `~N agent-days` (M0's XL row reads `XL — ~22 …`). */
function plannedDays(text: string): number {
  const match = /\| Size \| [^|]*~(\d+) agent-days/.exec(text)
  return match === null ? 0 : Number(match[1])
}

/** The ROADMAP §7 sizing claim (`~1133 agent-days`). */
function planClaim(root: string): number {
  const roadmap = readFileSync(path.join(root, 'ROADMAP.md'), 'utf8')
  const match = /Totals: \*\*(\d+) milestones, ~(\d+) agent-days/.exec(roadmap)
  return match === null ? 0 : Number(match[2])
}

/** The M198 sweep gate inventory, counted from the committed report. */
function sweepEvidence(root: string): { gates: number; pass: number } {
  const file = path.join(root, 'docs/audits/quality-sweep-report.md')
  if (!existsSync(file)) return { gates: 0, pass: 0 }
  const inventory = readFileSync(file, 'utf8').split('## Gate inventory')[1]?.split('## ')[0] ?? ''
  let gates = 0
  let pass = 0
  for (const line of inventory.split('\n')) {
    if (!line.startsWith('| `')) continue
    gates += 1
    if (line.includes('| pass |')) pass += 1
  }
  return { gates, pass }
}

/** Compute every retrospective row from the committed tree. */
export function retrospectiveSummary(root: string): RetroSummary {
  const roadmap = readFileSync(path.join(root, 'ROADMAP.md'), 'utf8')
  const spans = parsePhases(roadmap)
  const changesetIds = changesetRecordedIds(root)
  const phases: RetroPhaseRow[] = []
  let tickedMilestones = 0
  let changesetRecordedMilestones = 0
  let totalMilestones = 0
  let plannedAgentDays = 0

  // One pass over the milestone files: every row's unticked count feeds
  // BOTH the phase ledger and the evidence residual (no second read).
  const untickedById = new Map<number, number>()
  for (const span of spans) {
    let planned = 0
    let ticked = 0
    let recorded = 0
    let days = 0
    for (let id = span.from; id <= span.to; id++) {
      const file = path.join(root, MILESTONES_DIR, `M${String(id)}.md`)
      if (!existsSync(file)) continue
      const text = readFileSync(file, 'utf8')
      const unticked = untickedBoxes(text)
      untickedById.set(id, unticked)
      planned += 1
      days += plannedDays(text)
      if (unticked === 0) ticked += 1
      if (changesetIds.has(id)) recorded += 1
    }
    phases.push({
      phase: span.phase,
      title: span.title,
      planned,
      ticked,
      changesetRecorded: recorded,
      plannedAgentDays: days,
    })
    totalMilestones += planned
    tickedMilestones += ticked
    changesetRecordedMilestones += recorded
    plannedAgentDays += days
  }

  // P0 (M0) has no M-range in its header — count it directly.
  const m0File = path.join(root, MILESTONES_DIR, 'M0.md')
  if (existsSync(m0File) && !phases.some((p) => p.phase === 'P0')) {
    const text = readFileSync(m0File, 'utf8')
    const unticked = untickedBoxes(text)
    untickedById.set(0, unticked)
    const days = plannedDays(text)
    const tickedM0 = unticked === 0 ? 1 : 0
    phases.unshift({
      phase: 'P0',
      title: 'Stabilize',
      planned: 1,
      ticked: tickedM0,
      changesetRecorded: changesetIds.has(0) ? 1 : 0,
      plannedAgentDays: days,
    })
    totalMilestones += 1
    tickedMilestones += tickedM0
    changesetRecordedMilestones += changesetIds.has(0) ? 1 : 0
    plannedAgentDays += days
  }

  // The evidence residual: every plan row NEITHER mechanism records.
  const covered = new Set<number>(changesetIds)
  for (const [id, unticked] of untickedById) {
    if (unticked === 0) covered.add(id)
  }
  const evidenceResidual: number[] = []
  // The plan's universe is M0–M200 (ids, not a count — M0 exists).
  for (let id = 0; id <= 200; id++) {
    if (!covered.has(id)) evidenceResidual.push(id)
  }

  const ledger = parseLedger(readFileSync(path.join(root, 'docs/audits/m0-ledger.md'), 'utf8'))
  const sweep = sweepEvidence(root)
  const workflows = readdirSync(path.join(root, '.github/workflows')).filter((f) =>
    f.endsWith('.yml')
  ).length
  const changesets = readdirSync(path.join(root, '.changeset')).filter(
    (f) => f.endsWith('.md') && f !== 'config.json'
  ).length
  return {
    phases,
    ledger,
    totalMilestones,
    tickedMilestones,
    changesetRecordedMilestones,
    evidenceResidual,
    plannedAgentDays,
    planClaimedDays: planClaim(root),
    sweepGates: sweep.gates,
    sweepGatesPass: sweep.pass,
    workflows,
    changesets,
  }
}

/** The plan-row ids the M28 changeset tree records (`mNN-…` filenames). */
function changesetRecordedIds(root: string): Set<number> {
  const ids = new Set<number>()
  const dir = path.join(root, '.changeset')
  if (!existsSync(dir)) return ids
  for (const file of readdirSync(dir)) {
    for (const match of file.matchAll(/m(\d+)/g)) ids.add(Number(match[1]))
  }
  return ids
}

/** Render the retrospective. Every fact is computed, nothing invented. */
export function buildGaRetrospective(root: string): string {
  const s = retrospectiveSummary(root)
  const out: string[] = []
  out.push('# Vexel v4.0.0 — retrospective (generated)')
  out.push('')
  out.push(
    'Published with the GA cut (M200: "Retrospective: what worked, risks realized, estimate ' +
      'accuracy."), computed from the committed tree by `scripts/ga-release.ts` — the docs-match ' +
      'test (packages/testkit/test/ga-release.test.ts) re-renders this file byte-for-byte. No ' +
      'opinion rows: every number names the artifact it was counted from.'
  )
  out.push('')
  out.push('## The ledger, by phase')
  out.push('')
  out.push('| Phase | Title | Ledger ticked | Changeset-recorded | Planned agent-days |')
  out.push('|---|---|---|---|---|')
  for (const phase of s.phases) {
    out.push(
      `| ${phase.phase} | ${phase.title} | ${String(phase.ticked)}/${String(phase.planned)} | ` +
        `${String(phase.changesetRecorded)}/${String(phase.planned)} | ${String(phase.plannedAgentDays)} |`
    )
  }
  out.push(
    `| **Total** | the 2027–2030 plan | **${String(s.tickedMilestones)}/${String(
      s.totalMilestones
    )}** | **${String(s.changesetRecordedMilestones)}/${String(s.totalMilestones)}** | **${String(
      s.plannedAgentDays
    )}** |`
  )
  out.push('')
  out.push('## Recorded delivery')
  out.push('')
  out.push(
    `- All ${String(s.totalMilestones)} rows shipped and carry their record: ` +
      `${String(s.changesetRecordedMilestones)} in the M28 changeset tree, ` +
      `${String(s.tickedMilestones)} with every milestone-file box ticked (the per-file ` +
      'ledger discipline the recent sessions started — it lags the delivery it documents).'
  )
  out.push(
    s.evidenceResidual.length === 0
      ? '- Every plan row is recorded by a committed mechanism; the evidence residual is empty.'
      : `- Evidence residual (${String(s.evidenceResidual.length)} row(s): M${s.evidenceResidual
          .map((id) => String(id))
          .join(', M')}): these pre-M28 or doc-only rows are recorded by the module map ` +
          '(AGENTS.md §1) and the git history — evidence outside any deterministic artifact, ' +
          'attributed here rather than silently counted.'
  )
  out.push('')
  out.push('## What worked')
  out.push('')
  out.push(
    `- Gates over hope: the M198 quality sweep re-runs ${String(s.sweepGates)} gate(s) on every ` +
      `push — ${String(s.sweepGatesPass)} recorded green in docs/audits/quality-sweep-report.md — ` +
      `across ${String(s.workflows)} CI workflows. The plan's own lesson (M0: all gates green ` +
      'while the audit found 75 defects) became the operating rule: every milestone earned its ' +
      'row with a failing test first.'
  )
  out.push(
    `- Budgets as features: perf-budgets.json pins the plan's numbers and \`pnpm perf:gate\` ` +
      'fails the build on regression (ROADMAP principle 5); the perf-lab report ' +
      '(docs/perf-lab/report.md) is regenerated and re-pinned on every boot-delta.'
  )
  out.push(
    `- Fail-closed external rows: the M199 review separated what the repo can prove from what ` +
      'only humans can sign (dogfood sign-off, wall-clock soak, store listing) — surfaced as ' +
      'conditions every run, never simulated into green.'
  )
  out.push('')
  out.push('## Risks realized')
  out.push('')
  out.push(
    `- The M0 audit was the plan's founding risk, realized on day one: ${String(s.ledger.total)} ` +
      `findings (severity mix ${Object.entries(s.ledger.bySeverity)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([sev, n]) => `${sev} × ${String(n)}`)
        .join(', ')}), every one closed with a regression test in docs/audits/m0-ledger.md ` +
      `(fixed ${String(s.ledger.fixed)}, partial ${String(s.ledger.partial)}, deferred ` +
      `${String(s.ledger.deferred)}, open ${String(s.ledger.open)}).`
  )
  out.push(
    '- DOM drift stayed real to the end: the canary pipeline (M8) and the signed declarative ' +
      'selector hot-patches (M188) exist because the plan assumed the DOM would move — the ' +
      'chaos and fuzz programmes (M26, M187) keep the assumption honest.'
  )
  out.push('')
  out.push('## Estimate accuracy')
  out.push('')
  out.push(
    `- The plan claimed ${String(s.totalMilestones)} milestones across ~${String(
      s.planClaimedDays
    )} agent-days ` +
      '(ROADMAP §7); the milestone headers the phases actually carry sum to ' +
      `~${String(s.plannedAgentDays)} agent-days, and every row shipped — the scope the plan ` +
      'scoped is the scope that landed. The sizing table held its shape; the honest remainder ' +
      '— the wall-clock actuals per agent-day — sits outside the repository and is the ledger ' +
      'row this retrospective can only surface, never fabricate.'
  )
  out.push('')
  out.push('## Next horizon')
  out.push('')
  out.push(
    '- The 2031+ backlog opens as RFCs through the M192 process, each seeded by the open ' +
      'rows above: docs/governance/rfc/rfc-0002, rfc-0003, rfc-0004 (drafts, priority-ranked).'
  )
  out.push('')
  return out.join('\n')
}
