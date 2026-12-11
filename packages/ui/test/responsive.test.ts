/**
 * M154 (milestones/M154.md) — the responsive + touch engine, pure half.
 *
 * ROADMAP.md §14 pins the milestone: "[M154] Mobile: responsive UI and
 * touch for supported browsers — UI, L, Depends on M30, M151."
 *
 * Scope pinned here (quoted verbatim from milestones/M154.md):
 *   - "Responsive layout rules and breakpoints in the component library."
 *   - "Touch targets ≥ 44 px; gestures for rail and palette."
 *   - "Virtual keyboard handling."
 *   - "Feature gating where APIs unavailable."
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "All surfaces usable at 360 px width."
 *   - "Touch audit passes."
 *
 * The decisions live here so every rule is unit-testable without a DOM:
 * the tier table (360 px lands compact), the touch-density plan (44 px
 * minimum targets on coarse pointers, the WCAG 2.2 / platform-HIG
 * floor), the rail edge-swipe and palette long-press gesture decision
 * tables, the keyboard inset plan with jitter hysteresis, and the touch
 * audit over declared element snapshots. The DOM half (matchMedia,
 * visualViewport, attribute publication) binds these in apply.ts.
 */
import { describe, expect, it } from 'vitest'

import {
  COMPACT_MAX_WIDTH,
  GESTURE_OPEN_THRESHOLD_PX,
  KEYBOARD_JITTER_PX,
  PALETTE_LONG_PRESS_MS,
  PALETTE_MOVE_TOLERANCE_PX,
  RAIL_EDGE_ZONE_PX,
  REGULAR_MAX_WIDTH,
  TOUCH_TARGET_MIN_PX,
  auditTouchTargets,
  paletteTriggerAt,
  planKeyboardInset,
  planRailGesture,
  resolveViewportPlan,
  type TouchTargetSnapshot,
} from '../src/responsive.ts'

describe('M154 — resolveViewportPlan (breakpoints in the component library)', () => {
  it('360 px width — the acceptance floor — resolves the compact tier', () => {
    const plan = resolveViewportPlan({ width: 360, coarse: true })
    expect(plan.tier).toBe('compact')
    expect(plan.density).toBe('touch')
    expect(plan.touchTargetMin).toBe(TOUCH_TARGET_MIN_PX)
  })

  it('the tier table walks compact → regular → wide at the pinned breakpoints', () => {
    expect(resolveViewportPlan({ width: COMPACT_MAX_WIDTH, coarse: false }).tier).toBe('compact')
    expect(resolveViewportPlan({ width: COMPACT_MAX_WIDTH + 1, coarse: false }).tier).toBe(
      'regular'
    )
    expect(resolveViewportPlan({ width: REGULAR_MAX_WIDTH, coarse: false }).tier).toBe('regular')
    expect(resolveViewportPlan({ width: REGULAR_MAX_WIDTH + 1, coarse: false }).tier).toBe('wide')
  })

  it('the rail overlays in compact and docks from regular up', () => {
    expect(resolveViewportPlan({ width: 360, coarse: true }).railMode).toBe('overlay')
    expect(resolveViewportPlan({ width: 800, coarse: false }).railMode).toBe('docked')
  })

  it('coarse pointers get touch density; fine pointers keep pointer density', () => {
    expect(resolveViewportPlan({ width: 360, coarse: true }).density).toBe('touch')
    expect(resolveViewportPlan({ width: 360, coarse: false }).density).toBe('pointer')
    expect(resolveViewportPlan({ width: 1280, coarse: true }).density).toBe('touch')
  })

  it('the rail edge-swipe and palette long-press gate on coarse + compact', () => {
    expect(resolveViewportPlan({ width: 360, coarse: true }).railEdgeSwipe).toBe(true)
    expect(resolveViewportPlan({ width: 1280, coarse: true }).railEdgeSwipe).toBe(false)
    expect(resolveViewportPlan({ width: 1280, coarse: true }).paletteLongPress).toBe(true)
    expect(resolveViewportPlan({ width: 360, coarse: false }).paletteLongPress).toBe(false)
  })

  it('reduced motion is carried into the plan, and visualViewport gates keyboard tracking', () => {
    expect(resolveViewportPlan({ width: 360, coarse: true, reducedMotion: true }).motion).toBe(
      'reduced'
    )
    expect(
      resolveViewportPlan({ width: 360, coarse: true, visualViewport: false }).keyboardTracking
    ).toBe(false)
    expect(
      resolveViewportPlan({ width: 360, coarse: true, visualViewport: true }).keyboardTracking
    ).toBe(true)
  })
})

describe('M154 — auditTouchTargets (the touch audit)', () => {
  const snap = (
    id: string,
    width: number,
    height: number,
    interactive = true
  ): TouchTargetSnapshot => ({ id, interactive, width, height })

  it('flags interactive elements below the 44 px floor on either axis', () => {
    const violations = auditTouchTargets([
      snap('rail-toggle', 44, 44),
      snap('save-button', 34, 28), // the desktop md height — too small on touch
      snap('palette-item', 320, 40),
      snap('prose-p', 300, 24, false), // non-interactive: out of scope
    ])
    expect(violations.map((v) => v.id).sort()).toEqual(['palette-item', 'save-button'])
    expect(violations[0].min).toBe(TOUCH_TARGET_MIN_PX)
  })

  it('accepts a custom floor and answers an empty list when everything passes', () => {
    expect(auditTouchTargets([snap('a', 44, 44), snap('b', 100, 44)], TOUCH_TARGET_MIN_PX)).toEqual(
      []
    )
    expect(auditTouchTargets([snap('a', 30, 30)], 28)).toEqual([])
  })
})

describe('M154 — planRailGesture (rail edge swipe, coarse + compact only)', () => {
  const start = { x: 12, y: 400, t: 0 }
  const COMPACT = resolveViewportPlan({ width: 360, coarse: true })

  it('opens the rail on a rightward edge swipe past the threshold', () => {
    const decision = planRailGesture(
      start,
      { x: 12 + GESTURE_OPEN_THRESHOLD_PX + 10, y: 392, t: 180 },
      COMPACT,
      false
    )
    expect(decision).toBe('open-rail')
  })

  it('ignores movement inside the edge zone and short swipes', () => {
    expect(planRailGesture(start, { x: 20, y: 400, t: 60 }, COMPACT, false)).toBe('none')
    expect(
      planRailGesture(
        start,
        { x: 12 + GESTURE_OPEN_THRESHOLD_PX - 1, y: 400, t: 90 },
        COMPACT,
        false
      )
    ).toBe('none')
  })

  it('vertical-dominant movement is a scroll, not a swipe', () => {
    expect(
      planRailGesture(
        start,
        { x: 12 + GESTURE_OPEN_THRESHOLD_PX + 20, y: 490, t: 120 },
        COMPACT,
        false
      )
    ).toBe('none')
  })

  it('dismisses an open rail on a leftward swipe and never re-opens over it', () => {
    expect(
      planRailGesture(
        { x: 200, y: 400, t: 0 },
        { x: 200 - GESTURE_OPEN_THRESHOLD_PX - 10, y: 400, t: 150 },
        COMPACT,
        true
      )
    ).toBe('dismiss-rail')
    expect(
      planRailGesture(
        start,
        { x: 12 + GESTURE_OPEN_THRESHOLD_PX + 10, y: 400, t: 180 },
        COMPACT,
        true
      )
    ).toBe('none')
  })

  it('is inert without the compact+coarse gate (desktop pointer plan)', () => {
    const desktop = resolveViewportPlan({ width: 1280, coarse: false })
    expect(
      planRailGesture(
        start,
        { x: 12 + GESTURE_OPEN_THRESHOLD_PX + 10, y: 400, t: 180 },
        desktop,
        false
      )
    ).toBe('none')
  })

  it('the edge zone starts at the screen edge (x ≤ RAIL_EDGE_ZONE_PX)', () => {
    expect(
      planRailGesture(
        { x: RAIL_EDGE_ZONE_PX + 1, y: 400, t: 0 },
        { x: RAIL_EDGE_ZONE_PX + 1 + GESTURE_OPEN_THRESHOLD_PX + 10, y: 400, t: 150 },
        COMPACT,
        false
      )
    ).toBe('none')
  })
})

describe('M154 — paletteTriggerAt (long-press palette trigger, coarse only)', () => {
  const COMPACT = resolveViewportPlan({ width: 360, coarse: true })
  const start = { x: 180, y: 600, t: 0 }

  it('goes ready after the hold time inside the movement tolerance', () => {
    expect(paletteTriggerAt(start, { x: 186, y: 606, t: PALETTE_LONG_PRESS_MS }, COMPACT)).toBe(
      'ready'
    )
    expect(paletteTriggerAt(start, { x: 186, y: 606, t: PALETTE_LONG_PRESS_MS - 1 }, COMPACT)).toBe(
      'pending'
    )
  })

  it('cancels when the finger drifts past the tolerance', () => {
    expect(
      paletteTriggerAt(start, { x: 180 + PALETTE_MOVE_TOLERANCE_PX + 1, y: 600, t: 600 }, COMPACT)
    ).toBe('cancelled')
  })

  it('is inert without the coarse gate (no long-press on desktop)', () => {
    const desktop = resolveViewportPlan({ width: 1280, coarse: false })
    expect(paletteTriggerAt(start, { x: 186, y: 606, t: PALETTE_LONG_PRESS_MS }, desktop)).toBe(
      'none'
    )
  })
})

describe('M154 — planKeyboardInset (virtual keyboard handling)', () => {
  it('answers the keyboard height clamped to the viewport share', () => {
    expect(planKeyboardInset(0, { viewportHeight: 800, keyboardHeight: 300 })).toBe(300)
    // A huge software keyboard cannot push the composer off-screen: the
    // inset is clamped to 60% of the viewport height.
    expect(planKeyboardInset(0, { viewportHeight: 800, keyboardHeight: 700 })).toBe(480)
  })

  it('collapses to zero when the keyboard closes', () => {
    expect(planKeyboardInset(300, { viewportHeight: 800, keyboardHeight: 0 })).toBe(0)
  })

  it('holds the previous inset across sub-jitter resize noise (viewport jitter)', () => {
    expect(
      planKeyboardInset(300, { viewportHeight: 800, keyboardHeight: 300 + KEYBOARD_JITTER_PX - 1 })
    ).toBe(300)
    expect(
      planKeyboardInset(300, { viewportHeight: 800, keyboardHeight: 300 + KEYBOARD_JITTER_PX })
    ).toBe(300 + KEYBOARD_JITTER_PX)
  })
})
