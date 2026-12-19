/**
 * touch-density — the M154 component-library touch floor.
 *
 * ROADMAP.md pins the milestone: "[M154] Mobile: responsive UI and touch
 * for supported browsers — UI, L, Depends on M30, M151." Scope pinned
 * here (quoted verbatim): "Responsive layout rules and breakpoints in the
 * component library." / "Touch targets ≥ 44 px."
 *
 * The viewport engine publishes `data-vexel-density='touch'` on
 * `documentElement` (ui/test/viewport.test.ts pins the publication); the
 * custom property inherits across shadow boundaries, and every interactive
 * primitive raises its hit area with `max(<design>, var(--vx-touch-min))`
 * — desktop keeps the designed size, touch density enforces the 44 px
 * floor. These tests pin the CSS seam per primitive (the exact max() form,
 * so a regression to a hard-coded height fails here) and the audit pair:
 * at pointer density the designed sizes stand; at touch density the audit
 * floor is 44 px and the max() form is what lifts the declared sizes.
 */
import { describe, expect, it } from 'vitest'

import { TOUCH_TARGET_MIN_PX, auditTouchTargets } from '../../src/responsive.ts'
import { generateTokensCss } from '../../src/tokens-gen.ts'
import '../../src/components/index.ts'

type WithStyleText = ShadowRoot & { textOf?: () => string }

/** The component stylesheet is the LAST <style> in the shadow root. */
async function componentCss(tag: string): Promise<string> {
  const host = document.createElement(tag)
  document.body.append(host)
  const root = host.shadowRoot as WithStyleText | null
  expect(root, tag + ' shadow root').toBeTruthy()
  const styles = root!.querySelectorAll('style')
  expect(styles.length, tag + ' carries a component stylesheet').toBeGreaterThan(0)
  const css = styles[styles.length - 1].textContent ?? ''
  host.remove()
  return css
}

const PRIMITIVES: readonly { tag: string; floor: string }[] = [
  { tag: 'vx-button', floor: 'max(34px, var(--vx-touch-min, 0px))' },
  { tag: 'vx-icon-button', floor: 'max(34px, var(--vx-touch-min, 0px))' },
  { tag: 'vx-chip', floor: 'max(24px, var(--vx-touch-min, 0px))' },
  { tag: 'vx-input', floor: 'max(32px, var(--vx-touch-min, 0px))' },
  { tag: 'vx-switch', floor: 'max(22px, var(--vx-touch-min, 0px))' },
  { tag: 'vx-option', floor: 'max(36px, var(--vx-touch-min, 0px))' },
  { tag: 'vx-menu-item', floor: 'max(32px, var(--vx-touch-min, 0px))' },
]

describe('M154 — the touch floor in the component library', () => {
  it('every interactive primitive raises its hit area with max(<design>, var(--vx-touch-min))', async () => {
    for (const primitive of PRIMITIVES) {
      const css = await componentCss(primitive.tag)
      expect(css, primitive.tag).toContain(primitive.floor)
    }
  })

  it('the tokens stylesheet publishes the touch density rule (44 px under [data-vexel-density=touch])', () => {
    const css = generateTokensCss()
    expect(css).toContain('  --vx-touch-min: 0px;')
    expect(css).toContain('  --vx-touch-target-min: 44px;')
    // The generator publishes the density block over the document
    // attribute selector and the :host-context shadow-boundary form in its
    // own @supports arm — pin the pair (one invalid selector invalidates a
    // whole selector list, so the shadow arm never shares the list: ADR to
    // the 4d5cdf1d document-scope split).
    expect(css).toContain("[data-vexel-density='touch'] {")
    expect(css).toContain('@supports selector(:host-context(*)) {')
    expect(css).toContain(":host-context([data-vexel-density='touch']) {")
    expect(css).toContain('  --vx-touch-min: 44px;')
  })

  it('the audit pair: designed sizes stand at pointer density; the floor is 44 at touch density', () => {
    // Pointer density: the designed control sizes pass the 24 px floor
    // (the WCAG 2.2 target-size minimum for fine pointers).
    const pointer = auditTouchTargets(
      [
        { id: 'vx-button', interactive: true, width: 34, height: 34 },
        { id: 'vx-chip', interactive: true, width: 24, height: 24 },
      ],
      24
    )
    expect(pointer).toEqual([])
    // Touch density: the same DESIGNED sizes are violations — the max()
    // form in the component CSS is what lifts them over the 44 px floor.
    const touch = auditTouchTargets(
      [
        { id: 'vx-button', interactive: true, width: 34, height: 34 },
        { id: 'vx-chip', interactive: true, width: 24, height: 24 },
      ],
      TOUCH_TARGET_MIN_PX
    )
    expect(touch.map((v) => v.id).sort()).toEqual(['vx-button', 'vx-chip'])
  })
})
