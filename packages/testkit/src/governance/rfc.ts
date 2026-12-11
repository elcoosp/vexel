/**
 * governance/rfc — the M192 RFC process engine (pure half).
 *
 *   M192 (milestones/M192.md), scope task 2:
 *   "RFC template and process with timelines."
 *
 * The engine publishes the RFC lifecycle as DATA — the status
 * vocabulary, the allowed transition table and the two timeline
 * floors (≥ 7 full days in review before last-call, ≥ 5 full days
 * in last-call before the decision) — so `docs/governance/rfc-process.md`
 * and `docs/governance/rfc-template.md` are pinned docs-match-code
 * against this module, not against prose. `validateRfc` replays a
 * record's status history against the published rules (id format,
 * legal transitions, dwell times, decision authority) and answers a
 * structured verdict — never a throw — so the committed dry-run
 * RFC-0001 (`docs/governance/rfc/rfc-0001-adopt-community-governance.md`)
 * validates through the exact same code path a future RFC will.
 *
 * Acceptance criterion pinned here (quoted verbatim):
 *   - "First RFC completed through the process." → RFC-0001 parses via
 *     `parseRfcFrontmatter`/`rfcRecordFromDoc` and validates OK (the
 *     dry-run IS the completed first RFC).
 *
 * Pure logic only: no network, no GitHub client, no dependencies —
 * the frontmatter parser is a ~30-line block reader, not a YAML
 * dependency (the testkit stays dependency-free like its siblings).
 */

// ---------------------------------------------------------------------------
// The status vocabulary and the transition table
// ---------------------------------------------------------------------------

/** The lifecycle, in order: propose → review → last-call → decision. */
export const RFC_STATUSES = [
  'draft',
  'review',
  'last-call',
  'accepted',
  'rejected',
  'withdrawn',
] as const

export type RfcStatus = (typeof RFC_STATUSES)[number]

/** Terminal statuses — the table below never leaves them. */
const TERMINAL: ReadonlySet<RfcStatus> = new Set(['accepted', 'rejected', 'withdrawn'])

/**
 * The allowed transitions, keyed `from → to[]`. A record may skip no
 * stage on the way to a decision (`draft → accepted` is illegal) and
 * may leave the process honestly from any open stage (`withdrawn`).
 */
export const RFC_TRANSITIONS: Readonly<Record<RfcStatus, readonly RfcStatus[]>> = {
  draft: ['review', 'withdrawn'],
  review: ['last-call', 'rejected', 'withdrawn'],
  'last-call': ['accepted', 'rejected', 'withdrawn'],
  accepted: [],
  rejected: [],
  withdrawn: [],
}

/** Table lookup — `true` only when the transition is published. */
export function validateTransition(from: RfcStatus, to: RfcStatus): boolean {
  return RFC_TRANSITIONS[from]?.includes(to) === true
}

// ---------------------------------------------------------------------------
// The published timelines (scope: "process with timelines")
// ---------------------------------------------------------------------------

/** Minimum full days a proposal sits in review before last-call. */
export const RFC_REVIEW_DAYS = 7

/** Minimum full days the community has during last-call before the decision. */
export const RFC_LAST_CALL_DAYS = 5

const DAY_MS = 86_400_000

// ---------------------------------------------------------------------------
// The record and the verdict
// ---------------------------------------------------------------------------

export interface RfcEvent {
  status: RfcStatus
  /** Epoch ms — when the record entered `status`. */
  at: number
  /** Who moved it (a ladder handle). */
  by?: string
  /** The mover's ladder role at decision time — `rfc-accept` needs ≥ maintainer. */
  byRole?: string
}

export interface RfcRecord {
  /** `rfc-NNNN` — four digits, zero-padded, monotonic. */
  id: string
  title: string
  status: RfcStatus
  authors: readonly string[]
  /** The maintainer walking the proposal through the process. */
  shepherd?: string
  /** Epoch ms — the draft was opened. */
  proposedAt: number
  /** The full status history, oldest first (the audit trail). */
  history: readonly RfcEvent[]
}

export interface RfcViolation {
  code: 'id-format' | 'shape' | 'history-order' | 'transition' | 'timeline' | 'decision-authority'
  message: string
}

export interface RfcVerdict {
  ok: boolean
  violations: RfcViolation[]
}

const DECISION_ROLES: ReadonlySet<string> = new Set(['maintainer', 'lead'])

/**
 * Replays the record against the published rules. Checks, in order:
 * the `rfc-NNNN` id shape, the title/authors shape, history monotonicity
 * (non-decreasing timestamps, no repeated consecutive status), legal
 * transitions (no skipped stages), the dwell floors (`review → last-call`
 * ≥ RFC_REVIEW_DAYS, `last-call → decision` ≥ RFC_LAST_CALL_DAYS) and
 * decision authority (`accepted`/`rejected` recorded by a maintainer or
 * the lead). Never throws — every defect becomes a violation row.
 */
export function validateRfc(record: RfcRecord): RfcVerdict {
  const violations: RfcViolation[] = []
  if (!/^rfc-\d{4}$/.test(record.id)) {
    violations.push({ code: 'id-format', message: 'id must match rfc-NNNN (four digits)' })
  }
  if (record.title.trim().length === 0 || record.authors.length === 0) {
    violations.push({ code: 'shape', message: 'title and at least one author are required' })
  }
  if (record.history.length === 0) {
    violations.push({ code: 'history-order', message: 'the history is empty' })
    return { ok: false, violations }
  }
  let previous: RfcEvent | undefined
  for (const event of record.history) {
    if (previous !== undefined) {
      if (event.at < previous.at) {
        violations.push({
          code: 'history-order',
          message: 'history timestamps are non-monotonic at ' + event.status,
        })
      }
      if (event.status === previous.status) {
        violations.push({
          code: 'history-order',
          message: 'status repeats consecutively at ' + event.status,
        })
      }
      if (!validateTransition(previous.status, event.status)) {
        violations.push({
          code: 'transition',
          message: previous.status + ' → ' + event.status + ' is not a published transition',
        })
      }
    }
    previous = event
  }
  // Dwell floors: review → last-call, last-call → a decision.
  for (let i = 1; i < record.history.length; i++) {
    const from = record.history[i - 1]!
    const to = record.history[i]!
    if (from.status === 'review' && to.status === 'last-call') {
      if (to.at - from.at < RFC_REVIEW_DAYS * DAY_MS) {
        violations.push({
          code: 'timeline',
          message:
            'review ran ' +
            String(Math.floor((to.at - from.at) / DAY_MS)) +
            ' days — the floor is ' +
            String(RFC_REVIEW_DAYS),
        })
      }
    }
    if (from.status === 'last-call' && TERMINAL.has(to.status) && to.status !== 'withdrawn') {
      if (to.at - from.at < RFC_LAST_CALL_DAYS * DAY_MS) {
        violations.push({
          code: 'timeline',
          message:
            'last-call ran ' +
            String(Math.floor((to.at - from.at) / DAY_MS)) +
            ' days — the floor is ' +
            String(RFC_LAST_CALL_DAYS),
        })
      }
    }
    if (TERMINAL.has(to.status) && to.status !== 'withdrawn') {
      if (to.byRole === undefined || !DECISION_ROLES.has(to.byRole)) {
        violations.push({
          code: 'decision-authority',
          message: to.status + ' must be recorded by a maintainer or the lead',
        })
      }
    }
  }
  const final = record.history[record.history.length - 1]!
  if (final.status !== record.status) {
    violations.push({
      code: 'shape',
      message:
        'record status ' +
        record.status +
        ' does not match the final history entry ' +
        final.status,
    })
  }
  return { ok: violations.length === 0, violations }
}

// ---------------------------------------------------------------------------
// The frontmatter reader (the template's machine-readable head)
// ---------------------------------------------------------------------------

/**
 * Splits a `---` fenced frontmatter block into scalar `key: value`
 * pairs (strings, trimmed). Values stay strings — dates parse where
 * they are consumed. A missing or unterminated block answers an empty
 * frontmatter with the body intact; never throws.
 */
export function parseRfcFrontmatter(markdown: string): {
  frontmatter: Record<string, string>
  body: string
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(markdown)
  if (match === null) return { frontmatter: {}, body: markdown }
  const frontmatter: Record<string, string> = {}
  for (const line of match[1]!.split(/\r?\n/)) {
    const index = line.indexOf(':')
    if (index <= 0) continue
    const key = line.slice(0, index).trim()
    const value = line.slice(index + 1).trim()
    if (key.length > 0) frontmatter[key] = value
  }
  return { frontmatter, body: markdown.slice(match[0].length) }
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

function parseIsoDate(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const match = ISO_DATE.exec(value)
  if (match === null) return undefined
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isFinite(ms) ? ms : undefined
}

/**
 * Builds an `RfcRecord` from a committed RFC document: the frontmatter
 * carries `id`, `title`, `status`, `authors` (comma-separated),
 * `shepherd`, and the stage dates `proposed`, `review`, `last-call`,
 * `decided` (ISO dates). The history is the document's own timeline —
 * `decided` maps to the record's terminal status (accepted/rejected)
 * with the `decisionRole` field, defaulting to the shepherd's
 * maintainer role. A malformed document still yields a record (the
 * validator answers the violations, nothing throws).
 */
export function rfcRecordFromDoc(
  markdown: string,
  opts: { decisionRole?: string } = {}
): RfcRecord {
  const { frontmatter } = parseRfcFrontmatter(markdown)
  const status = (RFC_STATUSES as readonly string[]).includes(frontmatter['status'] ?? '')
    ? (frontmatter['status'] as RfcStatus)
    : 'draft'
  const proposed = parseIsoDate(frontmatter['proposed']) ?? 0
  const review = parseIsoDate(frontmatter['review'])
  const lastCall = parseIsoDate(frontmatter['last-call'])
  const decided = parseIsoDate(frontmatter['decided'])
  const shepherd = frontmatter['shepherd']
  const history: RfcEvent[] = [{ status: 'draft', at: proposed }]
  if (review !== undefined) history.push({ status: 'review', at: review, by: shepherd })
  if (lastCall !== undefined) history.push({ status: 'last-call', at: lastCall, by: shepherd })
  if (decided !== undefined) {
    history.push({
      status,
      at: decided,
      by: shepherd,
      byRole: status === 'withdrawn' ? undefined : (opts.decisionRole ?? 'maintainer'),
    })
  }
  return {
    id: frontmatter['id'] ?? '',
    title: frontmatter['title'] ?? '',
    status: decided !== undefined ? status : history[history.length - 1]!.status,
    authors: (frontmatter['authors'] ?? '')
      .split(',')
      .map((author) => author.trim())
      .filter((author) => author.length > 0),
    shepherd,
    proposedAt: proposed,
    history,
  }
}

// ---------------------------------------------------------------------------
// The status board (the process dashboard)
// ---------------------------------------------------------------------------

/**
 * The RFC corpus dashboard: one row per record in id order —
 * `id · status · title · authors · proposed · decided`. Deterministic
 * bytes for a deterministic corpus (the unit suite pins it); empty
 * author lists render honestly as `(none)`.
 */
export function renderRfcStatusBoard(records: readonly RfcRecord[]): string {
  const sorted = [...records].sort((a, b) => a.id.localeCompare(b.id))
  const lines: string[] = [
    '# RFC status board',
    '',
    '- records: ' + String(sorted.length),
    '',
    '| RFC | Status | Title | Authors | Proposed | Decided |',
    '|---|---|---|---|---|---|',
  ]
  for (const record of sorted) {
    const decided = record.history.find(
      (event) =>
        event.status === 'accepted' || event.status === 'rejected' || event.status === 'withdrawn'
    )
    lines.push(
      '| ' +
        record.id +
        ' | ' +
        record.status +
        ' | ' +
        record.title +
        ' | ' +
        (record.authors.length > 0 ? record.authors.join(', ') : '(none)') +
        ' | ' +
        new Date(record.proposedAt).toISOString().slice(0, 10) +
        ' | ' +
        (decided !== undefined ? new Date(decided.at).toISOString().slice(0, 10) : '—') +
        ' |'
    )
  }
  return lines.join('\n')
}
