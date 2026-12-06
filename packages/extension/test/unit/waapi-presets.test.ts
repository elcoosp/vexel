/**
 * M32 (milestones/M32.md) — the preset form of the waapi helper.
 *
 * ROADMAP.md §P2, M32 scope line pinned here (quoted verbatim):
 *   "Implement `animate(el, keyframes, preset)` with `Animation.finished`,
 *   cancel-on-replace and compositor-only properties."
 *
 * The preset form resolves durations/easings from the six @vexel/ui motion
 * presets and is compositor-only by construction: layout properties
 * (`width`/`height`) under a preset throw — the raw options form keeps
 * them for the one content-sized surface (palette popover height).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { MOTION_PRESETS } from '@vexel/ui/motion'
import { animate, prefersReducedMotion, setReducedMotionOverride } from '../../src/features/waapi'

interface StubElement {
  animate: (frames: unknown, opts: unknown) => { finished: Promise<unknown> }
  style: Record<string, string>
  calls: number
}

function stubElement(): StubElement {
  const el: StubElement = {
    calls: 0,
    style: {},
    animate(_frames: unknown, _opts: unknown) {
      el.calls++
      return { finished: Promise.resolve() }
    },
  }
  return el
}

afterEach(() => {
  setReducedMotionOverride(null)
})

describe('M32 — animate(el, keyframes, { preset })', () => {
  it('resolves every preset without throwing on a WAAPI-capable stub', async () => {
    for (const name of Object.keys(MOTION_PRESETS)) {
      const el = stubElement() as unknown as Element & StubElement
      const anim = animate(
        el,
        { opacity: 1, y: 4 },
        { preset: name as keyof typeof MOTION_PRESETS }
      )
      expect(el.calls).toBe(1)
      await anim.finished
    }
  })

  it('rejects layout properties under a preset (compositor-only seam)', () => {
    const el = stubElement() as unknown as Element & StubElement
    expect(() => animate(el, { width: 40 }, { preset: 'enter' })).toThrow(/compositor-only/)
    expect(() => animate(el, { height: 40 }, { preset: 'enter' })).toThrow(/compositor-only/)
    // The raw form keeps the layout capability (palette popover height).
    expect(() =>
      animate(el, { height: [10, 20] }, { type: 'spring', stiffness: 460 })
    ).not.toThrow()
  })

  it('keeps the reduced-motion end-state contract under presets', async () => {
    setReducedMotionOverride(true)
    expect(prefersReducedMotion()).toBe(true)
    const el = stubElement() as unknown as Element & StubElement
    const anim = animate(el, { opacity: 1, y: 0 }, { preset: 'enter' })
    expect(el.calls).toBe(0)
    expect(el.style.opacity).toBe('1')
    await anim.finished
  })
})
