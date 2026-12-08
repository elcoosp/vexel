/**
 * core/write-plan — the pure half of the M17 safe write pipeline.
 *
 * M17 (milestones/M17.md): "`WritePlan {path, before?, after, mode}`
 * produced in core; pure `validate(plan, policy)` returns
 * allow/deny/needs-confirm with reasons." The same verdict runs on every
 * transport (bridge `/v1/fs/write`, FS-Access saves), so a policy denial
 * can never be routed around by a different writer (SEC-11).
 *
 * `unifiedDiff` renders the overwrite preview the confirm flow shows the
 * user; M55 (unified diff and patch handling) parses and applies patches
 * in the sibling `patch.ts` module. Pure logic only: no `node:` imports,
 * no DOM.
 */

import { checkWritePath } from './path-policy.ts'

/** The planned write: `before: null` means the file does not exist yet. */
export interface WritePlan {
  relPath: string
  /** Previous content (`null` for creates). Never mutated by validate. */
  before: string | null
  after: string
  mode: 'create' | 'overwrite'
}

/** Policy inputs for validation (the effective workspace policy). */
export interface WritePlanPolicy {
  /** Deny every write regardless of path. */
  readonly?: boolean
  /** Per-file byte cap on `after`. */
  maxFileBytes?: number
  /** Extra gitignore-style deny globs over the shared SEC-06 matrix. */
  denyGlobs?: readonly string[]
}

export type WriteVerdict = 'allow' | 'deny' | 'needs-confirm'

export interface WritePlanResult {
  verdict: WriteVerdict
  /** Every finding: denials first, then the pending-confirmation reason. */
  reasons: string[]
  plan: WritePlan
}

const encoder = new TextEncoder()

/** UTF-8 byte length of a string (browser-safe, allocation-light). */
export function byteLength(text: string): number {
  return encoder.encode(text).length
}

/** Build a plan; the mode is derived from whether the file exists. */
export function makeWritePlan(relPath: string, after: string, before: string | null): WritePlan {
  return { relPath, before, after, mode: before === null ? 'create' : 'overwrite' }
}

/**
 * Validate a plan against the effective policy. Deny is absolute: a
 * readonly workspace, a denied path (shared SEC-06 matrix + workspace
 * globs) or an over-cap `after` all deny with their reason collected.
 * Overwrites that are not denied need confirmation — never silently
 * replace an existing file.
 */
export function validateWritePlan(plan: WritePlan, policy: WritePlanPolicy): WritePlanResult {
  const reasons: string[] = []
  let denied = false
  if (policy.readonly) {
    denied = true
    reasons.push('workspace is readonly')
  }
  const check = checkWritePath(plan.relPath, { denyGlobs: policy.denyGlobs })
  if (!check.ok) {
    denied = true
    reasons.push(check.reason ?? 'denied by policy')
  }
  if (typeof policy.maxFileBytes === 'number' && byteLength(plan.after) > policy.maxFileBytes) {
    denied = true
    reasons.push(
      'content is ' + String(byteLength(plan.after)) + ' bytes, over the max_file_size cap'
    )
  }
  if (plan.mode === 'overwrite') {
    reasons.push('overwrite requires confirmation (existing file)')
  }
  const verdict: WriteVerdict = denied
    ? 'deny'
    : plan.mode === 'overwrite'
      ? 'needs-confirm'
      : 'allow'
  return { verdict, reasons, plan }
}

// ---------------------------------------------------------------------------
// unifiedDiff — the overwrite preview.
// ---------------------------------------------------------------------------

export interface DiffOptions {
  /** Context lines around each hunk (default 3). */
  context?: number
  fromLabel?: string
  toLabel?: string
}

interface SplitLines {
  lines: string[]
  finalNewline: boolean
}

function splitLines(text: string): SplitLines {
  if (text === '') return { lines: [], finalNewline: true }
  const finalNewline = text.endsWith('\n')
  const lines = text.split('\n')
  if (finalNewline) lines.pop()
  return { lines, finalNewline }
}

/**
 * LCS-backed line diff rendered in unified format as ONE merged hunk (the
 * confirm-flow preview; M55 refines hunking for patch apply). Full-array
 * LCS keeps the surrounding context lines; inputs over 2000 lines fall
 * back to a trimmed whole-change hunk — still correct, just not minimal,
 * so a hostile 512 KB paste can never blow the preview up.
 */
export function unifiedDiff(before: string, after: string, opts?: DiffOptions): string {
  const context = Math.max(0, opts?.context ?? 3)
  const fromLabel = opts?.fromLabel ?? 'a/before'
  const toLabel = opts?.toLabel ?? 'b/after'
  const a = splitLines(before)
  const b = splitLines(after)
  if (a.lines.length === 0 && b.lines.length === 0) return ''

  const BIG = 2000
  let ops: DiffOp[]
  let start = 0
  if (a.lines.length <= BIG && b.lines.length <= BIG) {
    ops = lcsOps(a.lines, b.lines)
  } else {
    // Trim the common prefix/suffix so the DP table stays small; the
    // trimmed margins shift the hunk offsets by `start`.
    while (start < a.lines.length && start < b.lines.length && a.lines[start] === b.lines[start]) {
      start += 1
    }
    let endA = a.lines.length
    let endB = b.lines.length
    while (endA > start && endB > start && a.lines[endA - 1] === b.lines[endB - 1]) {
      endA -= 1
      endB -= 1
    }
    ops = lcsOps(a.lines.slice(start, endA), b.lines.slice(start, endB))
  }
  let firstChange = -1
  let lastChange = -1
  for (let idx = 0; idx < ops.length; idx++) {
    if (ops[idx].type !== 'equal') {
      if (firstChange === -1) firstChange = idx
      lastChange = idx
    }
  }
  if (firstChange === -1) {
    // Lines are identical; only the trailing-newline state can differ.
    if (a.finalNewline === b.finalNewline) return ''
    firstChange = Math.max(0, ops.length - 1)
    lastChange = firstChange
  }
  const hunkStart = Math.max(0, firstChange - context)
  const hunkEnd = Math.min(ops.length, lastChange + 1 + context)
  const slice = ops.slice(hunkStart, hunkEnd)
  const noNewlineMarker = '\\ No newline at end of file'
  const aLinesBefore = countSide(ops, hunkStart, 'a')
  const bLinesBefore = countSide(ops, hunkStart, 'b')
  let aCount = 0
  let bCount = 0
  for (const op of slice) {
    if (op.type !== 'insert') aCount += 1
    if (op.type !== 'delete') bCount += 1
  }
  const out: string[] = [
    '--- ' + fromLabel,
    '+++ ' + toLabel,
    '@@ -' +
      (start + aLinesBefore + 1) +
      ',' +
      aCount +
      ' +' +
      (start + bLinesBefore + 1) +
      ',' +
      bCount +
      ' @@',
  ]
  let aDone = aLinesBefore
  let bDone = bLinesBefore
  for (const op of slice) {
    if (op.type === 'delete') {
      out.push('-' + op.line)
      aDone += 1
      if (start + aDone === a.lines.length && !a.finalNewline) out.push(noNewlineMarker)
    } else if (op.type === 'insert') {
      out.push('+' + op.line)
      bDone += 1
      if (start + bDone === b.lines.length && !b.finalNewline) out.push(noNewlineMarker)
    } else {
      out.push(' ' + op.line)
      aDone += 1
      bDone += 1
      if (start + aDone === a.lines.length && !a.finalNewline) out.push(noNewlineMarker)
      if (start + bDone === b.lines.length && !b.finalNewline) out.push(noNewlineMarker)
    }
  }
  return out.join('\n')
}

/** One line-level diff operation inside the merged hunk. */
interface DiffOp {
  type: 'equal' | 'delete' | 'insert'
  line: string
}

/** Count the a-side (or b-side) lines among ops[0..cut). */
function countSide(ops: readonly DiffOp[], cut: number, side: 'a' | 'b'): number {
  let n = 0
  for (let idx = 0; idx < cut; idx++) {
    const op = ops[idx]
    if (side === 'a' && op.type !== 'insert') n += 1
    if (side === 'b' && op.type !== 'delete') n += 1
  }
  return n
}

/** Classic LCS backtrack over the trimmed middles (size-capped). */
function lcsOps(a: readonly string[], b: readonly string[]): DiffOp[] {
  const BIG = 2000
  if (a.length === 0) return b.map((line) => ({ type: 'insert' as const, line }))
  if (b.length === 0) return a.map((line) => ({ type: 'delete' as const, line }))
  if (a.length > BIG || b.length > BIG) {
    return [
      ...a.map((line) => ({ type: 'delete' as const, line })),
      ...b.map((line) => ({ type: 'insert' as const, line })),
    ]
  }
  const rows = a.length
  const cols = b.length
  // (rows+1) x (cols+1) table of LCS lengths.
  const table = new Uint32Array((rows + 1) * (cols + 1))
  const at = (r: number, c: number): number => r * (cols + 1) + c
  for (let r = rows - 1; r >= 0; r--) {
    for (let c = cols - 1; c >= 0; c--) {
      table[at(r, c)] =
        a[r] === b[c]
          ? table[at(r + 1, c + 1)] + 1
          : Math.max(table[at(r + 1, c)], table[at(r, c + 1)])
    }
  }
  const ops: DiffOp[] = []
  let r = 0
  let c = 0
  while (r < rows && c < cols) {
    if (a[r] === b[c]) {
      ops.push({ type: 'equal', line: a[r] })
      r += 1
      c += 1
    } else if (table[at(r + 1, c)] >= table[at(r, c + 1)]) {
      ops.push({ type: 'delete', line: a[r] })
      r += 1
    } else {
      ops.push({ type: 'insert', line: b[c] })
      c += 1
    }
  }
  while (r < rows) {
    ops.push({ type: 'delete', line: a[r] })
    r += 1
  }
  while (c < cols) {
    ops.push({ type: 'insert', line: b[c] })
    c += 1
  }
  return ops
}
