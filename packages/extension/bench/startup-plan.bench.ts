/**
 * M177 (milestones/M177.md) bench — the startup ledger and the idle stager.
 *
 * M177.md acceptance criteria pinned here (quoted verbatim):
 *   "Main-thread time at load ≤ 20 ms (p95, reference laptop)." /
 *   "Time to first palette open ≤ 50 ms." /
 *   "No long tasks (>50 ms) from Vexel at load."
 *
 * The ledger + stager run ON the load path, so their own cost must be
 * noise against the budgets above: the full phase-bracket cycle (7
 * STARTUP_PHASES spans + report + verdict) and a stager round over 10
 * staged tasks are the hot operations. Budgets carry measured-run headroom
 * (perf-budgets.json bumpPolicy): ledger cycle + verdict <= 0.10 ms p95,
 * stager round (10 tasks, fake scheduler) <= 0.20 ms p95, verdict math
 * <= 0.02 ms p95.
 */
import { performance } from 'node:perf_hooks'
import {
  STARTUP_PHASES,
  createIdleStager,
  createStartupLedger,
  evaluateStartupReport,
} from '../src/boot/startup-plan.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]!
}

const NOOP_EMIT = (): void => undefined

// 1. Ledger cycle: bracket every STARTUP_PHASES entry + report + verdict —
//    the boot.ts load-path shape end to end.
for (let i = 0; i < 200; i++) {
  const ledger = createStartupLedger({ emit: NOOP_EMIT })
  for (const phase of STARTUP_PHASES) {
    ledger.beginPhase(phase.id)
    ledger.endPhase(phase.id)
  }
  if (!evaluateStartupReport(ledger.report()).ok) throw new Error('verdict sanity failed')
}
const ledgerTimings: number[] = []
for (let i = 0; i < 1000; i++) {
  const t0 = performance.now()
  const ledger = createStartupLedger({ emit: NOOP_EMIT })
  for (const phase of STARTUP_PHASES) {
    ledger.beginPhase(phase.id)
    ledger.endPhase(phase.id)
  }
  const report = ledger.report()
  const verdict = evaluateStartupReport(report)
  ledgerTimings.push(performance.now() - t0)
  if (verdict.failures.length !== 0) {
    throw new Error('verdict sanity failed: ' + verdict.failures.join(' | '))
  }
}
const ledgerP95 = percentile(
  ledgerTimings.slice().sort((a, b) => a - b),
  95
)
console.log(
  `startup ledger cycle (7 phases + report + verdict): p95 ${ledgerP95.toFixed(4)} ms (budget 0.10)`
)
if (ledgerP95 > 0.1) {
  console.error('FAIL: startup ledger cycle over budget')
  process.exit(1)
}

// 2. Verdict math alone (the page-scenario runner calls it per scenario).
const verdictTimings: number[] = []
for (let i = 0; i < 2000; i++) {
  const ledger = createStartupLedger({ emit: NOOP_EMIT })
  ledger.markPaletteRequested()
  ledger.markPaletteReady()
  const t0 = performance.now()
  const verdict = evaluateStartupReport(ledger.report())
  verdictTimings.push(performance.now() - t0)
  if (!verdict.ok) throw new Error('verdict sanity failed')
}
const verdictP95 = percentile(
  verdictTimings.slice().sort((a, b) => a - b),
  95
)
console.log(`startup verdict: p95 ${verdictP95.toFixed(4)} ms (budget 0.02)`)
if (verdictP95 > 0.02) {
  console.error('FAIL: startup verdict over budget')
  process.exit(1)
}

// 3. Stager round: stage 10 tasks and pump them through a fake idle
//    scheduler (one task per callback, deadline-guarded).
interface FakeDeadline {
  timeRemaining(): number
}
for (let i = 0; i < 100; i++) {
  const queue: Array<(deadline: FakeDeadline) => void> = []
  const stager = createIdleStager({ schedule: (cb) => queue.push(cb) })
  stager.stage(Array.from({ length: 10 }, (_, n) => ({ id: 't' + n, run: () => undefined })))
  let ran = 0
  while (queue.length > 0) {
    const cb = queue.shift()!
    cb({ timeRemaining: () => 12 })
    ran++
  }
  if (ran !== 10 || stager.pendingCount() !== 0) throw new Error('stager sanity failed')
}
const stagerTimings: number[] = []
for (let i = 0; i < 500; i++) {
  const queue: Array<(deadline: FakeDeadline) => void> = []
  const t0 = performance.now()
  const stager = createIdleStager({ schedule: (cb) => queue.push(cb) })
  stager.stage(Array.from({ length: 10 }, (_, n) => ({ id: 't' + n, run: () => undefined })))
  while (queue.length > 0) {
    const cb = queue.shift()!
    cb({ timeRemaining: () => 12 })
  }
  stagerTimings.push(performance.now() - t0)
  if (stager.pendingCount() !== 0) throw new Error('stager sanity failed')
}
const stagerP95 = percentile(
  stagerTimings.slice().sort((a, b) => a - b),
  95
)
console.log(`startup stager round (10 tasks): p95 ${stagerP95.toFixed(4)} ms (budget 0.20)`)
if (stagerP95 > 0.2) {
  console.error('FAIL: startup stager round over budget')
  process.exit(1)
}

console.log('startup-plan bench: all budgets within limits')
