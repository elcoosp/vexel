/**
 * viewport — the M154 page-lifetime viewport engine holder.
 *
 * M154.md scope lines pinned here (quoted verbatim):
 *   - "Responsive layout rules and breakpoints in the component library."
 *   - "Virtual keyboard handling."
 *   - "Feature gating where APIs unavailable."
 *
 * The decisions are @vexel/ui's responsive.ts; the publication is
 * initPageViewport (`data-vexel-tier` / `data-vexel-density` /
 * `data-vexel-motion` on <html> — custom properties inherit across shadow
 * boundaries, one attribute set re-lays every surface). This module holds
 * the engine for the page lifetime (the M29 theme-engine pattern), answers
 * the live plan to the gesture binder and feeds the virtual-keyboard inset
 * from the visualViewport stream: keyboardHeight ≈ innerHeight −
 * viewport height (the standard heuristic; 0 when they match), clamped and
 * jitter-filtered by planKeyboardInset, published as `--vx-keyboard-inset`.
 * Feature-gated: without visualViewport the publisher is a no-op.
 */
import { initPageViewport, type ViewportEngine, type ViewportPlan } from '@vexel/ui'
import { bindTouchGestures } from './touch-gestures'

interface VisualViewportLike {
  height: number
  addEventListener(type: 'resize', listener: () => void): void
  removeEventListener(type: 'resize', listener: () => void): void
}

let engine: ViewportEngine | null = null

/** Initialize the engine once per page (idempotent; boot.ts calls this). */
export function initViewport(): ViewportPlan {
  if (engine) return engine.current
  engine = initPageViewport({ doc: document })
  return engine.current
}

/** The live plan for decision seams (falls back to a pointer-wide plan). */
export function currentViewportPlan(): ViewportPlan {
  return engine?.current ?? initViewport()
}

/**
 * Subscribe the virtual-keyboard inset to the visualViewport resize
 * stream. Returns the teardown. No-op when visualViewport is unavailable
 * (the M154 API gate — the inset is never invented).
 */
export function bindKeyboardInset(): () => void {
  const view = document.defaultView
  const vv = (view as unknown as { visualViewport?: VisualViewportLike }).visualViewport
  const innerHeight = (): number => view?.innerHeight ?? 0
  if (!vv || !engine) return () => {}
  const onResize = (): void => {
    engine?.applyKeyboardViewport({
      viewportHeight: vv.height,
      keyboardHeight: Math.max(0, innerHeight() - vv.height),
    })
  }
  vv.addEventListener('resize', onResize)
  return () => vv.removeEventListener('resize', onResize)
}

/** M154: bind the palette long-press; the palette answers via the event. */
export function bindPaletteLongPress(): void {
  bindTouchGestures(document, {
    plan: currentViewportPlan,
    railOpen: () => false,
    onRailOpen: () => {},
    onRailDismiss: () => {},
    onPaletteTrigger: () => document.dispatchEvent(new CustomEvent('vexel-palette-open')),
  })
}
