/**
 * M178 (milestones/M178.md) — the memory soak harness.
 *
 * Scope tasks pinned here (quoted verbatim from milestones/M178.md):
 *   "Heap snapshot diffing across 8 h simulated sessions." /
 *   "WeakRef/FinalizationRegistry usage where appropriate; bounded LRUs." /
 *   "Worker memory governance." / "Fix leaks found."
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "8 h soak: heap growth < 5%/h after warm-up." ← the harness computes
 *     the post-warm-up growth rate over a simulated session and flags ≥ 5%
 *     (the plan-pinned limit); the nightly job swaps the modelled heap for
 *     a real sampler without moving the math.
 *   - "500 turns keep Vexel memory < 40 MB." ← the 500-turn pass of the
 *     soak run evaluates the retained-bytes trajectory against the 40 MB
 *     budget line (the same line MemoryGovernor enforces).
 *
 * The simulator drives REAL cache primitives (the @vexel/core
 * BoundedLruCache vs a plain unbounded Map), so the growth verdicts below
 * are behavior, not fixtures: the bounded consumer plateaus, the leaky one
 * is flagged — detection proven in both directions (M0 audit lesson: a gate
 * that cannot fail is not a gate).
 */
import { describe, expect, it } from 'vitest'
import { BoundedLruCache } from '../../core/src/memory.ts'
import {
  SOAK_GROWTH_LIMIT_PCT_PER_HOUR,
  MEMORY_BUDGET_BYTES,
  diffHeap,
  runMemorySoak,
} from '../src/memory-soak/soak'

/** One simulated turn allocation: ~48 KB of strings (the turn body + index). */
function turnPayload(turn: number): string {
  return 'turn ' + turn + ' ' + 'x'.repeat(48 * 1024)
}

describe('M178 — soak simulator: "heap growth < 5%/h after warm-up"', () => {
  it('SOAK_GROWTH_LIMIT_PCT_PER_HOUR is the plan-pinned 5%/h', () => {
    expect(SOAK_GROWTH_LIMIT_PCT_PER_HOUR).toBe(5)
  })

  it('a bounded consumer plateaus — growth after warm-up is inside the budget', () => {
    // Bounded LRU over turn payloads: 500-entry capacity ≈ the keep-N
    // window; 300 turns/hour saturates it before warm-up ends, so the
    // steady state replaces entries 1:1 and post-warm-up growth is ~0.
    const cache = new BoundedLruCache<number, string>({ capacity: 500, sizeOf: (v) => v.length })
    const result = runMemorySoak({
      totalHours: 8,
      warmupHours: 2,
      turnsPerHour: 300,
      consumerTurn: (turn) => cache.set(turn, turnPayload(turn)),
      retainedBytes: () => cache.stats().retainedBytes,
    })
    expect(result.warmupBytes).toBeGreaterThan(0)
    expect(result.growthPctPerHour).toBeLessThan(SOAK_GROWTH_LIMIT_PCT_PER_HOUR)
    expect(result.withinBudget).toBe(true)
    expect(result.verdictLines.some((l) => l.includes('growth'))).toBe(true)
  })

  it('a leaky consumer (unbounded Map) is FLAGGED — the gate can fail', () => {
    const leaky = new Map<number, string>()
    const result = runMemorySoak({
      totalHours: 8,
      warmupHours: 2,
      turnsPerHour: 100,
      consumerTurn: (turn) => leaky.set(turn, turnPayload(turn)),
      retainedBytes: () => {
        let bytes = 0
        for (const v of leaky.values()) bytes += v.length
        return bytes
      },
    })
    expect(result.growthPctPerHour).toBeGreaterThanOrEqual(SOAK_GROWTH_LIMIT_PCT_PER_HOUR)
    expect(result.withinBudget).toBe(false)
    expect(result.verdictLines.some((l) => l.includes('GROWTH BREACH'))).toBe(true)
  })

  it('growth math: warm-up excluded, rate normalized per hour', () => {
    // Linear 1 MB/h growth from a sampler port (no consumer model needed —
    // the math must hold for ANY sampler, including a real heap).
    const samples: Array<{ atHour: number; bytes: number }> = []
    const result = runMemorySoak({
      totalHours: 8,
      warmupHours: 2,
      turnsPerHour: 100,
      consumerTurn: () => undefined,
      retainedBytes: () => 0,
      heapSampler: (atHour) => {
        const bytes = 10 * 1024 * 1024 + atHour * 1024 * 1024
        samples.push({ atHour, bytes })
        return bytes
      },
    })
    expect(samples.length).toBeGreaterThan(0)
    // Warm-up at 2 h = 12 MB; end at 8 h = 18 MB → 6 MB over a 12 MB base
    // across 6 h = 8.33%/h — over the 5% bar.
    expect(result.warmupBytes).toBe(12 * 1024 * 1024)
    expect(result.endBytes).toBe(18 * 1024 * 1024)
    expect(result.growthPctPerHour).toBeCloseTo(8.33, 1)
    expect(result.withinBudget).toBe(false)
  })

  it('a flat real-heap sampler reads 0% growth and passes', () => {
    const result = runMemorySoak({
      totalHours: 8,
      warmupHours: 2,
      turnsPerHour: 100,
      consumerTurn: () => undefined,
      retainedBytes: () => 0,
      heapSampler: () => 10 * 1024 * 1024,
    })
    expect(result.growthPctPerHour).toBe(0)
    expect(result.withinBudget).toBe(true)
  })
})

describe('M178 — heap snapshot diff ("Heap snapshot diffing")', () => {
  it('diffs two snapshots by kind and reports the delta', () => {
    const before = { BoundedLruCache: 3, Map: 40, HTMLElement: 120 }
    const after = { BoundedLruCache: 3, Map: 55, HTMLElement: 118 }
    const d = diffHeap(before, after)
    expect(d.byKind.Map).toBe(15)
    expect(d.byKind.HTMLElement).toBe(-2)
    expect(d.byKind.BoundedLruCache).toBe(0)
    expect(d.netCount).toBe(13)
  })

  it('a positive net delta over a soak window is surfaced as a leak signal', () => {
    const d = diffHeap({ Map: 10 }, { Map: 60 })
    expect(d.netCount).toBe(50)
    expect(d.leakSuspect).toBe(true)
    expect(diffHeap({ Map: 10 }, { Map: 10 }).leakSuspect).toBe(false)
  })
})

describe('M178 AC 3 — "500 turns keep Vexel memory < 40 MB" (soak-side pin)', () => {
  it('the 500-turn pass evaluates the trajectory against the 40 MB line', () => {
    const cache = new BoundedLruCache<number, string>({ capacity: 500, sizeOf: (v) => v.length })
    const result = runMemorySoak({
      totalHours: 5,
      warmupHours: 1,
      turnsPerHour: 100,
      consumerTurn: (turn) => cache.set(turn, turnPayload(turn)),
      retainedBytes: () => cache.stats().retainedBytes,
    })
    expect(result.turnsAtEnd).toBe(500)
    expect(result.endBytes).toBeLessThan(MEMORY_BUDGET_BYTES)
    expect(result.budgetVerdict).toBe(true)
  })

  it('an unbounded 500-turn pass over 40 MB breaches the budget verdict', () => {
    // 96 KB/turn × 500 unbounded turns ≈ 48 MB — over the 40 MB line.
    const leakPayload = (turn: number): string => 'turn ' + turn + ' ' + 'x'.repeat(96 * 1024)
    const leaky = new Map<number, string>()
    const result = runMemorySoak({
      totalHours: 5,
      warmupHours: 1,
      turnsPerHour: 100,
      consumerTurn: (turn) => leaky.set(turn, leakPayload(turn)),
      retainedBytes: () => {
        let bytes = 0
        for (const v of leaky.values()) bytes += v.length
        return bytes
      },
    })
    expect(result.turnsAtEnd).toBe(500)
    expect(result.endBytes).toBeGreaterThan(MEMORY_BUDGET_BYTES)
    expect(result.budgetVerdict).toBe(false)
    expect(result.verdictLines.some((l) => l.includes('40 MB'))).toBe(true)
  })
})
