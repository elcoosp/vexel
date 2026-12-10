/**
 * M186 (milestones/M186.md) — offline-first resilience and self-healing.
 *
 * Plan scope lines pinned here (quoted verbatim):
 *   "Degradation matrix per feature and dependency."
 *   "Auto-reconnect with backoff and state resync."
 *   "Failure injection tests."
 *
 * Plan acceptance criterion this suite pins (quoted verbatim):
 *   - "Every failure mode in the matrix has tested behavior."
 *   - "No uncaught errors in failure runs."
 *
 * The primitives are pure and ports-injected (core discipline): the
 * degradation matrix is data, the backoff schedule is deterministic against
 * an injected rng, and the reconnect controller is a state machine over an
 * injected probe + timer — every failure mode below is exercised by
 * injecting a failing port, never by mocking the network.
 */
import { describe, expect, it } from 'vitest'
import {
  createBackoffSchedule,
  createReconnectController,
  DEGRADATION_MATRIX,
  degradationPlan,
  capabilityLevel,
  type DependencyFailure,
  type ReconnectState,
} from '../src/resilience.ts'

/** Drain pending microtasks so async port calls settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

describe('M186 — degradation matrix per dependency', () => {
  it('every failure mode in the matrix has tested behavior (pinned acceptance)', () => {
    const failures: DependencyFailure[] = [
      'bridge-unreachable',
      'bridge-legacy',
      'network-offline',
      'storage-quota',
      'storage-corrupt',
      'adapter-drift',
      'catalog-chunk-failed',
    ]
    for (const failure of failures) {
      const plan = degradationPlan(failure)
      expect(plan.length, `no behavior planned for ${failure}`).toBeGreaterThan(0)
      for (const cell of plan) {
        expect(['full', 'partial', 'blocked']).toContain(cell.level)
        expect(
          cell.behavior.length,
          `empty behavior for ${failure}/${cell.capability}`
        ).toBeGreaterThan(8)
      }
      // The status capability is never blocked: the status UX must stay able
      // to SAY that something is degraded (consistent status across surfaces).
      expect(capabilityLevel(failure, 'status'), `status blocked for ${failure}`).not.toBe(
        'blocked'
      )
    }
    expect(Object.keys(DEGRADATION_MATRIX).length).toBe(failures.length)
  })

  it('known failures degrade the right capability and leave the rest full', () => {
    expect(capabilityLevel('bridge-unreachable', 'apply')).toBe('blocked')
    expect(capabilityLevel('bridge-unreachable', 'paste')).toBe('full')
    expect(capabilityLevel('adapter-drift', 'repair')).toBe('partial')
    expect(capabilityLevel('storage-corrupt', 'status')).toBe('full')
    expect(capabilityLevel('catalog-chunk-failed', 'palette')).toBe('partial')
    expect(capabilityLevel('network-offline', 'attach')).toBe('blocked')
    // Web-clipper / live capture depend on the network; the rest does not.
    expect(capabilityLevel('network-offline', 'paste')).toBe('full')
    expect(capabilityLevel('storage-quota', 'export')).toBe('partial')
  })

  it('unknown capabilities answer full (feature added before the matrix row)', () => {
    expect(capabilityLevel('bridge-unreachable', 'unknown-capability')).toBe('full')
  })
})

describe('M186 — backoff schedule', () => {
  it('grows exponentially from base and caps at max', () => {
    const schedule = createBackoffSchedule({
      baseMs: 1000,
      factor: 2,
      maxMs: 8000,
      jitterRatio: 0,
      rng: () => 0.5,
    })
    expect(schedule.nextDelayMs(1)).toBe(1000)
    expect(schedule.nextDelayMs(2)).toBe(2000)
    expect(schedule.nextDelayMs(3)).toBe(4000)
    expect(schedule.nextDelayMs(4)).toBe(8000)
    expect(schedule.nextDelayMs(9)).toBe(8000)
  })

  it('jitter stays inside the configured ratio and is deterministic per rng', () => {
    const schedule = createBackoffSchedule({
      baseMs: 1000,
      factor: 2,
      maxMs: 60000,
      jitterRatio: 0.2,
      rng: () => 0.25,
    })
    // jitter maps rng into [1 - j, 1 + j]: 0.25 → factor 0.9 → 900 ms.
    expect(schedule.nextDelayMs(1)).toBe(900)
    const high = createBackoffSchedule({
      baseMs: 1000,
      factor: 2,
      maxMs: 60000,
      jitterRatio: 0.2,
      rng: () => 1,
    })
    expect(high.nextDelayMs(1)).toBe(1200)
  })
})

interface TimerCall {
  ms: number
  cb: () => void
}

/** Manual timer domain: callbacks fire only when the test advances them. */
function manualTimer(): {
  calls: TimerCall[]
  timer: (ms: number, cb: () => void) => () => void
  advance(): Promise<void>
  pending(): number
} {
  const calls: TimerCall[] = []
  return {
    calls,
    timer(ms, cb) {
      calls.push({ ms, cb })
      return () => {
        const idx = calls.findIndex((c) => c.cb === cb)
        if (idx >= 0) calls.splice(idx, 1)
      }
    },
    async advance() {
      const next = calls.shift()
      if (!next) return
      next.cb()
      await settle()
    },
    pending() {
      return calls.length
    },
  }
}

describe('M186 — reconnect controller with backoff and state resync', () => {
  function makePorts(probeResults: boolean[], opts?: { maxAttempts?: number }) {
    let cursor = 0
    const events: Array<{ state: ReconnectState; attempts: number }> = []
    const timer = manualTimer()
    let resyncs = 0
    return {
      events,
      timer,
      resyncs: () => resyncs,
      ports: {
        probe(): Promise<boolean> {
          const value = probeResults[Math.min(cursor, probeResults.length - 1)]
          cursor++
          return Promise.resolve(value)
        },
        onStateChange(state: ReconnectState, info: { attempts: number }): void {
          events.push({ state, attempts: info.attempts })
        },
        onResync(): void {
          resyncs++
        },
        timer: timer.timer,
        maxAttempts: opts?.maxAttempts ?? 3,
        baseMs: 1000,
        factor: 2,
        jitterRatio: 0,
        rng: () => 0.5,
      },
    }
  }

  it('healthy probe stays recovered without resync and keeps a steady monitor', async () => {
    const setup = makePorts([true])
    const controller = createReconnectController(setup.ports)
    controller.start()
    await settle()
    expect(controller.state()).toBe('recovered')
    expect(controller.attempts()).toBe(0)
    expect(setup.resyncs()).toBe(0)
    // Steady monitor: exactly one scheduled re-probe, far out (30 s default).
    expect(setup.timer.pending()).toBe(1)
    controller.stop()
    expect(setup.timer.pending()).toBe(0)
  })

  it('fails back off exponentially, then resyncs exactly once on recovery', async () => {
    const setup = makePorts([false, false, true])
    const controller = createReconnectController(setup.ports)
    controller.start()
    await settle()
    expect(controller.state()).toBe('waiting')
    expect(controller.attempts()).toBe(1)
    expect(setup.timer.calls[0]?.ms).toBe(1000)

    await setup.timer.advance()
    expect(controller.state()).toBe('waiting')
    expect(controller.attempts()).toBe(2)
    expect(setup.timer.calls[0]?.ms).toBe(2000)

    await setup.timer.advance()
    expect(controller.state()).toBe('recovered')
    expect(controller.attempts()).toBe(0)
    expect(setup.resyncs()).toBe(1)
    const states = setup.events.map((e) => e.state)
    expect(states).toEqual(['probing', 'waiting', 'probing', 'waiting', 'probing', 'recovered'])
  })

  it('gives up after maxAttempts and a restart resets the window', async () => {
    const setup = makePorts([false])
    const controller = createReconnectController(setup.ports)
    controller.start()
    await setup.timer.advance()
    await setup.timer.advance()
    await setup.timer.advance()
    expect(controller.state()).toBe('given-up')
    expect(controller.attempts()).toBe(3)
    expect(setup.timer.pending()).toBe(0)
    expect(setup.resyncs()).toBe(0)

    // A later start() resets the attempt window (a new support action).
    setup.ports.probe = () => Promise.resolve(true)
    controller.start()
    await settle()
    expect(controller.state()).toBe('recovered')
  })

  it('a throwing probe is a failure, never an uncaught error', async () => {
    const setup = makePorts([true])
    const controller = createReconnectController({
      ...setup.ports,
      probe(): Promise<boolean> {
        return Promise.reject(new Error('probe exploded'))
      },
    })
    expect(() => controller.start()).not.toThrow()
    await settle()
    expect(controller.state()).toBe('waiting')
    expect(controller.attempts()).toBe(1)
  })

  it('hostile listeners cannot break the loop (no uncaught errors)', async () => {
    const setup = makePorts([false, true])
    const controller = createReconnectController({
      ...setup.ports,
      onStateChange(): void {
        throw new Error('listener blew up')
      },
      onResync(): void {
        throw new Error('resync blew up')
      },
    })
    expect(() => controller.start()).not.toThrow()
    await settle()
    await setup.timer.advance()
    expect(controller.state()).toBe('recovered')
  })

  it('snapshot carries the full recovery state for status surfaces', async () => {
    const setup = makePorts([false, true])
    const controller = createReconnectController(setup.ports)
    controller.start()
    await settle()
    await setup.timer.advance()
    const snap = controller.snapshot()
    expect(snap.state).toBe('recovered')
    expect(snap.attempts).toBe(0)
    expect(snap.recoveredAt).not.toBeNull()
    expect(snap.lastProbeAt).toBeGreaterThan(0)
  })
})
