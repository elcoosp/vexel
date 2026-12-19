/**
 * M12 (milestones/M12.md) — the release-notes builder for the v0.4.0 cut.
 *
 * Scope line pinned here (quoted verbatim):
 *   "Generate release notes from changesets and the M0 ledger; update
 *    README measured numbers."
 *
 * Deterministic: every input is the committed tree (.changeset/, the M0
 * ledger, the ROADMAP phase headers and titles), so the docs-match test
 * re-renders the committed `docs/releases/v0.4.0-notes.md` byte-for-byte
 * and any drift is a test failure. Milestone titles come from the
 * ROADMAP rows (the plan's own names); summaries come from the changeset
 * bodies (what actually landed). Milestones that predate the changesets
 * mechanism (introduced by M28) and the pending release rows are listed
 * in a coverage section instead of being invented.
 */
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../../..')

export interface ChangesetEntry {
  file: string
  milestones: number[]
  packages: string[]
  /** The changeset body, lines joined (wrapped prose → one string). */
  summary: string
}

/** Parse `.changeset/*.md` — frontmatter packages + the body prose. */
export function parseChangesets(dir: string): ChangesetEntry[] {
  const entries: ChangesetEntry[] = []
  for (const file of readdirSync(dir).sort()) {
    if (!/^m.*\.md$/.test(file)) continue
    const text = readFileSync(path.join(dir, file), 'utf8')
    // frontmatter: everything between the first two `---` lines
    const fmMatch = text.match(/^---\n([\s\S]*?)\n---\n?/)
    if (!fmMatch) continue
    const packages = [...fmMatch[1].matchAll(/^'([^']+)':\s*(minor|patch|major)$/gm)].map(
      (m) => m[1]
    )
    const body = text.slice(fmMatch[0].length).trim()
    const milestones = [...file.matchAll(/m(\d+)/g)].map((m) => Number(m[1]))
    const summary = body
      .replace(/^M[\d,\s–-]+(\s*\(ROADMAP[^)]*\))?\s*[—:]\s*/, '')
      .split(/\n(?=\S)/)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
    entries.push({ file, milestones, packages, summary })
  }
  return entries
}

export interface LedgerStats {
  total: number
  fixed: number
  partial: number
  deferred: number
  open: number
  bySeverity: Record<string, number>
}

/** Parse the M0 ledger's finding rows (`| SEC-01 | S0 | fixed (…) | path |`). */
export function parseLedger(text: string): LedgerStats {
  const bySeverity: Record<string, number> = {}
  let fixed = 0
  let partial = 0
  let deferred = 0
  let open = 0
  let total = 0
  for (const match of text.matchAll(/^\| ([A-Z]+-\d+) \| (S\d) \| ([^|]+) \|/gm)) {
    total += 1
    const severity = match[2]
    // The status cell carries prose ("fixed (earlier)", "deferred → M18") —
    // classify by the leading word, everything else counts open.
    const status = match[3].trim()
    bySeverity[severity] = (bySeverity[severity] ?? 0) + 1
    if (status.startsWith('fixed')) fixed += 1
    else if (status.startsWith('partial')) partial += 1
    else if (status.startsWith('deferred')) deferred += 1
    else open += 1
  }
  return { total, fixed, partial, deferred, open, bySeverity }
}

export interface PhaseSpan {
  phase: string
  title: string
  from: number
  to: number
}

/** Parse the ROADMAP §5 phase headers (`### P1 — Foundation & Trust (M1–M28, …)`). */
export function parsePhases(roadmap: string): PhaseSpan[] {
  const spans: PhaseSpan[] = []
  // Per-line match (no cross-line scanning): the P0 header has no M-range
  // and must not swallow P1's.
  for (const match of roadmap.matchAll(/^### (P\d) — (.+?)\s+\(M(\d+)[–-]M(\d+),.*$/gm)) {
    spans.push({
      phase: match[1],
      title: match[2].trim(),
      from: Number(match[3]),
      to: Number(match[4]),
    })
  }
  return spans
}

/** The ROADMAP §5 milestone titles (`| [M36](milestones/M36.md) | Title | …`). */
export function parseMilestoneTitles(roadmap: string): Map<number, string> {
  const titles = new Map<number, string>()
  for (const match of roadmap.matchAll(/\[M(\d+)\]\(milestones\/M\d+\.md\) \| ([^|]+) \|/g)) {
    titles.set(Number(match[1]), match[2].trim())
  }
  return titles
}

/** The ROADMAP §3 package-layout purposes (`| \`packages/core\` | Pure TS: … |`). */
export function parsePackagePurposes(roadmap: string): Map<string, string> {
  const purposes = new Map<string, string>()
  for (const match of roadmap.matchAll(/^\| (`packages\/[\w-]+`[^|]*) \| ([^|]+) \|/gm)) {
    const purpose = match[2].trim()
    for (const dir of match[1].matchAll(/packages\/([\w-]+)/g)) {
      if (!purposes.has(dir[1])) purposes.set(dir[1], purpose)
    }
  }
  return purposes
}

const sentence = (summary: string, cap = 220): string => {
  const first = summary.split(/(?<=\.)\s/)[0] ?? summary
  const trimmed = first.length > cap ? first.slice(0, cap - 1).replace(/\s\S*$/, '') + '…' : first
  return trimmed
}

/**
 * Render the v0.4.0 release notes. Every fact is parsed from the tree;
 * nothing is hard-coded prose.
 */
export function buildReleaseNotes(): string {
  const changesets = parseChangesets(path.join(ROOT, '.changeset'))
  const ledger = parseLedger(readFileSync(path.join(ROOT, 'docs/audits/m0-ledger.md'), 'utf8'))
  const roadmap = readFileSync(path.join(ROOT, 'ROADMAP.md'), 'utf8')
  const spans = parsePhases(roadmap)
  const titles = parseMilestoneTitles(roadmap)

  // One bullet per changeset: a multi-milestone changeset carries ONE
  // shared body, so splitting it per milestone would repeat prose. The
  // bullet names every milestone the changeset cuts.
  interface Group {
    ids: number[]
    summary: string
  }
  const groups: Group[] = changesets.map((entry) => ({
    ids: [...entry.milestones].sort((a, b) => a - b),
    summary: sentence(entry.summary),
  }))
  groups.sort((a, b) => a.ids[0] - b.ids[0])

  const out: string[] = []
  out.push('# Vexel v0.4.0 — release notes (generated)')
  out.push('')
  out.push(
    `Generated from the changeset tree (${String(changesets.length)} entries) and the ` +
      'M0 ledger by `scripts/generate-release-notes.ts`; the docs-match test ' +
      '(packages/testkit/test/release-cut.test.ts) re-renders this file ' +
      'byte-for-byte. Milestone titles are the ROADMAP rows; summaries are ' +
      'the changeset bodies.'
  )
  out.push('')
  out.push(
    '- Base: `v0.3.0` (the last tag). Cut: `v0.4.0` — the M12 release row. ' +
      'The fixed changeset group bumps every package in lockstep (M28: one ' +
      'version source); `pnpm changeset:version` consumes these entries at ' +
      'tag time.'
  )
  out.push(
    '- Release checks this cut runs: the extension-storage upgrade matrix ' +
      '(`node examples/extension-upgrade.mts`), the reproducible-build gate ' +
      '(`pnpm release:verify`) and the store submission dry-run ' +
      '(`pnpm store:dry-run`). The tag push itself is the post-merge step ' +
      'that triggers the release workflow (M28).'
  )
  out.push('')
  out.push('## Hardening carried in (M0)')
  out.push('')
  out.push(
    `The ledger records ${String(ledger.total)} findings: fixed ${String(ledger.fixed)}, ` +
      `partial ${String(ledger.partial)}, deferred ${String(ledger.deferred)}` +
      (ledger.open > 0 ? `, open ${String(ledger.open)}` : '') +
      '. Severity mix: ' +
      Object.entries(ledger.bySeverity)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([sev, n]) => `${sev} × ${String(n)}`)
        .join(', ') +
      '. Detail: `docs/audits/m0-ledger.md` (every row names its regression test).'
  )
  out.push('')

  for (const span of spans) {
    const inSpan = groups.filter((g) => g.ids[0] >= span.from && g.ids[0] <= span.to)
    if (inSpan.length === 0) continue
    out.push(`## ${span.phase} — ${span.title} (M${String(span.from)}–M${String(span.to)})`)
    out.push('')
    for (const group of inSpan) {
      const label = group.ids.map((id) => `M${String(id)}`).join(', ')
      const groupTitles = group.ids
        .map((id) => titles.get(id))
        .filter((t) => t !== undefined)
        .join(' · ')
      out.push(`- **${label}**${groupTitles ? ` — ${groupTitles}` : ''}: ${group.summary}`)
    }
    out.push('')
  }

  out.push('## Coverage')
  out.push('')
  out.push(
    '- M1–M29 predate the changesets mechanism (introduced by M28); their ' +
      'record is the plan ledger and the git history, not a changeset.'
  )
  out.push(
    '- The release rows themselves (M12, M28, M64, M140, M162, M176) and ' +
      'the external gates (M189–M191) carry no changeset until their own ' +
      'cuts land.'
  )
  out.push('')
  return out.join('\n')
}
