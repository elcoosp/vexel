/**
 * tutorial-steps — the M194 tutorial registry and the progress machine.
 *
 * M194 (milestones/M194.md): "Tutorial framework using the sandbox
 * composer." + "Progress tracking local only."
 *
 * The registry owns the two built-in walkthroughs (the @ context flow and
 * the M95 workflow flow) whose steps ride the REAL composer seams: the @
 * attach chip, the composer draft and the workflow run. Every step
 * carries a `probe` — the page-state check the panel runs BEFORE the step
 * may be recorded verified ("Tutorials verifiable step by step."): the
 * machine refuses a verified record whose caller did not pass the probe.
 * Never auto-sends: the machine has no send transition, the human sends.
 *
 * The progress envelope (`vexel:tutorials:v1`, M3-versioned) carries step
 * states + the resume cursor + stamps and NOTHING else — no prompt or
 * answer text ever enters the envelope. The structural validator lives in
 * `storage/namespaces.ts` (isTutorialProgressEnvelope); this module owns
 * the REGISTRY-ANCHORED deep check (known tutorials, real step ids,
 * cursor in range) and the pure transitions the panel drives.
 *
 * The envelope shape matches the committed structural validator exactly:
 * per-tutorial `{ states, stepIndex, updatedAt, completedAt }` (the
 * reservation's `{ completedSteps, updatedAtMs }` sketch predated the
 * validator and was never enforced — reconciled in M194 itself).
 */

/** The versioned tutorial-progress envelope persisted under the storage inventory. */
export type TutorialStepState = 'pending' | 'verified' | 'skipped'

export interface TutorialProgressEntry {
  /** step id → state (the states vocabulary only, never content). */
  states: Record<string, TutorialStepState>
  /** The resume cursor: the index of the first still-pending step. */
  stepIndex: number
  /** Last progress write (ms epoch). */
  updatedAt: number
  /** Completion stamp (ms epoch), 0 while in progress. */
  completedAt: number
}

export interface TutorialProgressV1 {
  version: 1
  tutorials: Record<string, TutorialProgressEntry>
}

/**
 * The sandbox-composer verification vocabulary — every probe maps to a
 * real page-state check the panel runs (the dom test drives all three).
 */
export const TUTORIAL_PROBE_VOCABULARY = [
  'composer-at-chip',
  'composer-prompt-draft',
  'workflow-run-started',
] as const

export type TutorialProbe = (typeof TUTORIAL_PROBE_VOCABULARY)[number]

export interface TutorialStep {
  /** Stable step id — the progress envelope keys on it. */
  id: string
  /** i18n msgid for the step title. */
  titleKey: string
  /** i18n msgid for the step body. */
  bodyKey: string
  /** i18n msgid for the "how to pass this step" hint. */
  hintKey: string
  /** The page-state check that gates the verified record. */
  probe: TutorialProbe
}

export interface Tutorial {
  id: string
  /** i18n msgid for the tutorial title. */
  titleKey: string
  steps: readonly TutorialStep[]
}

/** The built-in walkthroughs, in registry order (the popup lists both). */
export const TUTORIALS: readonly Tutorial[] = [
  {
    id: 'context-first-prompt',
    titleKey: 'tutorial.context-first-prompt.title',
    steps: [
      {
        id: 'attach-file',
        titleKey: 'tutorial.context-first-prompt.attach-file.title',
        bodyKey: 'tutorial.context-first-prompt.attach-file.body',
        hintKey: 'tutorial.context-first-prompt.attach-file.hint',
        probe: 'composer-at-chip',
      },
      {
        id: 'draft-prompt',
        titleKey: 'tutorial.context-first-prompt.draft-prompt.title',
        bodyKey: 'tutorial.context-first-prompt.draft-prompt.body',
        hintKey: 'tutorial.context-first-prompt.draft-prompt.hint',
        probe: 'composer-prompt-draft',
      },
      {
        id: 'check-budget',
        titleKey: 'tutorial.context-first-prompt.check-budget.title',
        bodyKey: 'tutorial.context-first-prompt.check-budget.body',
        hintKey: 'tutorial.context-first-prompt.check-budget.hint',
        probe: 'composer-prompt-draft',
      },
      {
        id: 'send-yourself',
        titleKey: 'tutorial.context-first-prompt.send-yourself.title',
        bodyKey: 'tutorial.context-first-prompt.send-yourself.body',
        hintKey: 'tutorial.context-first-prompt.send-yourself.hint',
        probe: 'composer-prompt-draft',
      },
    ],
  },
  {
    id: 'run-a-workflow',
    titleKey: 'tutorial.run-a-workflow.title',
    steps: [
      {
        id: 'start-workflow',
        titleKey: 'tutorial.run-a-workflow.start-workflow.title',
        bodyKey: 'tutorial.run-a-workflow.start-workflow.body',
        hintKey: 'tutorial.run-a-workflow.start-workflow.hint',
        probe: 'workflow-run-started',
      },
      {
        id: 'send-step-prompt',
        titleKey: 'tutorial.run-a-workflow.send-step-prompt.title',
        bodyKey: 'tutorial.run-a-workflow.send-step-prompt.body',
        hintKey: 'tutorial.run-a-workflow.send-step-prompt.hint',
        probe: 'composer-prompt-draft',
      },
      {
        id: 'capture-output',
        titleKey: 'tutorial.run-a-workflow.capture-output.title',
        bodyKey: 'tutorial.run-a-workflow.capture-output.body',
        hintKey: 'tutorial.run-a-workflow.capture-output.hint',
        probe: 'workflow-run-started',
      },
    ],
  },
]

/** The M3 namespace budget the envelope must fit (NAMESPACE_BUDGETS.tutorials). */
export const TUTORIAL_PROGRESS_BUDGET_BYTES = 16 * 1024

export function tutorialIds(): string[] {
  return TUTORIALS.map((tutorial) => tutorial.id)
}

export function tutorialById(id: string): Tutorial | undefined {
  return TUTORIALS.find((tutorial) => tutorial.id === id)
}

function findTutorial(id: string): Tutorial {
  const tutorial = tutorialById(id)
  if (tutorial === undefined) throw new Error('tutorials: unknown tutorial ' + id)
  return tutorial
}

function emptyEntry(tutorial: Tutorial, now: number): TutorialProgressEntry {
  const states: Record<string, TutorialStepState> = {}
  for (const step of tutorial.steps) states[step.id] = 'pending'
  return { states, stepIndex: 0, updatedAt: now, completedAt: 0 }
}

/** Start (or restart) one tutorial: every step pending, cursor on step 0. */
export function startTutorial(
  progress: Partial<TutorialProgressV1>,
  tutorialId: string,
  now: number
): TutorialProgressV1 {
  const tutorial = findTutorial(tutorialId)
  const carried =
    progress.version === 1 && typeof progress.tutorials === 'object' && progress.tutorials !== null
      ? progress.tutorials
      : {}
  return {
    version: 1,
    tutorials: { ...carried, [tutorialId]: emptyEntry(tutorial, now) },
  }
}

/** The index of the first still-pending step (steps.length when complete). */
export function advanceCursor(entry: TutorialProgressEntry, tutorial: Tutorial): number {
  for (let index = 0; index < tutorial.steps.length; index++) {
    const step = tutorial.steps[index]!
    if ((entry.states[step.id] ?? 'pending') === 'pending') return index
  }
  return tutorial.steps.length
}

export type StepRecordResult =
  | { progress: TutorialProgressV1; error?: undefined }
  | { progress: TutorialProgressV1; error: string }

/**
 * Record one step's state ("Tutorials verifiable step by step."):
 * fail-closed — an unknown step refuses, a verified record WITHOUT a
 * passing probe refuses, and a step off the cursor refuses (the tutorial
 * walks in order; skipping uses the explicit panel action). On success
 * the cursor advances to the first still-pending step and completion
 * stamps `completedAt`.
 */
export function recordStepState(
  progress: TutorialProgressV1,
  tutorial: Tutorial,
  stepId: string,
  state: Exclude<TutorialStepState, 'pending'>,
  now: number,
  probePassed: boolean
): StepRecordResult {
  const entry = progress.tutorials[tutorial.id]
  if (entry === undefined) {
    return { progress, error: 'tutorial ' + tutorial.id + ' has not been started' }
  }
  const step = tutorial.steps.find((candidate) => candidate.id === stepId)
  if (step === undefined) {
    return { progress, error: 'unknown step: ' + tutorial.id + '/' + stepId }
  }
  if (!probePassed) {
    // Both records come from the real UI: 'verified' requires the passing
    // probe, 'skipped' requires the explicit panel click — the probePassed
    // flag is the panel's "this record came from a real interaction".
    return {
      progress,
      error:
        state === 'verified'
          ? 'probe mismatch: ' + stepId + ' requires its verification to pass before verified'
          : 'skip requires the explicit panel action (probePassed)',
    }
  }
  const cursorStep = tutorial.steps[entry.stepIndex]
  if (cursorStep === undefined || cursorStep.id !== stepId) {
    return {
      progress,
      error:
        'cursor: ' + stepId + ' is not the current step (cursor ' + String(entry.stepIndex) + ')',
    }
  }
  const states: Record<string, TutorialStepState> = { ...entry.states, [stepId]: state }
  const moved: TutorialProgressEntry = { ...entry, states, updatedAt: now }
  const nextIndex = advanceCursor(moved, tutorial)
  moved.stepIndex = nextIndex
  if (nextIndex >= tutorial.steps.length && entry.completedAt === 0) {
    moved.completedAt = now
  }
  return {
    progress: { version: 1, tutorials: { ...progress.tutorials, [tutorial.id]: moved } },
  }
}

export function isTutorialComplete(progress: TutorialProgressV1, tutorialId: string): boolean {
  const entry = progress.tutorials[tutorialId]
  if (entry === undefined) return false
  return entry.completedAt > 0
}

export type DeepEnvelopeVerdict = { ok: boolean; problems: string[] }

/**
 * The registry-anchored deep check (the structural M3 validator in
 * storage/namespaces.ts keeps the SHAPE; this one pins the CONTENT to the
 * live registry): unknown tutorial ids, unknown step ids, states outside
 * the vocabulary, a cursor out of range and negative stamps all refuse.
 */
export function validateTutorialProgressEnvelope(
  raw: unknown,
  tutorials: readonly Tutorial[]
): DeepEnvelopeVerdict {
  const problems: string[] = []
  if (raw === null || typeof raw !== 'object') {
    return { ok: false, problems: ['envelope is not an object'] }
  }
  const envelope = raw as { version?: unknown; tutorials?: unknown }
  if (envelope.version !== 1) problems.push('envelope version must be 1')
  if (envelope.tutorials === null || typeof envelope.tutorials !== 'object') {
    problems.push('envelope tutorials must be an object')
    return { ok: problems.length === 0, problems }
  }
  const known = new Map(tutorials.map((tutorial) => [tutorial.id, tutorial]))
  for (const [id, entry] of Object.entries(envelope.tutorials as Record<string, unknown>)) {
    const tutorial = known.get(id)
    if (tutorial === undefined) {
      problems.push('unknown tutorial: ' + id)
      continue
    }
    if (entry === null || typeof entry !== 'object') {
      problems.push('tutorial ' + id + ': entry is not an object')
      continue
    }
    const record = entry as {
      states?: unknown
      stepIndex?: unknown
      updatedAt?: unknown
      completedAt?: unknown
    }
    if (record.states === null || typeof record.states !== 'object') {
      problems.push('tutorial ' + id + ': states must be an object')
      continue
    }
    const stepIds = new Set(tutorial.steps.map((step) => step.id))
    for (const [stepId, state] of Object.entries(record.states as Record<string, unknown>)) {
      if (!stepIds.has(stepId)) {
        problems.push('tutorial ' + id + ': unknown step ' + stepId)
      } else if (
        typeof state !== 'string' ||
        !(state === 'pending' || state === 'verified' || state === 'skipped')
      ) {
        problems.push('tutorial ' + id + '/' + stepId + ': state outside the vocabulary')
      }
    }
    if (
      typeof record.stepIndex !== 'number' ||
      record.stepIndex < 0 ||
      record.stepIndex > tutorial.steps.length
    ) {
      problems.push('tutorial ' + id + ': cursor out of range (' + String(record.stepIndex) + ')')
    }
    if (typeof record.updatedAt !== 'number' || record.updatedAt < 0) {
      problems.push('tutorial ' + id + ': updatedAt must be a non-negative number')
    }
    if (typeof record.completedAt !== 'number' || record.completedAt < 0) {
      problems.push('tutorial ' + id + ': completedAt must be a non-negative number')
    }
  }
  return { ok: problems.length === 0, problems }
}
