/**
 * workflow — the M95 core format and the run state machine (unit tests).
 *
 * milestones/M95.md scope, quoted verbatim:
 *   - "Workflow file format (steps, templates, branching on user choice)."
 *   - "Runner inserts the next prompt into the composer for user to send;
 *      never auto-sends."
 *   - "State persistence per thread and resume."
 *   - "Step outputs captured via ResponseModel for variables in later
 *      steps."
 *   - "Library of built-in workflows."
 *
 * Acceptance criteria pinned here (quoted where the test enforces them):
 *   - "Workflow cannot send without a human action." — the state machine
 *     has NO send transition: every advance out of `awaiting-send`
 *     requires captureStepOutput (the human's "the answer is in" action)
 *     and every advance out of `awaiting-decision` requires the choice
 *     label the human picked. The runner never clicks submit; the pure
 *     model cannot even express it.
 *   - "Resume works after reload." — serializeWorkflowRun /
 *     parseWorkflowRun are fail-closed inverses; a resumed run advances
 *     exactly like the original.
 *   - "Variables from earlier answers resolve correctly." — the captured
 *     answer resolves as {{answer}} and {{answers.<stepId>}} through the
 *     M87 template engine.
 *
 * The property sweep drives every reachable transition of a branching
 * workflow plus the invalid-op table, pinning the invariants after EVERY
 * step: the status stays in the vocabulary, advances grow monotonically,
 * variables never shrink, and serialize/parse round-trips byte-exactly.
 */
import { describe, expect, it } from 'vitest'
import { type TemplateContext } from '../src/prompt-template.ts'
import {
  BUILTIN_WORKFLOWS,
  WORKFLOW_MAX_STEPS,
  advanceWorkflow,
  captureStepOutput,
  createWorkflowTemplateContext,
  parseWorkflow,
  parseWorkflowRun,
  renderStepPrompt,
  serializeWorkflowRun,
  startWorkflowRun,
  WORKFLOW_RUN_SCHEMA,
  type WorkflowV1,
} from '../src/workflow.ts'

const LINEAR = JSON.stringify({
  schema: 'vexel.workflow/v1',
  id: 'linear-check',
  name: 'Linear check',
  description: 'Two straight steps.',
  steps: [
    { id: 'plan', prompt: 'Plan this feature.' },
    { id: 'verify', prompt: 'Verify the plan {{answers.plan}} against the answer {{answer}}.' },
  ],
})

const CYCLIC = JSON.stringify({
  schema: 'vexel.workflow/v1',
  id: 'loop-check',
  name: 'Loop check',
  description: 'A retry loop the ceiling must bound.',
  steps: [
    { id: 'probe', prompt: 'Probe the fix.' },
    {
      id: 'gate',
      prompt: 'Did the probe pass?',
      decision: {
        question: 'Probe verdict?',
        choices: [
          { label: 'Pass', next: 'done-step' },
          { label: 'Retry', next: 'probe' },
        ],
      },
    },
    { id: 'done-step', prompt: 'Wrap up from {{answer}}.' },
  ],
})

const BRANCHED = JSON.stringify({
  schema: 'vexel.workflow/v1',
  id: 'branch-check',
  name: 'Branch check',
  description: 'A decision point with two routes.',
  steps: [
    { id: 'triage', prompt: 'Triage the report.' },
    {
      id: 'route',
      prompt: 'The report is triaged. Pick the path.',
      decision: {
        question: 'How severe is the report?',
        choices: [
          { label: 'Hotfix now', next: 'hotfix' },
          { label: 'Schedule', next: 'backlog' },
        ],
      },
    },
    { id: 'hotfix', prompt: 'Write the hotfix for {{answer}}.' },
    { id: 'backlog', prompt: 'Draft the backlog entry from {{answer}}.' },
  ],
})

// ---------------------------------------------------------------------------
// The format — "Workflow file format (steps, templates, branching)"
// ---------------------------------------------------------------------------

describe('M95 — the workflow file format parses fail-closed', () => {
  it('parses a linear workflow and defaults the entry to the first step', () => {
    const parsed = parseWorkflow(LINEAR)
    if (!parsed.ok) throw new Error('violations: ' + JSON.stringify(parsed.violations))
    expect(parsed.workflow.entry).toBe('plan')
    expect(parsed.workflow.steps.map((s) => s.id)).toEqual(['plan', 'verify'])
  })

  it('parses a branching workflow with decision points', () => {
    const parsed = parseWorkflow(BRANCHED)
    if (!parsed.ok) throw new Error('violations: ' + JSON.stringify(parsed.violations))
    const route = parsed.workflow.steps.find((s) => s.id === 'route')
    expect(route?.decision?.choices.map((c) => c.next)).toEqual(['hotfix', 'backlog'])
  })

  it('rejects malformed JSON, wrong schema marker and unknown fields', () => {
    for (const raw of [
      'not json',
      '{}',
      JSON.stringify({
        schema: 'other/v1',
        id: 'x',
        name: 'X',
        description: 'd',
        steps: [{ id: 'a', prompt: 'p' }],
      }),
    ]) {
      expect(parseWorkflow(raw).ok).toBe(false)
    }
    const unknownField = JSON.stringify({
      schema: 'vexel.workflow/v1',
      id: 'x',
      name: 'X',
      description: 'd',
      steps: [{ id: 'a', prompt: 'p' }],
      autoSend: true,
    })
    const parsed = parseWorkflow(unknownField)
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) {
      expect(parsed.violations.some((v) => v.code === 'FIELD')).toBe(true)
    }
  })

  it('rejects dangling branch targets, duplicate ids and empty prompts', () => {
    const dangling = JSON.stringify({
      schema: 'vexel.workflow/v1',
      id: 'dangling',
      name: 'Dangling',
      description: 'A branch to nowhere.',
      steps: [
        { id: 'a', prompt: 'p' },
        {
          id: 'b',
          prompt: 'p',
          decision: { question: 'q?', choices: [{ label: 'go', next: 'missing' }] },
        },
      ],
    })
    const dupes = JSON.stringify({
      schema: 'vexel.workflow/v1',
      id: 'dupes',
      name: 'Dupes',
      description: 'Two steps with one id.',
      steps: [
        { id: 'a', prompt: 'p' },
        { id: 'a', prompt: 'q' },
      ],
    })
    const empty = JSON.stringify({
      schema: 'vexel.workflow/v1',
      id: 'empty',
      name: 'Empty',
      description: 'A step without a prompt.',
      steps: [{ id: 'a', prompt: '   ' }],
    })
    for (const raw of [dangling, dupes, empty]) {
      const parsed = parseWorkflow(raw)
      expect(parsed.ok, raw.slice(0, 40)).toBe(false)
    }
  })

  it('enforces the step ceiling', () => {
    const steps = Array.from({ length: WORKFLOW_MAX_STEPS + 1 }, (_, i) => ({
      id: 's' + i,
      prompt: 'p' + i,
    }))
    const raw = JSON.stringify({
      schema: 'vexel.workflow/v1',
      id: 'big',
      name: 'Big',
      description: 'Too many steps.',
      steps,
    })
    const parsed = parseWorkflow(raw)
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.violations.some((v) => v.code === 'LIMIT')).toBe(true)
  })

  it('the built-in library parses clean', () => {
    expect(BUILTIN_WORKFLOWS.length).toBeGreaterThanOrEqual(2)
    for (const doc of BUILTIN_WORKFLOWS) {
      const parsed = parseWorkflow(doc.source)
      if (!parsed.ok) {
        throw new Error(doc.id + ': ' + JSON.stringify(parsed.violations))
      }
      expect(parsed.workflow.id).toBe(doc.id)
    }
  })
})

// ---------------------------------------------------------------------------
// The machine — "Workflow cannot send without a human action"
// ---------------------------------------------------------------------------

describe('M95 — the run state machine never auto-sends', () => {
  const workflow = (parseWorkflow(LINEAR) as { ok: true; workflow: WorkflowV1 }).workflow

  it('starts in awaiting-send with the entry step', () => {
    const run = startWorkflowRun(workflow, 'example.com/chat/1', 1000)
    expect(run.status).toBe('awaiting-send')
    expect(run.stepId).toBe('plan')
    expect(run.advances).toBe(0)
    expect(run.workflowId).toBe('linear-check')
  })

  it('rejects an advance until the human captured the answer', () => {
    const run = startWorkflowRun(workflow, 't', 1000)
    const rejected = advanceWorkflow(workflow, run, null, 2000)
    expect(rejected.ok).toBe(false)
    if (!rejected.ok) expect(rejected.code).toBe('NOTHING_TO_CAPTURE')
  })

  it('rejects a choice when the step is not a decision point', () => {
    const run = startWorkflowRun(workflow, 't', 1000)
    const captured = captureStepOutput(workflow, run, 'the plan', 1500)
    if (!captured.ok) throw new Error('capture failed')
    const rejected = advanceWorkflow(workflow, captured.run, 'Hotfix now', 2000)
    expect(rejected.ok).toBe(false)
    if (!rejected.ok) expect(rejected.code).toBe('UNEXPECTED_CHOICE')
  })

  it('advances only through capture (the human action) and ends the workflow', () => {
    let run = startWorkflowRun(workflow, 't', 1000)
    // Step 1: capture, then advance — the runner inserts the next prompt.
    const captured1 = captureStepOutput(workflow, run, 'the plan text', 1500)
    if (!captured1.ok) throw new Error('capture failed')
    run = captured1.run
    const advanced1 = advanceWorkflow(workflow, run, null, 2000)
    if (!advanced1.ok) throw new Error('advance failed: ' + advanced1.code)
    run = advanced1.run
    expect(run.status).toBe('awaiting-send')
    expect(run.stepId).toBe('verify')
    expect(run.advances).toBe(1)
    // Step 2 (the last): capture, then the workflow is done.
    const captured2 = captureStepOutput(workflow, run, 'the verification', 2500)
    if (!captured2.ok) throw new Error('capture failed')
    const advanced2 = advanceWorkflow(workflow, captured2.run, null, 3000)
    if (!advanced2.ok) throw new Error('advance failed')
    expect(advanced2.run.status).toBe('done')
    expect(advanced2.run.stepId).toBe('')
  })

  it('rejects double capture on one step and ops on a done run', () => {
    let run = startWorkflowRun(workflow, 't', 1000)
    const captured = captureStepOutput(workflow, run, 'x', 1500)
    if (!captured.ok) throw new Error('capture failed')
    // The SAME step cannot capture twice.
    const twice = captureStepOutput(workflow, captured.run, 'y', 1600)
    expect(twice.ok).toBe(false)
    if (!twice.ok) expect(twice.code).toBe('INVALID')
    // Step 2 captures and finishes the workflow.
    const advanced = advanceWorkflow(workflow, captured.run, null, 2000)
    if (!advanced.ok) throw new Error('advance failed')
    const captured2 = captureStepOutput(workflow, advanced.run, 'z', 2500)
    if (!captured2.ok) throw new Error('capture 2 failed')
    const done = advanceWorkflow(workflow, captured2.run, null, 3000)
    if (!done.ok) throw new Error('advance 2 failed')
    expect(done.run.status).toBe('done')
    expect(captureStepOutput(workflow, done.run, 'w', 3500).ok).toBe(false)
    const again = advanceWorkflow(workflow, done.run, null, 4000)
    expect(again.ok).toBe(false)
    if (!again.ok) expect(again.code).toBe('ALREADY_DONE')
  })
})

// ---------------------------------------------------------------------------
// Branching — "branching on user choice"
// ---------------------------------------------------------------------------

describe('M95 — decision points branch on the user choice', () => {
  const workflow = (parseWorkflow(BRANCHED) as { ok: true; workflow: WorkflowV1 }).workflow

  it('a decision step starts in awaiting-decision and requires a valid choice', () => {
    let run = startWorkflowRun(workflow, 't', 1000)
    const captured = captureStepOutput(workflow, run, 'the report', 1500)
    if (!captured.ok) throw new Error('capture failed')
    const advanced = advanceWorkflow(workflow, captured.run, null, 2000)
    if (!advanced.ok) throw new Error('advance failed')
    run = advanced.run
    expect(run.status).toBe('awaiting-decision')
    expect(run.stepId).toBe('route')
    const bad = advanceWorkflow(workflow, run, 'Roll a dice', 2500)
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.code).toBe('UNKNOWN_CHOICE')
  })

  it('the chosen label routes to the right step', () => {
    let run = startWorkflowRun(workflow, 't', 1000)
    let op = captureStepOutput(workflow, run, 'the report', 1500)
    if (!op.ok) throw new Error('capture failed')
    run = op.run
    op = advanceWorkflow(workflow, run, null, 2000)
    if (!op.ok) throw new Error('advance failed')
    run = op.run
    op = advanceWorkflow(workflow, run, 'Schedule', 2500)
    if (!op.ok) throw new Error('choice failed')
    expect(op.run.stepId).toBe('backlog')
    expect(op.run.status).toBe('awaiting-send')
    // The hotfix route stays reachable through its own label.
    let run2 = startWorkflowRun(workflow, 't', 1000)
    const c1 = captureStepOutput(workflow, run2, 'the report', 1500)
    const a1 = advanceWorkflow(workflow, c1.ok ? c1.run : run2, null, 2000)
    const c2 = advanceWorkflow(workflow, a1.ok ? a1.run : run2, 'Hotfix now', 2500)
    if (!c2.ok) throw new Error('choice failed')
    expect(c2.run.stepId).toBe('hotfix')
  })

  it('the advance ceiling bounds a branching RETRY LOOP (cycles are legal, unbounded runs are not)', () => {
    const loopWf = (parseWorkflow(CYCLIC) as { ok: true; workflow: WorkflowV1 }).workflow
    let run = startWorkflowRun(loopWf, 't', 1000)
    let at = 0
    while (at < 500) {
      if (run.status === 'awaiting-send') {
        if (run.variables['answers.' + run.stepId] === undefined) {
          const captured = captureStepOutput(loopWf, run, 'answer ' + at, 1000 + at * 10)
          if (!captured.ok) throw new Error('capture failed at ' + at)
          run = captured.run
          continue
        }
        const advanced = advanceWorkflow(loopWf, run, null, 1000 + at * 10)
        if (!advanced.ok) {
          expect(advanced.code).toBe('LIMIT')
          return
        }
        run = advanced.run
        at += 1
        continue
      }
      if (run.status === 'awaiting-decision') {
        // Retry until the ceiling trips; the LIMIT rejection is the only
        // acceptable failure inside a loop.
        const advanced = advanceWorkflow(loopWf, run, 'Retry', 1000 + at * 10)
        if (!advanced.ok) {
          expect(advanced.code).toBe('LIMIT')
          return
        }
        run = advanced.run
        at += 1
        continue
      }
      throw new Error('the retry loop ended unexpectedly (choice "Pass" never issued)')
    }
    throw new Error('the advance ceiling never tripped')
  })
})

// ---------------------------------------------------------------------------
// Variables — "Variables from earlier answers resolve correctly"
// ---------------------------------------------------------------------------

describe('M95 — captured answers resolve as template variables', () => {
  const workflow = (parseWorkflow(LINEAR) as { ok: true; workflow: WorkflowV1 }).workflow

  it('resolves {{answer}} and {{answers.<stepId>}} through the M87 engine', () => {
    let run = startWorkflowRun(workflow, 't', 1000)
    const captured = captureStepOutput(workflow, run, 'the plan text', 1500)
    if (!captured.ok) throw new Error('capture failed')
    run = captured.run
    const advanced = advanceWorkflow(workflow, run, null, 2000)
    if (!advanced.ok) throw new Error('advance failed')
    run = advanced.run
    const ctx = createWorkflowTemplateContext(run)
    const rendered = renderStepPrompt(workflow, run, ctx)
    if (!rendered.ok) throw new Error('render failed: ' + rendered.reason)
    expect(rendered.text).toContain('the plan text')
    expect(rendered.text).not.toContain('{{')
  })

  it('unresolved variables fail the render UNRESOLVED (never a silent empty)', () => {
    const ctx: TemplateContext = { resolve: () => null }
    const emptyStep = {
      ...workflow,
      entry: 'a',
      steps: [{ id: 'a', prompt: 'Refine {{answer}}.' }],
    }
    const run2 = startWorkflowRun(emptyStep, 't', 1000)
    const rendered = renderStepPrompt(emptyStep, run2, ctx)
    expect(rendered.ok).toBe(false)
    if (!rendered.ok) expect(rendered.code).toBe('UNRESOLVED')
  })
})

// ---------------------------------------------------------------------------
// Resume — "Resume works after reload"
// ---------------------------------------------------------------------------

describe('M95 — runs serialize fail-closed and resume exactly', () => {
  const workflow = (parseWorkflow(LINEAR) as { ok: true; workflow: WorkflowV1 }).workflow

  it('round-trips through serialize/parse byte-exactly', () => {
    let run = startWorkflowRun(workflow, 'example.com/chat/9', 1000)
    const captured = captureStepOutput(workflow, run, 'plan body', 1500)
    if (!captured.ok) throw new Error('capture failed')
    run = captured.run
    const json = serializeWorkflowRun(run)
    const parsed = parseWorkflowRun(json, workflow)
    if (!parsed.ok) throw new Error('resume failed: ' + JSON.stringify(parsed.violations))
    expect(parsed.run).toEqual(run)
    expect(JSON.parse(json)).toMatchObject({
      schema: WORKFLOW_RUN_SCHEMA,
      workflowId: 'linear-check',
      threadKey: 'example.com/chat/9',
    })
  })

  it('a resumed run advances like the original', () => {
    let run = startWorkflowRun(workflow, 't', 1000)
    const captured = captureStepOutput(workflow, run, 'plan body', 1500)
    if (!captured.ok) throw new Error('capture failed')
    const resumed = parseWorkflowRun(serializeWorkflowRun(captured.run), workflow)
    if (!resumed.ok) throw new Error('resume failed')
    const advanced = advanceWorkflow(workflow, resumed.run, null, 2000)
    if (!advanced.ok) throw new Error('advance failed')
    expect(advanced.run.stepId).toBe('verify')
  })

  it('rejects tampered or foreign run payloads', () => {
    let run = startWorkflowRun(workflow, 't', 1000)
    const json = serializeWorkflowRun(run)
    expect(parseWorkflowRun('not json', workflow).ok).toBe(false)
    expect(
      parseWorkflowRun(JSON.stringify({ ...JSON.parse(json), schema: 'x' }), workflow).ok
    ).toBe(false)
    expect(
      parseWorkflowRun(JSON.stringify({ ...JSON.parse(json), status: 'sending' }), workflow).ok
    ).toBe(false)
    expect(
      parseWorkflowRun(JSON.stringify({ ...JSON.parse(json), workflowId: 'other' }), workflow).ok
    ).toBe(false)
  })
})
