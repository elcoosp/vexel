/**
 * M154 (milestones/M154.md) — the responsive + touch engine, pure half.
 *
 * M154.md scope lines pinned here (quoted verbatim):
 *   - "Responsive layout rules and breakpoints in the component library."
 *   - "Touch targets ≥ 44 px; gestures for rail and palette."
 *   - "Virtual keyboard handling."
 *   - "Feature gating where APIs unavailable."
 * M154.md acceptance criteria pinned here (quoted verbatim):
 *   - "All surfaces usable at 360 px width."
 *   - "Touch audit passes."
 *
 * Design:
 * - PURE decision layer (no matchMedia, no visualViewport, no DOM): the
 *   tier/density/gesture/keyboard tables live here so every rule is
 *   unit-testable; `packages/ui/src/apply.ts` binds the real inputs (the
 *   M29 injection pattern) and publishes `data-vexel-tier`,
 *   `data-vexel-density` and `--vx-keyboard-inset` on `documentElement` —
 *   one attribute set re-lays every Vexel surface without reload, exactly
 *   how `data-vexel-theme` re-themes them.
 * - Breakpoints: compact ≤ 600 px (360 px phones land here — the M154
 *   acceptance floor), regular ≤ 1024 px, wide above. Coarse pointers get
 *   touch density; the rail overlays in compact and docks from regular up.
 * - Touch targets: 44 px is the floor on coarse pointers (the WCAG 2.2
 *   "target size (minimum)" extra-large / platform-HIG figure — M154.md:
 *   "Touch targets ≥ 44 px"). Pointer density keeps the desktop sizes.
 * - Gestures: the rail opens on a rightward swipe from the left edge
 *   zone (compact + coarse) and dismisses on a leftward swipe when open;
 *   the palette opens on a ≥ 550 ms hold that never drifts past 10 px.
 *   Vertical-dominant movement is always a scroll, never a trigger.
 * - Keyboard: the inset follows the visualViewport keyboard delta with a
 *   jitter hysteresis (sub-8 px resize noise is ignored — mobile browsers
 *   fire noisy resize streams while the keyboard animates) and clamps to
 *   60% of the viewport height so a giant software keyboard cannot push
 *   the composer off-screen. Feature-gated on visualViewport presence.
 */

export const COMPACT_MAX_WIDTH = 600
export const REGULAR_MAX_WIDTH = 1024
/** The M154 touch floor: "Touch targets ≥ 44 px" (WCAG 2.2 / HIG). */
export const TOUCH_TARGET_MIN_PX = 44
/** The desktop floor: the WCAG 2.2 target-size minimum (24 px). */
export const POINTER_TARGET_MIN_PX = 24
/** Rail swipe: the left-edge zone and the open threshold, in px. */
export const RAIL_EDGE_ZONE_PX = 24
export const GESTURE_OPEN_THRESHOLD_PX = 48
/** Palette trigger: hold ≥ 550 ms without drifting past 10 px. */
export const PALETTE_LONG_PRESS_MS = 550
export const PALETTE_MOVE_TOLERANCE_PX = 10
/** Keyboard inset: jitter hysteresis and the viewport share clamp. */
export const KEYBOARD_JITTER_PX = 8
export const KEYBOARD_INSET_MAX_RATIO = 0.6

export type ViewportTier = 'compact' | 'regular' | 'wide'
export type InputDensity = 'touch' | 'pointer'
export type MotionLevel = 'full' | 'reduced'
export type RailMode = 'overlay' | 'docked'

export interface ViewportInputs {
  /** CSS pixel width of the layout viewport. */
  width: number
  /** `matchMedia('(pointer: coarse)').matches` — touch-primary input. */
  coarse: boolean
  /** `matchMedia('(prefers-reduced-motion: reduce)').matches` (M32). */
  reducedMotion?: boolean
  /** `'visualViewport' in window` — the virtual-keyboard signal. */
  visualViewport?: boolean
}

export interface ViewportPlan {
  tier: ViewportTier
  density: InputDensity
  /** The audit/inspection floor this density enforces. */
  touchTargetMin: number
  railMode: RailMode
  /** Rail edge-swipe gestures: compact + coarse only. */
  railEdgeSwipe: boolean
  /** Palette long-press trigger: coarse only. */
  paletteLongPress: boolean
  /** Virtual-keyboard tracking: visualViewport present. */
  keyboardTracking: boolean
  motion: MotionLevel
}

/**
 * Resolve the layout plan for a viewport. Width tiers decide the layout;
 * the coarse pointer decides the density (a wide touch device still gets
 * 44 px targets — the M154 touch audit is density-scoped, not width-
 * scoped); visualViewport presence gates the keyboard tracking.
 */
export function resolveViewportPlan(inputs: ViewportInputs): ViewportPlan {
  const tier: ViewportTier =
    inputs.width <= COMPACT_MAX_WIDTH
      ? 'compact'
      : inputs.width <= REGULAR_MAX_WIDTH
        ? 'regular'
        : 'wide'
  const density: InputDensity = inputs.coarse ? 'touch' : 'pointer'
  return {
    tier,
    density,
    touchTargetMin: inputs.coarse ? TOUCH_TARGET_MIN_PX : POINTER_TARGET_MIN_PX,
    railMode: tier === 'compact' ? 'overlay' : 'docked',
    railEdgeSwipe: inputs.coarse && tier === 'compact',
    paletteLongPress: inputs.coarse,
    keyboardTracking: inputs.visualViewport === true,
    motion: inputs.reducedMotion ? 'reduced' : 'full',
  }
}

/** One interactive element's declared size, from the DOM snapshot. */
export interface TouchTargetSnapshot {
  id: string
  /** Interactive elements only are audited (prose is out of scope). */
  interactive: boolean
  width: number
  height: number
}

export interface TouchViolation {
  id: string
  width: number
  height: number
  min: number
}

/**
 * Audit declared touch targets. M154 acceptance criterion, quoted
 * verbatim: "Touch audit passes." — an interactive element below the
 * floor on EITHER axis is a violation; non-interactive content is not a
 * target.
 */
export function auditTouchTargets(
  snapshots: readonly TouchTargetSnapshot[],
  min: number = TOUCH_TARGET_MIN_PX
): TouchViolation[] {
  const violations: TouchViolation[] = []
  for (const snapshot of snapshots) {
    if (!snapshot.interactive) continue
    if (snapshot.width < min || snapshot.height < min) {
      violations.push({ id: snapshot.id, width: snapshot.width, height: snapshot.height, min })
    }
  }
  return violations
}

export interface GestureSample {
  /** CSS pixel coordinates + a monotonic ms timestamp. */
  x: number
  y: number
  t: number
}

export type RailGestureDecision = 'none' | 'open-rail' | 'dismiss-rail'

/**
 * The rail edge-swipe decision for one gesture sample pair. Requires the
 * compact+coarse plan gate; the swipe must start in the left edge zone,
 * travel ≥ GESTURE_OPEN_THRESHOLD_PX horizontally, and stay horizontal-
 * dominant (a vertical-dominant movement is a scroll). An open rail
 * dismisses on the mirrored leftward swipe instead of re-opening.
 */
export function planRailGesture(
  start: GestureSample,
  current: GestureSample,
  plan: ViewportPlan,
  railOpen: boolean
): RailGestureDecision {
  if (!plan.railEdgeSwipe) return 'none'
  // Opening requires the left edge zone; dismissing (rail open) works from
  // anywhere — the rail is on screen under the finger.
  if (!railOpen && start.x > RAIL_EDGE_ZONE_PX) return 'none'
  const dx = current.x - start.x
  const dy = current.y - start.y
  if (Math.abs(dx) < GESTURE_OPEN_THRESHOLD_PX) return 'none'
  if (Math.abs(dx) <= Math.abs(dy)) return 'none'
  if (!railOpen && dx > 0) return 'open-rail'
  if (railOpen && dx < 0) return 'dismiss-rail'
  return 'none'
}

export type PaletteTriggerDecision = 'none' | 'pending' | 'ready' | 'cancelled'

/**
 * The palette long-press decision at one sample. Requires the coarse
 * plan gate; 'ready' once the hold reaches PALETTE_LONG_PRESS_MS without
 * drifting past PALETTE_MOVE_TOLERANCE_PX, 'cancelled' once the drift
 * exceeds it, 'pending' while still holding, 'none' without the gate.
 */
export function paletteTriggerAt(
  start: GestureSample,
  current: GestureSample,
  plan: ViewportPlan
): PaletteTriggerDecision {
  if (!plan.paletteLongPress) return 'none'
  const dx = current.x - start.x
  const dy = current.y - start.y
  if (Math.hypot(dx, dy) > PALETTE_MOVE_TOLERANCE_PX) return 'cancelled'
  if (current.t - start.t >= PALETTE_LONG_PRESS_MS) return 'ready'
  return 'pending'
}

export interface KeyboardViewport {
  /** The visualViewport height (CSS px) while the keyboard is up. */
  viewportHeight: number
  /** The software keyboard height in CSS px (0 = closed). */
  keyboardHeight: number
}

/**
 * The composer/panel inset the keyboard demands: the keyboard height
 * clamped to KEYBOARD_INSET_MAX_RATIO of the viewport, and the previous
 * inset held while the resize noise stays under KEYBOARD_JITTER_PX.
 * Returns 0 when the keyboard is closed.
 */
export function planKeyboardInset(previousInset: number, next: KeyboardViewport): number {
  if (next.keyboardHeight <= 0) return 0
  const clamped = Math.min(next.keyboardHeight, next.viewportHeight * KEYBOARD_INSET_MAX_RATIO)
  const delta = clamped - previousInset
  if (previousInset > 0 && Math.abs(delta) < KEYBOARD_JITTER_PX) return previousInset
  return clamped
}
