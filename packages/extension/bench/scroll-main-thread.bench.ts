/**
 * M179 (milestones/M179.md) bench — the scroll main-thread seam's own cost.
 *
 * M179.md acceptance criterion pinned here (quoted verbatim):
 *   "No main-thread task > 16 ms from Vexel during scroll." — the
 *   attribution spans (`withScrollSpan`) ride the scroll hot path (the
 *   highlight window paint, the palette's open re-render, the save
 *   drawer's reposition), so the seam's own overhead must stay noise
 *   against the 16 ms budget; the measured half rides the M27
 *   page-scenario runner (scroll-60s `vexelMainThreadMaxMs`, pinned in
 *   perf-budgets.json), this bench pins the structural half: the scribe's
 *   per-span cost and the evaluator's verdict math.
 *
 * Budgets carry measured-run headroom (perf-budgets.json bumpPolicy):
 * the scribe round trip (clock + emit) <= 0.05 ms p95 with a capture
 * emit (the real default emit adds one performance.measure), and the
 * evaluator over a 500-span scroll window <= 0.1 ms p95.
 */
import { performance } from 'node:perf_hooks'
import {
  evaluateScrollMainThread,
  withScrollSpan,
  type ScrollMainThreadSpan,
} from '../src/features/scroll-main-thread.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]!
}

const noopEmit = (): void => undefined
const noopNow = (): number => 0

// 1. The scribe overhead: bracketing a trivial handler through the
//    capture-emit port (the page seam's shape — clock in, sync work, emit).
//    The default emit lands one performance.measure per span on the real
//    timeline; one default-emit call sanity-checks that path, then the
//    loop keeps the timeline out of the measurement.
withScrollSpan('bench-default-emit-sanity', () => undefined)

const scribeTimings: number[] = []
for (let i = 0; i < 1000; i++) {
  const t0 = performance.now()
  withScrollSpan(
    'bench-scribe',
    () => {
      // The smallest real seam work: a bounded read + a style write.
      noopNow()
    },
    { now: noopNow, emit: noopEmit }
  )
  scribeTimings.push(performance.now() - t0)
}
scribeTimings.sort((a, b) => a - b)
const scribeP95 = percentile(scribeTimings, 95)
console.log('scroll-main-thread scribe p95: ' + scribeP95.toFixed(4) + 'ms (budget 0.05ms)')
if (scribeP95 > 0.05) {
  throw new Error('scribe overhead p95 ' + scribeP95.toFixed(4) + 'ms over the 0.05ms budget')
}

// 2. The verdict math over a realistic scroll window: 500 spans (60 s of
//    scroll events across the three seams), one over budget.
const spans: ScrollMainThreadSpan[] = []
for (let i = 0; i < 500; i++) {
  spans.push({
    name: 'vexel-scroll:highlight-window-paint',
    startMs: i * 20,
    durationMs: i === 499 ? 18 : 0.4,
  })
}
const evalTimings: number[] = []
let verdict = evaluateScrollMainThread(spans)
for (let i = 0; i < 500; i++) {
  const t0 = performance.now()
  verdict = evaluateScrollMainThread(spans)
  evalTimings.push(performance.now() - t0)
}
evalTimings.sort((a, b) => a - b)
const evalP95 = percentile(evalTimings, 95)
console.log(
  'scroll-main-thread evaluator p95 (500 spans): ' + evalP95.toFixed(4) + 'ms (budget 0.1ms)'
)
if (evalP95 > 0.1) {
  throw new Error('evaluator p95 ' + evalP95.toFixed(4) + 'ms over the 0.1ms budget')
}

// 3. Verdict sanity: the over-budget window must fail with the AC line,
//    and the clean window must pass.
if (verdict.ok || verdict.overBudget.length !== 1) {
  throw new Error('verdict sanity failed: the 18ms span must fail the gate')
}
const clean = evaluateScrollMainThread(spans.slice(0, 499))
if (!clean.ok) throw new Error('verdict sanity failed: the clean window must pass')
console.log('scroll-main-thread bench: all budget assertions green')
