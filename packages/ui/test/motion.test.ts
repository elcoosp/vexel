/**
 * M32 (milestones/M32.md) — the motion preset token layer.
 *
 * ROADMAP.md §P2, M32 scope line pinned here (quoted verbatim):
 *   "Inventory animations (toast, onboarding, buttons, drawer) and define
 *   6 motion presets with durations/easings in tokens."
 *
 * The `motion` dependency itself was already removed in M11 (waapi.ts); what
 * was missing is the token seam: the six presets must live in `@vexel/ui`
 * (durations/easings in the design-token layer, emitted into `tokens.css`),
 * with `animate(el, keyframes, { preset })` consuming them, so features
 * never hand-roll durations again.
 *
 * The M32 acceptance criterion "All animations compositor-only (no layout
 * properties) per trace audit" is enforced at this seam: the preset form
 * carries only compositor-safe channels (opacity, transform), and the waapi
 * helper rejects layout properties (`width`/`height`) when driven by a
 * preset (raw form keeps them for the one content-sized surface).
 */
import { describe, expect, it } from 'vitest'
import {
  MOTION_PRESETS,
  MOTION_PRESET_NAMES,
  motionPresetCssVars,
  presetDurationMs,
  springSettleSeconds,
  type MotionPresetName,
} from '../src/motion.ts'

describe('M32 — 6 motion presets with durations/easings in tokens', () => {
  it('defines exactly the six inventoried presets', () => {
    expect([...MOTION_PRESET_NAMES].sort()).toEqual(
      ['enter', 'exit', 'press', 'release', 'shake', 'slide'].sort()
    )
    expect(Object.keys(MOTION_PRESETS).length).toBe(6)
  })

  it('every preset carries its duration and easing (tween) or spring params', () => {
    for (const name of MOTION_PRESET_NAMES) {
      const preset = MOTION_PRESETS[name as MotionPresetName]
      if (preset.kind === 'tween') {
        expect(preset.duration, name).toBeGreaterThan(0)
        expect(preset.ease, name).toHaveLength(4)
        for (const c of preset.ease) {
          expect(c, name).toBeGreaterThanOrEqual(0)
          expect(c, name).toBeLessThanOrEqual(1)
        }
      } else {
        expect(preset.spring.stiffness, name).toBeGreaterThan(0)
        expect(preset.spring.damping, name).toBeGreaterThan(0)
        expect(preset.spring.mass, name).toBeGreaterThan(0)
        // A spring's settle time is its duration: derived, not guessed.
        expect(presetDurationMs(preset), name).toBeGreaterThan(100)
        expect(presetDurationMs(preset), name).toBeLessThanOrEqual(1000)
      }
    }
  })

  it('preset durations are derived from the spring solver, not hardcoded', () => {
    const release = MOTION_PRESETS['release']
    if (release.kind !== 'spring') throw new Error('release must be a spring')
    const settleMs = springSettleSeconds(
      release.spring.stiffness,
      release.spring.damping,
      release.spring.mass
    )
    expect(presetDurationMs(release)).toBe(
      Math.round(Math.min(1000, Math.max(150, settleMs * 1000)))
    )
  })
})

describe('M32 — presets are emitted into the design tokens', () => {
  it('generates a --vx-motion-* custom property block for :root', () => {
    const vars = motionPresetCssVars()
    for (const name of MOTION_PRESET_NAMES) {
      expect(vars).toContain(`--vx-motion-${name}-duration:`)
    }
    // Tween presets also carry their easing curve as a token.
    expect(vars).toContain('--vx-motion-press-ease:')
    expect(vars).toContain('--vx-motion-exit-ease:')
    expect(vars).toContain('--vx-motion-shake-ease:')
    expect(vars).toContain('cubic-bezier(')
  })

  it('emitted durations match the preset values in milliseconds', () => {
    const vars = motionPresetCssVars()
    const press = MOTION_PRESETS['press']
    if (press.kind !== 'tween') throw new Error('press must be a tween')
    expect(vars).toContain(`--vx-motion-press-duration: ${Math.round(press.duration * 1000)}ms`)
  })
})
