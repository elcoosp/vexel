/**
 * M171 (milestones/M171.md) — the local error-capture semantics.
 *
 *   "Capture errors locally with a viewer and an explicit, previewed,
 *    user-initiated share flow for bug reports."
 *
 * Scope lines pinned here (quoted verbatim):
 *   - "Error store with grouping by signature and counters." → the
 *     signature is the (name, top frame, digit-normalized message) triple;
 *     dynamic details (turn numbers, ids, ports) normalize away so a
 *     retry storm groups into ONE counter row.
 *   - "Viewer with sanitized stack traces and context." → sanitization
 *     happens AT CAPTURE (the M5 discipline — nothing unredacted is ever
 *     stored): absolute paths scrub to `[path]`, the stack is capped at
 *     10 frames, the message at 2 000 chars, and the context rides the
 *     M5 `redactValue` (content-shaped keys — prompt/answer/code/file
 *     content — are DROPPED, never stored).
 *   - "Share action producing a bundle the user reviews and submits to
 *     GitHub manually." → the bundle is a Markdown artifact written to
 *     the clipboard / a download the USER submits; the capture layer has
 *     no network primitives at all (the PRIV-04 source guard scans every
 *     `src/features/` module) and `planErrorShare` requires the explicit
 *     confirm.
 *
 * Acceptance criteria pinned here:
 *   - "Nothing is transmitted automatically." → no network primitives in
 *     this module, the store or the viewer (structural, guard-tested);
 *     the share flow is an explicit export only.
 *   - "Bundles contain no prompt or file content (canary tests)." → the
 *     sanitizer drops content-shaped context keys and scrubs paths BEFORE
 *     a record can reach the store or a bundle; the unit suite plants
 *     canaries and pins their absence.
 *   - "Grouping reduces duplicates by ≥ 80%." → the session-shaped corpus
 *     in the unit suite groups to ≤ 20% of the records.
 *
 * PURE module (no DOM, no chrome.*, no network — the intake.ts
 * discipline): the capture hooks, the background store and the viewer
 * share this one seam.
 */
import { redactValue } from '../logging/logger.ts'

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

export interface ErrorRecordInput {
  /** The error name (`TypeError`, `Error`, `AbortError`, …). */
  name: string
  /** The error message (scrubbed and capped at capture). */
  message: string
  /** The stack (optional; sanitized to 10 scrubbed frames). */
  stack?: string
  /** The Vexel scope that captured it (feature id / 'background' / …). */
  scope?: string
  /**
   * Optional scalar context. Content-shaped keys (prompt/answer/code/
   * file content/markdown/text/…) are DROPPED by the M5 redactor; only
   * scalar counters survive.
   */
  context?: Record<string, unknown>
}

export interface SanitizedErrorRecord {
  name: string
  message: string
  stack: string
  scope: string
  context?: Record<string, unknown>
  capturedAt: number
}

export interface ErrorGroup {
  /** The stable grouping key (`name|top-frame|message-shape`). */
  signature: string
  count: number
  firstAt: number
  lastAt: number
  /** A sanitized member record (the viewer's expandable sample). */
  sample: SanitizedErrorRecord
}

// ---------------------------------------------------------------------------
// Caps (the store stays bounded — the M3 byte-budget discipline)
// ---------------------------------------------------------------------------

/** Records kept at most (newest wins). */
export const ERROR_LOG_MAX_RECORDS = 500
/** Days a non-favorite error stays (the retention default). */
export const ERROR_RETENTION_DAYS = 30
/** Characters kept per message. */
const MAX_MESSAGE = 2_000
/** Stack frames kept (top-most first). */
const MAX_FRAMES = 10
/** Characters kept per stack. */
const MAX_STACK = 4_000

// ---------------------------------------------------------------------------
// Sanitization (AT CAPTURE — the M5 canary discipline)
// ---------------------------------------------------------------------------

function scrub(text: string): string {
  // The M5 path scrub lives on the logger's redactor; scrubbing here keeps
  // the capture seam self-contained without re-deriving the pattern.
  return text
    .replace(
      /(?:[A-Za-z]:\\(?:[^\\/\s"']+:)*[^\\/\s"']+|\/(?:home|Users|root|tmp|var|usr|etc|opt|private|Library)\/[^\s"',;)\]]+)/g,
      '[path]'
    )
    .slice(0, MAX_MESSAGE)
}

function sanitizeStack(stack: string): string {
  const frames = stack
    .split('\n')
    .slice(0, MAX_FRAMES)
    .map((frame) => scrub(frame))
  const joined = frames.join('\n')
  return joined.length > MAX_STACK ? joined.slice(0, MAX_STACK) + '…' : joined
}

/**
 * The capture-time sanitizer. Total over hostile input (a `throw` in a
 * global error hook must never take the context down): every field is
 * coerced to a string, scrubbed, capped. Content-shaped context keys are
 * dropped by the M5 redactor — prompt and file content structurally
 * cannot reach the store.
 */
export function sanitizeErrorRecord(input: ErrorRecordInput, now: number): SanitizedErrorRecord {
  const name = typeof input?.name === 'string' ? input.name : 'Error'
  const message =
    typeof input?.message === 'string' ? scrub(input.message) : String(input?.message ?? '')
  const stack = typeof input?.stack === 'string' ? sanitizeStack(input.stack) : ''
  const scope = typeof input?.scope === 'string' ? scrub(input.scope) : 'unknown'
  const context =
    input?.context && typeof input.context === 'object'
      ? (redactValue(input.context) as Record<string, unknown> | undefined)
      : undefined
  const record: SanitizedErrorRecord = {
    name,
    message,
    stack,
    scope,
    capturedAt: typeof now === 'number' ? now : Date.now(),
  }
  if (context !== undefined && Object.keys(context).length > 0) record.context = context
  return record
}

// ---------------------------------------------------------------------------
// Grouping (scope: "Error store with grouping by signature and counters.")
// ---------------------------------------------------------------------------

/**
 * The signature: `name|top-frame|message-shape`. The message shape
 * normalizes digits (turn numbers, ids, ports, sizes) and quoted strings
 * so a retry storm over dynamic details lands in ONE row; the top stack
 * frame keeps the call site (`fn (file)` with line/column numbers
 * normalized — a crash at line 3 and line 8 of the same frame is the
 * same failure) so genuinely different call sites separate.
 */
export function errorSignature(record: SanitizedErrorRecord): string {
  const topFrame =
    record.stack
      .split('\n')
      .find((frame) => frame.trim().startsWith('at '))
      ?.trim()
      .replace(/\d+/g, 'N') ?? 'no-frame'
  const shape = record.message
    .replace(/\d+/g, 'N')
    .replace(/(['"`])[^'"`]*\1/g, 'S')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
  return record.name + '|' + topFrame + '|' + shape
}

/**
 * Group the records by signature: counters, first/last timestamps and a
 * sanitized sample per group, sorted by count then recency (the viewer's
 * order — the loudest failure first).
 */
export function groupErrors(records: readonly SanitizedErrorRecord[]): ErrorGroup[] {
  const bySignature = new Map<string, ErrorGroup>()
  for (const record of records) {
    const signature = errorSignature(record)
    const existing = bySignature.get(signature)
    if (existing === undefined) {
      bySignature.set(signature, {
        signature,
        count: 1,
        firstAt: record.capturedAt,
        lastAt: record.capturedAt,
        sample: record,
      })
      continue
    }
    existing.count += 1
    if (record.capturedAt < existing.firstAt) existing.firstAt = record.capturedAt
    if (record.capturedAt > existing.lastAt) {
      existing.lastAt = record.capturedAt
      existing.sample = record // the newest capture is the sample
    }
  }
  return [...bySignature.values()].sort((a, b) => b.count - a.count || b.lastAt - a.lastAt)
}

/**
 * The grouping acceptance metric: the duplicate reduction over the store —
 * `1 − groups/records`. The ≥ 80% bar is pinned by the session corpus in
 * the unit suite.
 */
export function groupingReduction(records: number, groups: number): number {
  if (records <= 0) return 0
  return Math.max(0, 1 - groups / records)
}

// ---------------------------------------------------------------------------
// Retention (scope: "Retention settings." — TTL + the store cap)
// ---------------------------------------------------------------------------

/**
 * The retention plan: drop records past the TTL (newest-first — an error
 * is only worth its recency), then cap at the store limit keeping the
 * newest. Returns the records the store keeps, oldest-first order
 * preserved (the store appends).
 */
export function planErrorRetention(
  records: readonly SanitizedErrorRecord[],
  opts: { now: number; retentionDays?: number; maxRecords?: number }
): SanitizedErrorRecord[] {
  const retentionDays = opts.retentionDays ?? ERROR_RETENTION_DAYS
  const maxRecords = opts.maxRecords ?? ERROR_LOG_MAX_RECORDS
  const ttlCutoff = opts.now - retentionDays * 86_400_000
  const withinTtl = records.filter((r) => r.capturedAt >= ttlCutoff)
  const sorted = [...withinTtl].sort((a, b) => b.capturedAt - a.capturedAt)
  return sorted.slice(0, maxRecords).reverse()
}

// ---------------------------------------------------------------------------
// The share gate + bundle (explicit, previewed, manual)
// ---------------------------------------------------------------------------

export type ErrorSharePlan =
  | { ok: true; reason: 'confirmed' }
  | { ok: false; reason: 'confirm-required' | 'empty' }

/**
 * The explicit share gate: the viewer's Share click IS the confirm, and
 * the bundle preview is shown BEFORE the export (the user reviews, then
 * submits to GitHub manually — nothing leaves the device by itself).
 */
export function planErrorShare(inputs: {
  confirmed: boolean
  groupCount?: number
}): ErrorSharePlan {
  if (inputs.confirmed !== true) return { ok: false, reason: 'confirm-required' }
  // The empty verdict applies only when the caller KNOWS the count (the
  // viewer passes it); a count-less confirm is the explicit action itself.
  if (inputs.groupCount !== undefined && inputs.groupCount === 0) {
    return { ok: false, reason: 'empty' }
  }
  return { ok: true, reason: 'confirmed' }
}

export interface ErrorBundleMeta {
  extensionVersion: string
  userAgent: string
  platform: string
  locale: string
  generatedAt: number
}

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

/**
 * The reviewed Markdown bundle: the environment block (no user content —
 * versions, UA, platform, locale) then one section per group with the
 * counter, the first/last capture stamps and the sanitized sample. Every
 * line came through the capture-time sanitizer, so the canaries
 * structurally cannot appear (the unit suite pins it).
 */
export function buildErrorBundle(groups: readonly ErrorGroup[], meta: ErrorBundleMeta): string {
  const lines: string[] = [
    '# Vexel error report',
    '',
    'Generated by the Vexel crash viewer — reviewed and submitted manually.',
    '',
    '## Environment',
    '',
    '- vexel-extension: ' + meta.extensionVersion,
    '- userAgent: ' + meta.userAgent,
    '- platform: ' + meta.platform,
    '- locale: ' + meta.locale,
    '- generatedAt: ' + iso(meta.generatedAt),
  ]
  if (groups.length === 0) {
    lines.push('', '## Captured errors', '', 'No errors captured.', '')
    return lines.join('\n')
  }
  lines.push('', '## Captured errors (' + String(groups.length) + ' groups)', '')
  for (const group of groups) {
    lines.push(
      '### ' + group.sample.name + ' — × ' + String(group.count),
      '',
      '- first: ' + iso(group.firstAt),
      '- last: ' + iso(group.lastAt),
      '- scope: ' + group.sample.scope,
      '- signature: `' + group.signature.slice(0, 300) + '`',
      '',
      'Sample message:',
      '',
      group.sample.message,
      ''
    )
    if (group.sample.stack !== '') {
      lines.push('Sample stack:', '', '```', group.sample.stack, '```', '')
    }
    if (group.sample.context !== undefined && Object.keys(group.sample.context).length > 0) {
      lines.push(
        'Sample context (sanitized):',
        '',
        '```',
        JSON.stringify(group.sample.context),
        '```',
        ''
      )
    }
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n')
}
