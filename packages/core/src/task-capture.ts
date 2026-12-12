/**
 * core/task-capture — the M85 conversation→tasks decision tables (pure half).
 *
 * M85 (milestones/M85.md) scope, quoted verbatim:
 *   - "Checklist detection from lists/headings; manual selection fallback."
 *   - "Targets: `TODO.md`, workspace tasks file, clipboard now; GitHub
 *     issue creation is enabled once M86 (keychain) is available — until
 *     then the issue target is hidden, never falling back to storing a
 *     token in the extension."
 *   - "Link tasks back to thread turns."
 *   - "Status sync (checked in file ↔ UI)."
 *   - "Rate-limit and error handling."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Selected tasks land in the chosen target with backlinks." — every
 *     rendered row carries (or sits under) the thread/turn backlink it
 *     was captured from, and the clipboard text names the thread/turn.
 *   - "Tokens never leave the keychain/companion." — the dispatch plan
 *     has NO token field anywhere: the issue target is refused without a
 *     companion-held `secret://` reference, the planned payload never
 *     embeds the reference value, and the extension never sees a token.
 *   - "Offline mode queues issue creation." — a dispatch with no
 *     connectivity parks the batch in the bounded queue instead of
 *     dropping it; connectivity drains the queue first.
 *
 * Composability: workspace-file targets ride the EXISTING fs.write /
 * fs.writeConfirm pipeline (plan → preview → confirm → undo) — M85 adds
 * no new wire method and no new capability, it plans the bytes the
 * existing surface writes. The issue target stays hidden until the M86
 * keychain holds a reference; when it opens, the companion is the only
 * caller of the GitHub API.
 *
 * Pure string logic only: no `node:` imports, no DOM, no process.
 */

// ---------------------------------------------------------------------------
// Detection — "Checklist detection from lists/headings"
// ---------------------------------------------------------------------------

/** The provenance of one detected task. All detection is checkbox-based. */
export type ChecklistSource = 'checkbox'

/** One detected, addressable task. */
export interface ChecklistItem {
  /** Deterministic id (kebab slug of the text, ≤ 40 chars, deduped). */
  readonly id: string
  /** The task text (the checkbox line's content, trimmed). */
  readonly text: string
  /** `- [x]` vs `- [ ]` at detection time (the UI may be stale). */
  readonly done: boolean
  /** 1-based line in the source answer (provenance). */
  readonly line: number
  /** The nearest heading above the item ('' when the answer has none). */
  readonly heading: string
  readonly source: ChecklistSource
}

/** The id bound (short, readable, stable across re-detection). */
export const TASK_ID_MAX = 40

function slugifyTask(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, TASK_ID_MAX)
    .replace(/-+$/g, '')
}

const CHECKBOX_RE = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+(.*\S|\S)\s*$/
const HEADING_RE = /^#{1,6}\s+(.*\S)\s*$/

/**
 * Detect the checkbox tasks of one answer. Plain bullets and prose never
 * become tasks (the checkbox IS the opt-in); headings become the
 * per-item provenance. Manual capture rides the same tables: the caller
 * synthesizes ChecklistItem rows (id via `taskItemId`) and the planners
 * treat them identically.
 */
export function detectChecklistItems(markdown: string): ChecklistItem[] {
  const items: ChecklistItem[] = []
  const seen = new Map<string, number>()
  let heading = ''
  let line = 0
  for (const raw of markdown.split('\n')) {
    line += 1
    const headingMatch = HEADING_RE.exec(raw)
    if (headingMatch !== null) {
      heading = headingMatch[1].trim()
      continue
    }
    const match = CHECKBOX_RE.exec(raw)
    if (match === null) continue
    const text = match[2].trim()
    const base = slugifyTask(text)
    if (base === '') continue
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    items.push({
      id: n === 1 ? base : base + '-' + String(n),
      text,
      done: match[1] !== ' ',
      line,
      heading,
      source: 'checkbox',
    })
  }
  return items
}

/**
 * The deterministic id for a manually captured task (the selection
 * fallback) — the same slug the detector would assign, so manual rows
 * merge with detected ones in the file.
 */
export function taskItemId(text: string, occurrence = 1): string {
  const base = slugifyTask(text.trim())
  return occurrence === 1 ? base : base + '-' + String(occurrence)
}

// ---------------------------------------------------------------------------
// The TODO.md/tasks-file target — "Selected tasks land in the chosen
// target with backlinks" + "Status sync (checked in file ↔ UI)"
// ---------------------------------------------------------------------------

/** The default workspace target (M85: "`TODO.md` … now"). */
export const DEFAULT_TASK_FILE = 'TODO.md'

/** The marker row the renderer writes so parses recognize our files. */
const FILE_MARKER = '<!-- vexel:tasks v1 -->'

/** The thread/turn backlink one row (or one section) was captured from. */
export interface TaskBacklink {
  readonly threadId: string
  readonly turnId: string
}

/** One row as it exists in the file (the file's word is final on done). */
export interface ParsedTaskRow {
  readonly id: string
  readonly text: string
  readonly done: boolean
  readonly line: number
  /** The section label the row sits under ('' outside our sections). */
  readonly backlink: string
}

/** The status-sync half: parse a tasks file back into rows. */
export interface ParsedTaskFile {
  readonly items: ParsedTaskRow[]
}

function backlinkLabel(link: TaskBacklink): string {
  return '[thread ' + link.threadId + ' / ' + link.turnId + ']'
}

/** Parse any markdown file's checkbox rows (ours or the user's own). */
export function parseTaskFile(content: string): ParsedTaskFile {
  const items: ParsedTaskRow[] = []
  const seen = new Map<string, number>()
  let backlink = ''
  let line = 0
  for (const raw of content.split('\n')) {
    line += 1
    const section = /^##\s+(\[thread [^\]]+\])\s*$/.exec(raw)
    if (section !== null) {
      backlink = section[1]
      continue
    }
    const match = CHECKBOX_RE.exec(raw)
    if (match === null) continue
    const text = match[2].trim()
    const base = slugifyTask(text)
    if (base === '') continue
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    items.push({
      id: n === 1 ? base : base + '-' + String(n),
      text,
      done: match[1] !== ' ',
      line,
      backlink,
    })
  }
  return { items }
}

export interface TaskFilePlan {
  readonly ok: boolean
  /** The workspace-relative target path (TODO.md by default). */
  readonly path: string
  /** The full file body to write (only when ok and there is work). */
  readonly content?: string
  /** Rows appended by THIS plan (0 when the file already had them all). */
  readonly written?: number
  /** Rows whose done state the file flips back to the UI. */
  readonly synced?: number
  readonly reason?: string
}

export interface TaskFilePlanInput {
  /** The detected (or manually captured) candidate tasks. */
  readonly items: readonly ChecklistItem[]
  /** The selected ids — the manual-selection fallback is the caller's */
  readonly selected: readonly string[]
  /** The turn the selection was captured from (the backlink). */
  readonly turn: TaskBacklink
  /** The current file body, when the target already exists (sync half). */
  readonly existing?: string
  /** A workspace-relative tasks file; defaults to TODO.md. */
  readonly targetPath?: string
}

function isSafeRelTarget(p: string): boolean {
  if (p === '' || p.startsWith('/') || p.includes('\\')) return false
  if (/^[a-zA-Z]:/.test(p)) return false
  const parts = p.split('/')
  return parts.every((part) => part !== '' && part !== '.' && part !== '..')
}

/** The selection was pre-validated; this guard keeps the indexer honest. */
function pick(byId: Map<string, ChecklistItem>, id: string): ChecklistItem {
  const item = byId.get(id)
  if (item === undefined) {
    throw new Error('the selected task id ' + id + ' vanished between validation and planning')
  }
  return item
}

function renderTaskFile(groups: Array<{ label: string; rows: ParsedTaskRow[] }>): string {
  const open = groups.reduce((n, g) => n + g.rows.filter((r) => !r.done).length, 0)
  const done = groups.reduce((n, g) => n + g.rows.filter((r) => r.done).length, 0)
  const lines: string[] = [
    '# Tasks',
    '',
    'Captured from Vexel threads — checked rows sync both ways.',
    'Status: ' + String(open) + ' open / ' + String(done) + ' done.',
    '',
    FILE_MARKER,
    '',
  ]
  for (const group of groups) {
    lines.push('## ' + group.label)
    lines.push('')
    for (const row of group.rows) {
      lines.push('- [' + (row.done ? 'x' : ' ') + '] ' + row.text)
    }
    lines.push('')
  }
  return lines.join('\n')
}

/**
 * The file plan. Merge rule: the FILE is the source of truth for rows it
 * already has (its done state wins, the UI syncs to it); the selection
 * appends only ids the file does not know yet, grouped under the new
 * turn's backlink. When the file already holds every selected id the
 * plan returns the existing body untouched (idempotent — re-planning a
 * captured selection never duplicates rows or backlinks).
 */
export function planTaskFileWrite(input: TaskFilePlanInput): TaskFilePlan {
  const path = input.targetPath !== undefined ? input.targetPath : DEFAULT_TASK_FILE
  if (!isSafeRelTarget(path)) {
    return { ok: false, path, reason: 'the target path must be a safe relative workspace path' }
  }
  const selectedIds = new Set(input.selected)
  if (selectedIds.size === 0 || input.selected.length === 0) {
    return { ok: false, path, reason: 'no tasks selected' }
  }
  const byId = new Map(input.items.map((i) => [i.id, i]))
  const missing = [...selectedIds].filter((id) => !byId.has(id))
  if (missing.length > 0) {
    return { ok: false, path, reason: 'unknown task id ' + missing[0] }
  }

  if (input.existing === undefined) {
    const rows = input.selected.map((id) => {
      const item = pick(byId, id)
      return {
        id,
        text: item.text,
        done: item.done,
        line: item.line,
        backlink: backlinkLabel(input.turn),
      } satisfies ParsedTaskRow
    })
    return {
      ok: true,
      path,
      content: renderTaskFile([{ label: backlinkLabel(input.turn), rows }]),
      written: rows.length,
      synced: 0,
    }
  }

  const parsed = parseTaskFile(input.existing)
  const fileIds = new Set(parsed.items.map((r) => r.id))
  const fresh = input.selected.filter((id) => !fileIds.has(id))
  let synced = 0
  for (const row of parsed.items) {
    if (!selectedIds.has(row.id)) continue
    const ui = byId.get(row.id)
    if (ui !== undefined && ui.done !== row.done) synced += 1
  }
  if (fresh.length === 0) {
    // The file already holds the selection: it is the truth, send it back
    // untouched (the sync flips the UI, the file never changes).
    return { ok: true, path, content: input.existing, written: 0, synced }
  }
  const groups: Array<{ label: string; rows: ParsedTaskRow[] }> = []
  for (const row of parsed.items) {
    const last = groups[groups.length - 1]
    if (last !== undefined && last.label === row.backlink) last.rows.push(row)
    else groups.push({ label: row.backlink === '' ? '(existing rows)' : row.backlink, rows: [row] })
  }
  groups.push({
    label: backlinkLabel(input.turn),
    rows: fresh.map((id) => {
      const item = pick(byId, id)
      return {
        id,
        text: item.text,
        done: item.done,
        line: item.line,
        backlink: backlinkLabel(input.turn),
      } satisfies ParsedTaskRow
    }),
  })
  return {
    ok: true,
    path,
    content: renderTaskFile(groups),
    written: fresh.length,
    synced,
  }
}

// ---------------------------------------------------------------------------
// The clipboard target — backlink in the paste, nothing else
// ---------------------------------------------------------------------------

export interface ClipboardPlan {
  readonly ok: boolean
  readonly text?: string
  readonly reason?: string
}

export interface ClipboardPlanInput {
  readonly items: readonly ChecklistItem[]
  readonly selected: readonly string[]
  readonly turn: TaskBacklink
}

/** The clipboard body: markdown checkboxes plus the thread/turn line. */
export function planClipboardText(input: ClipboardPlanInput): ClipboardPlan {
  const byId = new Map(input.items.map((i) => [i.id, i]))
  const rows: string[] = []
  for (const id of input.selected) {
    const item = byId.get(id)
    if (item === undefined) {
      return { ok: false, reason: 'unknown task id ' + id }
    }
    rows.push('- [' + (item.done ? 'x' : ' ') + '] ' + item.text)
  }
  if (rows.length === 0) {
    return { ok: false, reason: 'no tasks selected' }
  }
  return {
    ok: true,
    text:
      rows.join('\n') + '\n\n(from thread ' + input.turn.threadId + ', ' + input.turn.turnId + ')',
  }
}

// ---------------------------------------------------------------------------
// The issue target — hidden until M86, queued offline, rate-limited
// ---------------------------------------------------------------------------

/** Dispatch attempts allowed per rolling window (M85: "Rate-limit"). */
export const ISSUE_RATE_MAX = 5

/** The rolling window the rate limit applies over. */
export const ISSUE_RATE_WINDOW_MS = 60_000

/** The offline queue cap (bounded, never unbounded growth). */
export const ISSUE_QUEUE_CAP = 20

export interface IssueDispatchPlan {
  readonly ok: boolean
  /** Batches parked for later (offline path). */
  readonly queued?: number
  /** Batches sent now (drained queue first, then this one). */
  readonly dispatched?: number
  /** The companion-side dispatch payload (title/body), never a token. */
  readonly payload?: { title: string; body: string }
  readonly reason?: string
  /** When the rate window frees a slot (ISO, only on a rate refusal). */
  readonly nextAttemptAt?: string
}

export interface IssueDispatchInput {
  readonly items: readonly ChecklistItem[]
  readonly selected: readonly string[]
  readonly turn: TaskBacklink
  /** Connectivity right now (offline → the bounded queue). */
  readonly online: boolean
  /** The GitHub repository (owner/name) the issue targets. */
  readonly repo?: string
  /**
   * The companion-held keychain reference (M86 `secret://…`). The
   * extension NEVER supplies a token — without the reference the issue
   * target is hidden, never degraded into asking for a token.
   */
  readonly keychainRef?: string
  /** Batches already waiting in the offline queue. */
  readonly queuedBefore?: number
  /** Attempts already made inside the current rate window. */
  readonly attemptsInWindow?: number
  /** Now (ISO) — the rate window and the retry stamp anchor. */
  readonly now: string
}

function buildIssuePayload(
  input: IssueDispatchInput,
  byId: Map<string, ChecklistItem>
): {
  title: string
  body: string
} {
  const rows = input.selected.map((id) => {
    const item = byId.get(id)
    return '- [ ] ' + (item?.text ?? id)
  })
  const first = byId.get(input.selected[0])
  const title = (first?.text ?? 'Captured tasks').slice(0, 80)
  const body = [
    'Captured from a Vexel thread.',
    '',
    ...rows,
    '',
    'Backlink: thread ' + input.turn.threadId + ' / turn ' + input.turn.turnId + '.',
    '',
  ].join('\n')
  return { title, body }
}

/**
 * The issue-dispatch decision. Order matters, and every branch is
 * honest: without the companion keychain reference the target is
 * REFUSED (hidden in the UI — "never falling back to storing a token in
 * the extension"); offline queues into the bounded queue; a full queue
 * refuses; the rate limit refuses with the retry time; connectivity
 * drains the queue first. The plan never carries the keychain reference
 * or any token — the companion resolves `secret://…` inside its own
 * process at dispatch time.
 */
export function planIssueDispatch(input: IssueDispatchInput): IssueDispatchPlan {
  const byId = new Map(input.items.map((i) => [i.id, i]))
  const selected = [...new Set(input.selected)]
  if (selected.length === 0) {
    return { ok: false, reason: 'no tasks selected' }
  }
  if (selected.some((id) => !byId.has(id))) {
    return { ok: false, reason: 'unknown task id ' + selected.find((id) => !byId.has(id)) }
  }
  const ref = input.keychainRef !== undefined ? input.keychainRef.trim() : ''
  if (ref === '' || !ref.startsWith('secret://')) {
    return {
      ok: false,
      reason:
        'the issue target is unavailable until the companion holds a keychain reference (M86) — tokens never sit in the extension',
    }
  }
  if (input.repo === undefined || input.repo.trim() === '') {
    return { ok: false, reason: 'the issue target needs a repository (owner/name)' }
  }
  const queuedBefore = input.queuedBefore ?? 0
  if (!input.online) {
    if (queuedBefore >= ISSUE_QUEUE_CAP) {
      return {
        ok: false,
        reason:
          'the offline queue is full (' +
          String(ISSUE_QUEUE_CAP) +
          ') — send one before capturing more',
      }
    }
    return { ok: true, queued: queuedBefore + 1 }
  }
  const attempts = input.attemptsInWindow ?? 0
  if (attempts >= ISSUE_RATE_MAX) {
    const at = new Date(Date.parse(input.now) + ISSUE_RATE_WINDOW_MS)
    return {
      ok: false,
      reason:
        'issue dispatch hit the rate limit (' +
        String(ISSUE_RATE_MAX) +
        ' per ' +
        String(Math.round(ISSUE_RATE_WINDOW_MS / 1000)) +
        's) — the queue keeps the batch',
      nextAttemptAt: at.toISOString(),
    }
  }
  return {
    ok: true,
    dispatched: queuedBefore + 1,
    payload: buildIssuePayload({ ...input, selected }, byId),
  }
}
