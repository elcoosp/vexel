/**
 * M59 (milestones/M59.md) — scroll anchoring math.
 *
 * Scope task pinned here (quoted verbatim from milestones/M59.md):
 * "Scroll anchoring on restore; compensate height deltas; avoid jumps on
 * resize." Detached children re-attach with a different height than the
 * minHeight placeholder claimed; without compensation the viewport jumps
 * (the PERF-04 family). The math is pure so the dom wiring stays thin.
 */
import { describe, expect, it } from 'vitest'
import { compensateScroll, clampScroll, anchorDelta } from '../../src/features/scroll-anchoring.ts'

describe('M59 — scroll anchoring compensates restore height deltas', () => {
  it('keeps the viewport anchored when a turn above grows back', () => {
    // 3000px tall page, viewport at 1500; a detached 480px-minHeight turn
    // restores to 1200px real height above the anchor.
    const next = compensateScroll({
      prevScrollTop: 1500,
      prevScrollHeight: 3000,
      nextScrollHeight: 3720,
      anchorOffset: 200,
    })
    expect(next).toBe(2220)
  })

  it('compensates when a turn SHRINKS (placeholder taller than content)', () => {
    const next = compensateScroll({
      prevScrollTop: 1500,
      prevScrollHeight: 3000,
      nextScrollHeight: 2400,
      anchorOffset: 200,
    })
    expect(next).toBe(900)
  })

  it('clamps into the valid scroll range', () => {
    const next = compensateScroll({
      prevScrollTop: 5000,
      prevScrollHeight: 3000,
      nextScrollHeight: 6000,
      anchorOffset: 0,
      viewportHeight: 800,
    })
    expect(next).toBeLessThanOrEqual(6000 - 800)
    expect(next).toBeGreaterThanOrEqual(0)
  })

  it('no-ops when heights are unchanged', () => {
    const next = compensateScroll({
      prevScrollTop: 700,
      prevScrollHeight: 3000,
      nextScrollHeight: 3000,
      anchorOffset: 100,
    })
    expect(next).toBe(700)
  })

  it('clampScroll bounds any input into the valid range', () => {
    expect(clampScroll(-50, 800, 3000)).toBe(0)
    expect(clampScroll(10_000, 800, 3000)).toBe(2200)
    expect(clampScroll(1000, 800, 0)).toBe(0)
    expect(clampScroll(1000, 800, 500)).toBe(0)
  })

  it('anchorDelta is the height delta above the anchor (the resize case)', () => {
    expect(anchorDelta(3000, 3720)).toBe(720)
    expect(anchorDelta(3000, 2400)).toBe(-600)
    expect(anchorDelta(0, 0)).toBe(0)
  })
})
