/**
 * M180 (milestones/M180.md) — Streaming UX: zero layout shift and
 * render-ahead. The visual-regression-of-timelines half: the frame
 * sample shape + the frame-by-frame diff analyzer whose verdicts prove
 * the two acceptance criteria the CLS row alone cannot, quoted verbatim:
 *
 *   - "No visible flicker in recorded timelines (frame analysis)." (AC 2)
 *   - "Scroll position stable." (AC 3)
 *
 * Design:
 * - The RECORDING half is browser-bound glue and lives in the M27 page
 *   runner's init script (test/perf/run-scenarios.ts, the
 *   INSTALL_METRICS precedent): per animation frame it observes the
 *   sorted position-path keys of the page's data-vexel-ui wrappers, the
 *   scroll offset, and whether a REAL wheel event fell inside the
 *   USER_SCROLL_WINDOW_MS — no host content, no timers of its own. This
 *   module owns everything deterministic: the sample type, the bounds,
 *   the frame-by-frame diff (analyzeFrameTimeline) and the AC-named
 *   verdict (evaluateFrameTimeline) — the unit suite and the runner
 *   share ONE verdict math (the evaluateStreamCls /
 *   evaluateScrollMainThread precedent).
 * - Flicker is presence churn, not style churn: a surface key that is
 *   PRESENT, absent for ≤ FLICKER_GAP_FRAMES frames, then PRESENT again
 *   is a flicker event (the "remove → re-add" dance the RenderAheadBuffer
 *   and the reservation swap exist to prevent). A key that stays gone is
 *   a legitimate teardown; a re-mount after the gap is a legitimate
 *   mount. Fixture hosts are stable, so any data-vexel-ui churn in a
 *   recorded fixture timeline is Vexel's to explain.
 * - Scroll stability: any |ΔscrollY| ≥ SCROLL_JUMP_MIN_PX between
 *   consecutive frames with NO user wheel inside the window is a scroll
 *   jump — content growth, repair commits and enhancement swaps must
 *   never move the reading position on their own (the M59/M180 anchoring
 *   discipline). Wheel-attributed deltas are the user reading, not a
 *   defect; the runner drives real wheels, so the window contract holds.
 * - The timeline is bounded (TIMELINE_MAX_FRAMES): the in-page sampler
 *   stops at the cap and reports it; analyzeFrameTimeline carries the
 *   honest truncation flag through — never a silent one.
 */

// ---------------------------------------------------------------------------
// Constants (the plan lines)
// ---------------------------------------------------------------------------

/** M180 AC 2: "No visible flicker in recorded timelines (frame analysis)." */
export const TIMELINE_FLICKER_BUDGET = 0
/** M180 AC 3: "Scroll position stable." */
export const TIMELINE_SCROLL_JUMP_BUDGET = 0
/** Recording bound: the sampler stops at the cap and flags it honestly. */
export const TIMELINE_MAX_FRAMES = 5000
/** Below this per-frame scroll delta the movement is sub-pixel noise. */
export const SCROLL_JUMP_MIN_PX = 2
/** A real wheel within this window before a frame attributes its deltas. */
export const USER_SCROLL_WINDOW_MS = 250
/** A surface absent for more than this many frames is unmounted, not flickering. */
export const FLICKER_GAP_FRAMES = 10

// ---------------------------------------------------------------------------
// The sample shape (what the in-page sampler observes per frame)
// ---------------------------------------------------------------------------

/** One observational frame sample (no host content, keys only). */
export interface FrameTimelineSample {
  readonly tMs: number
  /** Sorted position-path keys of the live data-vexel-ui wrappers. */
  readonly surfaceKeys: readonly string[]
  readonly scrollY: number
  /** A real wheel fell inside USER_SCROLL_WINDOW_MS before this frame. */
  readonly userScroll: boolean
}

// ---------------------------------------------------------------------------
// The frame-by-frame diff (the analyzer)
// ---------------------------------------------------------------------------

/** One remove → re-add churn of the same surface position. */
export interface FrameFlickerEvent {
  readonly key: string
  /** The frame index where the key disappeared. */
  readonly presentFrame: number
  /** The frame index where the key returned. */
  readonly reappearedFrame: number
  /** The full frames strictly between disappearance and reappearance. */
  readonly gapFrames: number
}

/** One unexplained reading-position move (no user wheel in the window). */
export interface FrameScrollJump {
  readonly frame: number
  readonly fromPx: number
  readonly toPx: number
  readonly deltaPx: number
  /** The age of the last user wheel, or null when none was ever seen. */
  readonly msSinceUserScroll: number | null
}

export interface FrameTimelineAnalysis {
  readonly frameCount: number
  readonly capped: boolean
  readonly durationMs: number
  readonly flickerEvents: readonly FrameFlickerEvent[]
  readonly scrollJumps: readonly FrameScrollJump[]
}

export interface AnalyzeOpts {
  readonly maxGapFrames?: number
  readonly jumpMinPx?: number
  /** The sampler's honest truncation flag (the cap is the sampler's). */
  readonly capped?: boolean
}

/**
 * The frame-by-frame diff over the recorded samples: presence churn per
 * surface key (flicker) and per-frame scroll deltas without user input
 * (jumps). Deterministic, allocation-light, and honest about the cap.
 */
export function analyzeFrameTimeline(
  samples: readonly FrameTimelineSample[],
  opts: AnalyzeOpts = {}
): FrameTimelineAnalysis {
  const maxGapFrames = opts.maxGapFrames ?? FLICKER_GAP_FRAMES
  const jumpMinPx = opts.jumpMinPx ?? SCROLL_JUMP_MIN_PX
  const capped = opts.capped ?? false

  const flickerEvents: FrameFlickerEvent[] = []
  const scrollJumps: FrameScrollJump[] = []
  // key → the frame index where the key was last seen.
  const lastSeen = new Map<string, number>()
  // key → the frame index where the key disappeared and has not returned.
  const missing = new Map<string, number>()
  let lastWheelAt: number | null = null

  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i]!
    const present = new Set(sample.surfaceKeys)

    // Flicker: keys missing in earlier frames that are present again.
    // The absence count INCLUDES the disappearance frame; a reappearance
    // whose absence ran past the gap is a legitimate re-mount (the host
    // rebuilt the card), never a flicker event.
    for (const key of present) {
      const goneAt = missing.get(key)
      if (goneAt !== undefined) {
        missing.delete(key)
        if (i - goneAt <= maxGapFrames) {
          flickerEvents.push({
            key,
            presentFrame: goneAt,
            reappearedFrame: i,
            gapFrames: i - goneAt - 1,
          })
        }
      }
    }

    // Keys still missing: a gap beyond the window is a legitimate
    // teardown; keep tracking only the still-plausible ones.
    for (const [key, goneAt] of missing) {
      if (!present.has(key) && i - goneAt > maxGapFrames) missing.delete(key)
    }

    // Freshly missing keys enter the tracking set.
    for (const key of present) lastSeen.set(key, i)
    const previous = samples[i - 1]
    if (previous !== undefined) {
      for (const key of previous.surfaceKeys) {
        if (!present.has(key) && lastSeen.get(key) === i - 1 && !missing.has(key)) {
          missing.set(key, i)
        }
      }
    }

    // Scroll: wheel-attributed deltas are the user reading; anything
    // else ≥ the threshold moved the reading position on its own.
    if (sample.userScroll) lastWheelAt = sample.tMs
    if (previous !== undefined) {
      const delta = sample.scrollY - previous.scrollY
      if (Math.abs(delta) >= jumpMinPx && !sample.userScroll) {
        scrollJumps.push({
          frame: i,
          fromPx: previous.scrollY,
          toPx: sample.scrollY,
          deltaPx: delta,
          msSinceUserScroll: lastWheelAt === null ? null : sample.tMs - lastWheelAt,
        })
      }
    }
  }

  const first = samples[0]
  const last = samples[samples.length - 1]
  return {
    frameCount: samples.length,
    capped,
    durationMs: first === undefined || last === undefined ? 0 : last.tMs - first.tMs,
    flickerEvents,
    scrollJumps,
  }
}

// ---------------------------------------------------------------------------
// The AC-named verdict (shared by the unit suite and the M27 runner)
// ---------------------------------------------------------------------------

export interface FrameTimelineVerdict {
  readonly ok: boolean
  readonly failures: readonly string[]
  readonly flickerCount: number
  readonly scrollJumpCount: number
}

/**
 * The M180 AC 2 + AC 3 verdict — pure, so the unit suite and the M27
 * page runner share one math (the evaluateStreamCls /
 * evaluateScrollMainThread precedent).
 */
export function evaluateFrameTimeline(analysis: FrameTimelineAnalysis): FrameTimelineVerdict {
  const failures: string[] = []
  if (analysis.flickerEvents.length > TIMELINE_FLICKER_BUDGET) {
    failures.push(
      'frame flicker events ' +
        analysis.flickerEvents.length +
        ' > budget ' +
        TIMELINE_FLICKER_BUDGET +
        ' (M180 AC 2: "No visible flicker in recorded timelines (frame analysis).")'
    )
  }
  if (analysis.scrollJumps.length > TIMELINE_SCROLL_JUMP_BUDGET) {
    failures.push(
      'scroll jumps ' +
        analysis.scrollJumps.length +
        ' > budget ' +
        TIMELINE_SCROLL_JUMP_BUDGET +
        ' (M180 AC 3: "Scroll position stable.")'
    )
  }
  return {
    ok: failures.length === 0,
    failures,
    flickerCount: analysis.flickerEvents.length,
    scrollJumpCount: analysis.scrollJumps.length,
  }
}
