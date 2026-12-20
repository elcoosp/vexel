/**
 * M9 (milestones/M9.md) — the network-idle signal of the turn-state machine.
 *
 * M9.md scope line pinned here (quoted verbatim):
 *   "Combine signals: `data-complete` on the turn, presence/absence of the
 *    composer's stop/send affordance by role and position (not text), DOM
 *    mutation quiescence window (adaptive 250–600 ms), network idle from the
 *    observer hub."
 *
 * The first three signals shipped with the M9 detector; the fourth — network
 * idle — arrives here. The tracker is a PURE module over injected ports (the
 * activity subscription, the clock, the quiet window): the unit suite drives
 * it deterministically with fakes, exactly like the stream-state tracker and
 * the observer hub. The REAL resource-timing seam (PerformanceObserver over
 * `resource` entries) is constructed by boot.ts — outside `src/features/` by
 * the M10 guard ("No `setInterval` and no `PerformanceObserver` in feature
 * code"), which then feeds this tracker through `observeActivity`.
 *
 * Semantics (safe by construction, mirroring the M9 quiescence rule):
 * - No evidence (no activity ever recorded) → idle: a missing signal must
 *   never fabricate streaming evidence.
 * - A recency window (default 600 ms, the M9 quiescence ceiling) answers
 *   idle/busy from timestamps ON READ — no timers, no polling (M10).
 * - A false busy only delays finalization (safe); a false idle cannot
 *   finalize a card by itself (the machine's other arms hold).
 */
import { describe, expect, it } from 'vitest'
import {
  NETWORK_QUIET_MS,
  createNetworkActivityTracker,
  getSharedNetworkTracker,
  resetSharedNetworkTracker,
  setNetworkIdleHubSource,
  setSharedNetworkTracker,
  sharedNetworkIdle,
} from '../../src/features/network-idle.ts'

describe('M9 — createNetworkActivityTracker (pure, injected ports)', () => {
  it('answers idle with no evidence (no activity ever recorded)', () => {
    const tracker = createNetworkActivityTracker({ now: () => 1_000 })
    expect(tracker.isIdle()).toBe(true)
    expect(tracker.isBusy()).toBe(false)
    expect(tracker.lastActivityAt()).toBeNull()
  })

  it('answers busy while activity is inside the quiet window, idle after it', () => {
    let clock = 5_000
    const tracker = createNetworkActivityTracker({ now: () => clock })
    tracker.markActivity()
    expect(tracker.lastActivityAt()).toBe(5_000)
    clock = 5_000 + NETWORK_QUIET_MS - 1
    expect(tracker.isBusy()).toBe(true)
    expect(tracker.isIdle()).toBe(false)
    clock = 5_000 + NETWORK_QUIET_MS
    expect(tracker.isIdle()).toBe(true)
    expect(tracker.isBusy()).toBe(false)
  })

  it('renews the window on every mark (a steady stream stays busy)', () => {
    let clock = 0
    const tracker = createNetworkActivityTracker({ now: () => clock })
    for (const gap of [120, 240, 120, 240]) {
      clock += gap
      tracker.markActivity()
      expect(tracker.isBusy()).toBe(true)
    }
    clock += NETWORK_QUIET_MS
    expect(tracker.isIdle()).toBe(true)
  })

  it('windowMs() reports the quiet window; quietMs pins it (tests, callers)', () => {
    expect(createNetworkActivityTracker({ now: () => 0 }).windowMs()).toBe(NETWORK_QUIET_MS)
    const pinned = createNetworkActivityTracker({ now: () => 0, quietMs: 250 })
    expect(pinned.windowMs()).toBe(250)
    pinned.markActivity()
    expect(pinned.isIdle()).toBe(false)
  })

  it('NETWORK_QUIET_MS sits at the M9 quiescence ceiling (600 ms)', () => {
    // The conservative end: an unclassified fetch holds streaming evidence
    // as long as the mutation window can, never longer.
    expect(NETWORK_QUIET_MS).toBe(600)
  })

  it('routes observeActivity ticks into markActivity; dispose() unsubscribes', () => {
    let clock = 0
    let tick: (() => void) | null = null
    let unsubscribed = false
    const tracker = createNetworkActivityTracker({
      now: () => clock,
      observeActivity: (cb) => {
        tick = cb
        return () => {
          unsubscribed = true
        }
      },
    })
    expect(tick).toBeTypeOf('function')
    tick!()
    expect(tracker.isBusy()).toBe(true)
    clock += NETWORK_QUIET_MS
    expect(tracker.isIdle()).toBe(true)
    // A late tick after dispose must not resurrect activity.
    tracker.dispose()
    expect(unsubscribed).toBe(true)
    tick!()
    expect(tracker.isIdle()).toBe(true)
    expect(tracker.lastActivityAt()).toBe(0)
  })

  it('works without observeActivity (markActivity-driven: tests, degenerate envs)', () => {
    const tracker = createNetworkActivityTracker()
    tracker.markActivity()
    expect(tracker.isBusy()).toBe(true)
  })

  it('a 0-quietMs pin answers idle immediately after the tick (boundary)', () => {
    const tracker = createNetworkActivityTracker({ now: () => 10, quietMs: 0 })
    tracker.markActivity()
    expect(tracker.isIdle()).toBe(true)
  })
})

describe('M9 — the shared page tracker (the boot-installed singleton)', () => {
  it('abstains to idle while no tracker is installed (no fabricated evidence)', () => {
    resetSharedNetworkTracker()
    expect(getSharedNetworkTracker()).toBeNull()
    expect(sharedNetworkIdle()).toBe(true)
  })

  it('exposes the installed tracker and answers through it', () => {
    resetSharedNetworkTracker()
    let clock = 0
    const tracker = createNetworkActivityTracker({ now: () => clock })
    setSharedNetworkTracker(tracker)
    expect(getSharedNetworkTracker()).toBe(tracker)
    tracker.markActivity()
    expect(sharedNetworkIdle()).toBe(false)
    clock += NETWORK_QUIET_MS
    expect(sharedNetworkIdle()).toBe(true)
    resetSharedNetworkTracker()
    expect(sharedNetworkIdle()).toBe(true)
  })

  it('routes through the observer hub once the hub source is installed', () => {
    resetSharedNetworkTracker()
    setSharedNetworkTracker(createNetworkActivityTracker({ now: () => 0 }))
    // The lazy hub factory installs itself as the source (observer-hub.ts);
    // the accessor must prefer it over the bare tracker.
    let hubAnswer = true
    setNetworkIdleHubSource(() => hubAnswer)
    getSharedNetworkTracker()!.markActivity()
    expect(sharedNetworkIdle()).toBe(true) // hub answers, not the tracker
    hubAnswer = false
    expect(sharedNetworkIdle()).toBe(false)
    // Source removed: the accessor falls back to the same tracker — the
    // tracker saw activity at now=0 with the clock frozen, so it answers
    // busy (the pre-hub answer), never a fabricated idle.
    setNetworkIdleHubSource(null)
    expect(sharedNetworkIdle()).toBe(false)
    resetSharedNetworkTracker()
  })
})
