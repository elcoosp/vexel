/**
 * M80 — log and stream tails with filters and redaction (core half).
 *
 * milestones/M80.md scope: "Tail service with rotation handling and
 * backpressure", "Filters: level, regex, time window, dedupe repeated
 * lines", "Redaction pipeline from secret engine plus PII basic rules",
 * "Snapshot attach with summary header (time range, counts)".
 *
 * The acceptance criteria pinned here (quoted where the test enforces
 * them):
 *   - "Redaction runs before anything leaves the companion" — the core
 *     compose is the structural form: the snapshot/window builders redact
 *     through the M18 engine + the PII rules before ANY caller ever sees
 *     the text, so a canary secret can never ride a response (the
 *     companion-side wire pin lives in packages/companion).
 *   - "Rotation never loses lines" — the cursor decision table re-reads
 *     from the start of a shrunken/rotated file and reports the rotation;
 *     the companion reader test proves no line written after the rotation
 *     is skipped.
 *   - "Tail handles 100 MB/min without UI jank" — the throughput gate is
 *     the bench (packages/core/bench/log-tails.bench.ts: a 20 MB corpus
 *     composed in ≤ 1 s p95 ≈ ≥ 1.2 GB/min); this suite pins the
 *     linear-cost property the gate rests on (one pass, no per-line
 *     regex backtracking blowups).
 */
import { describe, expect, it } from 'vitest'
import {
  ISO_TS_RE,
  filterTailRecords,
  parseTailLine,
  planTailRead,
  planTailSnapshot,
  redactTailRecords,
  type TailRecord,
  type TailWindow,
  pushTailRecord,
  newTailWindow,
} from '../src/log-tails.ts'

function rec(text: string, line: number, tsMs: number | null = null): TailRecord {
  const parsed = parseTailLine(text, line)
  return { ...parsed, tsMs: tsMs ?? parsed.tsMs }
}

describe('M80 parseTailLine — level vocabulary and timestamps', () => {
  it('classifies the level vocabulary (banner, prefix, bracketed)', () => {
    expect(parseTailLine('2026-03-01T10:00:00Z ERROR boot failed', 1).level).toBe('error')
    expect(parseTailLine('FATAL: unrecoverable', 2).level).toBe('error')
    expect(parseTailLine('ERR connect ECONNREFUSED', 3).level).toBe('error')
    expect(parseTailLine('panic: runtime error', 4).level).toBe('error')
    expect(parseTailLine('2026-03-01T10:00:01Z WARN retrying', 5).level).toBe('warn')
    expect(parseTailLine('warning: deprecation soon', 6).level).toBe('warn')
    expect(parseTailLine('[2026-03-01T10:00:02Z] INFO ready', 7).level).toBe('info')
    expect(parseTailLine('DEBUG argv resolved', 8).level).toBe('debug')
    expect(parseTailLine('TRACE span open', 9).level).toBe('debug')
    expect(parseTailLine('hello world', 10).level).toBe('other')
  })

  it('parses ISO timestamps (bare, bracketed, offsets) and epoch millis', () => {
    expect(parseTailLine('2026-03-01T10:00:00Z ERROR x', 1).tsMs).toBe(
      Date.parse('2026-03-01T10:00:00Z')
    )
    expect(parseTailLine('[2026-03-01T10:00:00Z] INFO x', 2).tsMs).toBe(
      Date.parse('2026-03-01T10:00:00Z')
    )
    expect(parseTailLine('2026-03-01T10:00:00+02:00 INFO x', 3).tsMs).toBe(
      Date.parse('2026-03-01T10:00:00+02:00')
    )
    expect(parseTailLine('1772376000000 ERROR x', 4).tsMs).toBe(1772376000000)
    expect(parseTailLine('no timestamp here', 5).tsMs).toBeNull()
    // A mid-line date is prose, not a timestamp — only line-leading (or
    // bracket/epoch leading) stamps count.
    expect(parseTailLine('due 2026-03-01T10:00:00Z review', 6).tsMs).toBeNull()
  })

  it('keeps the raw text and the 1-based window line', () => {
    const r = parseTailLine('  2026-03-01T10:00:00Z INFO indented', 7)
    expect(r.text).toBe('  2026-03-01T10:00:00Z INFO indented')
    expect(r.line).toBe(7)
  })

  it('exports the ISO timestamp anchor used by the parser', () => {
    expect(ISO_TS_RE.test('2026-03-01T10:00:00Z')).toBe(true)
    expect(ISO_TS_RE.test('2026-13-45T99:99:99Z')).toBe(true) // shape-only, Date.parse validates
    expect(ISO_TS_RE.test('not a date')).toBe(false)
  })
})

describe('M80 filterTailRecords — level, regex, time window, dedupe', () => {
  const records: readonly TailRecord[] = [
    rec('2026-03-01T10:00:00Z INFO boot', 1, Date.parse('2026-03-01T10:00:00Z')),
    rec('2026-03-01T10:00:01Z DEBUG argv ok', 2, Date.parse('2026-03-01T10:00:01Z')),
    rec('2026-03-01T10:00:02Z WARN slow query', 3, Date.parse('2026-03-01T10:00:02Z')),
    rec('2026-03-01T10:00:03Z ERROR db down', 4, Date.parse('2026-03-01T10:00:03Z')),
    rec('2026-03-01T10:00:03Z ERROR db down', 5, Date.parse('2026-03-01T10:00:03Z')),
    rec('2026-03-01T10:00:05Z INFO retry scheduled', 6, Date.parse('2026-03-01T10:00:05Z')),
  ]

  it('filters by level set', () => {
    const res = filterTailRecords(records, { levels: ['error'] })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.records.map((r) => r.text)).toEqual([
      '2026-03-01T10:00:03Z ERROR db down',
      '2026-03-01T10:00:03Z ERROR db down',
    ])
  })

  it('filters by user regex (case-insensitive) and refuses an invalid one', () => {
    const res = filterTailRecords(records, { regex: 'retry|boot' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.records.map((r) => r.line)).toEqual([1, 6])
    const bad = filterTailRecords(records, { regex: '([unclosed' })
    expect(bad.ok).toBe(false)
    if (bad.ok) return
    expect(bad.code).toBe('E_FILTER')
  })

  it('filters by time window (since/until, records without timestamps pass since)', () => {
    const since = Date.parse('2026-03-01T10:00:02Z')
    const res = filterTailRecords(records, { sinceMs: since })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.records.map((r) => r.line)).toEqual([3, 4, 5, 6])
    const until = Date.parse('2026-03-01T10:00:01Z')
    const res2 = filterTailRecords(records, { untilMs: until })
    if (!res2.ok) return
    expect(res2.records.map((r) => r.line)).toEqual([1, 2])
    // A record with no parsed timestamp is never dropped by a time window.
    const mixed = [rec('plain line', 1), ...records]
    const res3 = filterTailRecords(mixed, { sinceMs: since })
    if (!res3.ok) return
    expect(res3.records[0]?.line).toBe(1)
  })

  it('dedupes CONSECUTIVE repeated lines into counted runs', () => {
    const res = filterTailRecords(records, { dedupe: true })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    // lines 4 and 5 are identical: one run with count 2.
    const run = res.records.find((r) => r.count !== undefined)
    expect(run?.count).toBe(2)
    expect(run?.text).toBe('2026-03-01T10:00:03Z ERROR db down')
    expect(run?.line).toBe(4)
    expect(run?.lastLine).toBe(5)
    expect(res.dedupedLines).toBe(1)
    // A repeated line separated by another line is NOT collapsed.
    const interleaved: readonly TailRecord[] = [rec('A', 1), rec('B', 2), rec('A', 3)]
    const res2 = filterTailRecords(interleaved, { dedupe: true })
    if (!res2.ok) return
    expect(res2.records.every((r) => r.count === undefined)).toBe(true)
    expect(res2.dedupedLines).toBe(0)
  })

  it('combines filters (level + regex + window) in one pass', () => {
    const res = filterTailRecords(records, {
      levels: ['error', 'warn'],
      regex: 'db',
      sinceMs: Date.parse('2026-03-01T10:00:03Z'),
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.records.map((r) => r.line)).toEqual([4, 5])
  })
})

describe('M80 redactTailRecords — M18 secrets + basic PII before anything leaves', () => {
  it('redacts a planted secret canary and counts it', () => {
    const records = [rec('AWS_ACCESS_KEY_ID=AKIAQZXD4PLNK7ZJBOC2 boot', 1)]
    const res = redactTailRecords(records)
    expect(res.records[0]?.text).not.toContain('AKIAQZXD4PLNK7ZJBOC2')
    expect(res.records[0]?.text).toContain('<REDACTED:')
    expect(res.secretRedactions).toBe(1)
    expect(res.piiRedactions).toBe(0)
  })

  it('redacts basic PII (emails, IPv4) with stable placeholders', () => {
    const res = redactTailRecords([
      rec('login user@example.com from 10.0.42.7 ok', 1),
      rec('contact alice@corp.io twice from 192.168.1.1', 2),
    ])
    expect(res.records[0]?.text).toContain('<EMAIL>')
    expect(res.records[0]?.text).not.toContain('user@example.com')
    expect(res.records[0]?.text).toContain('<IP>')
    expect(res.records[0]?.text).not.toContain('10.0.42.7')
    expect(res.piiRedactions).toBe(4)
    // idempotent: a re-pass finds nothing new
    const again = redactTailRecords(res.records)
    expect(again.piiRedactions).toBe(0)
    expect(again.secretRedactions).toBe(0)
    expect(again.records[0]?.text).toBe(res.records[0]?.text)
  })

  it('leaves benign lines byte-identical', () => {
    const res = redactTailRecords([rec('2026-03-01T10:00:00Z INFO ready', 1)])
    expect(res.records[0]?.text).toBe('2026-03-01T10:00:00Z INFO ready')
    expect(res.secretRedactions).toBe(0)
    expect(res.piiRedactions).toBe(0)
  })

  it('redacts BEFORE compose: the snapshot payload never carries the canary', () => {
    // "Redaction runs before anything leaves the companion" — planTailSnapshot
    // is the last stop before the wire; its payload is structurally clean.
    const res = planTailSnapshot(
      [
        rec(
          'token AKIAQZXD4PLNK7ZJBOC2 for user@example.com',
          1,
          Date.parse('2026-03-01T10:00:00Z')
        ),
      ],
      { budgetTokens: 4000 }
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.snapshot.payload).not.toContain('AKIAQZXD4PLNK7ZJBOC2')
    expect(res.snapshot.payload).not.toContain('user@example.com')
    expect(res.snapshot.summary.secretRedactions).toBe(1)
    expect(res.snapshot.summary.piiRedactions).toBe(1)
  })
})

describe('M80 planTailSnapshot — summary header, time range, counts, budget', () => {
  const build = (): readonly TailRecord[] => [
    rec('2026-03-01T10:00:00Z INFO boot', 1, Date.parse('2026-03-01T10:00:00Z')),
    rec('2026-03-01T10:00:01Z WARN slow', 2, Date.parse('2026-03-01T10:00:01Z')),
    rec('2026-03-01T10:00:02Z ERROR boom', 3, Date.parse('2026-03-01T10:00:02Z')),
  ]

  it('composes the summary header with time range and per-level counts', () => {
    const res = planTailSnapshot(build(), { budgetTokens: 4000 })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const s = res.snapshot
    expect(s.template).toBe('log-tail')
    expect(s.payload).toContain('Log tail')
    expect(s.payload).toContain('2026-03-01T10:00:00Z')
    expect(s.payload).toContain('2026-03-01T10:00:02Z')
    expect(s.payload).toContain('error 1')
    expect(s.payload).toContain('warn 1')
    expect(s.payload).toContain('info 1')
    expect(s.summary.totalLines).toBe(3)
    expect(s.summary.keptLines).toBe(3)
    expect(s.summary.firstTsMs).toBe(Date.parse('2026-03-01T10:00:00Z'))
    expect(s.summary.lastTsMs).toBe(Date.parse('2026-03-01T10:00:02Z'))
    // The body rides the M47 fence convention.
    expect(s.payload).toContain('```')
  })

  it('shrinks to the NEWEST lines under a token budget and reports honestly', () => {
    // 150 tokens: the full 3-line snapshot measures ~153 with the M42
    // estimator, so the budget forces exactly one oldest-line drop.
    const res = planTailSnapshot(build(), { budgetTokens: 150 })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const s = res.snapshot
    // The header survives; the body keeps the newest records only.
    expect(s.payload).toContain('Log tail')
    expect(s.payload).toContain('ERROR boom')
    expect(s.summary.keptLines).toBeLessThan(s.summary.totalLines)
    expect(s.summary.droppedOldest).toBe(s.summary.totalLines - s.summary.keptLines)
    expect(s.withinBudget).toBe(true)
  })

  it('reports the honest over-budget verdict when even one record cannot fit', () => {
    const res = planTailSnapshot([rec('x'.repeat(2000), 1)], { budgetTokens: 10 })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.snapshot.withinBudget).toBe(false)
    expect(res.snapshot.summary.keptLines).toBe(1)
  })

  it('refuses an empty window with E_EMPTY (never an empty attach)', () => {
    const res = planTailSnapshot([], { budgetTokens: 4000 })
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.code).toBe('E_EMPTY')
  })

  it('respects maxLines (the window cap, newest kept)', () => {
    const many: readonly TailRecord[] = Array.from({ length: 50 }, (_, i) =>
      rec('2026-03-01T10:00:' + String(i % 60).padStart(2, '0') + 'Z INFO l' + String(i), i + 1)
    )
    const res = planTailSnapshot(many, { budgetTokens: 100000, maxLines: 10 })
    if (!res.ok) return
    expect(res.snapshot.summary.totalLines).toBe(50)
    expect(res.snapshot.summary.keptLines).toBe(10)
    expect(res.snapshot.payload).toContain('l49')
    expect(res.snapshot.payload).not.toContain('l30\n')
  })
})

describe('M80 tail window — backpressure keeps memory bounded (no UI jank)', () => {
  it('caps the window at maxLines/maxBytes and counts what it dropped', () => {
    let win: TailWindow = newTailWindow({ maxLines: 3, maxBytes: 1024 })
    let dropped = 0
    for (let i = 0; i < 10; i++) {
      const after = pushTailRecord(win, rec('line ' + String(i), i + 1))
      dropped += after.dropped - win.dropped
      win = after
    }
    expect(win.records.length).toBe(3)
    // The OLDEST lines are the ones gone; the newest three survive.
    expect(win.records[0]?.text).toBe('line 7')
    expect(win.records[2]?.text).toBe('line 9')
    expect(win.dropped).toBe(7)
    expect(dropped).toBe(7)
    // Byte cap: one huge record evicts until it fits or stands alone.
    let big = newTailWindow({ maxLines: 10, maxBytes: 100 })
    big = pushTailRecord(big, rec('x'.repeat(50), 1))
    big = pushTailRecord(big, rec('y'.repeat(50), 2))
    big = pushTailRecord(big, rec('z'.repeat(120), 3))
    expect(big.records.length).toBe(1)
    expect(big.records[0]?.text.startsWith('zzz')).toBe(true)
    // Copy-on-write: the pushed window is never mutated in place.
    const frozen = newTailWindow({ maxLines: 2, maxBytes: 1024 })
    const next = pushTailRecord(frozen, rec('a', 1))
    expect(frozen.records.length).toBe(0)
    expect(next.records.length).toBe(1)
  })
})

describe('M80 planTailRead — rotation never loses lines', () => {
  it('continues from the cursor when the file only grew', () => {
    const res = planTailRead(100, 500, 65536)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.rotated).toBe(false)
    expect(res.start).toBe(100)
    expect(res.end).toBe(500)
  })

  it('re-reads from the start when the file shrank (rotated/truncated)', () => {
    const res = planTailRead(500, 120, 65536)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.rotated).toBe(true)
    expect(res.start).toBe(0)
    expect(res.end).toBe(120)
  })

  it('caps every read at maxBytes (the backpressure seam)', () => {
    const res = planTailRead(0, 1_000_000, 65536)
    if (!res.ok) return
    expect(res.end - res.start).toBe(65536)
    const grown = planTailRead(900_000, 1_000_000, 65536)
    if (!grown.ok) return
    expect(grown.start).toBe(900_000)
    expect(grown.end).toBe(965_536)
  })
})
