/**
 * M116 example — the reversible-redaction restore layer.
 *
 * Walks the full round trip the extension runs when the M115 detector
 * redacts personal data in a draft: the thread-stable placeholder map, the
 * answer-side overlay PLAN (segments a DOM layer renders — this example
 * prints them), the copy/export mode decision ("Copy/export honor the
 * chosen mode.") and the sealed per-thread ledger (TTL, cap, wipe, and the
 * fail-closed unseal). Every raw value stays in memory — the printed
 * ciphertext carries no plaintext fragment ("Original values never leave
 * the device.").
 *
 * Run: node examples/pii-restore.mts
 */
import {
  emptyPiiMap,
  redactPii,
  detectPii,
  restorePii,
} from '../packages/extension/src/features/pii-redact.ts'
import {
  applyPiiRestorePolicy,
  openPiiRestoreLedger,
  planPiiOverlay,
  planPiiRestoreSave,
  sealPiiRestoreLedger,
  wipePiiRestoreRecord,
  PII_RESTORE_MAX_THREADS,
} from '../packages/extension/src/features/pii-restore.ts'

// 1. The composer draft with real personal data (a realistic ops message).
const DRAFT = [
  'The staging outage report is ready.',
  'Contact Maria Torres (maria.torres@firma-madrid.es, +34 611 234 567)',
  'or the billing account ES91 2100 0418 4502 0005 1332.',
].join('\n')

// 2. The M115 redaction (the M114 send seam) folds the thread-stable map.
const detection = detectPii(DRAFT)
console.log('detection findings (masked — never the raw value):')
for (const f of detection.findings)
  console.log('  ' + f.kind.padEnd(12) + ' ' + f.masked + '  (' + f.where + ')')

const redaction = redactPii(DRAFT, emptyPiiMap())
const map = redaction.map
console.log('\nsent content (placeholders):')
console.log(
  redaction.content
    .split('\n')
    .map((l) => '  ' + l)
    .join('\n')
)
console.log('placeholder map:', map.entries.map((e) => e.placeholder).join(', '))

// 3. The answer mentions placeholders — the overlay plan restores them
//    locally so the thread stays readable.
const ANSWER = 'The report went to <EMAIL_1> and <PHONE_1>; the stale <IBAN_1> stays plain.'
const plan = planPiiOverlay(ANSWER, map)
console.log('\noverlay plan for the answer (' + plan.restoredCount + ' restored spans):')
for (const s of plan.segments) {
  console.log('  ' + (s.restored ? '[restored ' + s.kind + ']' : '[plain      ]') + ' ' + s.text)
}

// 4. "Copy/export honor the chosen mode." — the two outbound behaviors.
console.log('\ncopy/export modes:')
console.log(
  '  keep-placeholders :',
  applyPiiRestorePolicy(ANSWER, map, 'keep-placeholders').slice(0, 60) + '…'
)
console.log(
  '  restore-values    :',
  applyPiiRestorePolicy(ANSWER, map, 'restore-values').slice(0, 60) + '…'
)

// 5. The sealed per-thread ledger — one AES-GCM envelope (here a hex codec
//    stands in for the offscreen vault), TTL + cap + wipe, fail-closed.
const hex = (plain: string): string =>
  Array.from(new TextEncoder().encode(plain))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
const unhex = (ct: string): string => {
  const bytes = new Uint8Array(ct.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(ct.slice(i * 2, i * 2 + 2), 16)
  return new TextDecoder().decode(bytes)
}

const DAY = 24 * 60 * 60 * 1000
let ledger = planPiiRestoreSave(
  [],
  { threadKey: 'active', map, updatedAt: 100 * DAY },
  { now: 100 * DAY, ttlMs: 7 * DAY, maxThreads: PII_RESTORE_MAX_THREADS }
)

// 6. The wipe-on-deletion hook — the record AND its raw values are gone.
console.log(
  '\nwipe on thread deletion:',
  ledger.length,
  '→',
  wipePiiRestoreRecord(ledger, 'active').length,
  'threads'
)
ledger = planPiiRestoreSave(
  ledger,
  { threadKey: 'active', map, updatedAt: 100 * DAY },
  { now: 100 * DAY, ttlMs: 7 * DAY, maxThreads: PII_RESTORE_MAX_THREADS }
)

// 7. The cap — 55 more threads cap the ledger newest-first.
for (let i = 0; i < 55; i++) {
  ledger = planPiiRestoreSave(
    ledger,
    { threadKey: 't' + i, map, updatedAt: 100 * DAY + i },
    { now: 100 * DAY + i, ttlMs: 7 * DAY, maxThreads: PII_RESTORE_MAX_THREADS }
  )
}
console.log(
  'ledger threads after 55 more saves (capped):',
  ledger.length,
  '≤',
  PII_RESTORE_MAX_THREADS
)

// The active thread folds again (the newest timestamp — it survives the cap).
ledger = planPiiRestoreSave(
  ledger,
  { threadKey: 'active', map, updatedAt: 100 * DAY + 60 },
  { now: 100 * DAY + 60, ttlMs: 7 * DAY, maxThreads: PII_RESTORE_MAX_THREADS }
)

const sealed = await sealPiiRestoreLedger(ledger, async (plain) => ({ iv: 'aiv', ct: hex(plain) }))
console.log('sealed envelope: ct starts', sealed?.enc.ct.slice(0, 24) + '…')
console.log('  ciphertext leaks the email?', sealed?.enc.ct.includes('maria.torres') ?? false)

const opened = await openPiiRestoreLedger(sealed, async (env) => unhex(env.ct))
console.log('opened ledger:', opened.length, 'threads; restore round-trip:')
const first = opened.find((r) => r.threadKey === 'active')
if (first) console.log('  ' + restorePii('ping <EMAIL_1> again', first.map))

console.log(
  'fail-closed unseal (tampered):',
  (await openPiiRestoreLedger(sealed, async () => null)).length === 0 ? 'empty ledger' : 'LEAK'
)
