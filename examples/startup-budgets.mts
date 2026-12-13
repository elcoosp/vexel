/**
 * M177 example — startup deep-dive: the boot ledger, the build-time phase
 * table and the idle stager.
 *
 * Walks the seams milestones/M177.md added over a simulated boot: the
 * plan-pinned budgets ("Main-thread time at load ≤ 20 ms", "Time to first
 * palette open ≤ 50 ms", "No long tasks (>50 ms) from Vexel at load"), the
 * frozen STARTUP_PHASES schedule boot.ts brackets, an idle vs over-budget
 * verdict pair, and the deadline-guarded stager that moved the M5 health
 * mirror, the M21 page purge and the M154 keyboard inset off the load path
 * ("Move work to idle; lazy-init rarely used features").
 *
 * Run: node examples/startup-budgets.mts
 */
import {
  LONG_TASK_THRESHOLD_MS,
  STARTUP_BUDGETS,
  STARTUP_PHASES,
  createIdleStager,
  createStartupLedger,
  evaluateStartupReport,
} from '../packages/extension/src/boot/startup-plan.ts'

// 1. The plan-pinned budgets (M177.md §Budgets + ROADMAP §9 startup row).
console.log(
  'budgets: main-thread ≤ ' +
    STARTUP_BUDGETS.mainThreadAtLoadMs +
    'ms, ' +
    'palette first open ≤ ' +
    STARTUP_BUDGETS.paletteFirstOpenMs +
    'ms, ' +
    'long tasks ≤ ' +
    STARTUP_BUDGETS.maxLongTasksAtLoad +
    ' (>' +
    LONG_TASK_THRESHOLD_MS +
    'ms counts)'
)

// 2. The build-time boot schedule (task: "Precompute static data at build
//    time" — the schedule is frozen data, not runtime-assembled).
const critical = STARTUP_PHASES.filter((p) => p.stage === 'critical')
const idle = STARTUP_PHASES.filter((p) => p.stage === 'idle')
console.log('schedule: ' + critical.map((p) => p.id + '≤' + p.deadlineMs + 'ms').join(', '))
console.log('deferred: ' + idle.map((p) => p.id).join(', '))
const deadlineSum = critical.reduce((sum, p) => sum + p.deadlineMs, 0)
console.log(
  'deadline guard sum: ' + deadlineSum + 'ms (budget ' + STARTUP_BUDGETS.mainThreadAtLoadMs + 'ms)'
)

// 3. A healthy boot: phase spans bracket the sync work only; the awaited
//    settings/adapter fetches between spans are event-loop wait and stay
//    out of the load budget.
function bootOnce(scenario: 'idle' | 'over-budget'): ReturnType<typeof createStartupLedger> {
  const clock = { t: 1000, now: () => clock.t, tick: (ms: number) => (clock.t += ms) }
  const ledger = createStartupLedger({ now: clock.now, emit: () => undefined })
  const spans: Record<string, number> =
    scenario === 'idle'
      ? {
          services: 1.2,
          adapter: 0.4,
          locale: 2.1,
          surfaces: 3.4,
          host: 0.9,
          preload: 0.3,
          boot: 0.6,
        }
      : {
          services: 6.5,
          adapter: 2.2,
          locale: 4.8,
          surfaces: 7.7,
          host: 2.5,
          preload: 1.1,
          boot: 2.4,
        }
  for (const phase of critical) {
    ledger.beginPhase(phase.id)
    clock.tick(spans[phase.id] ?? 0)
    ledger.endPhase(phase.id)
    clock.tick(12) // the awaited fetch between spans — excluded by design
  }
  return ledger
}

for (const scenario of ['idle', 'over-budget'] as const) {
  const ledger = bootOnce(scenario)
  const report = ledger.report()
  const verdict = evaluateStartupReport(report)
  console.log(
    scenario +
      ' boot: main-thread ' +
      report.mainThreadMs.toFixed(1) +
      'ms → ' +
      (verdict.ok ? 'ok' : 'BREACH: ' + verdict.failures.join('; '))
  )
}

// 4. The first palette open (AC 2) — request when the trigger fires, ready
//    after the machine dispatch + render; the FIRST open is the budgeted one.
{
  const clock = { t: 5000, now: () => clock.t, tick: (ms: number) => (clock.t += ms) }
  const ledger = createStartupLedger({ now: clock.now, emit: () => undefined })
  ledger.markPaletteRequested()
  clock.tick(11) // trigger match + machine open + render + focus
  ledger.markPaletteReady()
  clock.tick(4000) // a later open must NOT replace the first measurement
  ledger.markPaletteRequested()
  clock.tick(60)
  ledger.markPaletteReady()
  const report = ledger.report()
  console.log(
    'palette first open: ' +
      report.paletteFirstOpenMs +
      'ms (budget ' +
      STARTUP_BUDGETS.paletteFirstOpenMs +
      'ms) — later opens ignored'
  )
}

// 5. Long-task attribution (AC 3): the ledger records what the longtask
//    observer feeds it; sub-threshold entries never count.
{
  const ledger = createStartupLedger({ emit: () => undefined })
  ledger.recordLongTask({ startMs: 40, durationMs: 45 })
  ledger.recordLongTask({ startMs: 120, durationMs: 80 })
  console.log(
    'long tasks recorded: ' +
      ledger.report().longTasks.length +
      ' (45ms task discarded — at/below the ' +
      LONG_TASK_THRESHOLD_MS +
      'ms threshold)'
  )
}

// 6. The idle stager: one task per idle callback, deadline-guarded, so the
//    deferred init can never batch into a long task.
{
  const queue: Array<(deadline: { timeRemaining(): number }) => void> = []
  const stager = createIdleStager({ schedule: (cb) => queue.push(cb), minSliceMs: 8 })
  const ran: string[] = []
  stager.stage(idle.map((p) => ({ id: p.id, run: () => ran.push(p.id) })))
  let slices = 0
  let guardHits = 0
  while (queue.length > 0) {
    slices++
    const remaining = slices === 2 ? 3 : 12 // one starved slice → reschedule
    if (remaining < 8) guardHits++
    queue.shift()!({ timeRemaining: () => remaining })
  }
  console.log(
    'stager: ' +
      ran.join(' → ') +
      ' in ' +
      slices +
      ' idle callbacks (' +
      guardHits +
      ' deadline guard reschedule), pending ' +
      stager.pendingCount()
  )
  stager.dispose()
}

console.log('startup-plan example: the ledger + stager keep boot inside the plan budgets')
