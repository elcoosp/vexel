/**
 * automation-guardrails — the M96 decision table for every automated
 * action Vexel takes on a third-party site.
 *
 * M96 (milestones/M96.md): "Codify what Vexel will and will not automate
 * on third-party sites, add technical guardrails and a documented ToS
 * review per site."
 *
 * Scope tasks pinned here (quoted verbatim):
 *   - "Technical enforcement: send actions require recent trusted user
 *      gesture; max rate per minute." — `planSend` refuses a composer
 *      send unless a trusted gesture (a real pointerdown/keydown, never
 *      a synthetic event) landed inside the freshness window, and unless
 *      fewer than the per-minute cap sits in the sliding rate window.
 *      The verdict is fail-closed and typed: KILL_SWITCH, NO_GESTURE,
 *      STALE_GESTURE, RATE_LIMITED — the caller surfaces the code, never
 *      guesses.
 *   - "Kill switch to disable automation globally." — `KILL_SWITCH`
 *      short-circuits BEFORE the gesture and rate checks: with the
 *      switch on, no automated send or host mutation passes whatever the
 *      ledger holds. The switch is a kill switch, not an opt-in — the
 *      default config leaves automation permitted (the attachment flows
 *      keep working) and flipping it off is the off position.
 *   - "Policy doc: human-initiated actions only; no auto-send loops; no
 *      scraping at scale; rate limits." — the prose lives in
 *      docs/security/automation-policy.md; the numbers here ARE the
 *      enforcement of its "rate limits" clause, and the send/mutation
 *      tables here are the enforcement of its "human-initiated" clause.
 *
 * Acceptance criteria (quoted where enforced by tests):
 *   - "Guardrails enforced by tests." — the deny table is exhaustive and
 *     pinned in packages/core/test/automation-guardrails.test.ts.
 *   - "Global kill switch works." — pinned the same way.
 *
 * The host-mutation table (`planMutation`) guards the automated clicks
 * Vexel already makes on host controls (the M41 attachment-chip remove):
 * kill switch + a recent gesture, no rate spend — mutations ride the
 * user's live intent, not the send budget.
 *
 * Pure, zero-dependency (the "boring, testable core" principle); the
 * gesture capture and the settings-backed switch live in the extension
 * (features/automation-guardrails.ts).
 */

/** A send may only ride a gesture newer than this (the "recent" bound). */
export const AUTOMATION_GESTURE_MAX_AGE_MS = 30_000

/** Max automated sends inside the sliding rate window. */
export const AUTOMATION_MAX_SENDS_PER_MINUTE = 10

/** The sliding window the send rate counts over (the "per minute" bound). */
export const AUTOMATION_RATE_WINDOW_MS = 60_000

/** Why an automated action was refused — the codes the UI surfaces. */
export type AutomationDenialCode = 'KILL_SWITCH' | 'NO_GESTURE' | 'STALE_GESTURE' | 'RATE_LIMITED'

export type AutomationDecision =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: AutomationDenialCode; readonly reason: string }

export interface AutomationGuardrailConfig {
  /** The global kill switch; true blocks every automated action. */
  killSwitch?: boolean
  /** Max age of a trusted gesture (default: AUTOMATION_GESTURE_MAX_AGE_MS). */
  gestureMaxAgeMs?: number
  /** Max sends inside the rate window (default: AUTOMATION_MAX_SENDS_PER_MINUTE). */
  maxSendsPerMinute?: number
  /** The sliding rate window (default: AUTOMATION_RATE_WINDOW_MS). */
  rateWindowMs?: number
}

export interface AutomationLedgerSnapshot {
  readonly killSwitch: boolean
  /** Timestamp of the newest trusted gesture; null before the first one. */
  readonly lastGestureAt: number | null
  /** Total gestures observed (monotonic — diagnostics only). */
  readonly gestureCount: number
  /** The send timestamps still inside the rate window. */
  readonly sendTimestamps: readonly number[]
}

export interface AutomationGuardrails {
  /** Record a trusted user gesture (a real pointerdown/keydown). */
  noteGesture(now: number): void
  /** Record one automated send (after a successful planSend). */
  noteSend(now: number): void
  /** The send verdict: kill switch, then gesture freshness, then rate. */
  planSend(now: number): AutomationDecision
  /** The host-mutation verdict: kill switch, then gesture freshness. */
  planMutation(now: number): AutomationDecision
  /** Flip the global kill switch at runtime (the settings seam). */
  setKillSwitch(on: boolean): void
  /** Clear the ledger to construction defaults (tests, host changes). */
  reset(): void
  /** The ledger state for diagnostics and tests. */
  snapshot(): AutomationLedgerSnapshot
}

function deny(code: AutomationDenialCode, reason: string): AutomationDecision {
  return { ok: false, code, reason }
}

const denyKillSwitch = (): AutomationDecision =>
  deny(
    'KILL_SWITCH',
    'automation is disabled by the global kill switch (settings.automation.enabled)'
  )
const denyNoGesture = (): AutomationDecision =>
  deny('NO_GESTURE', 'no trusted user gesture was observed — automation needs a human action first')
const denyStaleGesture = (ageMs: number, maxAgeMs: number): AutomationDecision =>
  deny(
    'STALE_GESTURE',
    'the last trusted user gesture is ' +
      String(ageMs) +
      ' ms old (limit: ' +
      String(maxAgeMs) +
      ' ms) — act on a fresh human action'
  )
const denyRateLimited = (max: number): AutomationDecision =>
  deny(
    'RATE_LIMITED',
    'the automated-send rate hit its cap of ' +
      String(max) +
      ' per minute — wait for the sliding rate to drain'
  )

/**
 * Create one guardrail ledger. Fail-closed everywhere: an unknown state
 * denies; the deny table runs cheapest-check-first (the kill switch
 * short-circuits before any ledger work).
 */
export function createAutomationGuardrails(
  config: AutomationGuardrailConfig = {}
): AutomationGuardrails {
  const gestureMaxAgeMs = config.gestureMaxAgeMs ?? AUTOMATION_GESTURE_MAX_AGE_MS
  const maxSends = config.maxSendsPerMinute ?? AUTOMATION_MAX_SENDS_PER_MINUTE
  const rateWindowMs = config.rateWindowMs ?? AUTOMATION_RATE_WINDOW_MS
  let killSwitch = config.killSwitch ?? false
  let lastGestureAt: number | null = null
  let gestureCount = 0
  const sendTimestamps: number[] = []

  const gestureDenial = (now: number): AutomationDecision | null => {
    if (lastGestureAt === null) return denyNoGesture()
    const age = now - lastGestureAt
    if (age > gestureMaxAgeMs) return denyStaleGesture(age, gestureMaxAgeMs)
    return null
  }

  return {
    noteGesture(now: number): void {
      lastGestureAt = now
      gestureCount += 1
    },
    noteSend(now: number): void {
      sendTimestamps.push(now)
    },
    planSend(now: number): AutomationDecision {
      if (killSwitch) return denyKillSwitch()
      const gesture = gestureDenial(now)
      if (gesture !== null) return gesture
      while (sendTimestamps.length > 0 && now - sendTimestamps[0]! >= rateWindowMs) {
        sendTimestamps.shift()
      }
      if (sendTimestamps.length >= maxSends) {
        return denyRateLimited(maxSends)
      }
      return { ok: true }
    },
    planMutation(now: number): AutomationDecision {
      if (killSwitch) return denyKillSwitch()
      return gestureDenial(now) ?? { ok: true }
    },
    setKillSwitch(on: boolean): void {
      killSwitch = on
    },
    reset(): void {
      killSwitch = config.killSwitch ?? false
      lastGestureAt = null
      gestureCount = 0
      sendTimestamps.length = 0
    },
    snapshot(): AutomationLedgerSnapshot {
      return {
        killSwitch,
        lastGestureAt,
        gestureCount,
        sendTimestamps: [...sendTimestamps],
      }
    },
  }
}
