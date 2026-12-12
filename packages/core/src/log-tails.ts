/**
 * core/log-tails — the pure half of M80: log and stream tails with
 * filters and redaction.
 *
 * M80 (milestones/M80.md): "Tail files/command streams with filtering,
 * windowing and redaction, and attach snapshots on demand" — filters
 * "level, regex, time window, dedupe repeated lines", a "Redaction
 * pipeline from secret engine plus PII basic rules", and a "Snapshot
 * attach with summary header (time range, counts)".
 *
 * Design (ADR 0071):
 * - One linear pass over the window: level/timestamp parsing is a
 *   two-regex probe per line, filters compose in one iteration, dedupe is
 *   a last-text comparison over the FILTERED stream (a repeated line
 *   separated by other lines is a different occurrence, not a run). The
 *   "100 MB/min without UI jank" budget rests on this shape and is gated
 *   by the bench (20 MB composed ≤ 1 s p95 ≈ ≥ 1.2 GB/min).
 * - Redaction is STRUCTURAL, not a mode: every record passes the M18
 *   engine (`redactSecrets`) plus the basic PII rules (emails → <EMAIL>,
 *   IPv4 → <IP>) BEFORE any caller can see it — the core compose is the
 *   last stop before the wire, so "Redaction runs before anything leaves
 *   the companion" holds by construction. The M115 on-device PII engine
 *   remains the deep pass for prompts; tails need the cheap, always-on
 *   subset.
 * - Backpressure is the bounded window (`newTailWindow`/`pushTailRecord`):
 *   the newest lines are kept under maxLines/maxBytes and every eviction
 *   is counted (`dropped`) — the UI renders a fixed-size buffer and the
 *   count is honest, never a silent loss.
 * - Rotation is a cursor decision (`planTailRead`): a file that shrank
 *   between polls is rotated/truncated and the next read starts from zero
 *   with `rotated: true` — no line written after the rotation is skipped,
 *   and the reader reports the jump instead of guessing.
 * - The snapshot is the M78 discipline: a fixed summary header (time
 *   range, per-level counts, dedupe/redaction/drop counters) over the
 *   M47-fenced body, budget-metered with the M42 estimator; the shrink
 *   order keeps the NEWEST lines (tail semantics) and the header always
 *   survives — an impossible budget reports `withinBudget: false`
 *   honestly.
 *
 * Pure logic only: no `node:` imports, no DOM — the same engine runs in
 * the companion (Node) and the extension (browser).
 */
import { fence } from './fence.ts'
import { redactSecrets } from './secrets.ts'
import { estimateTokens } from './tokens.ts'

/** Log levels the parser recognizes (everything else is `other`). */
export type TailLevel = 'error' | 'warn' | 'info' | 'debug' | 'other'

/** One tail line: the parsed record. `line` is 1-based within its window. */
export interface TailRecord {
  /** 1-based line number within the window it was parsed from. */
  readonly line: number
  /** Parsed epoch ms, or null when the line carries no leading timestamp. */
  readonly tsMs: number | null
  readonly level: TailLevel
  /** The raw line, byte-identical to the source. */
  readonly text: string
  /** Dedupe run length (only set on the FIRST record of a ≥ 2 run). */
  readonly count?: number
  /** Last 1-based line of the dedupe run (only set with `count`). */
  readonly lastLine?: number
  /** Last timestamp of the dedupe run (only set with `count`). */
  readonly lastTsMs?: number | null
}

/** Shape-only ISO-8601 anchor (Date.parse validates the digits). */
export const ISO_TS_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/

/** Epoch-ms anchor: 12–15 leading digits (before the era of µs stamps). */
const EPOCH_RE = /^\s*(\d{12,15})\b/

/** A timestamp only counts at line start (spaces/bracket allowed) — a
 * mid-line date is prose, not a record stamp. */
const LEADING_TS_RE = new RegExp('^\\s*\\[?\\s*(' + ISO_TS_RE.source + ')')

/**
 * Level vocabulary, priority order (a line matching an error word is an
 * error even when it also says "info"): word-boundary matches anywhere in
 * the line, case-insensitive. `errors` (plural) never matches — the
 * boundary stops inside the `s`.
 */
const LEVEL_RULES: ReadonlyArray<{ readonly level: TailLevel; readonly re: RegExp }> = [
  { level: 'error', re: /\b(?:err|error|fatal|panic|crit|critical|sev(?:1|2)|emerg)\b/i },
  { level: 'warn', re: /\b(?:warn|warning)\b/i },
  { level: 'debug', re: /\b(?:debug|trace|verbose)\b/i },
  { level: 'info', re: /\b(?:info|notice|note)\b/i },
]

/** Parse one tail line into its record (never throws — tails are hostile). */
export function parseTailLine(text: string, line: number): TailRecord {
  let level: TailLevel = 'other'
  for (const rule of LEVEL_RULES) {
    if (rule.re.test(text)) {
      level = rule.level
      break
    }
  }
  let tsMs: number | null = null
  const iso = LEADING_TS_RE.exec(text)
  if (iso) {
    const parsed = Date.parse(iso[1] ?? '')
    if (Number.isFinite(parsed)) tsMs = parsed
  } else {
    const epoch = EPOCH_RE.exec(text)
    if (epoch) {
      const parsed = Number(epoch[1])
      if (Number.isFinite(parsed)) tsMs = parsed
    }
  }
  return { line, tsMs, level, text }
}

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

/** The M80 filter set: level, regex, time window, consecutive dedupe. */
export interface TailFilter {
  /** Keep only these levels (absent = every level). */
  readonly levels?: readonly TailLevel[]
  /** User-supplied regex source, compiled case-insensitive. */
  readonly regex?: string
  /** Epoch ms lower bound; records without a timestamp pass. */
  readonly sinceMs?: number
  /** Epoch ms upper bound; records without a timestamp pass. */
  readonly untilMs?: number
  /** Collapse CONSECUTIVE identical lines into counted runs. */
  readonly dedupe?: boolean
}

export type FilterTailResult =
  | {
      ok: true
      records: readonly TailRecord[]
      /** Lines the dedupe pass saved. */ dedupedLines: number
    }
  | { ok: false; code: 'E_FILTER'; reason: string }

/**
 * Apply the filter set in one pass (level → regex → time window), then
 * dedupe the FILTERED stream — a filter change legitimately splits or
 * merges runs. An invalid user regex is an E_FILTER verdict, never a
 * throw (the caller renders the reason, the tail keeps running).
 */
export function filterTailRecords(
  records: readonly TailRecord[],
  filter: TailFilter
): FilterTailResult {
  let re: RegExp | null = null
  if (filter.regex !== undefined && filter.regex !== '') {
    try {
      re = new RegExp(filter.regex, 'i')
    } catch (err: unknown) {
      return {
        ok: false,
        code: 'E_FILTER',
        reason: 'Invalid tail regex: ' + (err instanceof Error ? err.message : String(err)),
      }
    }
  }
  const levels =
    filter.levels !== undefined && filter.levels.length > 0 ? new Set(filter.levels) : null
  const kept: TailRecord[] = []
  for (const rec of records) {
    if (levels && !levels.has(rec.level)) continue
    if (re && !re.test(rec.text)) continue
    if (filter.sinceMs !== undefined && rec.tsMs !== null && rec.tsMs < filter.sinceMs) continue
    if (filter.untilMs !== undefined && rec.tsMs !== null && rec.tsMs > filter.untilMs) continue
    kept.push(rec)
  }
  if (!filter.dedupe) return { ok: true, records: kept, dedupedLines: 0 }
  const out: TailRecord[] = []
  let saved = 0
  for (const rec of kept) {
    const last = out.length > 0 ? out[out.length - 1] : null
    const runsWithPrev = last !== null && rec.text === last.text
    if (runsWithPrev && last !== null && last.count !== undefined) {
      // Extend the open run in place.
      out[out.length - 1] = {
        ...last,
        count: last.count + 1,
        lastLine: rec.line,
        lastTsMs: rec.tsMs,
      }
      saved += 1
      continue
    }
    if (runsWithPrev && last !== null) {
      // Second occurrence: open a run on the kept record.
      out[out.length - 1] = {
        ...last,
        count: 2,
        lastLine: rec.line,
        lastTsMs: rec.tsMs,
      }
      saved += 1
      continue
    }
    out.push(rec)
  }
  return { ok: true, records: out, dedupedLines: saved }
}

// ---------------------------------------------------------------------------
// Redaction — the structural gate (M18 engine + basic PII)
// ---------------------------------------------------------------------------

/** Basic PII rule 1: an email address. */
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
/** Basic PII rule 2: a dotted IPv4 with octet validation (versions lose). */
const IPV4_RE =
  /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g

export interface RedactTailResult {
  readonly records: readonly TailRecord[]
  readonly secretRedactions: number
  readonly piiRedactions: number
}

/**
 * Redact every record IN PLACE-FREE (new array): the M18 engine first
 * (`<REDACTED:rule-id>` tokens), then the basic PII rules (`<EMAIL>`,
 * `<IP>`). Idempotent — a re-pass finds nothing (the M18 redaction tokens
 * and the placeholders never re-match either rule set).
 */
export function redactTailRecords(records: readonly TailRecord[]): RedactTailResult {
  let secrets = 0
  let pii = 0
  const out = records.map((rec) => {
    let text = rec.text
    const red = redactSecrets(text)
    if (red.count > 0) {
      text = red.content
      secrets += red.count
    }
    const [next, replaced] = redactPii(text)
    pii += replaced
    text = next
    if (text === rec.text) return rec
    return { ...rec, text }
  })
  return { records: out, secretRedactions: secrets, piiRedactions: pii }
}

/** Apply the two basic PII rules; returns the new text and the replacement count. */
function redactPii(text: string): [string, number] {
  let count = 0
  let out = text.replace(EMAIL_RE, () => {
    count += 1
    return '<EMAIL>'
  })
  out = out.replace(IPV4_RE, () => {
    count += 1
    return '<IP>'
  })
  return [out, count]
}

// ---------------------------------------------------------------------------
// The bounded window (backpressure)
// ---------------------------------------------------------------------------

export interface TailWindowOptions {
  /** Maximum records kept (the oldest are evicted first). */
  readonly maxLines: number
  /** Maximum text bytes kept (newline-terminated per record). */
  readonly maxBytes: number
}

export interface TailWindow {
  /** The kept records, oldest first — the fixed-size render buffer. */
  readonly records: TailRecord[]
  /** Records evicted by the caps (the honest counter). */
  readonly dropped: number
  /** Sum of record text bytes (text.length + 1 newline each). */
  readonly bytes: number
  /** Caps (fixed at construction). */
  readonly maxLines: number
  readonly maxBytes: number
}

/** Create an empty bounded window. */
export function newTailWindow(opts: TailWindowOptions): TailWindow {
  return {
    records: [],
    dropped: 0,
    bytes: 0,
    maxLines: Math.max(1, Math.floor(opts.maxLines)),
    maxBytes: Math.max(1, Math.floor(opts.maxBytes)),
  }
}

/**
 * Push one record into the window — COPY-ON-WRITE: the input window is
 * never mutated, the returned one is the next state. The OLDEST records
 * are evicted until the caps hold again. A record larger than `maxBytes`
 * on its own still stands alone in the window (it is the newest fact —
 * dropping it would lose the tail) and the evictions it caused are
 * counted.
 */
export function pushTailRecord(win: TailWindow, rec: TailRecord): TailWindow {
  const cost = rec.text.length + 1
  const records = [...win.records]
  let { bytes, dropped } = win
  while (records.length > 0 && (records.length + 1 > win.maxLines || bytes + cost > win.maxBytes)) {
    const evicted = records.shift()
    if (evicted === undefined) break
    bytes -= evicted.text.length + 1
    dropped += 1
  }
  records.push(rec)
  bytes += cost
  return { ...win, records, bytes, dropped }
}

// ---------------------------------------------------------------------------
// Rotation / cursor decision
// ---------------------------------------------------------------------------

export type TailReadPlan = {
  ok: true
  /** Byte range to read [start, end). */
  start: number
  end: number
  /** True when the file shrank under the cursor (rotated/truncated). */
  rotated: boolean
}

/**
 * The cursor decision for the next read. `cursorOffset` is where the
 * previous read stopped; `currentSize` the file's size now; `readCapBytes`
 * the per-call backpressure cap. A file that only grew continues from the
 * cursor (capped); a file that shrank is rotated/truncated — the plan
 * re-reads from the START and says so, so no line written after the
 * rotation is ever skipped.
 */
export function planTailRead(
  cursorOffset: number,
  currentSize: number,
  readCapBytes: number
): TailReadPlan {
  const size = Math.max(0, Math.floor(currentSize))
  const cap = Math.max(1, Math.floor(readCapBytes))
  if (cursorOffset <= size && Number.isFinite(cursorOffset) && cursorOffset >= 0) {
    const start = Math.floor(cursorOffset)
    return { ok: true, start, end: Math.min(size, start + cap), rotated: false }
  }
  return { ok: true, start: 0, end: Math.min(size, cap), rotated: true }
}

// ---------------------------------------------------------------------------
// The snapshot compose (the attach payload)
// ---------------------------------------------------------------------------

export interface TailSnapshotSummary {
  /** Records the window carried in (before the window/maxLines caps). */
  readonly totalLines: number
  /** Records the payload body actually keeps. */
  readonly keptLines: number
  readonly firstTsMs: number | null
  readonly lastTsMs: number | null
  readonly byLevel: Readonly<Record<TailLevel, number>>
  /** Records evicted before the payload (window caps + budget shrink). */
  readonly droppedOldest: number
  readonly dedupedLines: number
  readonly secretRedactions: number
  readonly piiRedactions: number
}

export interface TailSnapshot {
  readonly template: 'log-tail'
  /** The redacted payload: summary header + fenced body. */
  readonly payload: string
  /** estimateTokens(payload) — the meter's numerator. */
  readonly attachTokens: number
  readonly withinBudget: boolean
  readonly summary: TailSnapshotSummary
}

export type TailSnapshotDecision =
  | { ok: true; snapshot: TailSnapshot }
  | { ok: false; code: 'E_EMPTY'; reason: string }

const DEFAULT_SNAPSHOT_MAX_LINES = 200

function isoOr(ms: number | null | undefined): string {
  return ms !== null && ms !== undefined && Number.isFinite(ms)
    ? new Date(ms).toISOString()
    : '(no timestamps)'
}

function levelCounts(records: readonly TailRecord[]): Record<TailLevel, number> {
  const counts: Record<TailLevel, number> = { error: 0, warn: 0, info: 0, debug: 0, other: 0 }
  for (const rec of records) counts[rec.level] += 1
  return counts
}

function compose(
  kept: readonly TailRecord[],
  summary: TailSnapshotSummary,
  secretRedactions: number,
  piiRedactions: number,
  dedupedLines: number
): string {
  const first = kept[0]?.tsMs ?? null
  const lastRec = kept[kept.length - 1]
  const last = lastRec?.lastTsMs !== undefined ? lastRec.lastTsMs : (lastRec?.tsMs ?? null)
  const levels = summary.byLevel
  const header = [
    'Log tail — ' + String(summary.totalLines) + ' lines',
    'Range: ' + isoOr(first) + ' → ' + isoOr(last),
    'Levels: info ' +
      String(levels.info) +
      ' · warn ' +
      String(levels.warn) +
      ' · error ' +
      String(levels.error) +
      ' · debug ' +
      String(levels.debug) +
      ' · other ' +
      String(levels.other),
    'Deduped ' +
      String(dedupedLines) +
      ' repeated · Redacted ' +
      String(secretRedactions) +
      ' secret(s), ' +
      String(piiRedactions) +
      ' personal value(s) · Dropped oldest ' +
      String(summary.droppedOldest),
  ]
  const body = fence(kept.map((rec) => rec.text).join('\n'), 'log')
  return header.join('\n') + '\n\n' + body
}

/**
 * The M80 snapshot composer: redact (structural), cap to `maxLines`
 * newest, meter with the M42 estimator, shrink by dropping the OLDEST
 * records until the payload fits (the header always survives), and report
 * the honest `withinBudget` verdict when even one record cannot fit.
 * Empty input is an E_EMPTY verdict — never an empty attach.
 */
export function planTailSnapshot(
  records: readonly TailRecord[],
  opts: { budgetTokens: number; maxLines?: number }
): TailSnapshotDecision {
  const budget =
    Number.isFinite(opts.budgetTokens) && opts.budgetTokens > 0 ? Math.floor(opts.budgetTokens) : 0
  const redacted = redactTailRecords(records)
  const total = redacted.records.length
  if (total === 0) {
    return { ok: false, code: 'E_EMPTY', reason: 'No log lines to attach' }
  }
  const maxLines = Math.max(1, Math.floor(opts.maxLines ?? DEFAULT_SNAPSHOT_MAX_LINES))
  const windowed = redacted.records.slice(Math.max(0, total - maxLines))
  const deduped = filterTailRecords(windowed, { dedupe: true })
  const dedupedRecords = deduped.ok ? deduped.records : windowed
  const dedupedSaved = deduped.ok ? deduped.dedupedLines : 0

  const build = (kept: readonly TailRecord[]): TailSnapshot => {
    const lastRec = kept[kept.length - 1]
    const summary: TailSnapshotSummary = {
      totalLines: total,
      keptLines: kept.length,
      firstTsMs: kept[0]?.tsMs ?? null,
      lastTsMs:
        lastRec === undefined
          ? null
          : lastRec.lastTsMs !== undefined
            ? lastRec.lastTsMs
            : (lastRec.tsMs ?? null),
      byLevel: levelCounts(windowed),
      droppedOldest: total - kept.length,
      dedupedLines: dedupedSaved,
      secretRedactions: redacted.secretRedactions,
      piiRedactions: redacted.piiRedactions,
    }
    const payload = compose(
      kept,
      summary,
      redacted.secretRedactions,
      redacted.piiRedactions,
      dedupedSaved
    )
    return {
      template: 'log-tail',
      payload,
      attachTokens: estimateTokens(payload),
      withinBudget: false,
      summary,
    }
  }

  let kept = dedupedRecords
  let snap = build(kept)
  while (snap.attachTokens > budget && kept.length > 1) {
    // Proportional shrink, then the decrement loop — the compose cost
    // scales with the kept-line count, so a small overshoot lands fast.
    const scaled = Math.floor((kept.length * budget) / Math.max(1, snap.attachTokens))
    const next = Math.max(1, Math.min(kept.length - 1, scaled))
    kept = kept.slice(kept.length - next)
    snap = build(kept)
  }
  snap = { ...snap, withinBudget: snap.attachTokens <= budget }
  return { ok: true, snapshot: snap }
}
