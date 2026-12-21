/**
 * M180 (milestones/M180.md) — Streaming UX: zero layout shift and
 * render-ahead. The two acceptance criteria still unproven by an
 * executable artifact, quoted verbatim:
 *
 *   - "No visible flicker in recorded timelines (frame analysis)." (AC 2)
 *   - "Scroll position stable." (AC 3)
 *
 * The M180 scope row "Visual regression of timelines." and its test plan
 * ("Frame-by-frame diff tests. CLS measurement. Browser tests.") assign
 * the deliverable noun: recorded frame timelines (docs/perf-lab/timelines/,
 * written by the M27 page runner over the REAL browser) whose
 * frame-by-frame diff turns surface presence churn (flicker) and
 * unexplained scroll movement (scroll jumps) into AC-named verdicts. CLS
 * (AC 1) is already enforced by the stream-5k-tokens vexelCls budget row
 * (stream-stability.ts).
 *
 * This suite pins the shared verdict math: analyzeFrameTimeline is
 * deterministic over recorded samples (hand-built timelines, no fake
 * timers — the in-page sampler is browser-bound glue riding the real
 * rAF/wheel seams under xvfb/CI, the same split as the M177 startup
 * ledger and the M179 scroll spans).
 */
import { describe, expect, it } from 'vitest'
import {
  FLICKER_GAP_FRAMES,
  SCROLL_JUMP_MIN_PX,
  TIMELINE_FLICKER_BUDGET,
  TIMELINE_MAX_FRAMES,
  TIMELINE_SCROLL_JUMP_BUDGET,
  USER_SCROLL_WINDOW_MS,
  analyzeFrameTimeline,
  evaluateFrameTimeline,
  type FrameTimelineSample,
} from '../../src/features/frame-timeline'

describe('M180 frame-timeline constants (the plan lines)', () => {
  it('pins both AC budgets at zero', () => {
    expect(TIMELINE_FLICKER_BUDGET).toBe(0)
    expect(TIMELINE_SCROLL_JUMP_BUDGET).toBe(0)
  })
  it('pins the recording bounds and thresholds', () => {
    expect(TIMELINE_MAX_FRAMES).toBe(5000)
    expect(SCROLL_JUMP_MIN_PX).toBe(2)
    expect(USER_SCROLL_WINDOW_MS).toBe(250)
    expect(FLICKER_GAP_FRAMES).toBe(10)
  })
})

describe('M180 frame-by-frame diff — flicker (AC 2)', () => {
  it('a clean growing surface set flickers nothing', () => {
    const analysis = analyzeFrameTimeline([
      { tMs: 0, surfaceKeys: ['0/2/1'], scrollY: 0, userScroll: false },
      { tMs: 16, surfaceKeys: ['0/2/1', '0/2/3'], scrollY: 0, userScroll: false },
      { tMs: 32, surfaceKeys: ['0/2/1', '0/2/3', '0/2/5'], scrollY: 0, userScroll: false },
    ])
    expect(analysis.flickerEvents).toEqual([])
    expect(analysis.frameCount).toBe(3)
    expect(analysis.durationMs).toBe(32)
    expect(analysis.capped).toBe(false)
  })

  it('present → absent → present within the gap is a flicker event', () => {
    const analysis = analyzeFrameTimeline([
      { tMs: 0, surfaceKeys: ['0/2/1'], scrollY: 0, userScroll: false },
      { tMs: 16, surfaceKeys: ['0/2/1'], scrollY: 0, userScroll: false },
      { tMs: 32, surfaceKeys: [], scrollY: 0, userScroll: false },
      { tMs: 48, surfaceKeys: [], scrollY: 0, userScroll: false },
      { tMs: 64, surfaceKeys: ['0/2/1'], scrollY: 0, userScroll: false },
    ])
    expect(analysis.flickerEvents).toEqual([
      { key: '0/2/1', presentFrame: 2, reappearedFrame: 4, gapFrames: 1 },
    ])
  })

  it('a re-mount beyond the gap is a legitimate mount, not flicker', () => {
    const samples: FrameTimelineSample[] = [
      { tMs: 0, surfaceKeys: ['0/2/1'], scrollY: 0, userScroll: false },
    ]
    for (let i = 1; i <= FLICKER_GAP_FRAMES + 2; i += 1) {
      samples.push({
        tMs: i * 16,
        surfaceKeys: i > FLICKER_GAP_FRAMES + 1 ? ['0/2/1'] : [],
        scrollY: 0,
        userScroll: false,
      })
    }
    expect(analyzeFrameTimeline(samples).flickerEvents).toEqual([])
  })

  it('a permanent removal never flickers', () => {
    expect(
      analyzeFrameTimeline([
        { tMs: 0, surfaceKeys: ['0/2/1'], scrollY: 0, userScroll: false },
        { tMs: 16, surfaceKeys: [], scrollY: 0, userScroll: false },
        { tMs: 32, surfaceKeys: [], scrollY: 0, userScroll: false },
      ]).flickerEvents
    ).toEqual([])
  })

  it('an empty timeline analyzes to zero frames and zero events', () => {
    const analysis = analyzeFrameTimeline([])
    expect(analysis.frameCount).toBe(0)
    expect(analysis.durationMs).toBe(0)
    expect(analysis.flickerEvents).toEqual([])
    expect(analysis.scrollJumps).toEqual([])
  })

  it('the sampler cap rides through the analysis honestly', () => {
    const analysis = analyzeFrameTimeline(
      [{ tMs: 0, surfaceKeys: [], scrollY: 0, userScroll: false }],
      { capped: true }
    )
    expect(analysis.capped).toBe(true)
  })
})

describe('M180 frame-by-frame diff — scroll stability (AC 3)', () => {
  it('a scroll reset without user input is a scroll jump', () => {
    const analysis = analyzeFrameTimeline([
      { tMs: 0, surfaceKeys: [], scrollY: 480, userScroll: false },
      { tMs: 16, surfaceKeys: [], scrollY: 480, userScroll: false },
      { tMs: 32, surfaceKeys: [], scrollY: 0, userScroll: false },
    ])
    expect(analysis.scrollJumps).toEqual([
      { frame: 2, fromPx: 480, toPx: 0, deltaPx: -480, msSinceUserScroll: null },
    ])
  })

  it('wheel-attributed movement is not a jump', () => {
    expect(
      analyzeFrameTimeline([
        { tMs: 0, surfaceKeys: [], scrollY: 0, userScroll: false },
        { tMs: 16, surfaceKeys: [], scrollY: 800, userScroll: true },
        { tMs: 32, surfaceKeys: [], scrollY: 1600, userScroll: true },
      ]).scrollJumps
    ).toEqual([])
  })

  it('sub-threshold drift below SCROLL_JUMP_MIN_PX is noise, not a jump', () => {
    expect(
      analyzeFrameTimeline([
        { tMs: 0, surfaceKeys: [], scrollY: 100, userScroll: false },
        { tMs: 16, surfaceKeys: [], scrollY: 101, userScroll: false },
      ]).scrollJumps
    ).toEqual([])
  })

  it('a jump after an earlier wheel reports the wheel age', () => {
    const analysis = analyzeFrameTimeline([
      { tMs: 0, surfaceKeys: [], scrollY: 0, userScroll: false },
      { tMs: 16, surfaceKeys: [], scrollY: 500, userScroll: true },
      { tMs: 1000, surfaceKeys: [], scrollY: 0, userScroll: false },
    ])
    expect(analysis.scrollJumps).toEqual([
      { frame: 2, fromPx: 500, toPx: 0, deltaPx: -500, msSinceUserScroll: 984 },
    ])
  })
})

describe('M180 evaluateFrameTimeline — the AC-named verdicts', () => {
  it('a clean timeline passes both ACs', () => {
    const verdict = evaluateFrameTimeline(
      analyzeFrameTimeline([
        { tMs: 0, surfaceKeys: ['0/2/1'], scrollY: 0, userScroll: false },
        { tMs: 16, surfaceKeys: ['0/2/1'], scrollY: 0, userScroll: false },
      ])
    )
    expect(verdict.ok).toBe(true)
    expect(verdict.failures).toEqual([])
    expect(verdict.flickerCount).toBe(0)
    expect(verdict.scrollJumpCount).toBe(0)
  })

  it('a flicker breach names AC 2 verbatim', () => {
    const verdict = evaluateFrameTimeline(
      analyzeFrameTimeline([
        { tMs: 0, surfaceKeys: ['0/2/1'], scrollY: 0, userScroll: false },
        { tMs: 16, surfaceKeys: [], scrollY: 0, userScroll: false },
        { tMs: 32, surfaceKeys: ['0/2/1'], scrollY: 0, userScroll: false },
      ])
    )
    expect(verdict.ok).toBe(false)
    expect(verdict.flickerCount).toBe(1)
    expect(verdict.failures[0]).toContain(
      'No visible flicker in recorded timelines (frame analysis).'
    )
  })

  it('a scroll breach names AC 3 verbatim', () => {
    const verdict = evaluateFrameTimeline(
      analyzeFrameTimeline([
        { tMs: 0, surfaceKeys: [], scrollY: 480, userScroll: false },
        { tMs: 16, surfaceKeys: [], scrollY: 0, userScroll: false },
      ])
    )
    expect(verdict.ok).toBe(false)
    expect(verdict.scrollJumpCount).toBe(1)
    expect(verdict.failures[0]).toContain('Scroll position stable.')
  })
})
