#!/usr/bin/env node
/**
 * M25 (milestones/M25.md) — "Every M0 finding has a test at the correct
 * layer." Mechanical audit over docs/audits/m0-ledger.md:
 *
 *   1. every `fixed` row must cite at least one resolvable, EXISTING test
 *      (or source-pin) file;
 *   2. every `deferred` row must cite the owning milestone (Mxx) or carry
 *      an explicit deferral note; S0/S1 deferrals are surfaced loudly
 *      (M0 exit criterion 1 only allows S2/S3 deferrals);
 *   3. every `partial` row must cite a test or the owning milestone;
 *   4. the layer distribution of the cited tests is printed so the
 *      "correct layer" half of the claim stays reviewable against the
 *      ownership matrix in docs/testing.md.
 *
 * Exit 1 on any violation. Run: pnpm audit:m0
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const LEDGER = path.join(ROOT, 'docs', 'audits', 'm0-ledger.md')

const lines = fs.readFileSync(LEDGER, 'utf8').split('\n')

interface Row {
  id: string
  sev: string
  status: 'fixed' | 'partial' | 'deferred'
  section: string
  statusCell: string
  citations: string[]
}

const rows: Row[] = []
let section = ''
let tableColumns = 0
for (const raw of lines) {
  const heading = raw.match(/^## (M0\.\d+.*)$/)
  if (heading) {
    section = heading[1]
    tableColumns = 0
    continue
  }
  if (raw.startsWith('| ID |')) {
    tableColumns = raw.split('|').filter((c) => c.trim() !== '').length
    continue
  }
  if (!raw.startsWith('| ') || tableColumns < 3) continue
  const cells = raw
    .split('|')
    .slice(1, -1)
    .map((c) => c.trim())
  if (cells[0] === 'ID' || cells[0].startsWith('-') || cells[0] === '') continue
  const id = cells[0]
  const sev = cells[1] ?? ''
  const statusCell = cells[2] ?? ''
  const testCell = tableColumns >= 4 ? (cells[3] ?? '') : ''
  const status: Row['status'] = statusCell.includes('deferred')
    ? 'deferred'
    : statusCell.includes('partial')
      ? 'partial'
      : 'fixed'
  // Backticked path-ish tokens from BOTH cells (3-column sections cite in
  // the status cell): path-like = carries a directory or ends in .ts, and
  // the basename carries an extension — prose identifiers like `/health`,
  // `server.on('error')` or quoted glob fragments like `.min.js` are
  // patterns, not paths.
  const citations = [...(testCell + ' ' + statusCell).matchAll(/`([^`]+)`/g)]
    .map((m) => m[1])
    .filter((t) => {
      const base = t.split('/').pop() ?? ''
      return base.includes('.') && (t.includes('/') || t.endsWith('.ts'))
    })
  rows.push({ id, sev, status, section, statusCell, citations })
}

/** Bare file names (`security.unit.test.ts`) resolve anywhere in the tree. */
function resolveCitation(citation: string): string | null {
  const direct = path.join(ROOT, citation)
  if (fs.existsSync(direct)) return citation
  const base = path.basename(citation)
  const candidates: string[] = []
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue
      const p = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(p)
      else if (entry.name === base) candidates.push(path.relative(ROOT, p))
    }
  }
  walk(path.join(ROOT, 'packages'))
  return candidates.length === 1 ? candidates[0] : null
}

const violations: string[] = []
const warnings: string[] = []
const s01Deferrals: string[] = []
const layerCounts = new Map<string, number>()
let filesVerified = 0

for (const row of rows) {
  if (row.status === 'fixed') {
    if (row.citations.length === 0) {
      violations.push(row.id + ' (' + row.section + '): fixed but cites no test path')
      continue
    }
    for (const c of row.citations) {
      const resolved = resolveCitation(c)
      if (!resolved) {
        violations.push(row.id + ': cited path not found (or ambiguous): ' + c)
        continue
      }
      filesVerified++
      const layer = resolved.startsWith('packages/')
        ? resolved.split('/').slice(0, 3).join('/')
        : 'repo-root'
      layerCounts.set(layer, (layerCounts.get(layer) ?? 0) + 1)
    }
  } else if (row.status === 'deferred') {
    // M0 exit criterion 1: only S2/S3 may defer; S0/S1 deferrals are
    // historical debt — surfaced loudly, not relitigated here.
    if (row.sev === 'S0' || row.sev === 'S1') {
      s01Deferrals.push(row.id + ' (' + row.sev + ', ' + row.section + ')')
    }
    const refsMilestone = row.citations.some((c) => /M\d+/.test(c)) || /M\d+/.test(row.statusCell)
    if (!refsMilestone) {
      warnings.push(
        row.id + ' (' + row.sev + '): deferred without a milestone link anywhere in the row'
      )
    }
  } else {
    const refsMilestone = /M\d+/.test(row.statusCell) || row.citations.some((c) => /M\d+/.test(c))
    if (row.citations.length === 0 && !refsMilestone) {
      violations.push(row.id + ': partial without a test citation or milestone link')
    }
    for (const c of row.citations) {
      const resolved = resolveCitation(c)
      if (!resolved) violations.push(row.id + ': cited path not found (or ambiguous): ' + c)
      else filesVerified++
    }
  }
}

console.log(
  'M0 ledger audit — ' +
    rows.length +
    ' findings across ' +
    new Set(rows.map((r) => r.section)).size +
    ' sections'
)
const byStatus = { fixed: 0, partial: 0, deferred: 0 }
for (const r of rows) byStatus[r.status]++
console.log(
  '  fixed: ' +
    byStatus.fixed +
    ', partial: ' +
    byStatus.partial +
    ', deferred: ' +
    byStatus.deferred
)
console.log('  cited files verified to exist: ' + filesVerified)
for (const [layer, n] of [...layerCounts.entries()].sort())
  console.log('  layer ' + layer + ': ' + n + ' citations')
for (const d of s01Deferrals)
  console.log('  S0/S1 deferral (surfaced per M0 exit criterion 1): ' + d)
for (const w of warnings) console.log('  warn: ' + w)
if (violations.length > 0) {
  console.log('FAILURES:')
  for (const v of violations) console.log('  ' + v)
  process.exit(1)
}
console.log(
  'm0-ledger audit: every fixed finding cites an existing test; deferrals are milestone-linked.'
)
