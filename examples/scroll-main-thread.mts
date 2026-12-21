/**
 * M179 example — the scroll main-thread budget: the seam brackets and the
 * 16 ms verdict.
 *
 * Walks the seams milestones/M179.md pinned for the acceptance criterion
 * "No main-thread task > 16 ms from Vexel during scroll." over a simulated
 * scroll window: the scroll-path handlers (the highlight window paint, the
 * palette's open re-render, the save drawer's reposition) bracket their
 * sync work with `withScrollSpan` as `vexel-scroll:*` measures, and
 * `evaluateScrollMainThread` turns the window's spans into the AC-named
 * verdict — the same math the M27 page-scenario runner's scroll-60s gate
 * reads (perf-budgets.json `vexelMainThreadMaxMs`).
 *
 * Run: node examples/scroll-main-thread.mts
 */
import {
  SCROLL_MAIN_THREAD_BUDGET_MS,
  VEXEL_SCROLL_MEASURE_PREFIX,
  evaluateScrollMainThread,
  withScrollSpan,
  type ScrollMainThreadSpan,
} from '../packages/extension/src/features/scroll-main-thread.ts'

// 1. The plan-pinned budget (M179.md §Acceptance criteria, quoted in the
//    module header and in the runner's scroll-60s budget origin).
console.log(
  'budget: no main-thread span from Vexel over ' + SCROLL_MAIN_THREAD_BUDGET_MS + 'ms during scroll'
)
console.log('measure namespace: ' + VEXEL_SCROLL_MEASURE_PREFIX + '* (the runner filters these)')

// 2. A simulated scroll event: the handler brackets its sync work exactly
//    like the real seams do (features/highlight/virtual.ts,
//    features/palette.ts, features/code-save.ts). The captured emitter
//    stands in for the page timeline here.
const window: ScrollMainThreadSpan[] = []
const capture = (name: string, timing: { start: number; duration: number }): void => {
  window.push({ name, startMs: timing.start, durationMs: timing.duration })
}
let clock = 0
const now = (): number => clock
const scrollFrame = (work: () => void, sliceMs: number): void => {
  clock += 8 // the wheel event arrives; the frame begins
  withScrollSpan(
    'highlight-window-paint',
    () => {
      clock += sliceMs
      work()
    },
    { now, emit: capture }
  )
}

// 3. A healthy window: 40 scroll frames of paint work, each a fraction of
//    the frame budget.
for (let i = 0; i < 40; i++) scrollFrame(() => undefined, 1.5)
const clean = evaluateScrollMainThread(window)
console.log(
  'clean window: ' +
    window.length +
    ' spans, worst ' +
    clean.maxSpanMs.toFixed(2) +
    'ms -> ' +
    (clean.ok ? 'ok' : 'OVER: ' + clean.failures.join('; '))
)

// 4. A janky window: one paint slice blows through the frame budget (a
//    300-line unvirtualized block would do this before the M11 diet).
window.length = 0
clock = 0
for (let i = 0; i < 40; i++) scrollFrame(() => undefined, i === 10 ? 21 : 1.5)
const janky = evaluateScrollMainThread(window)
console.log(
  'janky window: worst ' +
    janky.maxSpanMs.toFixed(2) +
    'ms across ' +
    janky.overBudget.length +
    ' over-budget span(s)'
)
console.log('verdict: ' + janky.failures[0])
if (janky.ok || clean.overBudget.length !== 0) {
  throw new Error('example sanity failed: the 21ms span must fail, the clean window must pass')
}
console.log('scroll-main-thread example: both verdicts as the AC expects')
