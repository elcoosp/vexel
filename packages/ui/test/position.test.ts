/**
 * M30 (milestones/M30.md) — the position engine.
 *
 * M30 task: "Positioning engine (flip/shift/size) with collision detection
 * against viewport and Google's sticky regions." / "Reuse Popover API /
 * `<dialog>` / anchor positioning natively when available" is the risk
 * mitigation, not the plan — the engine is the one deterministic
 * implementation that works identically in Chrome/Edge/Firefox and in the
 * test realms, with collision avoidance against sticky rects (`avoidRects`)
 * that CSS anchor positioning cannot express.
 *
 * Pure rect math, no DOM: the unit project drives it directly.
 */
import { describe, expect, it } from 'vitest'
import {
  computePosition,
  oppositePlacement,
  type Placement,
  type Rect,
} from '../src/components/position'

const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, width: w, height: h })
const VIEW = { width: 1280, height: 800 }
const FLOAT = { width: 200, height: 120 }

describe('M30 — computePosition places bottom-start below the anchor', () => {
  it('bottom-start = (anchor.x, anchor.bottom + offset)', () => {
    const res = computePosition({
      anchor: rect(100, 100, 120, 40),
      floating: FLOAT,
      viewport: VIEW,
      placement: 'bottom-start',
      offset: 10,
    })
    expect(res.placement).toBe('bottom-start')
    expect(res.x).toBe(100)
    expect(res.y).toBe(150)
  })

  it('top-start places the box above the anchor and reports the placement', () => {
    const res = computePosition({
      anchor: rect(100, 400, 120, 40),
      floating: FLOAT,
      viewport: VIEW,
      placement: 'top-start',
      offset: 10,
    })
    expect(res.placement).toBe('top-start')
    expect(res.y).toBe(400 - 10 - FLOAT.height)
    expect(res.x).toBe(100)
  })

  it('center alignments offset by half the floating width', () => {
    const res = computePosition({
      anchor: rect(200, 100, 120, 40),
      floating: FLOAT,
      viewport: VIEW,
      placement: 'bottom',
      offset: 0,
    })
    expect(res.x).toBe(200 + 60 - FLOAT.width / 2)
  })

  it('end alignment right-aligns the floating box to the anchor edge', () => {
    const res = computePosition({
      anchor: rect(200, 100, 120, 40),
      floating: FLOAT,
      viewport: VIEW,
      placement: 'bottom-end',
      offset: 0,
    })
    expect(res.x).toBe(200 + 120 - FLOAT.width)
  })

  it('left/right place beside the anchor', () => {
    const left = computePosition({
      anchor: rect(300, 300, 100, 40),
      floating: FLOAT,
      viewport: VIEW,
      placement: 'left',
      offset: 8,
    })
    expect(left.x).toBe(300 - 8 - FLOAT.width)
    expect(left.y).toBe(300 + 20 - FLOAT.height / 2)
    const right = computePosition({
      anchor: rect(300, 300, 100, 40),
      floating: FLOAT,
      viewport: VIEW,
      placement: 'right',
      offset: 8,
    })
    expect(right.x).toBe(300 + 100 + 8)
  })
})

describe('M30 — shift keeps the floating box inside the viewport', () => {
  it('clamps the cross axis into the viewport padding', () => {
    const res = computePosition({
      anchor: rect(10, 100, 120, 40),
      floating: { width: 600, height: 120 },
      viewport: VIEW,
      placement: 'bottom-start',
      offset: 8,
      padding: 16,
    })
    expect(res.x).toBe(16)
  })

  it('clamps near the right edge', () => {
    const res = computePosition({
      anchor: rect(1200, 100, 120, 40),
      floating: { width: 300, height: 120 },
      viewport: VIEW,
      placement: 'bottom-end',
      offset: 8,
      padding: 10,
    })
    // bottom-end wants x = 1200+120-300 = 1020, whose right edge (1320)
    // overflows the 1280 viewport — shift clamps to viewport - padding - w.
    expect(res.x).toBe(VIEW.width - 10 - 300)
  })
})

describe('M30 — flip walks the fallback placements until one fits', () => {
  it('a bottom placement with no room below flips to top', () => {
    const res = computePosition({
      anchor: rect(100, 700, 120, 40),
      floating: FLOAT,
      viewport: VIEW,
      placement: 'bottom-start',
      offset: 8,
    })
    expect(res.placement).toBe('top-start')
    expect(res.y).toBe(700 - 8 - FLOAT.height)
  })

  it('a top placement with no room above flips to bottom', () => {
    const res = computePosition({
      anchor: rect(100, 30, 120, 40),
      floating: FLOAT,
      viewport: VIEW,
      placement: 'top-start',
      offset: 8,
    })
    expect(res.placement).toBe('bottom-start')
  })

  it('an explicit fallback list is honored in order', () => {
    const res = computePosition({
      anchor: rect(100, 700, 120, 40),
      floating: FLOAT,
      viewport: VIEW,
      placement: 'bottom-start',
      offset: 8,
      fallbackPlacements: ['left', 'top-end'],
    })
    // left does not fit (x would be < padding); top-end fits above.
    expect(res.placement).toBe('top-end')
  })

  it('nothing fitting falls back to the last candidate, clamped', () => {
    const res = computePosition({
      anchor: rect(100, 395, 120, 40),
      floating: { width: 200, height: 700 },
      viewport: VIEW,
      placement: 'bottom-start',
      offset: 8,
    })
    expect(['top-start', 'bottom-start']).toContain(res.placement)
    expect(res.y).toBeGreaterThanOrEqual(0)
    expect(res.y + 700).toBeLessThanOrEqual(VIEW.height)
  })
})

describe('M30 — size shrinks the floating box to the available main-axis space', () => {
  it('bottom: maxHeight = viewport - (anchor.bottom + offset) - padding', () => {
    const res = computePosition({
      anchor: rect(100, 300, 120, 40),
      floating: { width: 200, height: 800 },
      viewport: VIEW,
      placement: 'bottom-start',
      offset: 10,
      padding: 12,
    })
    expect(res.maxHeight).toBe(VIEW.height - (340 + 10) - 12)
  })

  it('top: maxHeight = anchor.top - offset - padding', () => {
    const res = computePosition({
      anchor: rect(100, 300, 120, 40),
      floating: { width: 200, height: 800 },
      viewport: VIEW,
      placement: 'top-start',
      offset: 10,
      padding: 12,
    })
    expect(res.maxHeight).toBe(300 - 10 - 12)
  })
})

describe('M30 — collision detection against sticky regions', () => {
  it('a sticky region below the anchor nudges a bottom panel above the region', () => {
    const sticky = rect(0, 500, VIEW.width, 60)
    const res = computePosition({
      anchor: rect(100, 300, 120, 40),
      floating: { width: 200, height: 260 },
      viewport: VIEW,
      placement: 'bottom-start',
      offset: 8,
      avoidRects: [sticky],
    })
    const bottom = res.y + 260
    // The panel must not cover the sticky bar when there is room above it.
    expect(bottom).toBeLessThanOrEqual(sticky.y)
  })

  it('an unavoidable sticky region still clamps to the viewport', () => {
    const sticky = rect(0, 0, VIEW.width, VIEW.height)
    const res = computePosition({
      anchor: rect(100, 300, 120, 40),
      floating: FLOAT,
      viewport: VIEW,
      placement: 'bottom-start',
      avoidRects: [sticky],
    })
    expect(res.y).toBeGreaterThanOrEqual(0)
    expect(res.y + FLOAT.height).toBeLessThanOrEqual(VIEW.height)
  })

  it('ignores sticky regions the panel does not reach', () => {
    const far = rect(0, 790, VIEW.width, 10)
    const res = computePosition({
      anchor: rect(100, 100, 120, 40),
      floating: FLOAT,
      viewport: VIEW,
      placement: 'bottom-start',
      offset: 8,
      avoidRects: [far],
    })
    expect(res.y).toBe(148)
  })
})

describe('M30 — placement helpers', () => {
  it('oppositePlacement flips the main axis and keeps alignment', () => {
    const cases: Array<[Placement, Placement]> = [
      ['bottom-start', 'top-start'],
      ['top-end', 'bottom-end'],
      ['left', 'right'],
      ['right-start', 'left-start'],
      ['bottom', 'top'],
    ]
    for (const [from, to] of cases) expect(oppositePlacement(from)).toBe(to)
  })
})
