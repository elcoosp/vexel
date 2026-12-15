/**
 * M180 (milestones/M180.md) — Streaming UX: zero layout shift and
 * render-ahead.
 *
 * M180.md scope lines pinned here (quoted verbatim):
 *   "Measure CLS and visual stability per scenario." /
 *   "Reserve space for toolbars/pills; swap atomically." /
 *   "Render-ahead for tails with double-buffering." /
 *   "Avoid scroll jumps with anchoring."
 *
 * Acceptance criteria (quoted verbatim from M180.md §Acceptance criteria):
 *   - "CLS = 0 attributable to Vexel across fixtures." → the pure
 *     session-window evaluator below (the measured half rides the M27
 *     page runner: the stream-5k-tokens budget row now enforces the
 *     vexel-attributable CLS and the zero vexel long-task count).
 *   - "No visible flicker in recorded timelines (frame analysis)." → the
 *     RenderAheadBuffer builds the refined window OFF the live tree and
 *     commits in ONE replaceChildren on the next frame; superseded builds
 *     drop instead of painting twice.
 *   - "Scroll position stable." → the repair commit path measures before,
 *     commits, then compensates ONCE over the M59 compensateScroll math
 *     (features/scroll-anchoring.ts) — the batched read/write discipline
 *     M59 already pins for the restore path.
 *
 * Design:
 * - PURE core + thin DOM helpers, the M50 transaction discipline: every
 *   helper degrades to the plain behavior when its ports are unavailable
 *   (a missing scroll container or an unknown surface height commits
 *   plainly instead of guessing).
 * - Reservations are MEASUREMENT-DRIVEN: a surface height enters the
 *   module-level cache only from a real prior mount, so a streaming wave
 *   with many near-identical cards reserves exactly; the FIRST mount
 *   reserves nothing (an honest no-op) rather than a wrong guess. A
 *   zero/negative measurement never poisons the cache.
 * - The CLS evaluator implements the standard session-window scoring
 *   (1 s gap break, 5 s session span, largest window wins) over the
 *   Vexel-attributable, non-input entries only — host shifts and
 *   user-input shifts never enter the score.
 */

import { compensateScroll, clampScroll } from './scroll-anchoring.ts'
import { commitRemovals, type RemovalAnchor } from './repair/transaction.ts'

// ---------------------------------------------------------------------------
// CLS attribution + the session-window score (M180 AC 1)
// ---------------------------------------------------------------------------

/** The plan's zero (M180 AC 1) with the perf-budgets float-sum tolerance. */
export const STREAM_CLS_BUDGET = 0
/** The float-sum tolerance pinned in perf-budgets.json (stream-5k-tokens). */
export const CLS_FLOAT_TOLERANCE = 0.01

/** One shaped layout-shift entry (the PerformanceLayoutShift subset). */
export interface ClsEntry {
  /** The shift's `value` (impact × distance fraction). */
  readonly value: number
  readonly startTime: number
  /** Input-caused shifts are excluded by the CLS definition itself. */
  readonly hadRecentInput: boolean
  /** True when a shifted source sits inside a data-vexel-ui wrapper. */
  readonly vexelAttributable: boolean
}

export interface StreamClsVerdict {
  readonly ok: boolean
  readonly failures: readonly string[]
}

/**
 * The session-window CLS over the Vexel-attributable, non-input entries:
 * consecutive entries within a 1 s gap form a session capped at a 5 s
 * span; the score is the largest session sum (the Web CLS definition).
 */
export function streamClsScore(entries: readonly ClsEntry[]): number {
  const scored = entries.filter((e) => !e.hadRecentInput && e.vexelAttributable)
  const SESSION_GAP_MS = 1000
  const SESSION_SPAN_MS = 5000
  let best = 0
  let index = 0
  while (index < scored.length) {
    const start = scored[index]!.startTime
    let sum = scored[index]!.value
    let last = start
    let next = index + 1
    while (
      next < scored.length &&
      scored[next]!.startTime - last <= SESSION_GAP_MS &&
      scored[next]!.startTime - start <= SESSION_SPAN_MS
    ) {
      sum += scored[next]!.value
      last = scored[next]!.startTime
      next += 1
    }
    if (sum > best) best = sum
    index = next
  }
  return best
}

/**
 * The M180 AC 1 verdict — pure, so the unit suite and the M27 page
 * runner share one math (the M177/M179 evaluator pattern).
 */
export function evaluateStreamCls(entries: readonly ClsEntry[]): StreamClsVerdict {
  const score = streamClsScore(entries)
  if (score > STREAM_CLS_BUDGET + CLS_FLOAT_TOLERANCE) {
    return {
      ok: false,
      failures: [
        'stream CLS ' +
          score.toFixed(4) +
          ' > budget ' +
          STREAM_CLS_BUDGET +
          ' (M180 AC 1: "CLS = 0 attributable to Vexel across fixtures.")',
      ],
    }
  }
  return { ok: true, failures: [] }
}

// ---------------------------------------------------------------------------
// Reserve space for toolbars/pills; swap atomically (M180 scope task 2)
// ---------------------------------------------------------------------------

/** Measured surface heights for this page (module-scoped slot precedent). */
const surfaceHeights = new Map<string, number>()

/**
 * Record a REAL measured height (call after the surface mounted and laid
 * out). Non-positive measurements are ignored — an unknown height never
 * poisons the cache.
 */
export function recordSurfaceHeight(surfaceId: string, heightPx: number): void {
  if (!Number.isFinite(heightPx) || heightPx <= 0) return
  surfaceHeights.set(surfaceId, heightPx)
}

/** The last measured height for the surface, or null when unknown. */
export function reservedHeightFor(surfaceId: string): number | null {
  return surfaceHeights.get(surfaceId) ?? null
}

/** Tests and feature dispose: forget every measured height. */
export function resetSurfaceReservations(): void {
  surfaceHeights.clear()
}

/**
 * Reserve `heightPx` BEFORE the surface inserts (one write; the marker
 * attribute names the reservation for the release + diagnostics).
 */
export function reserveSurface(host: HTMLElement, heightPx: number): void {
  host.style.minHeight = heightPx + 'px'
  host.setAttribute('data-vexel-reserved', String(heightPx))
}

/**
 * Release the reservation AFTER the surface mounted (one write; if the
 * real height matches the reservation the frame is shift-free — a
 * mismatch is real content growth, which the CLS evaluator attributes).
 */
export function releaseSurface(host: HTMLElement): void {
  host.style.minHeight = ''
  host.removeAttribute('data-vexel-reserved')
}

// ---------------------------------------------------------------------------
// Render-ahead with double-buffering (M180 scope task 3)
// ---------------------------------------------------------------------------

export interface RenderAheadBufferPorts {
  /** The frame scheduler (rAF in the page; tests inject a queue). */
  readonly onFrame: (cb: () => void) => void
  /** The live element the buffer swaps into. */
  readonly host: () => HTMLElement
}

export interface RenderAheadStats {
  readonly built: number
  readonly committed: number
  readonly dropped: number
  readonly coalesced: number
}

export interface RenderAheadBuffer {
  /**
   * Build the NEXT window OFF the live tree and schedule its commit on
   * the next frame (one replaceChildren). A pending build is dropped
   * (superseded — the stream moved on), never painted; multiple builds
   * before the frame coalesce into ONE frame callback.
   */
  beginNext(build: () => readonly Node[]): void
  /** Drop the pending build without painting (host state moved on). */
  invalidate(): void
  pendingCount(): number
  stats(): RenderAheadStats
  dispose(): void
}

export function createRenderAheadBuffer(ports: RenderAheadBufferPorts): RenderAheadBuffer {
  let pending: readonly Node[] | null = null
  let frameScheduled = false
  let disposed = false
  const stats = { built: 0, committed: 0, dropped: 0, coalesced: 0 }

  const flushPending = (): void => {
    frameScheduled = false
    if (disposed || pending === null) return
    const nodes = pending
    pending = null
    ports.host().replaceChildren(...nodes)
    stats.committed += 1
  }

  return {
    beginNext(build) {
      if (disposed) return
      if (pending !== null) {
        pending = null
        stats.dropped += 1
      }
      pending = build()
      stats.built += 1
      if (frameScheduled) {
        stats.coalesced += 1
        return
      }
      frameScheduled = true
      ports.onFrame(flushPending)
    },
    invalidate() {
      if (pending !== null) {
        pending = null
        stats.dropped += 1
      }
    },
    pendingCount() {
      return pending === null ? 0 : pending.length
    },
    stats() {
      return { ...stats }
    },
    dispose() {
      disposed = true
      if (pending !== null) {
        pending = null
        stats.dropped += 1
      }
    },
  }
}

// ---------------------------------------------------------------------------
// Avoid scroll jumps with anchoring (M180 scope task 4, over the M59 math)
// ---------------------------------------------------------------------------

/** The scroll-container seam (batched reads, one write — the M59 shape). */
export interface ScrollStabilityPorts {
  readonly getScrollTop: () => number
  readonly setScrollTop: (top: number) => void
  readonly getScrollHeight: () => number
  readonly getViewportHeight: () => number
  /** The reading anchor's offsetTop, or null when unknown. */
  readonly getAnchorOffsetTop: () => number | null
}

/**
 * The repair commit under scroll stability: measure → commit → measure →
 * compensate ONCE. The anchor stays at its viewport position when the
 * removals changed heights ABOVE the reading position (the M59 rule: a
 * reader above the anchor or an unknown anchor gets NO compensation
 * write). `commit` defaults to the plain transaction commit; ports null
 * degrades to exactly that.
 */
export function commitRemovalsWithScrollStability(
  anchors: readonly RemovalAnchor[],
  ports: ScrollStabilityPorts | null,
  commit: (anchors: readonly RemovalAnchor[]) => void = commitRemovals
): void {
  if (ports === null) {
    commit(anchors)
    return
  }
  const prevTop = ports.getScrollTop()
  const prevHeight = ports.getScrollHeight()
  const anchorOffset = ports.getAnchorOffsetTop()
  commit(anchors)
  const nextHeight = ports.getScrollHeight()
  if (anchorOffset === null) return
  const nextTop = compensateScroll({
    prevScrollTop: prevTop,
    prevScrollHeight: prevHeight,
    nextScrollHeight: nextHeight,
    anchorOffset,
    viewportHeight: ports.getViewportHeight(),
  })
  if (nextTop !== prevTop) ports.setScrollTop(nextTop)
}

/**
 * The document scroll container adapter for the repair path (the reading
 * anchor is the card being repaired). Degenerate environments answer null
 * → the plain transaction.
 */
export function documentScrollStabilityPorts(
  doc: Document,
  anchor: Element
): ScrollStabilityPorts | null {
  const scrollingElement = doc.scrollingElement ?? doc.documentElement
  if (!scrollingElement) return null
  const viewportHost = doc.documentElement
  return {
    getScrollTop: () => scrollingElement.scrollTop,
    setScrollTop: (top) => {
      scrollingElement.scrollTop = top
    },
    getScrollHeight: () => scrollingElement.scrollHeight,
    getViewportHeight: () => viewportHost.clientHeight,
    getAnchorOffsetTop: () => {
      // offsetTop chains through offsetParents; a structural sum keeps the
      // adapter dependency-free (the anchor is the card being repaired).
      // Degenerate DOMs (linkedom tests, detached nodes) answer the plain
      // sum or 0 — never a guess.
      let offset = 0
      let node: Element | null = anchor
      while (node !== null && node !== undefined) {
        const htmlNode = node as HTMLElement
        offset += htmlNode.offsetTop ?? 0
        const parent = htmlNode.offsetParent
        node = (parent ?? null) as Element | null
      }
      return offset
    },
  }
}

/** Re-exported for the degenerate fallback (the caller's plain commit). */
export { clampScroll }
