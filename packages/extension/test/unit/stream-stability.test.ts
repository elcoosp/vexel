/**
 * M180 (milestones/M180.md) — Streaming UX: zero layout shift and
 * render-ahead.
 *
 * ROADMAP.md §P6 M180 and §9 (streaming row: "CLS = 0 during streaming")
 * pinned here — the acceptance criteria, quoted verbatim from
 * milestones/M180.md §Acceptance criteria:
 *   - "CLS = 0 attributable to Vexel across fixtures." → the pure
 *     session-window evaluator (evaluateStreamCls) scores ONLY the
 *     Vexel-attributable, non-input shifts and turns the budget into the
 *     AC-named verdict; the perf-budgets stream-5k-tokens row (cls 0.01
 *     = float-sum tolerance) is the enforcement twin.
 *   - "No visible flicker in recorded timelines (frame analysis)." → the
 *     render-ahead buffer builds the refined tail window OFF the live
 *     tree and commits in ONE replaceChildren on the next frame — no
 *     intermediate cleared/blinking state exists to film.
 *   - "Scroll position stable." → the repair commit path measures before,
 *     commits, then compensates ONCE over the M59 compensateScroll math.
 *
 * Scope items implemented under test (M180.md §Scope — tasks):
 *   - "Measure CLS and visual stability per scenario." → evaluateStreamCls
 *     (the pure half; the measured half rides the M27 page runner, whose
 *     stream-5k-tokens row gains the vexel-attributable enforcement).
 *   - "Reserve space for toolbars/pills; swap atomically." → the measured
 *     surface-height cache + reserveSurface/releaseSurface (an honest
 *     unknown height reserves NOTHING rather than a wrong guess).
 *   - "Render-ahead for tails with double-buffering." → the
 *     RenderAheadBuffer: superseded builds drop, frame callbacks
 *     coalesce, invalidation never paints stale windows.
 *   - "Avoid scroll jumps with anchoring." → commitRemovalsWithScrollStability
 *     composing the M59 math over the repair's removal anchors.
 *
 * Pure pieces run in Node with injected ports (frame queue, clock, fake
 * scroll container); the DOM half lives in the linkedom suite
 * (stream-stability.dom.test.ts).
 */
import { describe, expect, it } from 'vitest'
import {
  CLS_FLOAT_TOLERANCE,
  STREAM_CLS_BUDGET,
  createRenderAheadBuffer,
  commitRemovalsWithScrollStability,
  evaluateStreamCls,
  recordSurfaceHeight,
  releaseSurface,
  reservedHeightFor,
  resetSurfaceReservations,
  reserveSurface,
  streamClsScore,
  type ClsEntry,
  type ScrollStabilityPorts,
} from '../../src/features/stream-stability'
import type { RemovalAnchor } from '../../src/features/repair/transaction'

describe('M180 — budgets pinned to the plan', () => {
  it('STREAM_CLS_BUDGET is the plan-zero with the perf-budgets float tolerance', () => {
    expect(STREAM_CLS_BUDGET).toBe(0)
    expect(CLS_FLOAT_TOLERANCE).toBe(0.01)
  })
})

describe('M180 — CLS attribution and the session-window score', () => {
  const entry = (
    value: number,
    startTime: number,
    opts: Partial<Omit<ClsEntry, 'value' | 'startTime'>> = {}
  ): ClsEntry => ({
    value,
    startTime,
    hadRecentInput: false,
    vexelAttributable: true,
    ...opts,
  })

  it('host-attributable and input-shift entries never enter the score', () => {
    const score = streamClsScore([
      entry(0.4, 100, { vexelAttributable: false }),
      entry(0.3, 200, { hadRecentInput: true }),
      entry(0.02, 300),
    ])
    expect(score).toBeCloseTo(0.02, 6)
  })

  it('sessions break on the 1 s gap and the 5 s span (largest window wins)', () => {
    // Session 1: two shifts 100 ms apart → 0.05; then a 2 s gap breaks it.
    const score = streamClsScore([
      entry(0.02, 1000),
      entry(0.03, 1100),
      entry(0.9, 3200), // its own session
    ])
    expect(score).toBeCloseTo(0.9, 6)
  })

  it('a session longer than 5 s splits (the tail starts a new window)', () => {
    const score = streamClsScore([
      entry(0.01, 0),
      entry(0.01, 6000), // > 5 s after the session start AND > 1 s gap
    ])
    expect(score).toBeCloseTo(0.01, 6)
  })

  it('evaluateStreamCls passes on plan-zero shifts and names AC 1 on a breach', () => {
    expect(evaluateStreamCls([entry(0.005, 0)]).ok).toBe(true)
    const verdict = evaluateStreamCls([entry(0.4, 0), entry(0.2, 100)])
    expect(verdict.ok).toBe(false)
    expect(verdict.failures[0]).toContain('attributable to Vexel')
    expect(verdict.failures[0]).toContain('M180 AC 1')
  })

  it('the tolerance covers the float-sum noise the budgets document', () => {
    // 0.009 > budget 0, but within the 0.01 float-sum tolerance the
    // stream-5k-tokens budget row pins.
    expect(evaluateStreamCls([entry(0.009, 0)]).ok).toBe(true)
    expect(evaluateStreamCls([entry(0.011, 0)]).ok).toBe(false)
  })
})

describe('M180 — reserve space for toolbars/pills', () => {
  it('a recorded height reserves; an unknown surface reserves nothing (honest no-op)', () => {
    resetSurfaceReservations()
    expect(reservedHeightFor('code-toolbar')).toBeNull()
    recordSurfaceHeight('code-toolbar', 36)
    expect(reservedHeightFor('code-toolbar')).toBe(36)
    // A zero/negative measurement never poisons the cache.
    recordSurfaceHeight('code-toolbar', 0)
    expect(reservedHeightFor('code-toolbar')).toBe(36)
  })

  it('reserveSurface/releaseSurface over a fake host (DOM shape in test/dom)', () => {
    resetSurfaceReservations()
    // The unit suite drives the buffer/evaluator with plain objects; the
    // real-DOM reserve/release behavior is pinned in the linkedom suite
    // (stream-stability.dom.test.ts).
    const writes: string[] = []
    const fakeHost = {
      style: {
        set minHeight(v: string) {
          writes.push('min-height:' + v)
        },
      },
      setAttribute(attr: string, value: string) {
        writes.push(attr + '=' + value)
      },
      removeAttribute(attr: string) {
        writes.push('-' + attr)
      },
    }
    reserveSurface(fakeHost as unknown as Element, 36)
    expect(writes).toContain('min-height:36px')
    expect(writes).toContain('data-vexel-reserved=36')
    releaseSurface(fakeHost as unknown as Element)
    expect(writes).toContain('min-height:')
    expect(writes).toContain('-data-vexel-reserved')
  })
})

describe('M180 — render-ahead with double-buffering', () => {
  interface FrameQueue {
    onFrame(cb: () => void): void
    flush(): void
    queued(): number
  }
  function frameQueue(): FrameQueue {
    const q: Array<() => void> = []
    return {
      onFrame: (cb) => q.push(cb),
      flush: () => {
        while (q.length > 0) (q.shift() as () => void)()
      },
      queued: () => q.length,
    }
  }
  /** Fake nodes: the buffer never inspects them, only swaps them. */
  const node = (label: string): Node => ({ label }) as unknown as Node
  const fakeHost = (): { el: HTMLElement; text: string[] } => {
    const state: { el: HTMLElement; text: string[] } = {
      el: { label: 'host' } as unknown as HTMLElement,
      text: ['live'],
    }
    ;(state.el as unknown as { replaceChildren: (...nodes: Node[]) => void }).replaceChildren = (
      ...nodes: Node[]
    ) => {
      state.text = nodes.map((n) => (n as unknown as { label: string }).label)
    }
    return state
  }

  it('commits the pending build on the next frame in ONE replaceChildren', () => {
    resetSurfaceReservations()
    const frames = frameQueue()
    const state = fakeHost()
    const buffer = createRenderAheadBuffer({
      onFrame: frames.onFrame,
      host: () => state.el,
    })
    buffer.beginNext(() => [node('refined')])
    // The live tree is untouched until the frame lands.
    expect(state.text).toEqual(['live'])
    expect(frames.queued()).toBe(1)
    frames.flush()
    expect(state.text).toEqual(['refined'])
    expect(buffer.stats()).toMatchObject({ built: 1, committed: 1, dropped: 0, coalesced: 0 })
  })

  it('a superseded build is dropped, never painted (no stale window)', () => {
    const frames = frameQueue()
    const state = fakeHost()
    const buffer = createRenderAheadBuffer({ onFrame: frames.onFrame, host: () => state.el })
    buffer.beginNext(() => [node('stale')])
    buffer.beginNext(() => [node('fresh')])
    frames.flush()
    expect(state.text).toEqual(['fresh'])
    expect(buffer.stats()).toMatchObject({ built: 2, committed: 1, dropped: 1 })
  })

  it('coalesces multiple beginNext calls into ONE frame callback', () => {
    const frames = frameQueue()
    const state = fakeHost()
    const buffer = createRenderAheadBuffer({ onFrame: frames.onFrame, host: () => state.el })
    buffer.beginNext(() => [node('a')])
    buffer.beginNext(() => [node('b')])
    expect(frames.queued()).toBe(1)
    expect(buffer.stats().coalesced).toBe(1)
    buffer.dispose()
  })

  it('invalidate drops the pending build without painting it', () => {
    const frames = frameQueue()
    const state = fakeHost()
    const buffer = createRenderAheadBuffer({ onFrame: frames.onFrame, host: () => state.el })
    buffer.beginNext(() => [node('stale')])
    buffer.invalidate()
    frames.flush()
    expect(state.text).toEqual(['live'])
    expect(buffer.stats().dropped).toBe(1)
    expect(buffer.stats().committed).toBe(0)
  })
})

describe('M180 — scroll stability ports: the M59 composition math', () => {
  // The full DOM behavior lives in the linkedom suite; here the ports are
  // plain fakes so the compensate-once rule is pinned deterministically.
  function fakePorts(state: {
    top: number
    height: number
    anchorOffset: number | null
    viewport?: number
    writes: number[]
  }): ScrollStabilityPorts {
    return {
      getScrollTop: () => state.top,
      setScrollTop: (t: number) => {
        state.top = t
        state.writes.push(t)
      },
      getScrollHeight: () => state.height,
      getViewportHeight: () => state.viewport ?? 600,
      getAnchorOffsetTop: () => state.anchorOffset,
    }
  }

  it('compensates once when heights above the reading position shrank', () => {
    const state = {
      top: 1200,
      height: 2000,
      anchorOffset: 1000,
      viewport: 600,
      writes: [] as number[],
    }
    commitRemovalsWithScrollStability([], fakePorts(state), () => {
      state.height = 1800 // 200 px removed above the anchor
    })
    expect(state.top).toBe(1000)
    expect(state.writes).toEqual([1000]) // exactly ONE compensation write
  })

  it('no compensation write when nothing moved or the anchor is unknown', () => {
    const state = {
      top: 500,
      height: 1200,
      anchorOffset: 1000,
      viewport: 600,
      writes: [] as number[],
    }
    commitRemovalsWithScrollStability([], fakePorts(state), () => {
      state.height = 1200 // delta 0
    })
    expect(state.top).toBe(500)
    expect(state.writes).toEqual([])
    const state2 = {
      top: 500,
      height: 1200,
      anchorOffset: null,
      viewport: 600,
      writes: [] as number[],
    }
    commitRemovalsWithScrollStability([], fakePorts(state2), () => {
      state2.height = 1100 // moved, but no anchor → no guess
    })
    expect(state2.top).toBe(500)
    expect(state2.writes).toEqual([])
  })

  it('keeps the scroll position when the reader is above the anchor (M59 rule)', () => {
    const state = {
      top: 900,
      height: 2000,
      anchorOffset: 1000,
      viewport: 600,
      writes: [] as number[],
    }
    commitRemovalsWithScrollStability([], fakePorts(state), () => {
      state.height = 1800
    })
    expect(state.top).toBe(900)
    expect(state.writes).toEqual([])
  })

  it('falls back to the plain commit when ports are unavailable', () => {
    const committed: RemovalAnchor[][] = []
    commitRemovalsWithScrollStability([], null, (anchors) => {
      committed.push([...anchors])
    })
    expect(committed).toHaveLength(1)
  })
})
