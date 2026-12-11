/**
 * M192 bench — the governance engine's pure path.
 *
 * The RFC validator replays a record's history on every committed-RFC
 * check (the docs-match contract runs it in CI), the ladder decision
 * table runs per permission question, the curation checklist runs per
 * curated issue, and the status board renders per corpus read. Budgets
 * keep a maintainer-scale governance corpus (50 RFCs) inside one
 * render — process tooling must never be the reason the process is
 * slow.
 */
import {
  canPerform,
  grantsFor,
  nextRole,
  validateGoodFirstIssue,
} from '../src/governance/ladder.ts'
import {
  renderRfcStatusBoard,
  rfcRecordFromDoc,
  validateRfc,
  type RfcEvent,
  type RfcRecord,
} from '../src/governance/rfc.ts'
import { readFileSync } from 'node:fs'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

// Measured baselines on the CI-class runner (Node 24, linux x64): the
// validator is a linear walk over ≤ 6 history events, the decision
// table is a set lookup, the board render is string assembly — the
// budgets pin that scale with headroom.
const BUDGET_VALIDATE_MS = 0.05
const BUDGET_CAN_PERFORM_MS = 0.01
const BUDGET_GFI_MS = 0.02
const BUDGET_BOARD_MS = 1
const BUDGET_PARSE_MS = 0.1

let ok = true
function check(label: string, value: number, budget: number): void {
  const pass = value <= budget
  if (!pass) ok = false
  console.log(
    '  ' +
      label +
      ': ' +
      value.toFixed(4) +
      ' ms p95 (budget ≤ ' +
      budget +
      ' ms) — ' +
      (pass ? 'ok' : 'FAIL')
  )
}

const DAY = 86_400_000
const T0 = Date.UTC(2029, 6, 1)

/** A maintainer-scale governance corpus: 50 RFCs across the lifecycle. */
function corpus(): RfcRecord[] {
  const records: RfcRecord[] = []
  const statuses = ['accepted', 'rejected', 'withdrawn', 'review', 'last-call'] as const
  for (let i = 0; i < 50; i++) {
    const final = statuses[i % statuses.length]!
    const proposedAt = T0 + (i % 12) * DAY
    const history: RfcEvent[] = [{ status: 'draft', at: proposedAt }]
    history.push({ status: 'review', at: proposedAt + 1 * DAY, by: 'elcoosp' })
    if (final === 'last-call' || final === 'accepted' || final === 'rejected') {
      history.push({ status: 'last-call', at: proposedAt + 9 * DAY, by: 'elcoosp' })
    }
    if (final === 'accepted' || final === 'rejected') {
      history.push({
        status: final,
        at: proposedAt + 16 * DAY,
        by: 'elcoosp',
        byRole: 'maintainer',
      })
    }
    if (final === 'withdrawn') history.push({ status: 'withdrawn', at: proposedAt + 3 * DAY })
    records.push({
      id: 'rfc-' + String(i).padStart(4, '0'),
      title: 'Proposal number ' + String(i),
      status: final,
      authors: ['elcoosp'],
      shepherd: 'elcoosp',
      proposedAt,
      history,
    })
  }
  return records
}

const records = corpus()

// 1. the RFC validator (per committed-RFC check)
const validateSamples: number[] = []
for (let i = 0; i < 400; i++) {
  const t0 = process.hrtime.bigint()
  const verdict = validateRfc(records[i % records.length]!)
  if (typeof verdict.ok !== 'boolean') throw new Error('validate regression')
  validateSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('validateRfc (full history replay)', percentile95(validateSamples), BUDGET_VALIDATE_MS)

// 2. the ladder decision table (per permission question)
const canPerformSamples: number[] = []
for (let i = 0; i < 1000; i++) {
  const t0 = process.hrtime.bigint()
  const allowed = canPerform('maintainer', i % 2 === 0 ? 'merge' : 'governance-change')
  if (typeof allowed !== 'boolean') throw new Error('canPerform regression')
  canPerformSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('canPerform (decision table)', percentile95(canPerformSamples), BUDGET_CAN_PERFORM_MS)

// 2b. the cumulative grant set (per ladder query)
const grantsSamples: number[] = []
for (let i = 0; i < 1000; i++) {
  const t0 = process.hrtime.bigint()
  const grants = grantsFor('lead')
  if (grants.size === 0) throw new Error('grantsFor regression')
  grantsSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('grantsFor (cumulative set)', percentile95(grantsSamples), BUDGET_CAN_PERFORM_MS)

// 2c. the ladder walk
if (nextRole('regular') !== 'maintainer') throw new Error('nextRole regression')

// 3. the curation checklist (per curated issue)
const gfiSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const verdict = validateGoodFirstIssue({
    id: 'gfi-' + String(i),
    title: 'Fix a docs typo',
    scopeLabel: 'docs',
    hasSteps: true,
    mentor: 'elcoosp',
    estimateDays: 1,
  })
  if (!verdict.ok) throw new Error('gfi regression')
  gfiSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('validateGoodFirstIssue (checklist)', percentile95(gfiSamples), BUDGET_GFI_MS)

// 4. the status board over the 50-record corpus
const boardSamples: number[] = []
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  const board = renderRfcStatusBoard(records)
  if (!board.includes('# RFC status board')) throw new Error('board regression')
  boardSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('renderRfcStatusBoard over 50 records', percentile95(boardSamples), BUDGET_BOARD_MS)

// 5. the frontmatter parser over the committed RFC-0001 document
const rfc0001 = readFileSync(
  new URL('../../../docs/governance/rfc/rfc-0001-adopt-community-governance.md', import.meta.url),
  'utf8'
)
const parseSamples: number[] = []
for (let i = 0; i < 400; i++) {
  const t0 = process.hrtime.bigint()
  const record = rfcRecordFromDoc(rfc0001)
  if (record.id !== 'rfc-0001') throw new Error('parse regression')
  parseSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const parseP95 = percentile95(parseSamples)
check('rfcRecordFromDoc over the committed RFC-0001', parseP95, BUDGET_PARSE_MS)
if (validateRfc(rfcRecordFromDoc(rfc0001)).ok !== true) throw new Error('RFC-0001 must validate')

console.log(ok ? 'M192 governance bench: all budgets ok' : 'M192 governance bench: BUDGET FAIL')
if (!ok) process.exit(1)
