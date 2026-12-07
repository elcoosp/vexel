/**
 * M38 (milestones/M38.md) — onboarding v2: verifiable tour steps.
 *
 * M38.md scope line pinned here (quoted verbatim):
 *   "Steps: try `/` on a built-in skill in a sandbox composer, connect a
 *    folder or pair the bridge, learn shortcuts; each step verifies success."
 *
 * M38.md acceptance criterion pinned here (quoted verbatim):
 *   - "Every step has a verifiable completion check."
 *
 * The machine is PURE (no DOM): the tour surface in `features/onboarding.ts`
 * feeds it events and renders its states. The sandbox check only accepts
 * the REAL built-in skills — the BUG-30 "advertises non-existent skills"
 * regression must stay impossible by construction.
 */
import { describe, expect, it } from 'vitest'
import {
  ONBOARDING_STEP_IDS,
  createTourMachine,
  verifySandboxSkill,
  type StepState,
} from '../../src/features/onboarding-steps'

describe('M38 — verifySandboxSkill (sandbox composer check)', () => {
  it('accepts a real built-in skill invocation', () => {
    const res = verifySandboxSkill('/review-pr please look at this diff')
    expect(res.ok).toBe(true)
    expect(res.skill).toBe('review-pr')
  })

  it('accepts the bare skill token without arguments', () => {
    expect(verifySandboxSkill('/architect').ok).toBe(true)
  })

  it('rejects skills that are not built-ins (BUG-30 honesty rule)', () => {
    for (const text of ['/fix-bug', '/explain-architecture', '/totally-made-up']) {
      const res = verifySandboxSkill(text)
      expect(res.ok).toBe(false)
      expect(res.skill).toBeNull()
    }
  })

  it('rejects a bare slash, plain text and empty input', () => {
    expect(verifySandboxSkill('/').ok).toBe(false)
    expect(verifySandboxSkill('hello world').ok).toBe(false)
    expect(verifySandboxSkill('').ok).toBe(false)
    expect(verifySandboxSkill('   /review-pr').ok).toBe(false)
  })
})

describe('M38 — the tour machine verifies every step before advancing', () => {
  it('starts on the skills step with every step pending', () => {
    const tour = createTourMachine()
    expect(tour.step).toBe('skills')
    expect(Object.values(tour.states)).toEqual<StepState[]>(['pending', 'pending', 'pending'])
    expect(tour.canAdvance()).toBe(false)
  })

  it('a verified sandbox skill unlocks the first advance', () => {
    const tour = createTourMachine()
    tour.sandboxInput('/debug-root-cause why does the build fail')
    expect(tour.states.skills).toBe('verified')
    expect(tour.advance()).toBe(true)
    expect(tour.step).toBe('workspace')
  })

  it('the workspace step verifies with a folder OR a paired bridge (either)', () => {
    const tour = createTourMachine()
    tour.sandboxInput('/test-suite')
    tour.advance()
    tour.workspaceResolved(null, false)
    expect(tour.canAdvance()).toBe(false)
    tour.workspaceResolved(null, true)
    expect(tour.states.workspace).toBe('verified')
    expect(tour.advance()).toBe(true)
  })

  it('the shortcuts step verifies when the cheat sheet was opened', () => {
    const tour = createTourMachine()
    tour.sandboxInput('/architect')
    tour.advance()
    tour.workspaceResolved('my-project', false)
    tour.advance()
    expect(tour.step).toBe('shortcuts')
    tour.cheatSheetOpened()
    expect(tour.states.shortcuts).toBe('verified')
    expect(tour.advance()).toBe(true)
    expect(tour.done).toBe(true)
  })

  it('skip marks the step skipped (never verified) and unblocks the tour', () => {
    const tour = createTourMachine()
    tour.skipStep()
    expect(tour.states.skills).toBe('skipped')
    expect(tour.canAdvance()).toBe(true)
    expect(tour.verifiedCount).toBe(0)
    expect(tour.advance()).toBe(true)
  })

  it('advance is refused while the current step is pending — no silent skip', () => {
    const tour = createTourMachine()
    expect(tour.advance()).toBe(false)
    expect(tour.step).toBe('skills')
  })

  it('verifiedCount counts only verified steps at the end', () => {
    const tour = createTourMachine()
    tour.sandboxInput('/review-pr')
    tour.advance()
    tour.skipStep()
    tour.advance()
    tour.cheatSheetOpened()
    tour.advance()
    expect(tour.done).toBe(true)
    expect(tour.verifiedCount).toBe(2)
  })

  it('back() re-opens the previous step without losing its verified state', () => {
    const tour = createTourMachine()
    tour.sandboxInput('/sql-perf')
    tour.advance()
    tour.workspaceResolved('proj', false)
    expect(tour.back()).toBe(true)
    expect(tour.step).toBe('skills')
    expect(tour.states.skills).toBe('verified')
    expect(tour.advance()).toBe(true)
    expect(tour.step).toBe('workspace')
    expect(tour.states.workspace).toBe('verified')
  })

  it('re-verifying with an invalid sandbox input keeps the step pending', () => {
    const tour = createTourMachine()
    tour.sandboxInput('/review-pr')
    expect(tour.states.skills).toBe('verified')
    tour.sandboxInput('/fix-bug')
    expect(tour.states.skills).toBe('pending')
    expect(tour.canAdvance()).toBe(false)
  })

  it('exposes the canonical step order', () => {
    expect([...ONBOARDING_STEP_IDS]).toEqual(['skills', 'workspace', 'shortcuts'])
  })
})
