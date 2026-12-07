/**
 * M41 example — the attachment manager ledger (pure core, NO DOM).
 *
 * Walks the seams the milestone added:
 * 1. the ledger — file-input attachments and host chips merged with
 *    de-dup, per-item size/tokens/secret status (the M18 engine),
 * 2. the budget meter — warn at >80%, over at >100% of the token budget,
 * 3. the reorder algebra — bounded moves that can never drop a file.
 *
 * The DOM surface (`features/attachment-panel.ts`) renders this ledger in
 * a Shadow-DOM dialog anchored to the composer, syncs within 300 ms via a
 * scoped MutationObserver, and removes REAL attachments through the M40
 * file seam or the adapter's verified chip removal.
 *
 * Run: node examples/attachment-panel.mts
 */
import {
  BUDGET_WARN_RATIO,
  buildAttachmentLedger,
  reorderNames,
} from '../packages/extension/src/features/attachment-ledger.ts'

const files = [
  {
    name: 'paste-code-python-1a2b3c4d.py',
    bytes: 4096,
    content: 'def add(a, b):\n    return a + b\n',
  },
  { name: 'paste-json-5e6f7a8b.json', bytes: 640, content: '{"ok": true, "count": 3}' },
  { name: 'paste-9f0e1d2c.txt', bytes: 8192, content: null },
  {
    name: 'paste-leaky-7777777.txt',
    bytes: 60,
    content: 'aws_access_key_id = AKIAIOSFODNN7EXAMPLE',
  },
]
const chips = [
  { name: 'trace-run.log', root: {}, removeControl: { tag: 'button' } },
  { name: 'blob.bin', root: {}, removeControl: null },
]

console.log('1. buildAttachmentLedger(files, chips, { tokenBudget, scanMode })')
const ledger = buildAttachmentLedger(files, chips, { tokenBudget: 4000, scanMode: 'warn' })
for (const item of ledger.items) {
  const status =
    item.secretStatus === 'findings' ? '⚠ secrets ×' + item.findingsCount : item.secretStatus
  const rights = [
    item.renameable ? 'rename' : null,
    item.reorderable ? 'reorder' : null,
    item.removeable ? 'remove' : null,
  ]
    .filter(Boolean)
    .join('/')
  console.log(
    '   ' +
      item.id.padEnd(38) +
      ' ' +
      String(item.tokens).padStart(4) +
      ' tok · ' +
      item.bytes +
      ' B · ' +
      status.padEnd(16) +
      ' · ' +
      rights
  )
}

console.log(
  '\n2. totals + the budget meter (warn at >' + BUDGET_WARN_RATIO * 100 + '%, over at >100%)'
)
console.log('   count  : ' + ledger.totals.count)
console.log('   bytes  : ' + ledger.totals.bytes)
console.log('   tokens : ' + ledger.totals.tokens + ' of ' + ledger.totals.tokenBudget)
console.log(
  '   ratio  : ' +
    ledger.totals.budgetRatio.toFixed(2) +
    ' → warn=' +
    ledger.totals.warn +
    ' over=' +
    ledger.totals.over
)

console.log('\n3. reorderNames — the host-allows move (input-backed only)')
const names = files.map((f) => f.name)
console.log('   from   : ' + names.join(', '))
console.log('   move 0→2: ' + reorderNames(names, 0, 2).join(', '))
console.log('   move 9→0 (out of range, no-op): ' + reorderNames(names, 9, 0).join(', '))
