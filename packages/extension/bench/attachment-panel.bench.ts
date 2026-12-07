/**
 * M41 bench — the attachment manager ledger.
 *
 * The ledger rebuilds on EVERY composer mutation (the ≤300 ms sync seam),
 * so the full build+totals must stay far below the render budget even on
 * attachment-heavy composers.
 */
import { buildAttachmentLedger, reorderNames } from '../src/features/attachment-ledger.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_LEDGER_MS = 1
const BUDGET_REORDER_MS = 0.1

let ok = true

// 1. a 50-attachment composer (40 input files + 10 host chips)
const files = Array.from({ length: 40 }, (_, i) => ({
  name: 'paste-file-' + i + '.txt',
  bytes: 1000 + i,
  content: null,
}))
const chips = Array.from({ length: 10 }, (_, i) => ({
  name: 'chip-' + i + '.bin',
  root: { isConnected: true } as unknown as HTMLElement,
  removeControl: null,
}))
const ledgerSamples: number[] = []
for (let i = 0; i < 300; i++) {
  const t0 = process.hrtime.bigint()
  const ledger = buildAttachmentLedger(files, chips, { tokenBudget: 60_000, scanMode: 'warn' })
  if (ledger.items.length !== 50) throw new Error('ledger regression')
  ledgerSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const ledgerP95 = percentile95(ledgerSamples)
console.log(
  '  ledger build (50 attachments) p95: ' +
    ledgerP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_LEDGER_MS) +
    ' ms)'
)
if (ledgerP95 > BUDGET_LEDGER_MS) ok = false

// 2. the reorder algebra (per move click)
const names = Array.from({ length: 40 }, (_, i) => 'paste-file-' + i + '.txt')
const reorderSamples: number[] = []
for (let i = 0; i < 400; i++) {
  const t0 = process.hrtime.bigint()
  const next = reorderNames(names, i % names.length, (i + 7) % names.length)
  if (next.length !== names.length) throw new Error('reorder regression')
  reorderSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const reorderP95 = percentile95(reorderSamples)
console.log(
  '  reorder (40 names) p95: ' +
    reorderP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_REORDER_MS) +
    ' ms)'
)
if (reorderP95 > BUDGET_REORDER_MS) ok = false

if (!ok) {
  console.error('M41 attachment-panel bench over budget — investigate before landing.')
  process.exit(1)
}
console.log('M41 attachment-panel bench done.')
