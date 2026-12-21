/**
 * M179 (milestones/M179.md) — Performance III: worker offloading and
 * scheduling. The acceptance criterion this module enforces, quoted
 * verbatim:
 *
 *   "No main-thread task > 16 ms from Vexel during scroll."
 *
 * Design:
 * - The pool's own dispatch slices are audited at the same 16 ms line
 *   (worker-pool.ts POOL_BUDGETS.longTaskMs). This module covers the
 *   OTHER main-thread seams Vexel runs while the user scrolls — the
 *   virtual-highlight window paint (features/highlight/virtual.ts), the
 *   palette's open re-render (features/palette.ts) and the save drawer's
 *   reposition (features/code-save.ts). Each brackets its sync work with
 *   `withScrollSpan`, which emits one `vexel-scroll:*` measure with an
 *   explicit start/duration onto the page timeline.
 * - PURE module: no DOM, no chrome.*, no feature imports — the same
 *   shape as boot/startup-plan.ts (the M177 ledger). `now`/`emit` arrive
 *   through ports; the defaults write to the real performance timeline.
 *   The M27 page-scenario runner (test/perf/run-scenarios.ts) collects
 *   the `vexel-scroll:*` measures inside its scroll window and evaluates
 *   them with `evaluateScrollMainThread` — the shared math is unit-pinned
 *   here, so the gate and the suite cannot drift.
 * - The measure namespace is `vexel-scroll:` (hyphenated — the `vexel:`
 *   namespace is reserved for chrome.storage keys, the M20 inventory
 *   guard scans those literals). The runner scopes the spans to its
 *   scroll window (`vexel-scroll:window-start` / `vexel-scroll:window-end`
 *   measures), so bracketed work outside the window (the one mount paint,
 *   resize-driven repositions) is never attributed to scroll.
 * - A missing timeline is a diagnostics gap, never a scroll failure (the
 *   emit default swallows, exactly like the M177 ledger's default emit).
 */

/** The plan-pinned budget: M179 AC, "No main-thread task > 16 ms from Vexel during scroll." */
export const SCROLL_MAIN_THREAD_BUDGET_MS = 16 as const

/** The measure namespace the scroll-path seams emit and the runner filters. */
export const VEXEL_SCROLL_MEASURE_PREFIX = 'vexel-scroll:' as const

export type ScrollSpanNow = () => number

/**
 * The emit seam: one measure per bracketed span, with the explicit timing
 * so the span lands on the real timeline even when the handler does no work.
 */
export type ScrollSpanEmit = (
  name: string,
  timing: { readonly start: number; readonly duration: number }
) => void

export interface ScrollSpanPorts {
  /** Deterministic clock (tests); default performance.now. */
  readonly now?: ScrollSpanNow
  /** Emit sink (tests capture); default performance.measure. */
  readonly emit?: ScrollSpanEmit
}

/** One observed main-thread span (the runner's measure shape). */
export interface ScrollMainThreadSpan {
  readonly name: string
  readonly startMs: number
  readonly durationMs: number
}

export interface ScrollMainThreadVerdict {
  readonly ok: boolean
  /** Worst observed span — the number the scroll-60s budget line carries. */
  readonly maxSpanMs: number
  /** The spans over the budget, worst first. */
  readonly overBudget: readonly ScrollMainThreadSpan[]
  /** Readable failure lines — the AC text lands in the scenario report. */
  readonly failures: readonly string[]
}

const defaultNow: ScrollSpanNow =
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? () => performance.now()
    : () => Date.now()

const defaultEmit: ScrollSpanEmit = (name, timing) => {
  try {
    performance.measure(name, timing)
  } catch {
    // A missing timeline is a diagnostics gap, never a scroll failure.
  }
}

/**
 * Bracket one scroll-path sync span: runs `fn`, emits
 * `vexel-scroll:<name>` with the span's explicit start/duration, and
 * closes the span even when `fn` throws (the exception propagates — the
 * measure is diagnostics, not error handling).
 */
export function withScrollSpan<T>(name: string, fn: () => T, ports: ScrollSpanPorts = {}): T {
  const now = ports.now ?? defaultNow
  const emit = ports.emit ?? defaultEmit
  const startMs = now()
  try {
    return fn()
  } finally {
    emit(VEXEL_SCROLL_MEASURE_PREFIX + name, { start: startMs, duration: now() - startMs })
  }
}

/**
 * The verdict math (M179 AC 2) — pure, so the unit suite and the M27 page
 * runner share one evaluator. A span is over the budget when its duration
 * exceeds `budgetMs` strictly (16 ms itself is inside the frame budget the
 * AC allows); an empty span list is not a failure — a scroll window in
 * which Vexel ran nothing is the best possible outcome.
 */
export function evaluateScrollMainThread(
  spans: readonly ScrollMainThreadSpan[],
  budgetMs: number = SCROLL_MAIN_THREAD_BUDGET_MS
): ScrollMainThreadVerdict {
  const overBudget = spans
    .filter((span) => span.durationMs > budgetMs)
    .sort((a, b) => b.durationMs - a.durationMs)
  const maxSpanMs = spans.reduce((max, span) => Math.max(max, span.durationMs), 0)
  const failures: string[] = []
  if (overBudget.length > 0) {
    failures.push(
      'scroll main-thread span(s) from Vexel over ' +
        budgetMs +
        'ms: ' +
        overBudget.map((span) => span.name + ' ' + span.durationMs.toFixed(2) + 'ms').join(', ') +
        ' (M179 AC: "No main-thread task > 16 ms from Vexel during scroll.")'
    )
  }
  return { ok: overBudget.length === 0, maxSpanMs, overBudget, failures }
}
