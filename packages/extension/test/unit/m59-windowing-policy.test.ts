/**
 * M59 (milestones/M59.md) — the windowing policy decision table.
 *
 * Acceptance criterion pinned here (quoted verbatim from
 * milestones/M59.md, scope task 1): "Prefer `content-visibility:auto`
 * with accurate `contain-intrinsic-size` from measured heights; only
 * detach DOM as a last resort for ≥ 300 turns." Scope task 5: "opt-out
 * list of selectors for fixed descendants" ("Visual regression for
 * popovers/menus inside turns"). The pre-M59 pruner detached children on
 * any thread past keep-N + 4 (12 turns) — this suite fails until the
 * detach decision goes through the policy table.
 */
import { describe, expect, it } from 'vitest'
import {
  resolveDetachThreshold,
  decideWindowing,
  OPT_OUT_SELECTORS,
} from '../../src/features/windowing-policy.ts'

describe('M59 — detach is a last resort for ≥ 300 turns', () => {
  it('maps the aggressiveness setting to detach thresholds', () => {
    expect(resolveDetachThreshold('conservative')).toBe(600)
    expect(resolveDetachThreshold('balanced')).toBe(300)
    expect(resolveDetachThreshold('aggressive')).toBe(120)
  })

  it('decides content-visibility (no detach) below the threshold', () => {
    const verdict = decideWindowing({
      turnCount: 299,
      keepRecentTurns: 8,
      offscreen: true,
      aggressiveness: 'balanced',
    })
    expect(verdict.action).toBe('contain')
    expect(verdict.reason).toMatch(/below detach threshold/)
  })

  it('detaches only offscreen turns well above the keep-N line past the threshold', () => {
    const verdict = decideWindowing({
      turnCount: 500,
      keepRecentTurns: 8,
      offscreen: true,
      aggressiveness: 'balanced',
    })
    expect(verdict.action).toBe('detach')
    expect(verdict.reason).toMatch(/300\+ turns/)

    const kept = decideWindowing({
      turnCount: 500,
      keepRecentTurns: 8,
      offscreen: false,
      aggressiveness: 'balanced',
    })
    expect(kept.action).toBe('contain')

    const recent = decideWindowing({
      turnCount: 500,
      keepRecentTurns: 8,
      offscreen: true,
      aggressiveness: 'balanced',
      isRecent: true,
    })
    expect(recent.action).toBe('visible')
  })

  it('keeps turns with fixed descendants fully visible (popover opt-out)', () => {
    const popover = decideWindowing({
      turnCount: 500,
      keepRecentTurns: 8,
      offscreen: true,
      aggressiveness: 'balanced',
      containsFixedUI: true,
    })
    expect(popover.action).toBe('visible')
    expect(popover.reason).toMatch(/fixed descendant/)
  })

  it('carries the opt-out selector list for the Vexel UI stamps', () => {
    expect(OPT_OUT_SELECTORS.length).toBeGreaterThan(0)
    expect(OPT_OUT_SELECTORS.some((s) => s.includes('vx-popover') || s.includes('vexel'))).toBe(
      true
    )
  })

  it('disabling virtualization disables every action', () => {
    const verdict = decideWindowing({
      turnCount: 500,
      keepRecentTurns: 8,
      offscreen: true,
      aggressiveness: 'balanced',
      enabled: false,
    })
    expect(verdict.action).toBe('visible')
    expect(verdict.reason).toMatch(/disabled/)
  })
})
