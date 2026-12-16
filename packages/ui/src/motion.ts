/**
 * M32 (milestones/M32.md) — the motion preset token layer.
 *
 * ROADMAP.md §P2, M32 scope line pinned here (quoted verbatim):
 *   "Inventory animations (toast, onboarding, buttons, drawer) and define
 *   6 motion presets with durations/easings in tokens."
 *
 * The animation inventory behind the six presets (M11 audit of every
 * `animate` call site):
 * - `press`   — tap acknowledgment: buttons, chips, dock icon (quick scale
 *               dip tween, ease-out);
 * - `release` — spring-back after a tap (palette dock, copy button);
 * - `enter`   — surface entrance: reload notice, save drawer, palette dock
 *               reveal, onboarding step body (opacity + transform spring);
 * - `exit`    — surface dismissal: onboarding overlay, save drawer close
 *               (quick fade tween, the `[0.4, 0, 1, 1]` decel curve the
 *               call sites already used);
 * - `slide`   — positional moves along one axis: thread-rail tick pill,
 *               palette row highlight (spring);
 * - `shake`   — invalid-input horizontal shake (code-save path field).
 *
 * The presets are the single source for durations/easings: the tween ones
 * are emitted as `--vx-motion-*` custom properties into `packages/ui/
 * tokens.css` by `tokens-gen.ts` (docs-match-code pinned), and the spring
 * ones derive their duration from the closed-form damped-spring solver
 * below (moved here from the extension's waapi helper so the token layer
 * owns the math and stays dependency-free).
 *
 * Presets cover compositor-safe channels only (opacity, transform). The
 * one content-sized surface that animates layout (the palette popover
 * height) keeps the raw waapi options form — a preset is the wrong tool
 * for a content-driven height, and M32's compositor-only acceptance bar
 * applies to the preset seam.
 */

/** A cubic-bezier control-point quadruple, motion semantics. */
export type MotionEase = readonly [number, number, number, number]

export interface MotionTweenPreset {
  kind: 'tween'
  /** Duration in seconds. */
  duration: number
  ease: MotionEase
}

export interface MotionSpringPreset {
  kind: 'spring'
  spring: { stiffness: number; damping: number; mass: number }
}

export type MotionPreset = MotionTweenPreset | MotionSpringPreset

export type MotionPresetName = 'press' | 'release' | 'enter' | 'exit' | 'slide' | 'shake'

/**
 * The six M32 presets. Values consolidate the previously hand-rolled
 * durations/springs per inventoried shape (visual parity: every preset is
 * within the range the call sites already used for that shape).
 *
 * M181 retune: the release spring settled in 433 ms — outside the M181
 * interactive band (motion-spec.ts MOTION_DURATION_BUDGET_MS, 120–320 ms);
 * damping 28 → 32 brings the settle to 313 ms (same stiffness/mass, same
 * visual character, no call-site change). Before/after recorded in
 * docs/motion-audit.md.
 */
export const MOTION_PRESETS: Readonly<Record<MotionPresetName, MotionPreset>> = {
  press: { kind: 'tween', duration: 0.16, ease: [0, 0, 0.58, 1] },
  release: { kind: 'spring', spring: { stiffness: 550, damping: 32, mass: 1 } },
  enter: { kind: 'spring', spring: { stiffness: 520, damping: 34, mass: 0.7 } },
  exit: { kind: 'tween', duration: 0.15, ease: [0.4, 0, 1, 1] },
  slide: { kind: 'spring', spring: { stiffness: 500, damping: 36, mass: 0.75 } },
  shake: { kind: 'tween', duration: 0.24, ease: [0, 0, 0.58, 1] },
}

export const MOTION_PRESET_NAMES: readonly MotionPresetName[] = [
  'press',
  'release',
  'enter',
  'exit',
  'slide',
  'shake',
]

/** Closed-form damped spring, normalized to settle at 1. `t` in seconds. */
export function springProgress(
  t: number,
  stiffness: number,
  damping: number,
  mass: number
): number {
  const w0 = Math.sqrt(stiffness / mass)
  const zeta = damping / (2 * Math.sqrt(stiffness * mass))
  if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta)
    return 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + ((zeta * w0) / wd) * Math.sin(wd * t))
  }
  if (zeta === 1) {
    return 1 - (1 + w0 * t) * Math.exp(-w0 * t)
  }
  const r1 = -w0 * (zeta - Math.sqrt(zeta * zeta - 1))
  const r2 = -w0 * (zeta + Math.sqrt(zeta * zeta - 1))
  return 1 - (r2 * Math.exp(r1 * t) - r1 * Math.exp(r2 * t)) / (r2 - r1)
}

/** Settle time: first t where the curve stays within restDelta of 1. */
export function springSettleSeconds(
  stiffness: number,
  damping: number,
  mass: number,
  restDelta = 0.001
): number {
  const step = 1 / 240
  let t = 0
  while (t < 4) {
    t += step
    const near = Math.abs(springProgress(t, stiffness, damping, mass) - 1) < restDelta
    if (near && Math.abs(springProgress(t + step, stiffness, damping, mass) - 1) < restDelta) {
      return t
    }
  }
  return 4
}

/**
 * A preset's effective duration in ms: tween durations directly, springs
 * via their settle time with the same 150–1000 ms clamp the waapi helper
 * applies.
 */
export function presetDurationMs(preset: MotionPreset): number {
  if (preset.kind === 'tween') return Math.round(preset.duration * 1000)
  const settle = springSettleSeconds(
    preset.spring.stiffness,
    preset.spring.damping,
    preset.spring.mass
  )
  return Math.round(Math.min(1000, Math.max(150, settle * 1000)))
}

/**
 * The `--vx-motion-*` custom-property block: every preset emits its
 * effective duration; tween presets also emit their easing curve. Emitted
 * by `tokens-gen.ts` into `:root` so stylesheets can read the same values
 * the helper animates with (durations/easings in tokens, per the scope).
 */
export function motionPresetCssVars(): string {
  const lines: string[] = []
  for (const name of MOTION_PRESET_NAMES) {
    const preset = MOTION_PRESETS[name]
    lines.push(`  --vx-motion-${name}-duration: ${presetDurationMs(preset)}ms;`)
    if (preset.kind === 'tween') {
      lines.push(`  --vx-motion-${name}-ease: cubic-bezier(${preset.ease.join(', ')});`)
    }
  }
  return lines.join('\n')
}
