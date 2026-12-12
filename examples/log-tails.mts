/**
 * M80 example — log and stream tails with filters and redaction.
 *
 * Walks the surface M80 introduces (milestones/M80.md) over a synthetic
 * service log — no filesystem, the pure core engine end to end:
 *
 *   parse + level/timestamps  -> the window records the panel renders
 *   filters                   -> level set + user regex + time window,
 *                                with consecutive dedupe counted honestly
 *   redaction                 -> the M18 engine plus the basic PII rules
 *                                run BEFORE anything leaves (a planted
 *                                AWS key and an email/IP never survive)
 *   the bounded window        -> maxLines/maxBytes backpressure with the
 *                                dropped-oldest counter (no UI jank)
 *   rotation                  -> the cursor decision when the file shrank
 *                                under the cursor (never loses lines)
 *   the snapshot attach       -> the summary header (time range, counts)
 *                                over the M47-fenced body, budget-metered
 *                                with an honest over-budget verdict
 *
 * Run: node examples/log-tails.mts
 */
import {
  filterTailRecords,
  newTailWindow,
  parseTailLine,
  planTailRead,
  planTailSnapshot,
  pushTailRecord,
  redactTailRecords,
  type TailRecord,
} from '../packages/core/src/log-tails.ts'

// -- the synthetic tail window: a realistic mixed stream ---------------------

const LINES: readonly string[] = [
  '2026-03-01T10:00:00Z INFO service boot complete (pid 412)',
  '2026-03-01T10:00:01Z DEBUG cache warmed 512 entries',
  '2026-03-01T10:00:02Z INFO request GET /api/health 200 3ms from 10.0.0.7',
  '2026-03-01T10:00:03Z WARN slow query 1.4s on /api/reports',
  'deploy key AWS_ACCESS_KEY_ID=AKIAQZXD4PLNK7ZJBOC2 rotated',
  '2026-03-01T10:00:04Z ERROR db connection refused (retry 1) notify admin@example.com',
  'ERROR db connection refused (retry 1) notify admin@example.com',
  'ERROR db connection refused (retry 1) notify admin@example.com',
  '2026-03-01T10:00:07Z INFO db pool recovered',
  '2026-03-01T10:00:08Z INFO request GET /api/health 200 2ms from 10.0.0.7',
]

const records: readonly TailRecord[] = LINES.map((text, i) => parseTailLine(text, i + 1))
console.log('— parsed window (level + timestamp per line) —')
for (const rec of records.slice(0, 3)) {
  console.log(
    '  line ' +
      String(rec.line) +
      ' level=' +
      rec.level +
      ' ts=' +
      String(rec.tsMs) +
      ' :: ' +
      rec.text.slice(0, 48) +
      '…'
  )
}

// -- filters: level + regex + time window, with consecutive dedupe -----------

const filtered = filterTailRecords(records, {
  levels: ['error'],
  sinceMs: Date.parse('2026-03-01T10:00:03Z'),
})
console.log('\n— filter: levels [error] since 10:00:03 —')
if (filtered.ok) {
  for (const rec of filtered.records)
    console.log('  kept line ' + String(rec.line) + ' :: ' + rec.text)
}

const deduped = filterTailRecords(records, { dedupe: true })
console.log('\n— dedupe: consecutive repeats collapse into counted runs —')
if (deduped.ok) {
  for (const rec of deduped.records) {
    if (rec.count !== undefined) {
      console.log(
        '  run ×' +
          String(rec.count) +
          ' (lines ' +
          String(rec.line) +
          '–' +
          String(rec.lastLine) +
          ') :: ' +
          rec.text
      )
    }
  }
  console.log('  saved ' + String(deduped.dedupedLines) + ' lines')
}

const bad = filterTailRecords(records, { regex: '([unclosed' })
console.log('\n— invalid user regex is a verdict, not a throw —')
if (!bad.ok) console.log('  ' + bad.code + ': ' + bad.reason)

// -- redaction runs BEFORE anything leaves -----------------------------------

const redacted = redactTailRecords(records)
console.log('\n— redaction (M18 engine + basic PII) —')
console.log('  secrets redacted: ' + String(redacted.secretRedactions))
console.log('  personal values redacted: ' + String(redacted.piiRedactions))
console.log('  ' + redacted.records[4]?.text)
console.log('  ' + redacted.records[5]?.text)

// -- backpressure: the bounded render window ---------------------------------

let win = newTailWindow({ maxLines: 3, maxBytes: 4096 })
for (const rec of redacted.records) win = pushTailRecord(win, rec)
console.log('\n— bounded window (maxLines 3) —')
console.log(
  '  kept ' +
    String(win.records.length) +
    ' · dropped ' +
    String(win.dropped) +
    ' · newest: ' +
    (win.records[win.records.length - 1]?.text ?? '')
)

// -- rotation: the cursor decision when the file shrank ----------------------

const cursor = 4096
const rotated = planTailRead(cursor, 512, 256 * 1024)
console.log('\n— rotation (cursor 4096, file now 512 bytes) —')
if (rotated.ok) {
  console.log(
    '  rotated=' +
      String(rotated.rotated) +
      ' → re-read bytes [' +
      String(rotated.start) +
      ', ' +
      String(rotated.end) +
      ')'
  )
}

// -- the snapshot attach: summary header + budget meter ----------------------

const attach = planTailSnapshot(records, { budgetTokens: 4000, maxLines: 200 })
console.log('\n— snapshot attach (budget 4000 tokens) —')
if (attach.ok) {
  console.log(
    '  attachTokens ' +
      String(attach.snapshot.attachTokens) +
      ' withinBudget ' +
      String(attach.snapshot.withinBudget)
  )
  console.log('  summary: ' + JSON.stringify(attach.snapshot.summary))
  console.log(attach.snapshot.payload)
}

const tight = planTailSnapshot(records, { budgetTokens: 120 })
if (tight.ok) {
  console.log('\n— a 120-token budget shrinks to the NEWEST lines honestly —')
  console.log(
    '  kept ' +
      String(tight.snapshot.summary.keptLines) +
      '/' +
      String(tight.snapshot.summary.totalLines) +
      ' · droppedOldest ' +
      String(tight.snapshot.summary.droppedOldest) +
      ' · withinBudget ' +
      String(tight.snapshot.withinBudget)
  )
}
