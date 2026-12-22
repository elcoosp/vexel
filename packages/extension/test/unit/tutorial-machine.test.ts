/**
 * M194 (milestones/M194.md) — the interactive tutorial framework.
 *
 * M194.md acceptance criteria pinned here (RED first):
 *   - "Tutorials verifiable step by step." (every step carries a
 *     verification probe; a step is recorded verified ONLY through the
 *     probe verdict, the cursor advances to the first pending step and
 *     completion stamps completedAt)
 *   - "Progress tracking local only." (the envelope carries step states +
 *     cursor + stamps and NOTHING else — no prompt or answer content —
 *     and round-trips through the committed M3 structural validator)
 *
 * Scope tasks pinned here: "Tutorial framework using the sandbox
 * composer." (the TUTORIALS registry rides the real composer seams: the
 * @ attach chip, the composer draft, the M95 workflow run), "Progress
 * tracking local only" (the vexel:tutorials:v1 envelope within the M3
 * namespace budget).
 */
import { describe, expect, it } from 'vitest'

import {
  TUTORIALS,
  TUTORIAL_PROBE_VOCABULARY,
  tutorialIds,
  advanceCursor,
  isTutorialComplete,
  recordStepState,
  startTutorial,
  validateTutorialProgressEnvelope,
  TUTORIAL_PROGRESS_BUDGET_BYTES,
  type TutorialProgressV1,
} from '../../src/features/tutorial-steps.ts'
import { TUTORIAL_PROGRESS_STORE_DEF } from '../../src/storage/namespaces.ts'

describe('M194 tutorial registry ("Tutorial framework using the sandbox composer.")', () => {
  it('registers two tutorials whose steps ride real composer seams', () => {
    expect(tutorialIds()).toEqual(['context-first-prompt', 'run-a-workflow'])
    for (const tutorial of TUTORIALS) {
      expect(tutorial.steps.length, tutorial.id).toBeGreaterThanOrEqual(3)
      const ids = tutorial.steps.map((step) => step.id)
      expect(new Set(ids).size).toBe(ids.length)
      for (const step of tutorial.steps) {
        expect(TUTORIAL_PROBE_VOCABULARY).toContain(step.probe)
        expect(step.titleKey.length, step.id).toBeGreaterThan(0)
        expect(step.bodyKey.length, step.id).toBeGreaterThan(0)
      }
    }
  })

  it('the context-first tutorial probes the @ attach chip and the composer draft', () => {
    const context = TUTORIALS.find((entry) => entry.id === 'context-first-prompt')
    expect(context).toBeDefined()
    const probes = context!.steps.map((step) => step.probe)
    expect(probes).toContain('composer-at-chip')
    expect(probes).toContain('composer-prompt-draft')
  })

  it('the workflow tutorial probes the M95 workflow run seam', () => {
    const workflow = TUTORIALS.find((entry) => entry.id === 'run-a-workflow')
    expect(workflow).toBeDefined()
    expect(workflow!.steps.map((step) => step.probe)).toContain('workflow-run-started')
  })
})

describe('M194 progress machine ("Tutorials verifiable step by step.")', () => {
  const context = TUTORIALS.find((entry) => entry.id === 'context-first-prompt')!

  it('starts a tutorial with every step pending and the cursor on step 0', () => {
    const progress = startTutorial({}, context.id, 1000)
    const entry = progress.tutorials[context.id]!
    expect(entry.stepIndex).toBe(0)
    expect(entry.completedAt).toBe(0)
    expect(Object.values(entry.states)).toEqual(context.steps.map(() => 'pending'))
    expect(entry.updatedAt).toBe(1000)
  })

  it('records a verified step only through a passing probe verdict', () => {
    let progress = startTutorial({}, context.id, 1000)
    const first = context.steps[0]!
    const verified = recordStepState(progress, context, first.id, 'verified', 2000, true)
    expect(verified.progress.tutorials[context.id]!.states[first.id]).toBe('verified')
    // The cursor moved to the first still-pending step.
    expect(verified.progress.tutorials[context.id]!.stepIndex).toBe(1)
    // Refuses a probe-mismatched record: the machine will not mark a step
    // verified when the caller did not run its probe.
    const unverified = recordStepState(progress, context, first.id, 'verified', 2000, false)
    expect(unverified.error).toMatch(/probe/)
    expect(unverified.progress).toBe(progress)
  })

  it('fail-closed: unknown step ids and out-of-range transitions refuse', () => {
    const progress = startTutorial({}, context.id, 1000)
    const unknown = recordStepState(progress, context, 'no-such-step', 'verified', 2000, true)
    expect(unknown.error).toMatch(/unknown step/i)
    expect(unknown.progress).toBe(progress)
    const rewind = recordStepState(progress, context, context.steps[2]!.id, 'verified', 2000, true)
    expect(rewind.error).toMatch(/cursor/i)
    expect(rewind.progress).toBe(progress)
  })

  it('completion stamps completedAt and skips keep the step walkable', () => {
    let progress = startTutorial({}, context.id, 1000)
    for (const step of context.steps) {
      progress = recordStepState(progress, context, step.id, 'verified', 3000, true).progress
    }
    expect(isTutorialComplete(progress, context.id)).toBe(true)
    expect(progress.tutorials[context.id]!.completedAt).toBe(3000)
    // A skipped step also clears the cursor (the "skip ahead" path).
    let skipped = startTutorial({}, context.id, 1000)
    skipped = recordStepState(
      skipped,
      context,
      context.steps[0]!.id,
      'skipped',
      1100,
      true
    ).progress
    expect(skipped.tutorials[context.id]!.states[context.steps[0]!.id]).toBe('skipped')
    expect(skipped.tutorials[context.id]!.stepIndex).toBe(1)
  })
})

describe('M194 progress envelope ("Progress tracking local only.")', () => {
  it('round-trips through the committed M3 structural validator', () => {
    let progress: TutorialProgressV1 = {}
    for (const tutorial of TUTORIALS) {
      progress = startTutorial(progress, tutorial.id, 1000)
    }
    const context = TUTORIALS[0]!
    progress = recordStepState(
      progress,
      context,
      context.steps[0]!.id,
      'verified',
      2000,
      true
    ).progress
    expect(TUTORIAL_PROGRESS_STORE_DEF.validate(progress)).toBe(true)
    expect(TUTORIAL_PROGRESS_STORE_DEF.validate({ version: 2, tutorials: {} })).toBe(false)
    expect(TUTORIAL_PROGRESS_STORE_DEF.validate({ version: 1, tutorials: { x: {} } })).toBe(false)
  })

  it('the registry-anchored deep check refuses unknown tutorials, steps and cursors', () => {
    let progress: TutorialProgressV1 = startTutorial({}, TUTORIALS[0]!.id, 1000)
    const deep = validateTutorialProgressEnvelope(progress, TUTORIALS)
    expect(deep.ok).toBe(true)
    expect(deep.problems).toEqual([])
    const alien = {
      version: 1 as const,
      tutorials: { 'no-such-tutorial': progress.tutorials[TUTORIALS[0]!.id]! },
    }
    expect(validateTutorialProgressEnvelope(alien, TUTORIALS).problems[0]).toMatch(
      /unknown tutorial/i
    )
    const badStep = {
      version: 1 as const,
      tutorials: {
        [TUTORIALS[0]!.id]: {
          states: { 'no-such-step': 'verified' },
          stepIndex: 0,
          updatedAt: 0,
          completedAt: 0,
        },
      },
    }
    expect(validateTutorialProgressEnvelope(badStep, TUTORIALS).problems[0]).toMatch(
      /unknown step/i
    )
    const badCursor = {
      version: 1 as const,
      tutorials: {
        [TUTORIALS[0]!.id]: {
          states: {},
          stepIndex: 99,
          updatedAt: 0,
          completedAt: 0,
        },
      },
    }
    expect(validateTutorialProgressEnvelope(badCursor, TUTORIALS).problems[0]).toMatch(/cursor/i)
  })

  it('both tutorials fully recorded fit the 16 KiB namespace budget', () => {
    let progress: TutorialProgressV1 = {}
    for (const tutorial of TUTORIALS) {
      progress = startTutorial(progress, tutorial.id, 1000)
      for (const step of tutorial.steps) {
        progress = recordStepState(progress, tutorial, step.id, 'verified', 2000, true).progress
      }
    }
    const bytes = JSON.stringify(progress).length
    expect(bytes).toBeLessThanOrEqual(TUTORIAL_PROGRESS_BUDGET_BYTES)
    expect(bytes).toBeGreaterThan(0)
  })

  it('the envelope never carries prompt or answer content (states only)', () => {
    let progress: TutorialProgressV1 = startTutorial({}, TUTORIALS[0]!.id, 1000)
    progress = recordStepState(
      progress,
      TUTORIALS[0]!,
      TUTORIALS[0]!.steps[0]!.id,
      'verified',
      2000,
      true
    ).progress
    // Structural: every key is a registry tutorial/step id and every value
    // is a state or stamp — there is no slot where content could ride.
    for (const [tutorialId, entry] of Object.entries(progress.tutorials)) {
      expect(tutorialIds()).toContain(tutorialId)
      for (const [key, value] of Object.entries(entry)) {
        expect(['states', 'stepIndex', 'updatedAt', 'completedAt']).toContain(key)
        if (key === 'states') {
          for (const [stepId, state] of Object.entries(value as Record<string, string>)) {
            expect(TUTORIALS.flatMap((t) => t.steps.map((s) => s.id))).toContain(stepId)
            expect(['pending', 'verified', 'skipped']).toContain(state)
          }
        } else {
          expect(typeof value).toBe('number')
        }
      }
    }
  })
})
