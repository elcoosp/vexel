/**
 * automation-guardrails — the M96 core decision table (unit tests).
 *
 * milestones/M96.md scope, quoted verbatim:
 *   - "Technical enforcement: send actions require recent trusted user
 *      gesture; max rate per minute."
 *   - "Kill switch to disable automation globally."
 *   - "Policy doc: human-initiated actions only; no auto-send loops; no
 *      scraping at scale; rate limits."
 *
 * ROADMAP.md §14 / M96 acceptance criteria pinned here (quoted where the
 * test enforces them):
 *   - "Guardrails enforced by tests." — every denial is a typed,
 *     fail-closed decision, and the deny table below is exhaustive.
 *   - "Global kill switch works." — the switch short-circuits BEFORE the
 *     gesture and rate checks: automation off means no automated send or
 *     host mutation passes, whatever the gesture ledger says.
 *
 * The guard is pure and zero-dependency: the extension feature
 * (features/automation-guardrails.ts) feeds it trusted-gesture events and
 * consults it before every automated host-page action; the decision
 * tables here are the single source of that verdict.
 */
import { describe, expect, it } from 'vitest'
import {
  AUTOMATION_GESTURE_MAX_AGE_MS,
  AUTOMATION_MAX_SENDS_PER_MINUTE,
  AUTOMATION_RATE_WINDOW_MS,
  createAutomationGuardrails,
} from '../src/automation-guardrails.ts'

describe('M96 — the send decision table ("send actions require recent trusted user gesture; max rate per minute")', () => {
  it('blocks an automated send attempt with no gesture on the ledger', () => {
    const guard = createAutomationGuardrails()
    const decision = guard.planSend(1_000)
    expect(decision.ok).toBe(false)
    if (!decision.ok) {
      expect(decision.code).toBe('NO_GESTURE')
      expect(decision.reason).toContain('trusted user gesture')
    }
  })

  it('allows a send on a fresh gesture and records it against the rate', () => {
    const guard = createAutomationGuardrails()
    guard.noteGesture(1_000)
    expect(guard.planSend(2_000)).toEqual({ ok: true })
    guard.noteSend(2_000)
    expect(guard.snapshot().sendTimestamps).toEqual([2_000])
  })

  it('blocks a send on a stale gesture (older than the freshness window)', () => {
    const guard = createAutomationGuardrails()
    guard.noteGesture(0)
    const decision = guard.planSend(AUTOMATION_GESTURE_MAX_AGE_MS + 1)
    expect(decision.ok).toBe(false)
    if (!decision.ok) {
      expect(decision.code).toBe('STALE_GESTURE')
    }
  })

  it('blocks the send over the per-minute rate and recovers after the window', () => {
    const guard = createAutomationGuardrails()
    guard.noteGesture(0)
    // The caller's order is plan → act → noteSend; the cap therefore
    // denies the (max+1)-th send, not the max-th.
    for (let i = 0; i < AUTOMATION_MAX_SENDS_PER_MINUTE; i++) {
      expect(guard.planSend(1_000 + i)).toEqual({ ok: true })
      guard.noteSend(1_000 + i)
    }
    const denied = guard.planSend(1_200 + AUTOMATION_MAX_SENDS_PER_MINUTE)
    expect(denied.ok).toBe(false)
    if (!denied.ok) {
      expect(denied.code).toBe('RATE_LIMITED')
      expect(denied.reason).toContain('per minute')
    }
    // Every recorded send ages out of the sliding window → allowed again
    // (a fresh gesture rides along — the send check is rate-only here).
    guard.noteGesture(1_000 + AUTOMATION_RATE_WINDOW_MS)
    const decision = guard.planSend(1_100 + AUTOMATION_RATE_WINDOW_MS)
    expect(decision.ok).toBe(true)
  })

  it('prunes aged sends so the rate counts a sliding window, not all time', () => {
    const guard = createAutomationGuardrails()
    guard.noteGesture(0)
    for (let i = 0; i < AUTOMATION_MAX_SENDS_PER_MINUTE; i++) {
      guard.noteSend(i)
    }
    // All sends are older than the window; one more still fits the minute
    // (the gesture is refreshed — this scenario pins the rate, not the
    // freshness bound, which the stale-gesture test above owns).
    guard.noteGesture(AUTOMATION_RATE_WINDOW_MS)
    expect(guard.planSend(AUTOMATION_RATE_WINDOW_MS + 1)).toEqual({ ok: true })
  })
})

describe('M96 — the global kill switch ("Global kill switch works.")', () => {
  it('blocks sends before any other check while the switch is on', () => {
    const guard = createAutomationGuardrails({ killSwitch: true })
    guard.noteGesture(1_000)
    const decision = guard.planSend(1_100)
    expect(decision.ok).toBe(false)
    if (!decision.ok) {
      expect(decision.code).toBe('KILL_SWITCH')
    }
  })

  it('blocks host mutations while the switch is on and releases it when off', () => {
    const guard = createAutomationGuardrails({ killSwitch: true })
    guard.noteGesture(1_000)
    expect(guard.planMutation(1_100).ok).toBe(false)
    guard.setKillSwitch(false)
    expect(guard.planMutation(1_100)).toEqual({ ok: true })
  })

  it('defaults to automation permitted (the switch is a kill switch, not an opt-in)', () => {
    const guard = createAutomationGuardrails()
    guard.noteGesture(0)
    expect(guard.planSend(1)).toEqual({ ok: true })
    expect(guard.snapshot().killSwitch).toBe(false)
  })
})

describe('M96 — the mutation decision table (the automated host-control path)', () => {
  it('blocks a host mutation without a gesture and allows it on a fresh one', () => {
    const guard = createAutomationGuardrails()
    expect(guard.planMutation(1_000).ok).toBe(false)
    guard.noteGesture(1_000)
    expect(guard.planMutation(1_100)).toEqual({ ok: true })
  })

  it('does not spend the send rate on host mutations', () => {
    const guard = createAutomationGuardrails()
    guard.noteGesture(0)
    for (let i = 0; i < AUTOMATION_MAX_SENDS_PER_MINUTE + 5; i++) {
      expect(guard.planMutation(i)).toEqual({ ok: true })
    }
    expect(guard.snapshot().sendTimestamps).toHaveLength(0)
  })
})

describe('M96 — the constants are exported for the docs and the budgets', () => {
  it('pins the freshness window, the per-minute rate and the window length', () => {
    expect(AUTOMATION_GESTURE_MAX_AGE_MS).toBe(30_000)
    expect(AUTOMATION_MAX_SENDS_PER_MINUTE).toBe(10)
    expect(AUTOMATION_RATE_WINDOW_MS).toBe(60_000)
  })

  it('exposes a diagnostics snapshot with the ledger state', () => {
    const guard = createAutomationGuardrails({ killSwitch: false })
    guard.noteGesture(5)
    guard.noteGesture(10)
    guard.noteSend(12)
    expect(guard.snapshot()).toEqual({
      killSwitch: false,
      lastGestureAt: 10,
      gestureCount: 2,
      sendTimestamps: [12],
    })
  })

  it('reset() returns the ledger to its construction defaults', () => {
    const guard = createAutomationGuardrails({ killSwitch: true })
    guard.noteGesture(5)
    guard.noteSend(7)
    guard.setKillSwitch(false)
    guard.reset()
    expect(guard.snapshot()).toEqual({
      killSwitch: true,
      lastGestureAt: null,
      gestureCount: 0,
      sendTimestamps: [],
    })
    expect(guard.planSend(9).ok).toBe(false) // back to NO_GESTURE
  })
})
