/**
 * M181 example — the motion spec and the interaction audit.
 *
 * Walks the seam M181 adds on top of the M32 preset token layer,
 * dependency-free: the documented motion language (the interactive
 * duration band, the compositor-safe channel rule, the six-state review
 * coverage, the interruptibility and reduced-motion fallback rules), the
 * shipped MOTION_INTERACTIONS registry (the inventory of every
 * preset-form call site: palette dock, onboarding, code-save, boot
 * notice), the checklist audit over it (the AC's "All interactions meet
 * spec in a checklist audit", shipped clean), the auditor catching
 * synthetic breaches (layout channels, non-interruptible motion, missing
 * state coverage, 'none' fallback), and the release spring retune
 * (433 ms → 313 ms) that brought every preset inside the band.
 *
 * Run: node examples/motion-spec.mts
 */
import {
  COMPOSITOR_SAFE_CHANNELS,
  INTERACTION_STATES,
  MOTION_DURATION_BUDGET_MS,
  MOTION_INTERACTIONS,
  auditMotionInteractions,
  motionAuditChecklist,
  reducedMotionFallback,
  type MotionInteraction,
} from '../packages/ui/src/motion-spec.ts'
import { MOTION_PRESETS, presetDurationMs } from '../packages/ui/src/motion.ts'

// 1. The spec: the numbers every interaction must satisfy.
console.log('M181 motion spec:')
console.log(
  '  interactive band: ' +
    MOTION_DURATION_BUDGET_MS.min +
    '–' +
    MOTION_DURATION_BUDGET_MS.max +
    ' ms'
)
console.log('  compositor-safe channels: ' + COMPOSITOR_SAFE_CHANNELS.join(', '))
console.log('  reviewed states: ' + INTERACTION_STATES.join(', '))

// 2. Every preset lands inside the band (the release retune in numbers).
console.log('Preset durations vs the band:')
for (const [name, preset] of Object.entries(MOTION_PRESETS)) {
  const ms = presetDurationMs(preset)
  const inside = ms >= MOTION_DURATION_BUDGET_MS.min && ms <= MOTION_DURATION_BUDGET_MS.max
  console.log(
    '  ' +
      name.padEnd(8) +
      ' → ' +
      String(ms).padStart(3) +
      ' ms  ' +
      (inside ? 'inside' : 'OUTSIDE') +
      (name === 'release' ? '  (retuned: damping 28 → 32, was 433 ms)' : '')
  )
}

// 3. The shipped registry audits clean — the checklist audit, live.
const violations = auditMotionInteractions(MOTION_INTERACTIONS)
console.log(
  'Checklist audit over ' +
    MOTION_INTERACTIONS.length +
    ' shipped interactions: ' +
    (violations.length === 0 ? 'clean' : violations.length + ' violations')
)

// 4. The checklist rows (the artifact docs/motion-audit.md renders).
const rows = motionAuditChecklist(MOTION_INTERACTIONS)
console.log('Checklist (surface → presets → durations → fallback):')
for (const row of rows.slice(0, 5)) {
  console.log(
    '  ' +
      row.surface.padEnd(26) +
      ' ' +
      row.presets.join('+').padEnd(16) +
      ' ' +
      row.durationsMs.join('/') +
      ' ms  ' +
      row.reducedFallback
  )
}
console.log('  … ' + (rows.length - 5) + ' more rows in docs/motion-audit.md')

// 5. The auditor catches synthetic breaches — the spec as arbiter.
const breach: MotionInteraction = {
  surface: 'example.breach',
  presets: ['press'],
  states: ['hover'],
  channels: ['width'],
  interruptible: false,
  reducedFallback: 'none',
}
console.log('Synthetic breach audit (' + breach.surface + '):')
for (const v of auditMotionInteractions([breach])) {
  console.log('  [' + v.kind + '] ' + v.surface + ': ' + v.detail)
}

// 6. The reduced-motion fallback table (M31 end-state jump per preset).
console.log('Reduced-motion fallbacks:')
for (const name of Object.keys(MOTION_PRESETS)) {
  const fb = reducedMotionFallback(name as keyof typeof MOTION_PRESETS)
  console.log('  ' + name.padEnd(8) + ' → ' + fb.kind)
}
