/**
 * M0.3 (milestones/M0.md, BUG-08) — locale-independent streaming detection.
 *
 *   "Is-streaming used locale-text matching on the stop button's aria-label.
 *   In every other locale this is **always false**, so cards are finalized
 *   (`data-vexel-repaired-final`) mid-stream." → "Locale-independent detector
 *   (structure/ARIA state, the adapter's completion anchor, MutationObserver
 *   quiescence)."
 *
 * The detector never reads localized text: the page is *streaming* while it
 * is still mutating. `code-repair` combines this with its already
 * locale-free structural signals (the adapter's completion anchors) to decide
 * whether a turn may be finalized. False positives (mutating ads, Vexel's
 * own UI) only delay finalization — safe by construction.
 *
 * M9 (milestones/M9.md) upgrades the fixed window to an ADAPTIVE one:
 *
 *   "DOM mutation quiescence window (adaptive 250–600 ms)"
 *
 * When no explicit `quiesceMs` is injected, the window learns the observed
 * inter-mutation cadence: `window = clamp(2 × median gap, 250, 600)`. A
 * stream arriving every ~120 ms keeps the window near its floor (the next
 * chunk renews `streaming` long before expiry); a slower cadence stretches
 * toward the ceiling so a single stall between chunks does not flip the
 * detector to idle. Before any cadence is learned the window sits at the
 * ceiling (the conservative end). An explicit `quiesceMs` (tests, callers
 * with their own budget) pins the window and disables adaptation.
 */

/** Window bounds from M9: "adaptive 250–600 ms". */
export const QUIESCE_MIN_MS = 250
export const QUIESCE_MAX_MS = 600

/** Inter-mutation gaps remembered for the cadence median (last N gaps). */
const GAP_SAMPLE_COUNT = 8

export interface StreamStateTracker {
  /** Record user-visible DOM activity (called by the observer and tests). */
  markActivity(): void
  /** True while the document mutated within the quiescence window. */
  isStreaming(): boolean
  /**
   * The window in effect right now (ms). Adaptive mode reports the learned
   * value; a pinned `quiesceMs` reports itself. Diagnostics-facing.
   */
  windowMs(): number
  dispose(): void
}

export interface StreamStateOptions {
  /** Pin the window (disables the M9 adaptive 250–600 ms mode). */
  quiesceMs?: number
  now?: () => number
}

function median(values: number[]): number {
  if (values.length === 0) return Number.NaN
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

export function createStreamStateTracker(
  doc: Document,
  opts?: StreamStateOptions
): StreamStateTracker {
  const pinnedMs = opts?.quiesceMs
  const now = opts?.now ?? (() => Date.now())
  let lastActivityAt = -Infinity
  const gaps: number[] = []

  const adaptiveWindow = (): number => {
    const med = median(gaps)
    if (!Number.isFinite(med)) return QUIESCE_MAX_MS
    return Math.min(QUIESCE_MAX_MS, Math.max(QUIESCE_MIN_MS, 2 * med))
  }

  const windowMs = (): number => pinnedMs ?? adaptiveWindow()

  const ObserverCtor =
    typeof MutationObserver !== 'undefined'
      ? MutationObserver
      : typeof window !== 'undefined'
        ? (window as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver
        : undefined

  const observer = ObserverCtor
    ? new ObserverCtor(() => {
        recordActivity()
      })
    : null
  const watch = (): void => {
    if (!observer || !doc.body) return
    observer.observe(doc.body, { childList: true, characterData: true, subtree: true })
  }
  if (doc.body) watch()
  else doc.addEventListener('DOMContentLoaded', watch, { once: true })

  function recordActivity(): void {
    const at = now()
    if (lastActivityAt !== -Infinity) {
      const gap = at - lastActivityAt
      if (gap >= 0) {
        gaps.push(gap)
        if (gaps.length > GAP_SAMPLE_COUNT) gaps.shift()
      }
    }
    lastActivityAt = at
  }

  return {
    markActivity() {
      recordActivity()
    },
    isStreaming() {
      return now() - lastActivityAt < windowMs()
    },
    windowMs,
    dispose() {
      observer?.disconnect()
    },
  }
}
