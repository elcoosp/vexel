/**
 * workflow — the M95 workflow format and the run state machine.
 *
 * M95 (milestones/M95.md): "Define workflows as sequences of templated
 * prompts with decision points where the user reviews the answer before
 * the next step is inserted."
 *
 * Scope tasks pinned here (quoted verbatim):
 *   - "Workflow file format (steps, templates, branching on user
 *      choice)." — `vexel.workflow/v1`, a JSON document: ordered steps
 *     with M87 template prompts, optional decision points whose choices
 *     route to other steps (cycles are LEGAL — retry loops — and bounded
 *     by the run ceiling, not the parser).
 *   - "Runner inserts the next prompt into the composer for user to
 *      send; never auto-sends." — structurally: the state machine has NO
 *     send transition. Every advance out of `awaiting-send` requires
 *     `captureStepOutput` (the human's "the answer is in" click) and
 *     every advance out of `awaiting-decision` requires the choice label
 *     the human picked; advancing only PREPARES the next prompt — the
 *     extension runner inserts it, the user sends it.
 *   - "State persistence per thread and resume." — serializeWorkflowRun /
 *     parseWorkflowRun are fail-closed inverses (schema marker, status
 *     vocabulary, workflow binding).
 *   - "Step outputs captured via ResponseModel for variables in later
 *      steps." — captureStepOutput stores the answer as `{{answer}}` and
 *     `{{answers.<stepId>}}`; renders run through the M87 engine and fail
 *     UNRESOLVED, never a silent empty.
 *   - "Library of built-in workflows." — BUILTIN_WORKFLOWS, parsed-clean
 *     v1 documents.
 *
 * Acceptance criteria (quoted where enforced by tests):
 *   - "Workflow cannot send without a human action." (the machine above)
 *   - "Resume works after reload."
 *   - "Variables from earlier answers resolve correctly."
 *
 * Pure, zero-dependency beyond the M87 template engine (the "boring,
 * testable core" principle); the DOM runner and its persistence live in
 * the extension (features/workflow-runner.ts).
 */
import { previewTemplate, type TemplateContext, type TemplateFailure } from './prompt-template.ts'

// ---------------------------------------------------------------------------
// The document format — "Workflow file format (steps, templates, branching)"
// ---------------------------------------------------------------------------

export const WORKFLOW_SCHEMA = 'vexel.workflow/v1'

/** The persisted-run schema marker (resume reads it first). */
export const WORKFLOW_RUN_SCHEMA = 'vexel.workflow-run/v1'

/** The step ceiling (the format refuses pathological documents). */
export const WORKFLOW_MAX_STEPS = 32

/** The run ceiling — bounds legal cycles ("Retry" loops) at runtime. */
export const WORKFLOW_MAX_ADVANCES = 64

export const WORKFLOW_PROMPT_MAX_CHARS = 8_192
export const WORKFLOW_STEP_ID_MAX = 40
export const WORKFLOW_LABEL_MAX = 80
export const WORKFLOW_NAME_MAX = 120
export const WORKFLOW_DESCRIPTION_MAX = 400
export const WORKFLOW_CHOICES_MAX = 8

export const WORKFLOW_VIOLATION_CODES = [
  'PARSE',
  'SCHEMA',
  'FIELD',
  'STEP_ID',
  'PROMPT',
  'ENTRY',
  'DECISION',
  'REF',
  'LIMIT',
] as const

export type WorkflowViolationCode = (typeof WORKFLOW_VIOLATION_CODES)[number]

export interface WorkflowViolation {
  readonly code: WorkflowViolationCode
  /** The field (or `steps.<id>` path) the violation is about. */
  readonly field: string
  readonly reason: string
}

export interface WorkflowChoice {
  /** The user-facing label — the exact string the human picks. */
  readonly label: string
  /** The step the choice routes to. */
  readonly next: string
}

export interface WorkflowDecision {
  /** The question shown with the choices. */
  readonly question: string
  readonly choices: readonly WorkflowChoice[]
}

export interface WorkflowStep {
  /** Kebab id, unique across the workflow. */
  readonly id: string
  /** The M87 template source rendered before insertion. */
  readonly prompt: string
  /** Present = a decision point (the run parks in `awaiting-decision`). */
  readonly decision?: WorkflowDecision
}

export interface WorkflowV1 {
  readonly schema: typeof WORKFLOW_SCHEMA
  /** Kebab document id. */
  readonly id: string
  readonly name: string
  readonly description: string
  /** The first step (default: `steps[0].id`). */
  readonly entry: string
  readonly steps: readonly WorkflowStep[]
}

export type WorkflowParseResult =
  | { readonly ok: true; readonly workflow: WorkflowV1 }
  | { readonly ok: false; readonly violations: readonly WorkflowViolation[] }

const STEP_ID_RE = /^[a-z0-9][a-z0-9-]*$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Parse one workflow document. Fail-closed on every spec violation; no
 * silent coercion (a numeric step id is a violation, not `String(id)`).
 */
export function parseWorkflow(raw: string): WorkflowParseResult {
  let doc: unknown
  try {
    doc = JSON.parse(raw)
  } catch (error) {
    return {
      ok: false,
      violations: [
        {
          code: 'PARSE',
          field: '',
          reason: 'not valid JSON: ' + (error instanceof Error ? error.message : String(error)),
        },
      ],
    }
  }
  const violations: WorkflowViolation[] = []
  if (!isRecord(doc)) {
    return { ok: false, violations: [{ code: 'PARSE', field: '', reason: 'not a JSON object' }] }
  }
  if (doc['schema'] !== WORKFLOW_SCHEMA) {
    return {
      ok: false,
      violations: [
        {
          code: 'SCHEMA',
          field: 'schema',
          reason: 'expected schema ' + JSON.stringify(WORKFLOW_SCHEMA),
        },
      ],
    }
  }

  const TOP_FIELDS: ReadonlySet<string> = new Set([
    'schema',
    'id',
    'name',
    'description',
    'entry',
    'steps',
  ])
  for (const key of Object.keys(doc)) {
    if (!TOP_FIELDS.has(key)) {
      violations.push({
        code: 'FIELD',
        field: key,
        reason: 'unknown workflow field: ' + JSON.stringify(key),
      })
    }
  }

  const id = typeof doc['id'] === 'string' ? doc['id'] : ''
  if (!STEP_ID_RE.test(id) || id.length > WORKFLOW_STEP_ID_MAX) {
    violations.push({
      code: 'STEP_ID',
      field: 'id',
      reason: 'workflow id must be a kebab id (≤ ' + String(WORKFLOW_STEP_ID_MAX) + ' chars)',
    })
  }
  const name = typeof doc['name'] === 'string' ? doc['name'].trim() : ''
  if (name === '' || name.length > WORKFLOW_NAME_MAX) {
    violations.push({
      code: 'FIELD',
      field: 'name',
      reason: 'name must be 1-' + String(WORKFLOW_NAME_MAX) + ' chars',
    })
  }
  const description = typeof doc['description'] === 'string' ? doc['description'].trim() : ''
  if (description === '' || description.length > WORKFLOW_DESCRIPTION_MAX) {
    violations.push({
      code: 'FIELD',
      field: 'description',
      reason: 'description must be 1-' + String(WORKFLOW_DESCRIPTION_MAX) + ' chars',
    })
  }

  const rawSteps = doc['steps']
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    return {
      ok: false,
      violations: [{ code: 'FIELD', field: 'steps', reason: 'steps must be a non-empty list' }],
    }
  }
  if (rawSteps.length > WORKFLOW_MAX_STEPS) {
    violations.push({
      code: 'LIMIT',
      field: 'steps',
      reason: 'at most ' + String(WORKFLOW_MAX_STEPS) + ' steps — got ' + String(rawSteps.length),
    })
  }

  const ids = new Set<string>()
  const steps: WorkflowStep[] = []
  for (let i = 0; i < rawSteps.length && i <= WORKFLOW_MAX_STEPS; i++) {
    const item = rawSteps[i]
    if (!isRecord(item)) {
      violations.push({ code: 'FIELD', field: 'steps[' + String(i) + ']', reason: 'not an object' })
      continue
    }
    for (const key of Object.keys(item)) {
      if (key !== 'id' && key !== 'prompt' && key !== 'decision') {
        violations.push({
          code: 'FIELD',
          field: 'steps[' + String(i) + '].' + key,
          reason: 'unknown step field: ' + JSON.stringify(key),
        })
      }
    }
    const stepId = typeof item['id'] === 'string' ? item['id'] : ''
    if (!STEP_ID_RE.test(stepId) || stepId.length > WORKFLOW_STEP_ID_MAX) {
      violations.push({
        code: 'STEP_ID',
        field: 'steps[' + String(i) + '].id',
        reason: 'step id must be a kebab id (≤ ' + String(WORKFLOW_STEP_ID_MAX) + ' chars)',
      })
      continue
    }
    if (ids.has(stepId)) {
      violations.push({
        code: 'STEP_ID',
        field: 'steps[' + String(i) + '].id',
        reason: 'duplicate step id: ' + JSON.stringify(stepId),
      })
      continue
    }
    ids.add(stepId)
    const prompt = typeof item['prompt'] === 'string' ? item['prompt'] : ''
    if (prompt.trim() === '' || prompt.length > WORKFLOW_PROMPT_MAX_CHARS) {
      violations.push({
        code: 'PROMPT',
        field: 'steps.' + stepId + '.prompt',
        reason: 'prompt must be 1-' + String(WORKFLOW_PROMPT_MAX_CHARS) + ' chars of M87 template',
      })
    }
    let decision: WorkflowDecision | undefined
    const rawDecision = item['decision']
    if (rawDecision !== undefined) {
      if (!isRecord(rawDecision)) {
        violations.push({
          code: 'DECISION',
          field: 'steps.' + stepId + '.decision',
          reason: 'not an object',
        })
        continue
      }
      for (const key of Object.keys(rawDecision)) {
        if (key !== 'question' && key !== 'choices') {
          violations.push({
            code: 'DECISION',
            field: 'steps.' + stepId + '.decision.' + key,
            reason: 'unknown decision field: ' + JSON.stringify(key),
          })
        }
      }
      const question =
        typeof rawDecision['question'] === 'string' ? rawDecision['question'].trim() : ''
      if (question === '' || question.length > WORKFLOW_LABEL_MAX) {
        violations.push({
          code: 'DECISION',
          field: 'steps.' + stepId + '.decision.question',
          reason: 'question must be 1-' + String(WORKFLOW_LABEL_MAX) + ' chars',
        })
      }
      const rawChoices = rawDecision['choices']
      if (
        !Array.isArray(rawChoices) ||
        rawChoices.length === 0 ||
        rawChoices.length > WORKFLOW_CHOICES_MAX
      ) {
        violations.push({
          code: 'DECISION',
          field: 'steps.' + stepId + '.decision.choices',
          reason: '1-' + String(WORKFLOW_CHOICES_MAX) + ' choices required',
        })
      } else {
        const choices: WorkflowChoice[] = []
        for (let c = 0; c < rawChoices.length; c++) {
          const choice = rawChoices[c]
          if (!isRecord(choice)) {
            violations.push({
              code: 'DECISION',
              field: 'steps.' + stepId + '.decision.choices[' + String(c) + ']',
              reason: 'not an object',
            })
            continue
          }
          const label = typeof choice['label'] === 'string' ? choice['label'].trim() : ''
          const next = typeof choice['next'] === 'string' ? choice['next'] : ''
          if (label === '' || label.length > WORKFLOW_LABEL_MAX) {
            violations.push({
              code: 'DECISION',
              field: 'steps.' + stepId + '.decision.choices[' + String(c) + '].label',
              reason: 'label must be 1-' + String(WORKFLOW_LABEL_MAX) + ' chars',
            })
          }
          if (next === '') {
            violations.push({
              code: 'REF',
              field: 'steps.' + stepId + '.decision.choices[' + String(c) + '].next',
              reason: 'a choice must route to a step',
            })
          }
          choices.push({ label, next })
        }
        decision = { question, choices }
      }
    }
    steps.push({ id: stepId, prompt, ...(decision !== undefined ? { decision } : {}) })
  }

  // Entry resolution + reference integrity.
  let entry = typeof doc['entry'] === 'string' ? doc['entry'] : ''
  if (entry === '') entry = steps.length > 0 ? steps[0]!.id : ''
  if (entry !== '' && !ids.has(entry)) {
    violations.push({
      code: 'ENTRY',
      field: 'entry',
      reason: 'entry step ' + JSON.stringify(entry) + ' does not exist',
    })
  }
  for (const step of steps) {
    if (step.decision === undefined) continue
    for (const choice of step.decision.choices) {
      if (choice.next !== '' && !ids.has(choice.next)) {
        violations.push({
          code: 'REF',
          field: 'steps.' + step.id + '.decision',
          reason:
            'choice ' +
            JSON.stringify(choice.label) +
            ' routes to unknown step ' +
            JSON.stringify(choice.next),
        })
      }
    }
  }

  if (violations.length > 0) return { ok: false, violations }
  return {
    ok: true,
    workflow: {
      schema: WORKFLOW_SCHEMA,
      id,
      name,
      description,
      entry,
      steps,
    },
  }
}

// ---------------------------------------------------------------------------
// The run state machine — "never auto-sends", structurally
// ---------------------------------------------------------------------------

export type WorkflowRunStatus = 'awaiting-send' | 'awaiting-decision' | 'done'

export const WORKFLOW_RUN_STATUSES: readonly WorkflowRunStatus[] = [
  'awaiting-send',
  'awaiting-decision',
  'done',
]

export interface WorkflowRunState {
  readonly schema: typeof WORKFLOW_RUN_SCHEMA
  readonly workflowId: string
  /** The thread the run belongs to (the threadKeyFromUrl convention). */
  readonly threadKey: string
  /** Empty when done. */
  readonly stepId: string
  readonly status: WorkflowRunStatus
  /** `answer` (the latest capture) + `answers.<stepId>` per captured step. */
  readonly variables: Readonly<Record<string, string>>
  readonly advances: number
  readonly startedAt: number
  readonly updatedAt: number
}

export type WorkflowOpResult =
  | { readonly ok: true; readonly run: WorkflowRunState }
  | {
      readonly ok: false
      readonly code:
        | 'NOTHING_TO_CAPTURE'
        | 'UNEXPECTED_CHOICE'
        | 'UNKNOWN_CHOICE'
        | 'ALREADY_DONE'
        | 'LIMIT'
        | 'INVALID'
      readonly reason: string
    }

function statusForStep(workflow: WorkflowV1, stepId: string): WorkflowRunStatus {
  const step = workflow.steps.find((s) => s.id === stepId)
  return step?.decision !== undefined ? 'awaiting-decision' : 'awaiting-send'
}

/** Start a run for one thread on the entry step. */
export function startWorkflowRun(
  workflow: WorkflowV1,
  threadKey: string,
  now: number
): WorkflowRunState {
  return {
    schema: WORKFLOW_RUN_SCHEMA,
    workflowId: workflow.id,
    threadKey,
    stepId: workflow.entry,
    status: statusForStep(workflow, workflow.entry),
    variables: {},
    advances: 0,
    startedAt: now,
    updatedAt: now,
  }
}

/**
 * Capture the step's answer (the human's "the answer is in" action — the
 * response text the adapter read off the thread). Only valid while the
 * run waits for the send/capture; storing twice is a rejection (each step
 * captures exactly once).
 */
export function captureStepOutput(
  workflow: WorkflowV1,
  run: WorkflowRunState,
  output: string,
  now: number
): WorkflowOpResult {
  void workflow
  if (run.status !== 'awaiting-send') {
    return {
      ok: false,
      code: run.status === 'done' ? 'ALREADY_DONE' : 'INVALID',
      reason: 'capture expects a run in awaiting-send (status: ' + run.status + ')',
    }
  }
  if (run.variables['answers.' + run.stepId] !== undefined) {
    return { ok: false, code: 'INVALID', reason: 'step ' + run.stepId + ' already captured' }
  }
  return {
    ok: true,
    run: {
      ...run,
      variables: {
        ...run.variables,
        answer: output,
        ['answers.' + run.stepId]: output,
      },
      updatedAt: now,
    },
  }
}

/**
 * Advance to the next step. From `awaiting-send` this requires a captured
 * answer (the human action — "Workflow cannot send without a human
 * action"); from `awaiting-decision` it requires the exact choice label
 * the human picked. Advancing never sends anything — it moves the run to
 * the next step (or done); the runner inserts the next prompt, the user
 * sends it.
 */
export function advanceWorkflow(
  workflow: WorkflowV1,
  run: WorkflowRunState,
  choice: string | null,
  now: number
): WorkflowOpResult {
  if (run.status === 'done') {
    return { ok: false, code: 'ALREADY_DONE', reason: 'the workflow run is done' }
  }
  if (run.advances >= WORKFLOW_MAX_ADVANCES) {
    return {
      ok: false,
      code: 'LIMIT',
      reason: 'the run reached its advance ceiling (' + String(WORKFLOW_MAX_ADVANCES) + ')',
    }
  }
  if (run.status === 'awaiting-decision') {
    const step = workflow.steps.find((s) => s.id === run.stepId)
    if (step?.decision === undefined) {
      return { ok: false, code: 'INVALID', reason: 'awaiting-decision without a decision step' }
    }
    if (typeof choice !== 'string' || choice === '') {
      return { ok: false, code: 'UNKNOWN_CHOICE', reason: 'a decision step needs a choice' }
    }
    const picked = step.decision.choices.find((c) => c.label === choice)
    if (picked === undefined) {
      return {
        ok: false,
        code: 'UNKNOWN_CHOICE',
        reason: 'unknown choice: ' + JSON.stringify(choice),
      }
    }
    const nextStep = workflow.steps.find((s) => s.id === picked.next)
    if (nextStep === undefined) {
      return {
        ok: false,
        code: 'REF',
        reason: 'choice routes to a removed step',
      } as WorkflowOpResult & { code: never }
    }
    return {
      ok: true,
      run: {
        ...run,
        stepId: nextStep.id,
        status: statusForStep(workflow, nextStep.id),
        advances: run.advances + 1,
        updatedAt: now,
      },
    }
  }
  // awaiting-send: the capture must have happened (the human action).
  if (choice !== null) {
    return {
      ok: false,
      code: 'UNEXPECTED_CHOICE',
      reason: 'this step is not a decision point',
    }
  }
  if (run.variables['answers.' + run.stepId] === undefined) {
    return {
      ok: false,
      code: 'NOTHING_TO_CAPTURE',
      reason: 'capture the answer before advancing (the human action)',
    }
  }
  const index = workflow.steps.findIndex((s) => s.id === run.stepId)
  const next = index + 1 < workflow.steps.length ? workflow.steps[index + 1] : undefined
  if (next === undefined) {
    return {
      ok: true,
      run: { ...run, stepId: '', status: 'done', advances: run.advances + 1, updatedAt: now },
    }
  }
  return {
    ok: true,
    run: {
      ...run,
      stepId: next.id,
      status: statusForStep(workflow, next.id),
      advances: run.advances + 1,
      updatedAt: now,
    },
  }
}

// ---------------------------------------------------------------------------
// Variables — "Step outputs captured … for variables in later steps"
// ---------------------------------------------------------------------------

/**
 * The M87 context over the run's captured variables: `{{answer}}` and
 * `{{answers.<stepId>}}` resolve from the run; the caller layers the
 * workspace resolver around it (spread order: the run's vars win, the
 * workspace `resolve` answers everything else).
 */
export function createWorkflowTemplateContext(
  run: WorkflowRunState,
  extra?: TemplateContext
): TemplateContext {
  return { ...extra, vars: { ...(extra?.vars ?? {}), ...run.variables } }
}

export type WorkflowRenderResult =
  | { readonly ok: true; readonly text: string; readonly tokens: number }
  | { readonly ok: false; readonly code: TemplateFailure['code']; readonly reason: string }

/**
 * Render the CURRENT step's prompt through the M87 engine. A template
 * failure (parse/limit/unresolved) is an honest failure — the runner
 * surfaces the reason, never inserting a prompt with a hole in it.
 */
export function renderStepPrompt(
  workflow: WorkflowV1,
  run: WorkflowRunState,
  ctx: TemplateContext = {}
): WorkflowRenderResult {
  const step = workflow.steps.find((s) => s.id === run.stepId)
  if (step === undefined) {
    return {
      ok: false,
      code: 'PARSE',
      reason: 'run step ' + JSON.stringify(run.stepId) + ' is not in the workflow',
    }
  }
  const preview = previewTemplate(step.prompt, ctx)
  if (!preview.ok) {
    return { ok: false, code: preview.code, reason: preview.reason }
  }
  return { ok: true, text: preview.text, tokens: preview.tokens }
}

// ---------------------------------------------------------------------------
// Persistence — "State persistence per thread and resume"
// ---------------------------------------------------------------------------

/** Serialize one run for the store (the JSON string the envelope seals). */
export function serializeWorkflowRun(run: WorkflowRunState): string {
  return JSON.stringify(run)
}

/**
 * Parse a stored run, fail-closed: schema marker, known status, positive
 * counters, and — when the workflow is supplied — the binding (workflowId)
 * and the step reference (empty only for done runs).
 */
export function parseWorkflowRun(
  raw: string,
  workflow?: WorkflowV1
):
  | { readonly ok: true; readonly run: WorkflowRunState }
  | { readonly ok: false; readonly violations: readonly string[] } {
  let doc: unknown
  try {
    doc = JSON.parse(raw)
  } catch {
    return { ok: false, violations: ['not valid JSON'] }
  }
  if (!isRecord(doc)) return { ok: false, violations: ['not a JSON object'] }
  const violations: string[] = []
  if (doc['schema'] !== WORKFLOW_RUN_SCHEMA) violations.push('wrong schema marker')
  if (typeof doc['workflowId'] !== 'string' || doc['workflowId'] === '') {
    violations.push('workflowId missing')
  }
  if (typeof doc['threadKey'] !== 'string' || doc['threadKey'] === '') {
    violations.push('threadKey missing')
  }
  const status = doc['status']
  if (status !== 'awaiting-send' && status !== 'awaiting-decision' && status !== 'done') {
    violations.push('unknown status: ' + JSON.stringify(status))
  }
  const stepId = doc['stepId']
  if (typeof stepId !== 'string') violations.push('stepId missing')
  if (!isRecord(doc['variables'])) violations.push('variables missing')
  const advances = doc['advances']
  if (typeof advances !== 'number' || !Number.isInteger(advances) || advances < 0) {
    violations.push('advances must be a non-negative integer')
  }
  for (const key of ['startedAt', 'updatedAt'] as const) {
    if (typeof doc[key] !== 'number' || !Number.isFinite(doc[key])) {
      violations.push(key + ' must be a finite number')
    }
  }
  if (workflow !== undefined) {
    if (typeof doc['workflowId'] === 'string' && doc['workflowId'] !== workflow.id) {
      violations.push('run belongs to workflow ' + JSON.stringify(doc['workflowId']))
    }
    if (typeof stepId === 'string' && stepId !== '' && status !== 'done') {
      if (!workflow.steps.some((s) => s.id === stepId)) {
        violations.push('stepId ' + JSON.stringify(stepId) + ' is not in the workflow')
      }
    }
  }
  if (violations.length > 0) return { ok: false, violations }
  return {
    ok: true,
    run: doc as unknown as WorkflowRunState,
  }
}

// ---------------------------------------------------------------------------
// The built-in library — "Library of built-in workflows"
// ---------------------------------------------------------------------------

export interface BuiltinWorkflowDoc {
  /** The parsed document id (kept in sync by the parse-clean test). */
  readonly id: string
  /** The v1 JSON source. */
  readonly source: string
}

export const BUILTIN_WORKFLOWS: readonly BuiltinWorkflowDoc[] = [
  {
    id: 'plan-implement-review',
    source: JSON.stringify({
      schema: WORKFLOW_SCHEMA,
      id: 'plan-implement-review',
      name: 'Plan → implement → review',
      description:
        'The repeatable three-step loop: plan the change, implement it, then review the diff.',
      steps: [
        {
          id: 'plan',
          prompt:
            'Plan the change I just described: goal, files to touch, risks, and the first verifiable step. Answer in a numbered plan.',
        },
        {
          id: 'implement',
          prompt:
            'Implement step 1 of the plan below. Show the complete files or patches you changed.\n\nThe plan:\n{{answers.plan}}',
        },
        {
          id: 'review',
          prompt:
            'Review the implementation above against the plan: correctness, edge cases, security. End with a verdict: SHIP or FIX.\n\nThe plan:\n{{answers.plan}}',
        },
      ],
    }),
  },
  {
    id: 'debug-fix-verify',
    source: JSON.stringify({
      schema: WORKFLOW_SCHEMA,
      id: 'debug-fix-verify',
      name: 'Debug → fix → verify',
      description:
        'Evidence-first debugging: reproduce and explain, patch, then verify against the original failure.',
      steps: [
        {
          id: 'diagnose',
          prompt:
            'Diagnose the failure I pasted: quote the failing signal, form the primary hypothesis, and name the cheapest test that falsifies it.',
        },
        {
          id: 'fix',
          prompt:
            'Write the minimal fix for the diagnosed root cause. Explain why it addresses the hypothesis.\n\nThe diagnosis:\n{{answers.diagnose}}',
        },
        {
          id: 'verify',
          prompt:
            'Verify: given the fix, does the original failing input pass now? Answer with the reasoning and any residual risk.\n\nThe diagnosis:\n{{answers.diagnose}}\n\nThe fix:\n{{answers.fix}}',
        },
      ],
    }),
  },
  {
    id: 'research-brief',
    source: JSON.stringify({
      schema: WORKFLOW_SCHEMA,
      id: 'research-brief',
      name: 'Research → options → recommendation',
      description:
        'A decision workflow with a branch: narrow the options first, then follow the single-option or comparison route.',
      steps: [
        {
          id: 'survey',
          prompt:
            'Survey the space for the question below: list the realistic options with one-line trade-offs each (2-5 options).\n\nQuestion: {{answer}}',
        },
        {
          id: 'route',
          prompt: 'Pick how to continue.',
          decision: {
            question: 'How should the brief continue?',
            choices: [
              { label: 'Compare in depth', next: 'compare' },
              { label: 'Straight recommendation', next: 'recommend' },
            ],
          },
        },
        {
          id: 'compare',
          prompt:
            'Compare the options in a table (effort, risk, payoff) and pick a winner.\n\nThe survey:\n{{answers.survey}}',
        },
        {
          id: 'recommend',
          prompt:
            'Write the recommendation paragraph from the survey below.\n\nThe survey:\n{{answers.survey}}',
        },
      ],
    }),
  },
]
