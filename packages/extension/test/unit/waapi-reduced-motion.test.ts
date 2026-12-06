/**
 * M31 (milestones/M31.md) — "Reduced-motion: global switch disables springs
 * and large transforms."
 *
 * The motion helper honors `prefers-reduced-motion: reduce` (and an
 * injectable override for tests/settings): with the switch on, `animate`
 * never programs a WAAPI animation — it jumps straight to the end state
 * (the final keyframe values applied as inline styles) and resolves
 * `finished` immediately, so features keep their end-state semantics
 * without motion.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { animate, setReducedMotionOverride, prefersReducedMotion } from '../../src/features/waapi'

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

describe('M31 — the global reduced-motion switch', () => {
  it('defaults to the OS media query (absent = no reduced motion)', () => {
    expect(prefersReducedMotion()).toBe(false)
  })

  it('the override wins over the media query', () => {
    setReducedMotionOverride(true)
    expect(prefersReducedMotion()).toBe(true)
    setReducedMotionOverride(false)
    expect(prefersReducedMotion()).toBe(false)
    setReducedMotionOverride(null)
    expect(prefersReducedMotion()).toBe(false)
  })

  it('reduced motion jumps to the end state without programming a WAAPI animation', () => {
    setReducedMotionOverride(true)
    const el = stubElement() as unknown as Element & StubElement
    const anim = animate(el, { opacity: 1, y: 0, scale: 1 }, { type: 'spring', stiffness: 520 })
    expect(el.calls).toBe(0)
    // End state applied directly (opacity target + settled transform).
    expect(el.style.opacity).toBe('1')
    expect(el.style.transform).toContain('translate(0px, 0px)')
    return anim.finished
  })

  it('without reduced motion the helper still uses WAAPI', () => {
    const el = stubElement() as unknown as Element & StubElement
    animate(el, { opacity: 1 }, { duration: 0.2 })
    expect(el.calls).toBe(1)
  })
})
