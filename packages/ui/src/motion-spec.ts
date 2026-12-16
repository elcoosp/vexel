/**
 * M181 (milestones/M181.md) — the documented motion language and the
 * interaction audit.
 *
 * M181.md scope line pinned here (quoted verbatim):
 *   "Run a systematic polish pass for timing, easing, hover/focus states,
 *   empty states and transitions with a documented motion language."
 *
 * The M32 preset token layer (`motion.ts`) owns the six presets' numbers;
 * this module owns the SPEC those numbers must satisfy and the audit that
 * proves the shipped interactions meet it. M181.md's risk line ("Risk:
 * subjective debates. Mitigation: motion spec as arbiter") is the design
 * brief: the spec is data below, the audit is pure code, the debate is
 * over.
 *
 * The three acceptance criteria map to the spec as follows:
 * - "All interactions meet spec in a checklist audit." →
 *   `MOTION_INTERACTIONS` is the inventory of every preset-form call site
 *   (grep `preset: '` over `packages/extension/src`: palette/dock.ts,
 *   onboarding.ts, code-save.ts, boot.ts) and `auditMotionInteractions`
 *   over it is the checklist audit — shipped clean, regression-guarded.
 * - "60 fps on reference hardware." → compositor-safe channels only
 *   (opacity/transform — the invariant `waapi.ts` enforces by throwing on
 *   preset-form width/height) plus `MOTION_DURATION_BUDGET_MS`, the
 *   interactive band every preset's effective duration lands inside.
 * - "Reduced-motion verified." → every interaction declares a fallback
 *   compatible with the M31 global switch (`waapi.ts` end-state jump: no
 *   WAAPI animation is programmed, final values applied as inline
 *   styles); `reducedMotionFallback` is the per-preset table and a
 *   'none' fallback is a violation.
 */
import { MOTION_PRESETS, presetDurationMs, type MotionPresetName } from './motion.ts'

/** The interaction states every surface is reviewed against (M181 scope). */
export const INTERACTION_STATES = [
  'hover',
  'active',
  'focus',
  'disabled',
  'loading',
  'error',
] as const

export type InteractionState = (typeof INTERACTION_STATES)[number]

/**
 * Animated channels. Only `opacity` and `transform` are compositor-safe
 * (60 fps bar); `width`/`height` animate layout and are reserved for the
 * raw-form waapi capability (the palette popover height), never a spec
 * declaration.
 */
export type MotionChannel = 'opacity' | 'transform' | 'width' | 'height'

export const COMPOSITOR_SAFE_CHANNELS: readonly MotionChannel[] = ['opacity', 'transform']

/**
 * The interactive duration band (ms). Floor: shorter than 120 ms reads as
 * a flicker, not motion. Ceiling: an interaction ack or state transition
 * that still runs past 320 ms feels laggy and stacks into dead time
 * during streaming. The M32 presets tune into this band — the release
 * spring retuned 433 ms → 313 ms (damping 28 → 32) in the same pass.
 */
export const MOTION_DURATION_BUDGET_MS = { min: 120, max: 320 } as const

/**
 * The reduced-motion fallback kinds. `instant` is the M31 mechanism's
 * end-state jump; `opacity-only` is the standard softer fade for future
 * declarative surfaces. `none` (motion identical under reduced-motion) is
 * declareable only as a violation.
 */
export type ReducedFallbackKind = 'instant' | 'opacity-only'
export type ReducedFallback = ReducedFallbackKind | 'none'

/** One reviewed interaction: a surface, its preset family and its spec data. */
export interface MotionInteraction {
  /** Dotted surface id, e.g. `palette.dock-button` — stable for the checklist. */
  surface: string
  /**
   * The M32 presets driving this surface. Most surfaces have exactly one
   * trigger; composites list their family (dock button presses AND
   * releases, the save drawer enters AND exits).
   */
  presets: readonly MotionPresetName[]
  /**
   * The states this surface was REVIEWED against — the M181 pass covers
   * all six per interaction. Motion for a state may be a deliberate no-op
   * (a disabled surface does not move); the declaration records that the
   * state was examined, not that it animates.
   */
  states: readonly InteractionState[]
  channels: readonly MotionChannel[]
  /** A new run may take over mid-flight (waapi cancels the previous). */
  interruptible: boolean
  reducedFallback: ReducedFallback
}

export type MotionViolationKind =
  | 'unknown-preset'
  | 'duration'
  | 'channel'
  | 'interruptibility'
  | 'state-coverage'
  | 'reduced-motion'
  | 'duplicate'

export interface MotionAuditViolation {
  kind: MotionViolationKind
  surface: string
  detail: string
}

/** Every preset family member must land inside the interactive band. */
function durationViolations(d: MotionInteraction): MotionAuditViolation[] {
  const out: MotionAuditViolation[] = []
  for (const preset of d.presets) {
    const spec = MOTION_PRESETS[preset]
    if (!spec) {
      out.push({
        kind: 'unknown-preset',
        surface: d.surface,
        detail: `preset "${preset}" is not in the M32 token layer`,
      })
      continue
    }
    const ms = presetDurationMs(spec)
    if (ms < MOTION_DURATION_BUDGET_MS.min || ms > MOTION_DURATION_BUDGET_MS.max) {
      out.push({
        kind: 'duration',
        surface: d.surface,
        detail: `preset "${preset}" runs ${ms} ms, outside the ${MOTION_DURATION_BUDGET_MS.min}–${MOTION_DURATION_BUDGET_MS.max} ms interactive band`,
      })
    }
  }
  return out
}

/** The checklist audit: every spec rule, one pass, honest violations. */
export function auditMotionInteractions(
  decls: readonly MotionInteraction[]
): MotionAuditViolation[] {
  const violations: MotionAuditViolation[] = []
  const seen = new Set<string>()
  for (const d of decls) {
    if (seen.has(d.surface)) {
      violations.push({
        kind: 'duplicate',
        surface: d.surface,
        detail: 'declared more than once',
      })
      continue
    }
    seen.add(d.surface)
    violations.push(...durationViolations(d))
    const unsafe = d.channels.filter((c) => !COMPOSITOR_SAFE_CHANNELS.includes(c))
    if (unsafe.length > 0) {
      violations.push({
        kind: 'channel',
        surface: d.surface,
        detail: `non-compositor channels break the 60 fps bar: ${unsafe.join(', ')}`,
      })
    }
    if (!d.interruptible) {
      violations.push({
        kind: 'interruptibility',
        surface: d.surface,
        detail: 'interactive motion must be interruptible mid-flight',
      })
    }
    const missing = INTERACTION_STATES.filter((s) => !d.states.includes(s))
    if (missing.length > 0) {
      violations.push({
        kind: 'state-coverage',
        surface: d.surface,
        detail: `states not covered by the review: ${missing.join(', ')}`,
      })
    }
    if (d.reducedFallback === 'none') {
      violations.push({
        kind: 'reduced-motion',
        surface: d.surface,
        detail: 'no reduced-motion fallback declared (M31 end-state jump is the floor)',
      })
    }
  }
  return violations
}

export interface MotionChecklistRow {
  surface: string
  presets: readonly MotionPresetName[]
  /** Effective durations (ms) of the preset family, in declaration order. */
  durationsMs: readonly number[]
  states: readonly InteractionState[]
  reducedFallback: ReducedFallback
  /** 'ok' when the audit finds nothing; otherwise the violation kinds. */
  verdict: 'ok' | MotionViolationKind
}

/** The before/after checklist rows — the artifact docs/motion-audit.md renders. */
export function motionAuditChecklist(decls: readonly MotionInteraction[]): MotionChecklistRow[] {
  const violations = auditMotionInteractions(decls)
  const bySurface = new Map<string, MotionViolationKind[]>()
  for (const v of violations) {
    const list = bySurface.get(v.surface) ?? []
    list.push(v.kind)
    bySurface.set(v.surface, list)
  }
  return decls.map((d) => {
    const kinds = bySurface.get(d.surface)
    return {
      surface: d.surface,
      presets: d.presets,
      durationsMs: d.presets.map((p) => {
        const spec = MOTION_PRESETS[p]
        return spec ? presetDurationMs(spec) : Number.NaN
      }),
      states: d.states,
      reducedFallback: d.reducedFallback,
      verdict: kinds && kinds.length > 0 ? kinds[0] : 'ok',
    }
  })
}

/**
 * The per-preset reduced-motion table. Every M32 preset falls back to the
 * M31 end-state jump: `waapi.ts` applies the final values as inline
 * styles and resolves immediately, so reduced-motion users get the same
 * end state with zero animation. Recorded per preset so the checklist can
 * verify the fallback column is never 'none'.
 */
const REDUCED_FALLBACKS: Readonly<Record<MotionPresetName, ReducedFallbackKind>> = {
  press: 'instant',
  release: 'instant',
  enter: 'instant',
  exit: 'instant',
  slide: 'instant',
  shake: 'instant',
}

/** The declared reduced-motion fallback for a preset (never 'none'). */
export function reducedMotionFallback(preset: MotionPresetName): {
  preset: MotionPresetName
  kind: ReducedFallbackKind
} {
  return { preset, kind: REDUCED_FALLBACKS[preset] }
}

/**
 * The shipped interaction registry — the M181 audit inventory. One entry
 * per preset-form call site, grounded in the source files (the
 * `surface` names echo the element roles there, not aspirational UI):
 *
 * - `palette/dock.ts` — the dock button presses/releases on pointer
 *   events and reveals on mount/plate-observe;
 * - `onboarding.ts` — the overlay exits, the step body enters, the chip,
 *   folder, cheat-sheet and next buttons press;
 * - `code-save.ts` — the drawer enters (open) and exits (close), the
 *   trigger/chip/save-button press, the path field shakes on invalid
 *   input;
 * - `boot.ts` — the reload notice enters.
 */
export const MOTION_INTERACTIONS: readonly MotionInteraction[] = [
  {
    surface: 'palette.dock-button',
    presets: ['press', 'release'],
    states: INTERACTION_STATES,
    channels: ['opacity', 'transform'],
    interruptible: true,
    reducedFallback: 'instant',
  },
  {
    surface: 'palette.dock-reveal',
    presets: ['enter'],
    states: INTERACTION_STATES,
    channels: ['opacity', 'transform'],
    interruptible: true,
    reducedFallback: 'instant',
  },
  {
    surface: 'onboarding.overlay',
    presets: ['exit'],
    states: INTERACTION_STATES,
    channels: ['opacity', 'transform'],
    interruptible: true,
    reducedFallback: 'instant',
  },
  {
    surface: 'onboarding.step-body',
    presets: ['enter'],
    states: INTERACTION_STATES,
    channels: ['opacity', 'transform'],
    interruptible: true,
    reducedFallback: 'instant',
  },
  {
    surface: 'onboarding.chip',
    presets: ['press'],
    states: INTERACTION_STATES,
    channels: ['opacity', 'transform'],
    interruptible: true,
    reducedFallback: 'instant',
  },
  {
    surface: 'onboarding.folder-button',
    presets: ['press'],
    states: INTERACTION_STATES,
    channels: ['opacity', 'transform'],
    interruptible: true,
    reducedFallback: 'instant',
  },
  {
    surface: 'onboarding.cheat-button',
    presets: ['press'],
    states: INTERACTION_STATES,
    channels: ['opacity', 'transform'],
    interruptible: true,
    reducedFallback: 'instant',
  },
  {
    surface: 'onboarding.next-button',
    presets: ['press'],
    states: INTERACTION_STATES,
    channels: ['opacity', 'transform'],
    interruptible: true,
    reducedFallback: 'instant',
  },
  {
    surface: 'code-save.drawer',
    presets: ['enter', 'exit'],
    states: INTERACTION_STATES,
    channels: ['opacity', 'transform'],
    interruptible: true,
    reducedFallback: 'instant',
  },
  {
    surface: 'code-save.trigger',
    presets: ['press'],
    states: INTERACTION_STATES,
    channels: ['opacity', 'transform'],
    interruptible: true,
    reducedFallback: 'instant',
  },
  {
    surface: 'code-save.chip',
    presets: ['press'],
    states: INTERACTION_STATES,
    channels: ['opacity', 'transform'],
    interruptible: true,
    reducedFallback: 'instant',
  },
  {
    surface: 'code-save.save-button',
    presets: ['press'],
    states: INTERACTION_STATES,
    channels: ['opacity', 'transform'],
    interruptible: true,
    reducedFallback: 'instant',
  },
  {
    surface: 'code-save.path-field',
    presets: ['shake'],
    states: INTERACTION_STATES,
    channels: ['transform'],
    interruptible: true,
    reducedFallback: 'instant',
  },
  {
    surface: 'boot.reload-notice',
    presets: ['enter'],
    states: INTERACTION_STATES,
    channels: ['opacity', 'transform'],
    interruptible: true,
    reducedFallback: 'instant',
  },
]
