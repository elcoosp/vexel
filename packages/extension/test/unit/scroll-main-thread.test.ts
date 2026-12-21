/**
 * M179 (milestones/M179.md) — Performance III: worker offloading and
 * scheduling. The remaining acceptance criterion, quoted verbatim:
 *
 *   "No main-thread task > 16 ms from Vexel during scroll."
 *
 * The pool's own dispatch slices are already audited at 16 ms
 * (POOL_BUDGETS.longTaskMs, worker-pool.test.ts). This suite pins the
 * scroll-path half: the main-thread seams Vexel runs while the user
 * scrolls (the virtual-highlight window paint, the palette's open
 * re-render, the save drawer's reposition) bracket their sync work as
 * `vexel-scroll:*` measures through `withScrollSpan`, and
 * `evaluateScrollMainThread` turns the observed spans into the AC-named
 * verdict — the same shared math the M27 page-scenario runner's gate
 * reads (scroll-60s budget `vexelMainThreadMaxMs`, perf-budgets.json).
 *
 * The module is pure and port-injected (now/emit arrive through ports),
 * so these tests run deterministically in Node with a hand-driven clock
 * and a capture emitter — no real timeline, no fake timers.
 */
import { describe, expect, it } from 'vitest'
import {
  SCROLL_MAIN_THREAD_BUDGET_MS,
  VEXEL_SCROLL_MEASURE_PREFIX,
  evaluateScrollMainThread,
  withScrollSpan,
  type ScrollMainThreadSpan,
} from '../../src/features/scroll-main-thread'

/** Capture emitter + hand clock, the deterministic port pair. */
function makePorts(startMs = 1000): {
  now(): number
  advance(ms: number): void
  emit(name: string, timing: { start: number; duration: number }): void
  spans(): ScrollMainThreadSpan[]
} {
  let t = startMs
  const captured: ScrollMainThreadSpan[] = []
  return {
    now: () => t,
    advance(ms: number) {
      t += ms
    },
    emit(name, timing) {
      captured.push({ name, startMs: timing.start, durationMs: timing.duration })
    },
    spans: () => captured,
  }
}

describe('M179 scroll main-thread constants', () => {
  it('pins the 16 ms budget from the AC line', () => {
    expect(SCROLL_MAIN_THREAD_BUDGET_MS).toBe(16)
  })

  it('uses the vexel-scroll measure namespace the runner filters', () => {
    expect(VEXEL_SCROLL_MEASURE_PREFIX).toBe('vexel-scroll:')
  })
})

describe('withScrollSpan', () => {
  it('emits one prefixed measure with explicit start and duration', () => {
    const ports = makePorts()
    ports.advance(3)
    const value = withScrollSpan('highlight-window-paint', () => 42, {
      now: ports.now,
      emit: ports.emit,
    })
    expect(value).toBe(42)
    const spans = ports.spans()
    expect(spans).toHaveLength(1)
    expect(spans[0]?.name).toBe('vexel-scroll:highlight-window-paint')
    expect(spans[0]?.startMs).toBe(1003)
    expect(spans[0]?.durationMs).toBe(0)
  })

  it('measures the wrapped sync work, not the scheduling', () => {
    const ports = makePorts()
    const seen: number[] = []
    withScrollSpan(
      'palette-scroll-render',
      () => {
        ports.advance(5)
        seen.push(1)
      },
      { now: ports.now, emit: ports.emit }
    )
    expect(seen).toEqual([1])
    expect(ports.spans()[0]?.durationMs).toBe(5)
  })

  it('closes the span when the wrapped work throws, then rethrows', () => {
    const ports = makePorts()
    expect(() =>
      withScrollSpan(
        'save-drawer-reposition',
        () => {
          ports.advance(20)
          throw new Error('reposition failed')
        },
        { now: ports.now, emit: ports.emit }
      )
    ).toThrow('reposition failed')
    const spans = ports.spans()
    expect(spans).toHaveLength(1)
    expect(spans[0]?.durationMs).toBe(20)
  })
})

describe('evaluateScrollMainThread', () => {
  it('passes with no spans (a scroll window with no Vexel work)', () => {
    const verdict = evaluateScrollMainThread([])
    expect(verdict.ok).toBe(true)
    expect(verdict.maxSpanMs).toBe(0)
    expect(verdict.overBudget).toEqual([])
    expect(verdict.failures).toEqual([])
  })

  it('passes when every span is within the 16 ms budget', () => {
    const verdict = evaluateScrollMainThread([
      { name: 'vexel-scroll:highlight-window-paint', startMs: 0, durationMs: 2.5 },
      { name: 'vexel-scroll:palette-scroll-render', startMs: 10, durationMs: 0.4 },
    ])
    expect(verdict.ok).toBe(true)
    expect(verdict.maxSpanMs).toBe(2.5)
  })

  it('fails with the M179 AC line over a 16 ms scroll span', () => {
    const verdict = evaluateScrollMainThread([
      { name: 'vexel-scroll:highlight-window-paint', startMs: 100, durationMs: 18.5 },
    ])
    expect(verdict.ok).toBe(false)
    expect(verdict.maxSpanMs).toBe(18.5)
    expect(verdict.overBudget).toHaveLength(1)
    expect(verdict.failures[0]).toContain('No main-thread task > 16 ms from Vexel during scroll.')
    expect(verdict.failures[0]).toContain('highlight-window-paint')
    expect(verdict.failures[0]).toContain('18.50ms')
  })

  it('counts every over-budget span and reports the worst one', () => {
    const verdict = evaluateScrollMainThread([
      { name: 'vexel-scroll:highlight-window-paint', startMs: 0, durationMs: 4 },
      { name: 'vexel-scroll:save-drawer-reposition', startMs: 5, durationMs: 21 },
      { name: 'vexel-scroll:palette-scroll-render', startMs: 30, durationMs: 17 },
    ])
    expect(verdict.ok).toBe(false)
    expect(verdict.maxSpanMs).toBe(21)
    expect(verdict.overBudget.map((s) => s.name)).toEqual([
      'vexel-scroll:save-drawer-reposition',
      'vexel-scroll:palette-scroll-render',
    ])
  })

  it('honors a caller-supplied budget (16 ms is the plan pin, not a magic number)', () => {
    const verdict = evaluateScrollMainThread(
      [{ name: 'vexel-scroll:highlight-window-paint', startMs: 0, durationMs: 5 }],
      4
    )
    expect(verdict.ok).toBe(false)
    expect(verdict.overBudget).toHaveLength(1)
  })
})
