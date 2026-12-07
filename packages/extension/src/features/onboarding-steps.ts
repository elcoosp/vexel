/**
 * M38 (milestones/M38.md) — the onboarding tour step machine.
 *
 * M38.md scope lines pinned here (quoted verbatim):
 *   "Gate by adapter detection; run once per profile with re-open from the
 *    popup."
 *   "Steps: try `/` on a built-in skill in a sandbox composer, connect a
 *    folder or pair the bridge, learn shortcuts; each step verifies success."
 *
 * M38.md acceptance criterion pinned here (quoted verbatim):
 *   - "Every step has a verifiable completion check."
 *
 * Design:
 * - PURE module (no DOM, no chrome.*, no rpc): the tour surface in
 *   `features/onboarding.ts` feeds it events (sandbox input, workspace
 *   resolution, cheat-sheet opens) and renders its per-step states. This
 *   keeps the M38 "each step verifies success" contract unit-testable —
 *   the DOM shell cannot silently advance a pending step.
 * - The sandbox check only accepts the REAL built-in skills
 *   (`BUILTIN_SKILLS`): the BUG-30 regression "the tour advertises
 *   non-existent skills" is impossible by construction, not by copy.
 * - Advancing requires `verified` OR an explicit `skipStep()` — the M38
 *   risk mitigation "skip always visible" is per-step, so a user without
 *   a bridge or a folder is never stranded, and a skipped step never
 *   counts as verified (`verifiedCount`).
 * - The workspace step verifies on EITHER path the plan names: a
 *   connected folder (`fs.status`) or a paired bridge (the M15 pairing
 *   record / the `bridge.pairingStatus` setting).
 */
import { BUILTIN_SKILLS } from './builtin-skills'
import { createSkillVerifier, type SandboxSkillCheck } from './sandbox-skill'

export type OnboardingStepId = 'skills' | 'workspace' | 'shortcuts'

/** Canonical step order — the tour renders exactly these, in order. */
export const ONBOARDING_STEP_IDS: readonly OnboardingStepId[] = ['skills', 'workspace', 'shortcuts']

/**
 * Per-step completion state: `pending` blocks advancing, `verified` is a
 * passed completion check, `skipped` is the explicit "Not now" escape.
 */
export type StepState = 'pending' | 'verified' | 'skipped'

export type { SandboxSkillCheck }

/**
 * The extension's verifier instance: bound to the REAL built-in skills, so
 * the BUG-30 "tour advertises non-existent skills" regression stays
 * impossible by construction. The factory lives in `sandbox-skill.ts`
 * (dependency-free, headless-runnable).
 */
export const verifySandboxSkill = createSkillVerifier(BUILTIN_SKILLS.map((s) => s.name))

export interface TourMachine {
  /** The current step id. */
  readonly step: OnboardingStepId
  /** Per-step completion states, indexed by step id. */
  readonly states: Record<OnboardingStepId, StepState>
  /** The tour is finished (advanced past the last step). */
  readonly done: boolean
  /** How many steps passed their completion check (skips excluded). */
  readonly verifiedCount: number
  /** Sandbox-composer input event (step 1 check). */
  sandboxInput(text: string): void
  /** Workspace resolution event (step 2 check: folder name or pairing). */
  workspaceResolved(folderName: string | null, bridgePaired: boolean): void
  /** Cheat-sheet open event (step 3 check). */
  cheatSheetOpened(): void
  /** Whether the current step may advance (verified or skipped). */
  canAdvance(): boolean
  /** Advance when allowed; returns whether the tour moved. */
  advance(): boolean
  /** Explicit per-step skip ("Not now") — unblocks, never verifies. */
  skipStep(): void
  /** Go back one step; states survive the round trip. */
  back(): boolean
}

export function createTourMachine(): TourMachine {
  const states = Object.fromEntries(
    ONBOARDING_STEP_IDS.map((id) => [id, 'pending' as StepState])
  ) as Record<OnboardingStepId, StepState>
  let index = 0
  let finished = false

  const machine: TourMachine = {
    get step(): OnboardingStepId {
      return ONBOARDING_STEP_IDS[index] as OnboardingStepId
    },
    get states(): Record<OnboardingStepId, StepState> {
      return states
    },
    get done(): boolean {
      return finished
    },
    get verifiedCount(): number {
      return ONBOARDING_STEP_IDS.filter((id) => states[id] === 'verified').length
    },
    sandboxInput(text: string): void {
      if (states.skills === 'skipped') return
      states.skills = verifySandboxSkill(text).ok ? 'verified' : 'pending'
    },
    workspaceResolved(folderName: string | null, bridgePaired: boolean): void {
      if (states.workspace === 'skipped') return
      states.workspace = folderName !== null || bridgePaired ? 'verified' : 'pending'
    },
    cheatSheetOpened(): void {
      if (states.shortcuts === 'skipped') return
      states.shortcuts = 'verified'
    },
    canAdvance(): boolean {
      return states[machine.step] !== 'pending'
    },
    advance(): boolean {
      if (finished) return false
      if (!machine.canAdvance()) return false
      if (index >= ONBOARDING_STEP_IDS.length - 1) {
        finished = true
        return true
      }
      index += 1
      return true
    },
    skipStep(): void {
      states[machine.step] = 'skipped'
    },
    back(): boolean {
      if (index === 0 || finished) return false
      index -= 1
      return true
    },
  }
  return machine
}
