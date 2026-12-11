/**
 * M154 example — the responsive + touch engine without a device: the
 * viewport tiers, the touch audit, the rail/palette gesture decisions and
 * the keyboard inset, all pure, headless.
 *
 * Walks the four seams the milestone added, with NO browser, NO device
 * lab and NO sensors:
 * 1. the viewport plan — the 360 px acceptance floor resolving compact/
 *    touch, the tier walk at the breakpoints, and the coarse-pointer
 *    density gate (a wide touch device keeps 44 px targets),
 * 2. the touch audit — designed desktop sizes failing the 44 px touch
 *    floor (the max(--vx-touch-min) CSS form lifts them) and passing at
 *    the 24 px pointer floor,
 * 3. the gestures — the rail edge-swipe decision table (open from the
 *    edge zone, dismiss while open, vertical = scroll, wide/pointer
 *    inert) and the palette long-press verdicts,
 * 4. the keyboard inset — the clamp, the jitter hysteresis and the
 *    close-to-zero collapse, feature-gated on visualViewport.
 *
 * Run: node examples/mobile-responsive.mts
 */
import {
  COMPACT_MAX_WIDTH,
  KEYBOARD_JITTER_PX,
  PALETTE_LONG_PRESS_MS,
  RAIL_EDGE_ZONE_PX,
  TOUCH_TARGET_MIN_PX,
  auditTouchTargets,
  paletteTriggerAt,
  planKeyboardInset,
  planRailGesture,
  resolveViewportPlan,
} from '../packages/ui/src/responsive.ts'

// 1. The viewport plan.
console.log('1. the viewport plan:')
for (const width of [360, COMPACT_MAX_WIDTH, COMPACT_MAX_WIDTH + 1, 800, 1440] as const) {
  const plan = resolveViewportPlan({ width, coarse: width <= 800 })
  console.log(
    '   ' +
      String(width).padStart(4) +
      'px ' +
      plan.tier.padEnd(8) +
      plan.density.padEnd(7) +
      'rail=' +
      plan.railMode.padEnd(7) +
      'swipe=' +
      String(plan.railEdgeSwipe) +
      ' long-press=' +
      String(plan.paletteLongPress)
  )
}

// 2. The touch audit.
const desktopSizes = [
  { id: 'vx-button', interactive: true, width: 34, height: 34 },
  { id: 'vx-chip', interactive: true, width: 24, height: 24 },
  { id: 'vx-input', interactive: true, width: 200, height: 32 },
]
console.log('\n2. the touch audit (floor ' + TOUCH_TARGET_MIN_PX + 'px on touch):')
console.log(
  '   pointer floor (24px): ' + (auditTouchTargets(desktopSizes, 24).length === 0 ? 'PASS' : 'FAIL')
)
const touchViolations = auditTouchTargets(desktopSizes, TOUCH_TARGET_MIN_PX)
console.log(
  '   touch floor  (44px): ' +
    touchViolations.map((v) => v.id).join(', ') +
    ' flagged — the max(<design>, var(--vx-touch-min)) CSS form lifts them'
)

// 3. The gestures.
const COMPACT = resolveViewportPlan({ width: 360, coarse: true })
const DESKTOP = resolveViewportPlan({ width: 1280, coarse: false })
console.log('\n3. the gesture decisions:')
console.log(
  '   edge swipe right  → ' +
    planRailGesture(
      { x: RAIL_EDGE_ZONE_PX - 12, y: 400, t: 0 },
      { x: 72, y: 396, t: 180 },
      COMPACT,
      false
    )
)
console.log(
  '   swipe left (open) → ' +
    planRailGesture({ x: 220, y: 400, t: 0 }, { x: 160, y: 400, t: 150 }, COMPACT, true)
)
console.log(
  '   vertical drag     → ' +
    planRailGesture({ x: 12, y: 400, t: 0 }, { x: 72, y: 490, t: 120 }, COMPACT, false)
)
console.log(
  '   desktop pointer   → ' +
    planRailGesture({ x: 12, y: 400, t: 0 }, { x: 72, y: 396, t: 180 }, DESKTOP, false)
)
console.log(
  '   hold ' +
    (PALETTE_LONG_PRESS_MS + 50) +
    'ms clean  → palette ' +
    paletteTriggerAt(
      { x: 180, y: 600, t: 0 },
      { x: 184, y: 604, t: PALETTE_LONG_PRESS_MS + 50 },
      COMPACT
    )
)
console.log(
  '   hold with drift   → palette ' +
    paletteTriggerAt({ x: 180, y: 600, t: 0 }, { x: 196, y: 600, t: 600 }, COMPACT)
)

// 4. The keyboard inset.
console.log('\n4. the keyboard inset:')
console.log(
  '   keyboard 300px     → ' +
    planKeyboardInset(0, { viewportHeight: 800, keyboardHeight: 300 }) +
    'px'
)
console.log(
  '   keyboard 700px     → ' +
    planKeyboardInset(0, { viewportHeight: 800, keyboardHeight: 700 }) +
    'px (clamped to 60% of the viewport)'
)
console.log(
  '   jitter ' +
    (KEYBOARD_JITTER_PX - 1) +
    'px noise → ' +
    planKeyboardInset(300, { viewportHeight: 800, keyboardHeight: 300 + KEYBOARD_JITTER_PX - 1 }) +
    'px (held)'
)
console.log(
  '   keyboard closed    → ' +
    planKeyboardInset(300, { viewportHeight: 800, keyboardHeight: 0 }) +
    'px'
)

console.log('\nM154 mobile-responsive example: all seams walked')
