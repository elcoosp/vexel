/**
 * M11 (milestones/M11.md) — the Web Animations helper.
 *
 * M11.md scope line pinned here (quoted verbatim):
 *   "Replace `franc-min` (language-ID for prose detection in repair) with a
 *   targeted heuristic or lazy-load it only when the ambiguity branch is
 *   reached; evaluate `marked` → minimal Markdown renderer for the preview;
 *   replace `motion` with Web Animations helpers (see M32)."
 *
 * `motion` (an ~90 kB dependency in the content bundle) was used for exactly
 * one shape: `animate(el, {opacity, x, y, scale, width, height, rotate}, {
 * duration | spring })`. This module implements that shape directly on
 * `element.animate()` (WAAPI, composited off the main thread in real
 * browsers):
 * - tween options (`duration` in seconds, optional cubic-bezier `ease`)
 *   map to keyframe interpolation;
 * - spring options (`type: 'spring'`, `stiffness`, `damping`, `mass`) are
 *   solved analytically (underdamped, critically damped and overdamped
 *   cases) and sampled into evenly spaced keyframes with `linear` easing —
 *   no `linear()` easing-function support required, identical behavior on
 *   Chromium and Firefox;
 * - a target-only value animates FROM the element's current computed state
 *   (parsed from `getComputedStyle`), so re-animating an element mid-flight
 *   composes instead of snapping;
 * - `finished` resolves on completion and on cancellation (a new animation
 *   on the same element cancels the previous one, like motion does);
 * - DOMs without WAAPI (linkedom/happy-dom test fixtures) degrade to an
 *   immediately-resolved animation — the same contract the features' tests
 *   relied on with motion's JS fallback engine.
 *
 * M32 (milestones/M32.md) adds the preset form on top: `animate(el,
 * keyframes, { preset })` resolves durations/easings from the six
 * `@vexel/ui` motion presets (the inventoried tap/release/enter/exit/
 * slide/shake shapes) instead of hand-rolled per-call-site values. The
 * preset form is compositor-only by construction — `width`/`height`
 * keyframes (layout properties) throw under a preset; the raw options
 * form keeps them for the one content-sized surface (palette popover
 * height). The spring solver lives in `@vexel/ui/motion` now (single
 * source with the token layer); this module re-exports the two functions
 * its own tests and call sites reference.
 */
import {
  MOTION_PRESETS,
  presetDurationMs,
  springProgress,
  springSettleSeconds,
  type MotionPresetName,
} from '@vexel/ui/motion'

export { springProgress, springSettleSeconds }

/** A keyframe value: an absolute target (number or px string), or an explicit [from, to] pair. */
type WaapiKeyframeValue = number | string | readonly (number | string)[]

/** Animation keys the features actually use (M11: audit of all call sites). */
export interface WaapiKeyframes {
  opacity?: WaapiKeyframeValue
  x?: WaapiKeyframeValue
  y?: WaapiKeyframeValue
  scale?: WaapiKeyframeValue
  width?: WaapiKeyframeValue
  height?: WaapiKeyframeValue
  rotate?: WaapiKeyframeValue
}

export interface WaapiOptions {
  /** Named M32 motion preset (resolves duration/easing from @vexel/ui). */
  preset?: MotionPresetName
  /** Tween duration in seconds (motion semantics). */
  duration?: number
  /** Cubic-bezier control points, motion array form. */
  ease?: readonly [number, number, number, number]
  /** Spring configuration (motion semantics; duration is derived). */
  type?: 'spring'
  stiffness?: number
  damping?: number
  mass?: number
}

export interface WaapiAnimation {
  finished: Promise<void>
}

interface ComputedPose {
  opacity: number
  x: number
  y: number
  scale: number
  rotate: number
  width: number | null
  height: number | null
}

/** `matrix(a, b, c, d, e, f)` → { x: e, y: f, scale: a } (uniform scale). */
function parsePose(el: Element): ComputedPose {
  let opacity = 1
  let x = 0
  let y = 0
  let scale = 1
  let rotate = 0
  let width: number | null = null
  let height: number | null = null
  if (typeof getComputedStyle === 'function') {
    const cs = getComputedStyle(el)
    const op = Number.parseFloat(cs.opacity ?? '')
    if (Number.isFinite(op)) opacity = op
    const m =
      /matrix\(([-\d.eE]+),\s*([-\d.eE]+),\s*([-\d.eE]+),\s*([-\d.eE]+),\s*([-\d.eE]+),\s*([-\d.eE]+)\)/.exec(
        cs.transform ?? ''
      )
    if (m) {
      x = Number.parseFloat(m[5] ?? '0')
      y = Number.parseFloat(m[6] ?? '0')
      scale = Number.parseFloat(m[1] ?? '1') || 1
    }
    const w = Number.parseFloat(cs.width ?? '')
    if (Number.isFinite(w)) width = w
    const h = Number.parseFloat(cs.height ?? '')
    if (Number.isFinite(h)) height = h
  }
  return { opacity, x, y, scale, rotate, width, height }
}

/** `'123px'` → 123; `12` → 12; unparseable (`auto`) → the current value. */
function toNumber(value: number | string, current: number): number {
  if (typeof value === 'number') return value
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : current
}

function unwrap(
  value: WaapiKeyframeValue | undefined,
  current: number
): {
  from: number
  to: number
} | null {
  if (value === undefined) return null
  if (typeof value !== 'number' && typeof value !== 'string') {
    // The [from, to] tuple form (readonly arrays are not narrowed by
    // Array.isArray).
    const pair = value as readonly (number | string)[]
    return {
      from: toNumber(pair[0] ?? current, current),
      to: toNumber(pair[1] ?? current, current),
    }
  }
  return { from: current, to: toNumber(value, current) }
}

const SAMPLES = 24

function transformString(pose: ComputedPose): string {
  const parts = [`translate(${pose.x}px, ${pose.y}px)`, `scale(${pose.scale})`]
  if (pose.rotate !== 0) parts.push(`rotate(${pose.rotate}deg)`)
  return parts.join(' ')
}

/** A new animation on the same element cancels the previous one (motion parity). */
const active = new WeakMap<object, { cancel?: () => void }>()

/**
 * M31 (milestones/M31.md) — the global reduced-motion switch: "Reduced-
 * motion: global switch disables springs and large transforms." The OS
 * media query is the source; an injectable override exists for tests and a
 * future settings surface. With reduced motion on, `animate` never
 * programs a WAAPI animation — it applies the final keyframe values as
 * inline styles and resolves immediately (end-state semantics preserved).
 */
let reducedMotionOverride: boolean | null = null

/** Force the reduced-motion decision (null = follow the OS media query). */
export function setReducedMotionOverride(enabled: boolean | null): void {
  reducedMotionOverride = enabled
}

/** Whether motion should be suppressed right now. */
export function prefersReducedMotion(): boolean {
  if (reducedMotionOverride !== null) return reducedMotionOverride
  try {
    if (typeof matchMedia === 'function') {
      return matchMedia('(prefers-reduced-motion: reduce)').matches === true
    }
  } catch {
    // Matched conservatively below: no media query = motion allowed.
  }
  return false
}

/**
 * The motion-compatible entry point used by every feature that previously
 * imported `animate` from `motion` (toast, onboarding, code-save,
 * thread-tools, palette, boot). Returns `{ finished }`.
 */
export function animate(
  el: Element,
  keyframes: WaapiKeyframes,
  options: WaapiOptions = {}
): WaapiAnimation {
  const play = (el as { animate?: unknown }).animate
  if (typeof play !== 'function') {
    // Test DOMs (linkedom/happy-dom) have no WAAPI: resolve immediately,
    // matching the end-state semantics the features assert on.
    return { finished: Promise.resolve() }
  }

  if (prefersReducedMotion()) {
    // Jump to the end state: final values applied as inline styles, no
    // animation programmed, `finished` resolves immediately.
    const pose = parsePose(el)
    const opacity = unwrap(keyframes.opacity, pose.opacity)
    const x = unwrap(keyframes.x, pose.x)
    const y = unwrap(keyframes.y, pose.y)
    const scale = unwrap(keyframes.scale, pose.scale)
    const rotate = unwrap(keyframes.rotate, pose.rotate)
    const width = unwrap(keyframes.width, pose.width ?? 0)
    const height = unwrap(keyframes.height, pose.height ?? 0)
    const style = (el as unknown as { style: Record<string, string> }).style
    if (opacity) style.opacity = String(opacity.to)
    if (width) style.width = `${width.to}px`
    if (height) style.height = `${height.to}px`
    if (x !== null || y !== null || scale !== null || rotate !== null) {
      style.transform = transformString({
        opacity: 0,
        x: x ? x.to : pose.x,
        y: y ? y.to : pose.y,
        scale: scale ? scale.to : pose.scale,
        rotate: rotate ? rotate.to : pose.rotate,
        width: null,
        height: null,
      })
    }
    return { finished: Promise.resolve() }
  }

  const pose = parsePose(el)
  const opacity = unwrap(keyframes.opacity, pose.opacity)
  const x = unwrap(keyframes.x, pose.x)
  const y = unwrap(keyframes.y, pose.y)
  const scale = unwrap(keyframes.scale, pose.scale)
  const rotate = unwrap(keyframes.rotate, pose.rotate)
  const width = unwrap(keyframes.width, pose.width ?? 0)
  const height = unwrap(keyframes.height, pose.height ?? 0)
  const needsTransform = x !== null || y !== null || scale !== null || rotate !== null

  // M32: the preset form resolves duration/easing from the @vexel/ui token
  // layer and is compositor-only by construction — layout properties are a
  // raw-form capability (one content-sized surface uses it deliberately).
  const preset = options.preset ? MOTION_PRESETS[options.preset] : null
  if (preset && (keyframes.width !== undefined || keyframes.height !== undefined)) {
    throw new Error(
      'waapi: preset form is compositor-only — width/height keyframes need the raw options form'
    )
  }
  const isSpring = preset ? preset.kind === 'spring' : options.type === 'spring'
  const spring =
    preset && preset.kind === 'spring'
      ? { ...preset.spring }
      : {
          stiffness: options.stiffness ?? 100,
          damping: options.damping ?? 10,
          mass: options.mass ?? 1,
        }
  const durationMs = preset
    ? presetDurationMs(preset)
    : isSpring
      ? Math.round(
          Math.min(
            1000,
            Math.max(150, springSettleSeconds(spring.stiffness, spring.damping, spring.mass) * 1000)
          )
        )
      : Math.round((options.duration ?? 0.3) * 1000)
  const ease = preset && preset.kind === 'tween' ? preset.ease : options.ease

  // Sampled progress: linear easing over the solved curve = the spring.
  const progress = (p: number): number => {
    if (!isSpring) return p
    return springProgress((durationMs / 1000) * p, spring.stiffness, spring.damping, spring.mass)
  }

  const lerp = (t: { from: number; to: number }, s: number): number => t.from + (t.to - t.from) * s

  const frames: Array<Record<string, string | number>> = []
  for (let i = 0; i < SAMPLES; i++) {
    const p = i / (SAMPLES - 1)
    const s = progress(p)
    const frame: Record<string, string | number> = {}
    if (opacity) frame.opacity = lerp(opacity, s)
    if (width) frame.width = `${lerp(width, s)}px`
    if (height) frame.height = `${lerp(height, s)}px`
    if (needsTransform) {
      frame.transform = transformString({
        opacity: 0,
        x: x ? lerp(x, s) : pose.x,
        y: y ? lerp(y, s) : pose.y,
        scale: scale ? lerp(scale, s) : pose.scale,
        rotate: rotate ? lerp(rotate, s) : pose.rotate,
        width: null,
        height: null,
      })
    }
    frame.offset = p
    frames.push(frame)
  }

  const easing = isSpring ? 'linear' : ease ? `cubic-bezier(${ease.join(', ')})` : 'ease-out'

  const animation = (
    el as {
      animate: (
        frames: Array<Record<string, string | number>>,
        opts: Record<string, unknown>
      ) => { finished?: Promise<unknown>; cancel?: () => void }
    }
  ).animate(frames, {
    duration: durationMs,
    easing,
    fill: 'both',
  })

  const previous = active.get(el)
  previous?.cancel?.()
  active.set(el, animation)

  return {
    finished: Promise.resolve(animation.finished)
      .then(() => undefined)
      .catch(() => undefined),
  }
}
