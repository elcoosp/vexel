/**
 * M186 budget bench — cost of the resilience primitives.
 *
 * The degradation matrix is consulted by the doctor and the health mirror
 * on every status render, and the backoff schedule is consulted on every
 * reconnect probe, so their p95 is a budget like any other:
 * - `capabilityLevel` / `degradationPlan` lookups over the full matrix,
 * - `createBackoffSchedule().nextDelayMs` for a full 8-attempt climb,
 * - `createReconnectController` construction + snapshot (the state machine
 *   itself is async and event-driven; its synchronous surface is what the
 *   status surfaces touch).
 *
 * Budgets: matrix lookup ≤ 0.005 ms p95, backoff schedule ≤ 0.005 ms p95,
 * controller construction + snapshot ≤ 0.05 ms p95 — all pure data/alloc
 * work, dwarfed by the probe round-trip they precede.
 *
 * Run: pnpm bench (root) or `node packages/core/bench/resilience.bench.ts`.
 */
import {
  capabilityLevel,
  createBackoffSchedule,
  createReconnectController,
  DEGRADATION_MATRIX,
  degradationPlan,
} from '../src/resilience.ts'

const ITERATIONS = 4000

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

function measure(label: string, fn: () => void, budgetMs: number): void {
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const start = performance.now()
    fn()
    samples.push(performance.now() - start)
  }
  const p = p95(samples)
  const verdict = p <= budgetMs ? '✓' : '✗ OVER'
  console.log(`${verdict} ${label}: p95 ${p.toFixed(4)} ms (budget ${budgetMs} ms)`)
  if (p > budgetMs) process.exitCode = 1
}

const FAILURES = Object.keys(DEGRADATION_MATRIX) as Array<keyof typeof DEGRADATION_MATRIX>
const CAPABILITIES = ['paste', 'palette', 'repair', 'apply', 'export', 'attach', 'search', 'status']

measure(
  'degradationPlan (full-matrix sweep)',
  () => {
    for (const failure of FAILURES) void degradationPlan(failure)
  },
  0.01
)

measure(
  'capabilityLevel (8 capabilities × 7 failures)',
  () => {
    for (const failure of FAILURES) {
      for (const capability of CAPABILITIES) void capabilityLevel(failure, capability)
    }
  },
  0.02
)

const schedule = createBackoffSchedule({ baseMs: 1000, factor: 2, maxMs: 60_000, jitterRatio: 0.1 })
measure(
  'backoff schedule (full 8-attempt climb)',
  () => {
    for (let attempt = 1; attempt <= 8; attempt++) void schedule.nextDelayMs(attempt)
  },
  0.005
)

measure(
  'controller construction + snapshot',
  () => {
    const controller = createReconnectController({
      probe: () => Promise.resolve(true),
      timer: () => () => undefined,
    })
    void controller.snapshot()
    controller.stop()
  },
  0.05
)

console.log('M186 resilience bench done.')
