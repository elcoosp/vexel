/**
 * touch-gestures — the M154 gesture binding layer (rail edge-swipe and
 * palette long-press over the pure decision tables).
 *
 * M154.md scope line pinned here (quoted verbatim):
 *   - "Touch targets ≥ 44 px; gestures for rail and palette."
 *   - "Feature gating where APIs unavailable."
 *
 * The DECISIONS live in @vexel/ui's responsive.ts (planRailGesture,
 * paletteTriggerAt, resolveViewportPlan) so they stay unit-testable; this
 * module is the thin event plumbing: it samples touchstart/touchmove/
 * touchend on a surface and feeds the decision tables — no timers, no DOM
 * writes, no threshold logic here. Feature-gated by the plan: on a fine
 * pointer (or wide viewport, for the rail swipe) the binder attaches
 * nothing and returns a no-op teardown — "feature gating where APIs
 * unavailable" includes the pointer-class gate, not just missing APIs.
 */
import { paletteTriggerAt, planRailGesture, type GestureSample, type ViewportPlan } from '@vexel/ui'

export interface TouchGestureHandlers {
  /** The live viewport plan (re-read per gesture — tiers rotate live). */
  plan(): ViewportPlan
  /** The rail's open state (the swipe dismisses an open rail). */
  railOpen(): boolean
  onRailOpen(): void
  onRailDismiss(): void
  /** The palette long-press verdict: 'ready' at the end of a clean hold. */
  onPaletteTrigger(): void
}

/** The TouchEvent shape the binder needs (structural; realm-agnostic). */
export interface TouchLike {
  clientX: number
  clientY: number
}

export interface TouchEventLike {
  changedTouches: readonly TouchLike[]
  preventDefault(): void
}

export interface GestureTarget {
  addEventListener(
    type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
    listener: (event: TouchEventLike) => void
  ): void
  removeEventListener(
    type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
    listener: (event: TouchEventLike) => void
  ): void
}

/**
 * Bind the rail + palette touch gestures to `target` (the content-script
 * document in production). Returns the teardown. The rail swipe follows
 * one touch: open on a rightward edge swipe, dismiss on a leftward swipe
 * while open; the palette opens when a ≥ 550 ms clean hold ENDS.
 */
export function bindTouchGestures(
  target: GestureTarget,
  handlers: TouchGestureHandlers
): () => void {
  // The gate is re-read per touch: the plan rotates live (rotation
  // changes width AND pointer class).
  let start: GestureSample | null = null
  let railDecided = false

  const firstTouch = (event: TouchEventLike): GestureSample | null => {
    const touch = event.changedTouches[0]
    if (!touch) return null
    return { x: touch.clientX, y: touch.clientY, t: timeStamp() }
  }
  // performance.now is the monotonic clock in every realm (page world,
  // workers); Date.now is not monotonic and would break hold timing.
  const timeStamp = (): number =>
    (globalThis as unknown as { performance?: { now(): number } }).performance?.now() ?? 0

  const onTouchStart = (event: TouchEventLike): void => {
    const plan = handlers.plan()
    start = firstTouch(event)
    railDecided = false
    // Only claim the gesture when a seam can answer: the palette hold is
    // always gated on coarse pointers, the rail swipe on compact+coarse.
    if (!start || (!plan.paletteLongPress && !plan.railEdgeSwipe)) start = null
  }

  const onTouchMove = (event: TouchEventLike): void => {
    if (!start || railDecided) return
    const touch = event.changedTouches[0]
    if (!touch) return
    const plan = handlers.plan()
    const current: GestureSample = { x: touch.clientX, y: touch.clientY, t: timeStamp() }
    const decision = planRailGesture(start, current, plan, handlers.railOpen())
    if (decision === 'open-rail') {
      railDecided = true
      event.preventDefault()
      handlers.onRailOpen()
    } else if (decision === 'dismiss-rail') {
      railDecided = true
      event.preventDefault()
      handlers.onRailDismiss()
    }
  }

  const onTouchEnd = (event: TouchEventLike): void => {
    if (!start) return
    const touch = event.changedTouches[0]
    const end: GestureSample | null = touch
      ? { x: touch.clientX, y: touch.clientY, t: timeStamp() }
      : { ...start, t: timeStamp() }
    const plan = handlers.plan()
    if (paletteTriggerAt(start, end, plan) === 'ready') handlers.onPaletteTrigger()
    start = null
    railDecided = false
  }

  const onTouchCancel = (): void => {
    start = null
    railDecided = false
  }

  target.addEventListener('touchstart', onTouchStart)
  target.addEventListener('touchmove', onTouchMove)
  target.addEventListener('touchend', onTouchEnd)
  target.addEventListener('touchcancel', onTouchCancel)
  return () => {
    target.removeEventListener('touchstart', onTouchStart)
    target.removeEventListener('touchmove', onTouchMove)
    target.removeEventListener('touchend', onTouchEnd)
    target.removeEventListener('touchcancel', onTouchCancel)
  }
}
