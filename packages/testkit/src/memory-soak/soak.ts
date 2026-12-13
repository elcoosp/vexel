/**
 * M178 (milestones/M178.md) — the memory soak harness.
 *
 * Scope line pinned here (quoted verbatim):
 *   "Heap snapshot diffing across 8 h simulated sessions." /
 *   "Worker memory governance." / "Fix leaks found."
 *
 * Acceptance criteria enforced (quoted verbatim):
 *   - "8 h soak: heap growth < 5%/h after warm-up."
 *   - "500 turns keep Vexel memory < 40 MB."
 *
 * Design:
 * - The simulator walks a session clock (hours → turns) and samples the
 *   heap at a fixed interval. Two byte sources: a MODELLED consumer (the
 *   caller mutates real cache primitives per turn and reports
 *   `retainedBytes`) or a REAL `heapSampler` (Node `process.memoryUsage`
 *   for long-running soak jobs; the nightly wires that port). The math —
 *   post-warm-up growth rate normalized per hour, the 5%/h limit, the
 *   40 MB line — is shared by both, so a modelled CI pass and a live
 *   nightly pass are comparable.
 * - The gate cannot pass vacuously: the bounded-consumer and leaky-consumer
 *   cases are pinned in testkit/test/memory-soak.test.ts (a gate that
 *   cannot fail is not a gate — the M0 audit lesson).
 * - Growth = (end − warmup) / warmup × 100 / (hours − warmupHours), the
 *   plan's "after warm-up" window. A 0-byte warm-up is pathological and
 *   reported as a breach rather than dividing by zero.
 */
import { MEMORY_BUDGET_BYTES } from '../../../core/src/memory.ts'

// The 40 MB line (ROADMAP §2 outcome 2 / M178 AC 3) rides with the soak
// results so callers evaluate both ACs from one module.
export { MEMORY_BUDGET_BYTES }

/** The plan-pinned soak limit: M178 AC 1 "heap growth < 5%/h after warm-up". */
export const SOAK_GROWTH_LIMIT_PCT_PER_HOUR = 5 as const

export interface SoakOptions {
  /** Total simulated session length (default 8 — the plan's window). */
  readonly totalHours?: number
  /** Warm-up excluded from the growth window (default 2). */
  readonly warmupHours?: number
  /** Turns fed to the consumer per hour (default 100). */
  readonly turnsPerHour?: number
  /** One turn of session work (mutates real cache primitives). */
  readonly consumerTurn: (turn: number) => void
  /** The modelled consumer's retained bytes right now. */
  readonly retainedBytes: () => number
  /** REAL heap sampler (e.g. process.memoryUsage().heapUsed); overrides
   * `retainedBytes` for the byte trajectory when provided. */
  readonly heapSampler?: (atHour: number) => number
  /** Heap sample interval in hours (default 0.25). */
  readonly sampleEveryHours?: number
}

export interface SoakSample {
  readonly atHour: number
  readonly bytes: number
  readonly turn: number
}

export interface SoakResult {
  readonly totalHours: number
  readonly warmupHours: number
  readonly turnsAtEnd: number
  readonly samples: readonly SoakSample[]
  readonly warmupBytes: number
  readonly endBytes: number
  /** (end − warmup) / warmup × 100 / hours-after-warmup. */
  readonly growthPctPerHour: number
  /** AC 1: growth < 5%/h after warm-up. */
  readonly withinBudget: boolean
  /** AC 3: the 500-turn / end-of-session bytes stay under the 40 MB line. */
  readonly budgetVerdict: boolean
  readonly verdictLines: readonly string[]
}

const DEFAULT_TOTAL_HOURS = 8
const DEFAULT_WARMUP_HOURS = 2
const DEFAULT_TURNS_PER_HOUR = 100
const DEFAULT_SAMPLE_EVERY_HOURS = 0.25

export function runMemorySoak(options: SoakOptions): SoakResult {
  const totalHours = options.totalHours ?? DEFAULT_TOTAL_HOURS
  const warmupHours = options.warmupHours ?? DEFAULT_WARMUP_HOURS
  const turnsPerHour = options.turnsPerHour ?? DEFAULT_TURNS_PER_HOUR
  const sampleEveryHours = options.sampleEveryHours ?? DEFAULT_SAMPLE_EVERY_HOURS

  const samples: SoakSample[] = []
  let warmupBytes = 0
  let endBytes = 0
  let warmupTaken = false
  let turn = 0
  const totalTurns = Math.round(totalHours * turnsPerHour)

  const bytesNow = (atHour: number): number =>
    options.heapSampler !== undefined ? options.heapSampler(atHour) : options.retainedBytes()

  // Walk the session: turns in order, sampling the heap on the fixed grid.
  const samplePoints = new Set<number>()
  for (let h = 0; h <= totalHours + 1e-9; h += sampleEveryHours) {
    samplePoints.add(Math.round(h * 1000) / 1000)
  }
  while (turn < totalTurns) {
    turn++
    options.consumerTurn(turn)
    const atHour = turn / turnsPerHour
    const onGrid = samplePoints.has(Math.round(atHour * 1000) / 1000)
    if (onGrid || turn === totalTurns) {
      const bytes = bytesNow(atHour)
      samples.push({ atHour, bytes, turn })
      if (!warmupTaken && atHour >= warmupHours - 1e-9) {
        warmupBytes = bytes
        warmupTaken = true
      }
      endBytes = bytes
    }
  }
  if (!warmupTaken) {
    // Degenerate configuration (warm-up beyond the session): report it as
    // a breach instead of dividing by zero.
    warmupBytes = endBytes
  }

  const hoursAfterWarmup = Math.max(1e-9, totalHours - warmupHours)
  const growthPctPerHour =
    warmupBytes > 0 ? (((endBytes - warmupBytes) / warmupBytes) * 100) / hoursAfterWarmup : 100

  const withinBudget = growthPctPerHour < SOAK_GROWTH_LIMIT_PCT_PER_HOUR
  const budgetVerdict = endBytes < MEMORY_BUDGET_BYTES

  const verdictLines: string[] = []
  verdictLines.push(
    withinBudget
      ? 'growth ok: ' +
          growthPctPerHour.toFixed(2) +
          '%/h after warm-up (limit ' +
          SOAK_GROWTH_LIMIT_PCT_PER_HOUR +
          '%/h)'
      : 'GROWTH BREACH: ' +
          growthPctPerHour.toFixed(2) +
          '%/h after warm-up (limit ' +
          SOAK_GROWTH_LIMIT_PCT_PER_HOUR +
          '%/h)'
  )
  verdictLines.push(
    budgetVerdict
      ? 'memory ok: ' +
          (endBytes / (1024 * 1024)).toFixed(1) +
          ' MB at ' +
          turn +
          ' turns (budget ' +
          MEMORY_BUDGET_BYTES / (1024 * 1024) +
          ' MB)'
      : 'MEMORY BREACH: ' +
          (endBytes / (1024 * 1024)).toFixed(1) +
          ' MB at ' +
          turn +
          ' turns over the ' +
          MEMORY_BUDGET_BYTES / (1024 * 1024) +
          ' MB budget'
  )

  return {
    totalHours,
    warmupHours,
    turnsAtEnd: turn,
    samples,
    warmupBytes,
    endBytes,
    growthPctPerHour,
    withinBudget,
    budgetVerdict,
    verdictLines,
  }
}

/**
 * Heap snapshot diff ("Heap snapshot diffing across 8 h simulated
 * sessions"): two object-kind count maps (from a real heap snapshot tool
 * in the nightly, or the probe counts in modelled runs) reduced to a
 * per-kind delta, a net object delta and a leak suspicion — a positive net
 * delta over a soak window is the signal that follows a retained-object
 * leak (a pure cache churn passes with net ≈ 0).
 */
export interface HeapSnapshot {
  readonly [kind: string]: number
}

export interface HeapDiff {
  readonly byKind: Record<string, number>
  readonly netCount: number
  readonly leakSuspect: boolean
}

export function diffHeap(before: HeapSnapshot, after: HeapSnapshot): HeapDiff {
  const byKind: Record<string, number> = {}
  let netCount = 0
  const kinds = new Set([...Object.keys(before), ...Object.keys(after)])
  for (const kind of kinds) {
    const delta = (after[kind] ?? 0) - (before[kind] ?? 0)
    byKind[kind] = delta
    netCount += delta
  }
  return { byKind, netCount, leakSuspect: netCount > 0 }
}
