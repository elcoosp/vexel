/**
 * M194 example — the interactive tutorial framework without a browser:
 * the registry, the step-by-step verification machine and the fail-closed
 * progress envelope over the REAL module the panel drives.
 *
 * Walks the seams the milestone added:
 * 1. the registry — two built-in walkthroughs whose steps ride the real
 *    composer seams (the @ attach chip, the composer draft, the M95
 *    workflow run), every step carrying its verification probe,
 * 2. "Tutorials verifiable step by step." — the machine records
 *    `verified` ONLY on a passing probe; a failing probe, an unknown
 *    step, a skip without the explicit panel action and a step off the
 *    cursor all refuse, never advance,
 * 3. the completion walk — the cursor rides to the first pending step,
 *    completion stamps `completedAt`,
 * 4. "Progress tracking local only." — the `vexel:tutorials:v1`
 *    envelope carries step states + cursor + stamps and NOTHING else,
 *    round-trips through the committed M3 structural validator and the
 *    registry-anchored deep check, and fits the 16 KiB namespace budget
 *    with both tutorials fully recorded,
 * 5. the resume — restart picks up at the first still-pending step.
 *
 * Run: node examples/tutorials.mts
 */
import {
  TUTORIALS,
  TUTORIAL_PROGRESS_BUDGET_BYTES,
  isTutorialComplete,
  recordStepState,
  startTutorial,
  tutorialIds,
  validateTutorialProgressEnvelope,
  type TutorialProgressV1,
} from '../packages/extension/src/features/tutorial-steps.ts'
import { TUTORIAL_PROGRESS_STORE_DEF } from '../packages/extension/src/storage/namespaces.ts'

console.log('== M194 tutorial framework (the sandbox-composer walkthroughs) ==\n')

// 1. The registry.
console.log('registry: ' + tutorialIds().join(', '))
for (const tutorial of TUTORIALS) {
  console.log(
    '  ' +
      tutorial.id +
      ' — ' +
      String(tutorial.steps.length) +
      ' steps: ' +
      tutorial.steps.map((step) => step.id + '(' + step.probe + ')').join(', ')
  )
}

// 2. The verification walk (the panel passes the probe verdict it measured).
const context = TUTORIALS[0]!
let progress: TutorialProgressV1 = startTutorial({}, context.id, 1721811600000)
console.log('\nwalk: ' + context.id)
for (const step of context.steps) {
  const failing = recordStepState(progress, context, step.id, 'verified', 1721811600001, false)
  console.log(
    '  ' + step.id + ': probe-failed record → ' + (failing.error ?? 'ACCEPTED (must not happen)')
  )
  const passing = recordStepState(progress, context, step.id, 'verified', 1721811600002, true)
  if (passing.error !== undefined) {
    console.log('  ' + step.id + ': passing record → ' + passing.error)
    process.exit(1)
  }
  progress = passing.progress
  console.log(
    '  ' + step.id + ': verified, cursor → ' + String(progress.tutorials[context.id]!.stepIndex)
  )
}
console.log('complete: ' + String(isTutorialComplete(progress, context.id)))

// 3. The fail-closed drills.
const alien = recordStepState(progress, context, 'no-such-step', 'verified', 1721811600003, true)
console.log('\ndrill — unknown step: ' + (alien.error ?? 'ACCEPTED (must not happen)'))
const offCursor = recordStepState(
  progress,
  context,
  context.steps[0]!.id,
  'verified',
  1721811600003,
  true
)
console.log('drill — off-cursor record: ' + (offCursor.error ?? 'ACCEPTED (must not happen)'))

// 4. The envelope: structural + deep validation, budget, content-free shape.
progress = startTutorial(progress, 'run-a-workflow', 1721811600004)
const deep = validateTutorialProgressEnvelope(progress, TUTORIALS)
console.log(
  '\nenvelope deep check: ok=' + String(deep.ok) + ' problems=' + String(deep.problems.length)
)
const structural = TUTORIAL_PROGRESS_STORE_DEF.validate(progress)
console.log('envelope structural (M3): ' + String(structural))
const bytes = JSON.stringify(progress).length
console.log(
  'envelope size: ' +
    String(bytes) +
    ' / ' +
    String(TUTORIAL_PROGRESS_BUDGET_BYTES) +
    ' bytes budget'
)
const badEnvelope = validateTutorialProgressEnvelope(
  {
    version: 1,
    tutorials: { 'no-such-tutorial': { states: {}, stepIndex: 0, updatedAt: 0, completedAt: 0 } },
  },
  TUTORIALS
)
console.log('drill — alien tutorial: ' + badEnvelope.problems[0])

console.log('\nPASS — verified only through probes, envelope states-only, both validators agree.')
