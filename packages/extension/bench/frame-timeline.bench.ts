/**
 * M180 (milestones/M180.md) bench — the frame-timeline verdict math's own
 * cost.
 *
 * M180.md acceptance criteria pinned here (quoted verbatim):
 *   "No visible flicker in recorded timelines (frame analysis)." (AC 2) /
 *   "Scroll position stable." (AC 3) — the frame-by-frame diff
 *   (analyzeFrameTimeline + evaluateFrameTimeline) runs in Node over the
 *   recorded timelines the M27 page-scenario runner writes
 *   (docs/perf-lab/timelines/, the stream-5k-tokens/scroll-60s
 *   vexelFlickerFrames + vexelScrollJumps budget rows), so the diff's
 *   own cost must stay noise against a 60 fps capture cadence: the
 *   analyzer over a 600-frame streaming-shaped timeline (the scroll-60s
 *   full-duration shape) ≤ 5 ms p95 (~3× headroom on the measured
 *   1.645 ms, the perf-budgets bump policy).
 *
 * The fixture is the recorded-timeline shape: a growing data-vexel-ui
 * surface set (a streaming wave's toolbars mounting one by one) plus a
 * wheel-attributed scroll window (the user reading), no cap.
 */
import { performance } from 'node:perf_hooks'
import {
  analyzeFrameTimeline,
  evaluateFrameTimeline,
  type FrameTimelineSample,
} from '../src/features/frame-timeline.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]!
}

/** 600 frames: surfaces mount one per ~10 frames, wheel scrolling mid-run. */
function buildStreamingTimeline(): FrameTimelineSample[] {
  const frames: FrameTimelineSample[] = []
  const surfaces: string[] = []
  for (let i = 0; i < 600; i += 1) {
    if (i % 10 === 0 && surfaces.length < 40) {
      surfaces.push('0/2/' + (surfaces.length * 2 + 1))
    }
    const userScroll = i >= 300 && i < 400
    frames.push({
      tMs: i * 16,
      surfaceKeys: [...surfaces],
      // The wheel window moves the page 12 px per frame; the position
      // carries through after the window (no post-wheel reset — a reset
      // IS the AC 3 defect this analyzer exists to catch).
      scrollY: i < 300 ? 0 : i < 400 ? (i - 300) * 12 : (400 - 300) * 12 - 12,
      userScroll,
    })
  }
  return frames
}

const timeline = buildStreamingTimeline()
const timings: number[] = []
for (let i = 0; i < 200; i += 1) {
  const t0 = performance.now()
  const analysis = analyzeFrameTimeline(timeline)
  const verdict = evaluateFrameTimeline(analysis)
  timings.push(performance.now() - t0)
  if (verdict.flickerCount !== 0 || verdict.scrollJumpCount !== 0) {
    throw new Error(
      'fixture timeline must be clean (wheel-attributed scrolling, monotonic mounts), got ' +
        verdict.failures.join('; ')
    )
  }
}
timings.sort((a, b) => a - b)
const analyzerP95 = percentile(timings, 95)
console.log('frame-timeline analyzer p95: ' + analyzerP95.toFixed(4) + 'ms (budget 5ms)')
if (analyzerP95 > 5) {
  throw new Error('analyzer p95 ' + analyzerP95.toFixed(4) + 'ms over the 5ms budget')
}
