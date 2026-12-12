/**
 * review-changes — the M83 review model (pure half).
 *
 * M83 (milestones/M83.md): "Change set model built from checkpoint diff",
 * "Per-hunk revert/accept; partial staging", "Keyboard-first review flow".
 * This module is the pure client model the review surface shares: the
 * checkpoint.diff answer → per-file hunk rows, the accept/reject decision
 * map, the selection state machine behind the j/k/a/r keyboard flow, and
 * the commit-message suggestion display. The DOM layers never shape these
 * decisions.
 */
import type { CommitSuggestion } from '@vexel/core'

/** One hunk row (the wire shape the surface renders). */
export interface ReviewHunkRow {
  index: number
  header: string
  added: number
  removed: number
  lines: Array<{ type: string; text: string }>
}

export interface ReviewFileRow {
  path: string
  op: string
  hunks: ReviewHunkRow[]
}

export interface ReviewDiffValue {
  ok?: boolean
  ws?: string
  id?: string
  diffText?: string
  truncated?: boolean
  error?: string
  message?: string
}

export interface ReviewDiffAnswer {
  ok: boolean
  error?: { code?: string; message?: string }
  value?: ReviewDiffValue
}

export interface ReviewFileView {
  path: string
  op: string
  hunks: readonly ReviewHunkRow[]
  added: number
  removed: number
}

export interface ReviewView {
  ready: boolean
  message: string
  truncated: boolean
  files: readonly ReviewFileView[]
  fileCount: number
  added: number
  removed: number
}

/**
 * Build the review view from the checkpoint.diff answer. The change-set
 * parse itself runs in the companion-driven core module; the client
 * re-parses the carried diff text into render rows (cheap — one pass).
 */
export function planReviewView(res: ReviewDiffAnswer, files: readonly ReviewFileRow[]): ReviewView {
  if (!res.ok) {
    return {
      ready: false,
      message: res.error?.message ?? res.error?.code ?? 'checkpoint diff failed',
      truncated: false,
      files: [],
      fileCount: 0,
      added: 0,
      removed: 0,
    }
  }
  const views: ReviewFileView[] = files.map((f) => ({
    path: f.path,
    op: f.op,
    hunks: f.hunks,
    added: f.hunks.reduce((s, h) => s + (h.added ?? 0), 0),
    removed: f.hunks.reduce((s, h) => s + (h.removed ?? 0), 0),
  }))
  return {
    ready: true,
    message: res.value?.truncated === true ? 'diff truncated' : '',
    truncated: res.value?.truncated === true,
    files: views,
    fileCount: views.length,
    added: views.reduce((s, f) => s + f.added, 0),
    removed: views.reduce((s, f) => s + f.removed, 0),
  }
}

// ---------------------------------------------------------------------------
// Decisions + selection (the keyboard-first flow)
// ---------------------------------------------------------------------------

/** Per-hunk decision: undefined = undecided (renders as "keep"). */
export type ReviewDecision = 'accept' | 'reject'

export interface ReviewSelectionState {
  readonly fileIndex: number
  readonly hunkIndex: number | null
}

export function idleReviewSelection(): ReviewSelectionState {
  return { fileIndex: 0, hunkIndex: null }
}

/** j/k — the next/previous hunk in file order (never out of range). */
export function moveReviewSelection(
  state: ReviewSelectionState,
  files: readonly ReviewFileView[],
  delta: number
): ReviewSelectionState {
  if (files.length === 0) return state
  const flat: Array<{ file: number; hunk: number }> = []
  files.forEach((f, fi) => f.hunks.forEach((h) => flat.push({ file: fi, hunk: h.index })))
  if (flat.length === 0) return state
  const key = (s: ReviewSelectionState): number => {
    if (s.hunkIndex === null) return -1 - s.fileIndex * 1000
    const i = flat.findIndex((p) => p.file === s.fileIndex && p.hunk === s.hunkIndex)
    return i >= 0 ? i : 0
  }
  let pos = key(state) + delta
  pos = Math.max(0, Math.min(flat.length - 1, pos))
  return { fileIndex: flat[pos].file, hunkIndex: flat[pos].hunk }
}

/** a/r — set the decision for the selected hunk. */
export function decideReviewHunk(
  decisions: ReadonlyMap<string, ReadonlyMap<number, ReviewDecision>>,
  path: string,
  hunkIndex: number,
  decision: ReviewDecision
): Map<string, Map<number, ReviewDecision>> {
  const next = new Map<string, Map<number, ReviewDecision>>(
    Array.from(decisions, ([k, v]) => [k, new Map(v)] as const)
  )
  const row = new Map<number, ReviewDecision>(Array.from(next.get(path) ?? []))
  row.set(hunkIndex, decision)
  next.set(path, row)
  return next
}

/** The accepted set (the review.stage wire shape) from the decision map. */
export function acceptedFromDecisions(
  decisions: ReadonlyMap<string, ReadonlyMap<number, ReviewDecision>>
): Array<{ path: string; hunkIndexes: number[] }> {
  const out: Array<{ path: string; hunkIndexes: number[] }> = []
  for (const [path, row] of decisions) {
    const indexes = [...row.entries()]
      .filter(([, d]) => d === 'accept')
      .map(([h]) => h)
      .sort((a, b) => a - b)
    if (indexes.length > 0) out.push({ path, hunkIndexes: indexes })
  }
  return out
}

/** The suggestion display: the core CommitSuggestion passes through. */
export function commitSuggestionLine(s: CommitSuggestion | null): string {
  return s?.message ?? ''
}

/** The keyboard gestures the surface listens for (non-editable targets). */
export function reviewKeyAction(key: string): 'next' | 'prev' | 'accept' | 'reject' | null {
  if (key === 'j' || key === 'ArrowDown') return 'next'
  if (key === 'k' || key === 'ArrowUp') return 'prev'
  if (key === 'a') return 'accept'
  if (key === 'r') return 'reject'
  return null
}
