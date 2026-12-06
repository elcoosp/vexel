/**
 * M32 example — the motion preset token layer.
 *
 * Walks the seam M32 adds on top of the M11 WAAPI helper, dependency-free:
 * the six inventoried presets (`press`, `release`, `enter`, `exit`, `slide`,
 * `shake`) with their durations/easings, the closed-form spring solver that
 * derives spring durations from the settle time, the `--vx-motion-*` block
 * the token generator emits into `packages/ui/tokens.css`, and the
 * compositor-only guard the preset form enforces (layout properties need
 * the raw options form). The reduced-motion end-state contract is shown on
 * a stub element — the same shape the unit suites drive.
 *
 * Run: node examples/motion-presets.mts
 */
import {
  MOTION_PRESETS,
  MOTION_PRESET_NAMES,
  motionPresetCssVars,
  presetDurationMs,
  springProgress,
  springSettleSeconds,
  type MotionPresetName,
} from '../packages/ui/src/motion.ts'
import { animate, setReducedMotionOverride } from '../packages/extension/src/features/waapi.ts'

// 1. The six presets with their resolved durations (springs derive theirs
//    from the settle time — never hardcoded).
console.log('M32 motion presets (durations/easings live in @vexel/ui tokens):')
for (const name of MOTION_PRESET_NAMES) {
  const preset = MOTION_PRESETS[name as MotionPresetName]
  const detail =
    preset.kind === 'tween'
      ? 'tween ' + preset.duration + 's cubic-bezier(' + preset.ease.join(', ') + ')'
      : 'spring stiffness=' +
        String(preset.spring.stiffness) +
        ' damping=' +
        String(preset.spring.damping) +
        ' mass=' +
        String(preset.spring.mass)
  console.log('  ' + name.padEnd(8) + ' → ' + presetDurationMs(preset) + ' ms  ' + detail)
}

// 2. The solver behind the spring presets: underdamped, settles at 1.
const release = MOTION_PRESETS['release']
if (release.kind !== 'spring') throw new Error('release must be a spring')
const settle = springSettleSeconds(
  release.spring.stiffness,
  release.spring.damping,
  release.spring.mass
)
console.log(
  'release settles in ' +
    settle.toFixed(3) +
    ' s; progress at t=0.10 s: ' +
    springProgress(
      0.1,
      release.spring.stiffness,
      release.spring.damping,
      release.spring.mass
    ).toFixed(3) +
    ' (overshoot past 1 is the bounce)'
)

// 3. The token block `tokens-gen.ts` emits into packages/ui/tokens.css.
console.log('--vx-motion-* custom properties emitted into tokens.css:')
console.log(
  motionPresetCssVars()
    .split('\n')
    .map((line) => '  ' + line.trim())
    .join('\n')
)

// 4. The compositor-only guard: presets reject layout properties.
const el = {
  style: {} as Record<string, string>,
  animate() {
    return { finished: Promise.resolve() }
  },
}
try {
  animate(el as unknown as Element, { height: 40 }, { preset: 'enter' })
} catch (err) {
  console.log('preset + height keyframes →', (err as Error).message)
}

// 5. Reduced motion: presets still resolve — to the end state, instantly.
setReducedMotionOverride(true)
animate(el as unknown as Element, { opacity: 1, y: 0 }, { preset: 'exit' })
setReducedMotionOverride(null)
console.log('reduced-motion end state applied:', el.style)
