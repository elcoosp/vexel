/**
 * M59 (milestones/M59.md) — scroll anchoring math.
 *
 * Scope task pinned here (quoted verbatim): "Scroll anchoring on restore;
 * compensate height deltas; avoid jumps on resize." Pure on purpose: the
 * dom-booster restore path measures before and after, then applies the
 * compensation in one write (batched reads then writes, scope task 4).
 */

/** The height delta that materialized above the anchor. */
export function anchorDelta(prevScrollHeight: number, nextScrollHeight: number): number {
  return Math.max(0, nextScrollHeight) - Math.max(0, prevScrollHeight)
}

/** Clamp a scrollTop into the valid range for the current document. */
export function clampScroll(
  scrollTop: number,
  viewportHeight: number,
  scrollHeight: number
): number {
  if (!Number.isFinite(scrollTop)) return 0
  const height = Math.max(0, scrollHeight)
  const viewport = Math.max(0, viewportHeight)
  const max = Math.max(0, height - viewport)
  return Math.min(max, Math.max(0, scrollTop))
}

export interface CompensateScrollInput {
  prevScrollTop: number
  prevScrollHeight: number
  nextScrollHeight: number
  /**
   * Distance from the scroll anchor (the element the user is reading) to
   * the document top at measure time — the restore path passes the
   * anchor's offsetTop.
   */
  anchorOffset: number
  viewportHeight?: number
}

/**
 * New scrollTop after the heights above the anchor changed. The invariant:
 * the anchor element stays at the same viewport position. If the anchor
 * is BELOW the restored content, no compensation applies (the delta
 * happened entirely below the reading position).
 */
export function compensateScroll(input: CompensateScrollInput): number {
  const viewport = input.viewportHeight ?? 0
  const delta = anchorDelta(input.prevScrollHeight, input.nextScrollHeight)
  if (delta === 0) return clampScroll(input.prevScrollTop, viewport, input.nextScrollHeight)
  if (input.prevScrollTop <= input.anchorOffset) {
    return clampScroll(input.prevScrollTop, viewport, input.nextScrollHeight)
  }
  return clampScroll(input.prevScrollTop + delta, viewport, input.nextScrollHeight)
}
