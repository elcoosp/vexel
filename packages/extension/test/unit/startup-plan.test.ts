/**
 * M177 (milestones/M177.md) — Performance deep-dive I: startup and first
 * interaction.
 *
 * ROADMAP.md §P6 M177 and §9 (startup row) pinned here — the acceptance
 * criteria, quoted verbatim from milestones/M177.md §Acceptance criteria:
 *   - "Main-thread time at load ≤ 20 ms (p95, reference laptop)."
 *   - "Time to first palette open ≤ 50 ms."
 *   - "No long tasks (>50 ms) from Vexel at load."
 *
 * Scope items implemented under test (M177.md §Scope — tasks):
 *   - "Move work to idle/worker; lazy-init rarely used features." → the
 *     idle stager: one staged task per idle callback, deadline-guarded, so
 *     no staged task can stack into a long task.
 *   - "Precompute static data at build time (locale, tokens, regex
 *     compilation)." → STARTUP_PHASES is a frozen, build-time-constant
 *     phase table — the boot schedule is data decided at build time, not
 *     assembled at runtime (the ledger validates what runs against it).
 *   - "Update budgets and CI gates." → the verdicts evaluate against
 *     STARTUP_BUDGETS, mirrored into perf-budgets.json (boot-startup page
 *     scenario) and enforced by the M27 page-scenario runner.
 *
 * The ledger is pure and port-injected (`now`, `emit`) so these tests run
 * deterministically in Node with no fake timers and no DOM.
 */
import { describe, expect, it } from 'vitest'
import {
  STARTUP_BUDGETS,
  STARTUP_PHASES,
  createIdleStager,
  createStartupLedger,
  evaluateStartupReport,
  setActiveStartupLedger,
  getActiveStartupLedger,
  type StartupReport,
} from '../../src/boot/startup-plan'

/** Deterministic clock: starts at 1000, advanced by hand. */
function fakeClock(start = 1000): { now(): number; advance(ms: number): void } {
  let t = start
  return { now: () => t, advance: (ms) => (t += ms) }
}

/** Drive ledger phases with the fake clock and return the report. */
function runCriticalPhases(durations: Record<string, number>, clock = fakeClock()): StartupReport {
  const ledger = createStartupLedger({ now: clock.now, emit: () => undefined })
  for (const phase of STARTUP_PHASES) {
    if (phase.stage !== 'critical') continue
    ledger.beginPhase(phase.id)
    clock.advance(durations[phase.id] ?? 0)
    ledger.endPhase(phase.id)
  }
  return ledger.report()
}

describe('M177 — budgets pinned to the plan', () => {
  it('STARTUP_BUDGETS carries the plan-pinned numbers with origin', () => {
    expect(STARTUP_BUDGETS.mainThreadAtLoadMs).toBe(20)
    expect(STARTUP_BUDGETS.paletteFirstOpenMs).toBe(50)
    expect(STARTUP_BUDGETS.maxLongTasksAtLoad).toBe(0)
  })

  it('STARTUP_PHASES is a frozen build-time table: ordered, deadline-guarded', () => {
    expect(Object.isFrozen(STARTUP_PHASES)).toBe(true)
    expect(STARTUP_PHASES.length).toBeGreaterThan(0)
    const firstIdle = STARTUP_PHASES.findIndex((p) => p.stage === 'idle')
    const lastCritical = STARTUP_PHASES.reduce(
      (last, p, i) => (p.stage === 'critical' ? i : last),
      -1
    )
    // Every critical phase precedes every idle phase — the load path never
    // waits behind deferred work.
    expect(lastCritical).toBeLessThan(firstIdle)
    for (const phase of STARTUP_PHASES) {
      expect(phase.deadlineMs).toBeGreaterThan(0)
      expect(phase.deadlineMs).toBeLessThanOrEqual(STARTUP_BUDGETS.mainThreadAtLoadMs * 4)
    }
    // Unique ids — the ledger keys phases by id.
    const ids = STARTUP_PHASES.map((p) => p.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('M177 AC 1 — "Main-thread time at load ≤ 20 ms (p95, reference laptop)"', () => {
  it('a boot whose critical phases sum to ≤ 20 ms evaluates ok', () => {
    const report = runCriticalPhases({
      services: 2,
      adapter: 1.5,
      locale: 2.5,
      surfaces: 4.5,
      host: 2.5,
      preload: 1.5,
      boot: 1.5,
    })
    expect(report.mainThreadMs).toBe(16)
    const verdict = evaluateStartupReport(report)
    expect(verdict.ok).toBe(true)
    expect(verdict.failures).toEqual([])
  })

  it('a boot whose critical phases sum over 20 ms fails the budget with a readable verdict', () => {
    const report = runCriticalPhases({
      services: 3.5,
      adapter: 2.5,
      locale: 3.5,
      surfaces: 5.5,
      host: 3.5,
      preload: 2.5,
      boot: 2.5,
    })
    expect(report.mainThreadMs).toBe(23.5)
    const verdict = evaluateStartupReport(report)
    expect(verdict.ok).toBe(false)
    expect(verdict.failures.some((f) => f.includes('main-thread') && f.includes('20'))).toBe(true)
  })

  it('idle-phase work does NOT count toward the main-thread-at-load budget', () => {
    const clock = fakeClock()
    const ledger = createStartupLedger({ now: clock.now, emit: () => undefined })
    for (const phase of STARTUP_PHASES) {
      ledger.beginPhase(phase.id)
      clock.advance(phase.stage === 'critical' ? 1 : 30)
      ledger.endPhase(phase.id)
    }
    expect(ledger.report().mainThreadMs).toBe(
      1 * STARTUP_PHASES.filter((p) => p.stage === 'critical').length
    )
  })

  it('phase spans measure only the work between begin/end (async gaps excluded)', () => {
    const clock = fakeClock()
    const ledger = createStartupLedger({ now: clock.now, emit: () => undefined })
    ledger.beginPhase('services')
    clock.advance(5)
    ledger.endPhase('services')
    clock.advance(500) // the awaited settings/adapter fetch — not main-thread work
    ledger.beginPhase('host')
    clock.advance(5)
    ledger.endPhase('host')
    expect(ledger.report().mainThreadMs).toBe(10)
  })

  it('a phase left open reports as over deadline (never hides unbounded sync work)', () => {
    const clock = fakeClock()
    const ledger = createStartupLedger({ now: clock.now, emit: () => undefined })
    ledger.beginPhase('services')
    clock.advance(STARTUP_BUDGETS.mainThreadAtLoadMs * 5)
    const report = ledger.report()
    const services = report.phases.find((p) => p.id === 'services')
    expect(services?.overDeadline).toBe(true)
    expect(evaluateStartupReport(report).ok).toBe(false)
  })
})

describe('M177 AC 2 — "Time to first palette open ≤ 50 ms"', () => {
  it('first open within 50 ms evaluates ok', () => {
    const clock = fakeClock()
    const ledger = createStartupLedger({ now: clock.now, emit: () => undefined })
    ledger.markPaletteRequested()
    clock.advance(42)
    ledger.markPaletteReady()
    const verdict = evaluateStartupReport(ledger.report())
    expect(verdict.ok).toBe(true)
    expect(ledger.report().paletteFirstOpenMs).toBe(42)
  })

  it('first open over 50 ms fails with a readable verdict', () => {
    const clock = fakeClock()
    const ledger = createStartupLedger({ now: clock.now, emit: () => undefined })
    ledger.markPaletteRequested()
    clock.advance(51)
    ledger.markPaletteReady()
    const verdict = evaluateStartupReport(ledger.report())
    expect(verdict.ok).toBe(false)
    expect(verdict.failures.some((f) => f.includes('palette') && f.includes('50'))).toBe(true)
  })

  it('only the FIRST request→ready span is the budgeted one; later opens are ignored', () => {
    const clock = fakeClock()
    const ledger = createStartupLedger({ now: clock.now, emit: () => undefined })
    ledger.markPaletteRequested()
    clock.advance(20)
    ledger.markPaletteReady()
    clock.advance(1000)
    ledger.markPaletteRequested()
    clock.advance(4000)
    ledger.markPaletteReady()
    expect(ledger.report().paletteFirstOpenMs).toBe(20)
  })

  it('a ready without a request (palette opened pre-ledger) records nothing, never lies', () => {
    const ledger = createStartupLedger({ now: fakeClock().now, emit: () => undefined })
    ledger.markPaletteReady()
    expect(ledger.report().paletteFirstOpenMs).toBeNull()
    expect(evaluateStartupReport(ledger.report()).ok).toBe(true)
  })

  it('the boot ledger is reachable from the lazy palette chunk (the AC 2 wire-up seam)', () => {
    expect(getActiveStartupLedger()).toBeUndefined()
    const ledger = createStartupLedger({ now: fakeClock().now, emit: () => undefined })
    setActiveStartupLedger(ledger)
    expect(getActiveStartupLedger()).toBe(ledger)
    setActiveStartupLedger(undefined)
    expect(getActiveStartupLedger()).toBeUndefined()
  })
})

describe('M177 AC 3 — "No long tasks (>50 ms) from Vexel at load"', () => {
  it('zero recorded long tasks evaluates ok', () => {
    const verdict = evaluateStartupReport(runCriticalPhases({ services: 2 }))
    expect(verdict.ok).toBe(true)
    expect(STARTUP_BUDGETS.maxLongTasksAtLoad).toBe(0)
  })

  it('one recorded long task fails the verdict with a readable line', () => {
    const ledger = createStartupLedger({ now: fakeClock().now, emit: () => undefined })
    ledger.recordLongTask({ startMs: 120, durationMs: 80 })
    const verdict = evaluateStartupReport(ledger.report())
    expect(verdict.ok).toBe(false)
    expect(verdict.failures.some((f) => f.includes('long task'))).toBe(true)
  })

  it('long tasks at or under the 50 ms task threshold are not long tasks', () => {
    const ledger = createStartupLedger({ now: fakeClock().now, emit: () => undefined })
    ledger.recordLongTask({ startMs: 10, durationMs: 50 })
    expect(ledger.report().longTasks).toHaveLength(0)
  })
})

describe('M177 — the idle stager ("Move work to idle; lazy-init rarely used features")', () => {
  /** A requestIdleCallback-shaped fake: queued callbacks fire one per pump. */
  function fakeIdle() {
    const queue: Array<(deadline: { timeRemaining: () => number }) => void> = []
    return {
      schedule: (cb: (deadline: { timeRemaining: () => number }) => void) => queue.push(cb),
      pump: (remainingMs: number) => {
        const cb = queue.shift()
        if (cb) cb({ timeRemaining: () => remainingMs })
        return queue.length
      },
      pending: () => queue.length,
    }
  }

  it('staged tasks run one per idle callback, in STARTUP_PHASES idle order', () => {
    const idle = fakeIdle()
    const clock = fakeClock()
    const ran: string[] = []
    let callbacks = 0
    const countingSchedule: typeof idle.schedule = (cb) =>
      idle.schedule((d) => {
        callbacks += 1
        cb(d)
      })
    const stager = createIdleStager({ schedule: countingSchedule, now: clock.now })
    const idlePhases = STARTUP_PHASES.filter((p) => p.stage === 'idle')
    stager.stage(idlePhases.map((p) => ({ id: p.id, run: () => ran.push(p.id) })))
    expect(stager.pendingCount()).toBe(idlePhases.length)
    while (idle.pending() > 0) idle.pump(10)
    expect(ran).toEqual(idlePhases.map((p) => p.id))
    // Exactly one callback per task — deferred init never batches.
    expect(callbacks).toBe(idlePhases.length)
    expect(stager.pendingCount()).toBe(0)
  })

  it('a too-short idle slice reschedules instead of running (deadline guard)', () => {
    const idle = fakeIdle()
    const clock = fakeClock()
    const ran: string[] = []
    const stager = createIdleStager({ schedule: idle.schedule, now: clock.now, minSliceMs: 8 })
    stager.stage([{ id: 'health-mirror', run: () => ran.push('health-mirror') }])
    expect(idle.pump(3)).toBe(1) // rescheduled — slice too short
    expect(ran).toEqual([])
    expect(idle.pump(12)).toBe(0) // enough slice → runs
    expect(ran).toEqual(['health-mirror'])
  })

  it('a task running past its phase deadline is flagged in the ledger report', () => {
    const idle = fakeIdle()
    const clock = fakeClock()
    const ledger = createStartupLedger({ now: clock.now, emit: () => undefined })
    setActiveStartupLedger(ledger)
    const stager = createIdleStager({ schedule: idle.schedule, now: clock.now })
    const idlePhase = STARTUP_PHASES.find((p) => p.stage === 'idle')
    stager.stage([{ id: idlePhase!.id, run: () => clock.advance(idlePhase!.deadlineMs * 2) }])
    idle.pump(12)
    const phase = ledger.report().phases.find((p) => p.id === idlePhase!.id)
    expect(phase?.overDeadline).toBe(true)
    setActiveStartupLedger(undefined)
  })

  it('dispose cancels everything still pending (CONTEXT_INVALIDATED mid-staging leaks nothing)', () => {
    const idle = fakeIdle()
    const stager = createIdleStager({ schedule: idle.schedule, now: fakeClock().now })
    let ran = 0
    stager.stage([
      { id: 'a', run: () => (ran += 1) },
      { id: 'b', run: () => (ran += 1) },
    ])
    stager.dispose()
    idle.pump(10)
    idle.pump(10)
    expect(ran).toBe(0)
    expect(stager.pendingCount()).toBe(0)
  })
})

describe('M177 — the emit seam (marks the page-scenario runner reads)', () => {
  it('critical boot emits vexel-boot:start + per-phase measures + a main-thread total', () => {
    const clock = fakeClock()
    const emitted: Array<{ kind: string; name: string }> = []
    const ledger = createStartupLedger({
      now: clock.now,
      emit: (kind, name) => emitted.push({ kind, name }),
    })
    for (const phase of STARTUP_PHASES) {
      ledger.beginPhase(phase.id)
      clock.advance(2)
      ledger.endPhase(phase.id)
    }
    const names = emitted.map((e) => e.name)
    expect(names).toContain('vexel-boot:start')
    expect(names.some((n) => n.startsWith('vexel-boot:phase/'))).toBe(true)
    expect(names).toContain('vexel-boot:main-thread')
  })

  it('first palette open emits the vexel-palette-first-open measure', () => {
    const clock = fakeClock()
    const emitted: Array<{ kind: string; name: string }> = []
    const ledger = createStartupLedger({
      now: clock.now,
      emit: (kind, name) => emitted.push({ kind, name }),
    })
    ledger.markPaletteRequested()
    clock.advance(11)
    ledger.markPaletteReady()
    expect(emitted.map((e) => e.name)).toContain('vexel-palette-first-open')
  })
})
