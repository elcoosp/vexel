/**
 * automation-guardrails — the M96 extension seam (unit tests).
 *
 * milestones/M96.md scope pinned here (quoted verbatim):
 *   - "Technical enforcement: send actions require recent trusted user
 *      gesture; max rate per minute." — the extension gate filters
 *      gestures on `isTrusted` (a synthetic or page-world event never
 *      counts as a human) and answers the core deny table on
 *      `planComposerSend`.
 *   - "Kill switch to disable automation globally." — the gate reads
 *      `settings.automation.enabled` (the M6-style kill switch, default
 *      ON) and a flipped switch denies sends AND host mutations.
 *
 * ROADMAP.md §14 / M96 test plan line pinned here:
 *   - "E2E: attempt automated send is blocked." — the e2e scenario is
 *     the gate verdict: an automated send attempt with no human gesture
 *     is refused with NO_GESTURE, with a stale one with STALE_GESTURE,
 *     and with the switch off with KILL_SWITCH. (Today no send path
 *     exists by design — the M95 "never auto-sends" posture — so the
 *     gate IS the enforcement point; the attachment-chip remove, the one
 *     automated host mutation that exists, consults the same table in
 *     the DOM suite.)
 */
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, type VexelSettings } from '../../src/settings/schema'
import {
  automationGateSnapshot,
  noteAutomationGesture,
  noteAutomationSend,
  noteAutomationUserIntent,
  planComposerSend,
  planHostMutation,
  resetAutomationGateForTests,
  setAutomationKillSwitchProvider,
} from '../../src/features/automation-guardrails'

const T0 = 1_700_000_000_000

afterEach(() => {
  resetAutomationGateForTests()
})

describe('M96 — the trusted-gesture capture', () => {
  it('records only isTrusted events (a synthetic event is never a human)', () => {
    noteAutomationGesture({ isTrusted: false }, T0)
    expect(automationGateSnapshot().gestureCount).toBe(0)
    noteAutomationGesture({ isTrusted: true }, T0)
    expect(automationGateSnapshot().gestureCount).toBe(1)
    noteAutomationGesture({}, T0) // absent flag — page-world dispatch
    expect(automationGateSnapshot().gestureCount).toBe(1)
  })

  it('records the isolated-world UI intent without an event object', () => {
    noteAutomationUserIntent(T0)
    expect(automationGateSnapshot().lastGestureAt).toBe(T0)
  })
})

describe('M96 — "E2E: attempt automated send is blocked."', () => {
  it('refuses an automated send attempt with no human gesture', () => {
    const decision = planComposerSend(T0)
    expect(decision.ok).toBe(false)
    if (!decision.ok) expect(decision.code).toBe('NO_GESTURE')
  })

  it('refuses a send on a stale gesture and allows it on a fresh one', () => {
    noteAutomationGesture({ isTrusted: true }, T0)
    const stale = planComposerSend(T0 + 30_001)
    expect(stale.ok).toBe(false)
    if (!stale.ok) expect(stale.code).toBe('STALE_GESTURE')
    noteAutomationGesture({ isTrusted: true }, T0 + 30_002)
    expect(planComposerSend(T0 + 30_100)).toEqual({ ok: true })
    noteAutomationSend(T0 + 30_100)
    expect(automationGateSnapshot().sendTimestamps).toEqual([T0 + 30_100])
  })

  it('refuses the send over the per-minute rate', () => {
    noteAutomationUserIntent(T0)
    for (let i = 0; i < 10; i++) {
      expect(planComposerSend(T0 + i)).toEqual({ ok: true })
      noteAutomationSend(T0 + i)
    }
    const denied = planComposerSend(T0 + 500)
    expect(denied.ok).toBe(false)
    if (!denied.ok) expect(denied.code).toBe('RATE_LIMITED')
  })
})

describe('M96 — "Global kill switch works."', () => {
  it('denies sends and host mutations while settings.automation.enabled is off', () => {
    setAutomationKillSwitchProvider(() => true)
    noteAutomationGesture({ isTrusted: true }, T0)
    const send = planComposerSend(T0 + 1)
    expect(send.ok).toBe(false)
    if (!send.ok) expect(send.code).toBe('KILL_SWITCH')
    const mutation = planHostMutation(T0 + 1)
    expect(mutation.ok).toBe(false)
    if (!mutation.ok) expect(mutation.code).toBe('KILL_SWITCH')
  })

  it('defaults to permitted (the switch is a kill switch, not an opt-in)', () => {
    // No chrome in the unit env → the settings snapshot answers the
    // defaults, where automation.enabled === true.
    expect(DEFAULT_SETTINGS.automation.enabled).toBe(true)
    expect(planComposerSend(T0).ok).toBe(false) // NO_GESTURE, not KILL_SWITCH
    const decision = planComposerSend(T0) as { ok: false; code: string }
    expect(decision.code).toBe('NO_GESTURE')
  })

  it('allows the host mutation on a fresh intent (the M41 chip-remove path)', () => {
    noteAutomationUserIntent(T0)
    expect(planHostMutation(T0 + 5)).toEqual({ ok: true })
    expect(automationGateSnapshot().sendTimestamps).toHaveLength(0)
  })
})

describe('M96 — the settings doc carries the automation switch', () => {
  it('the default document enables automation with the guardrails armed', () => {
    const doc: VexelSettings = DEFAULT_SETTINGS
    expect(doc.automation.enabled).toBe(true)
  })
})
