/**
 * M9 (milestones/M9.md) — the network-idle signal of the turn-state machine.
 *
 *   "Combine signals: the turn's completion anchors, presence/absence of
 *    the composer's stop/send affordance by role and position (not text),
 *    DOM mutation quiescence window (adaptive 250–600 ms), network idle
 *    from the observer hub."
 *
 * The completion anchors, the adaptive mutation window and the composer
 * affordance ship in the adapter and `stream-state.ts`; this module is the
 * fourth signal. The page is *streaming* while its network is still in
 * flight even when the DOM has briefly quiesced (the model pauses between
 * chunks, the composer polls) — quiescence alone would flip the detector to
 * idle mid-answer.
 *
 * Design:
 * - PURE module over injected ports (the activity subscription, the clock,
 *   the quiet window) — no timers, no polling: `isIdle()` answers from
 *   timestamps ON READ, the M10 rule. The unit suite drives it with fakes.
 * - The REAL resource-timing seam (a PerformanceObserver over `resource`
 *   entries) is constructed by boot.ts — the platform shell, OUTSIDE
 *   `src/features/` by the M10 guard ("No `setInterval` and no
 *   `PerformanceObserver` in feature code") — and feeds this tracker
 *   through `observeActivity`. An absent seam degrades to markActivity
 *   consumers only; the tracker never fabricates evidence.
 * - The quiet window defaults to the M9 quiescence ceiling (600 ms): the
 *   network signal can hold `streaming` exactly as long as the mutation
 *   window can, never longer — a background poller delays finalization no
 *   worse than a mutating ad already does (safe by construction: false
 *   streaming only delays; the machine's other arms still finalize).
 * - Shared singleton (`setSharedNetworkTracker`, installed by boot.ts; the
 *   same module-level pattern as the active adapter and the settings
 *   controller) + the hub-source slot (`setNetworkIdleHubSource`, installed
 *   by the lazy observer-hub factory): `sharedNetworkIdle()` routes through
 *   the hub once it materializes ("network idle FROM THE OBSERVER HUB") and
 *   falls back to the same tracker before that. Both abstain to idle — a
 *   missing signal must never fabricate streaming evidence.
 */

/** Quiet window: the M9 quiescence ceiling — busy evidence never outlives it. */
export const NETWORK_QUIET_MS = 600

export interface NetworkActivityTracker {
  /** Record a network tick (the boot seam's observer callback; tests). */
  markActivity(): void
  /** True while no network tick arrived within the quiet window. */
  isIdle(): boolean
  /** The negation, for readable call sites (the machine's streaming arm). */
  isBusy(): boolean
  /** Timestamp of the last tick, or null before any evidence. */
  lastActivityAt(): number | null
  /** The quiet window in effect (ms). Diagnostics-facing. */
  windowMs(): number
  dispose(): void
}

export interface NetworkActivityPorts {
  /**
   * Subscribe to network activity (the boot seam: resource-timing entries).
   * Returns the unsubscribe fn. Absent → the tracker answers only through
   * markActivity (tests, degenerate environments).
   */
  observeActivity?: (onActivity: () => void) => () => void
  now?: () => number
  /** Pin the quiet window (tests, callers with their own budget). */
  quietMs?: number
}

export function createNetworkActivityTracker(ports?: NetworkActivityPorts): NetworkActivityTracker {
  const quietMs = ports?.quietMs ?? NETWORK_QUIET_MS
  const now = ports?.now ?? (() => Date.now())
  let lastActivityAt: number | null = null
  let unsubscribed = false
  const unsubscribe = ports?.observeActivity?.(() => recordActivity()) ?? null

  function recordActivity(): void {
    if (unsubscribed) return
    lastActivityAt = now()
  }

  return {
    markActivity() {
      recordActivity()
    },
    isIdle() {
      return lastActivityAt === null || now() - lastActivityAt >= quietMs
    },
    isBusy() {
      return lastActivityAt !== null && now() - lastActivityAt < quietMs
    },
    lastActivityAt() {
      return lastActivityAt
    },
    windowMs() {
      return quietMs
    },
    dispose() {
      unsubscribed = true
      unsubscribe?.()
    },
  }
}

// ---------------------------------------------------------------------------
// Shared page tracker + the hub-source slot — the same module-level singleton
// pattern as the active adapter and the settings controller.
// ---------------------------------------------------------------------------

let shared: NetworkActivityTracker | null = null

/** boot.ts installs the page tracker (over the real resource-timing seam). */
export function setSharedNetworkTracker(tracker: NetworkActivityTracker | null): void {
  shared = tracker
}

/** The installed page tracker, or null before boot (absent = abstain). */
export function getSharedNetworkTracker(): NetworkActivityTracker | null {
  return shared
}

/** Test seam: drop the tracker so unrelated suites stay isolated. */
export function resetSharedNetworkTracker(): void {
  shared = null
}

let hubSource: (() => boolean) | null = null

/**
 * The lazy observer-hub factory installs the hub's `networkIdle()` here, so
 * the accessor answers THROUGH the observer hub once it materializes. null
 * (before the hub's chunk loads) falls back to the same shared tracker —
 * the hub delegates to it, so both paths agree.
 */
export function setNetworkIdleHubSource(source: (() => boolean) | null): void {
  hubSource = source
}

/** The page-level accessor boot.ts hands the adapter: hub-first, abstain-idle. */
export function sharedNetworkIdle(): boolean {
  if (hubSource) return hubSource()
  return shared?.isIdle() ?? true
}
