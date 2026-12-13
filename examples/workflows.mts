/**
 * M95 example — workflows end to end, without the extension: the file
 * format (steps, templates, branch-on-user-choice), the fail-closed
 * parser, the never-auto-send state machine (every advance needs the
 * human's capture or choice), the variable capture that later steps
 * resolve, the resume round-trip and the built-in library.
 *
 * Run: node examples/workflows.mts
 */

import {
  advanceWorkflow,
  BUILTIN_WORKFLOWS,
  captureStepOutput,
  createWorkflowTemplateContext,
  parseWorkflow,
  parseWorkflowRun,
  renderStepPrompt,
  serializeWorkflowRun,
  startWorkflowRun,
} from '../packages/core/src/workflow.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')

// ---------------------------------------------------------------------------
// 1. The format: "Workflow file format (steps, templates, branching on
//    user choice)."
section('1. the format parses fail-closed')
const wfDoc = BUILTIN_WORKFLOWS.find((w) => w.id === 'plan-implement-review')
if (wfDoc === undefined) throw new Error('builtin missing')
const parsed = parseWorkflow(wfDoc.source)
if (!parsed.ok) throw new Error(JSON.stringify(parsed.violations))
const workflow = parsed.workflow
console.log('workflow:', workflow.id, '— steps:', workflow.steps.map((s) => s.id).join(' → '))

const broken = parseWorkflow(
  JSON.stringify({
    schema: 'vexel.workflow/v1',
    id: 'broken',
    name: 'Broken',
    description: 'A branch to nowhere.',
    steps: [
      {
        id: 'a',
        prompt: 'p',
        decision: { question: 'q?', choices: [{ label: 'go', next: 'missing' }] },
      },
    ],
  })
)
if (broken.ok) throw new Error('expected the dangling branch to fail')
console.log('broken doc violation:', broken.violations[0]?.code, '—', broken.violations[0]?.field)

// ---------------------------------------------------------------------------
// 2. The machine: "Workflow cannot send without a human action."
section('2. the never-auto-send state machine')
let run = startWorkflowRun(workflow, 'example.com/chat/abc', 1000)
console.log('start:', run.status, run.stepId)
const rejected = advanceWorkflow(workflow, run, null, 1500)
console.log(
  'advance without capture:',
  rejected.ok ? 'ALLOWED (BUG)' : 'rejected — ' + (rejected.ok ? '' : rejected.code)
)
const captured = captureStepOutput(workflow, run, 'Ship the login page with OAuth.', 2000)
if (!captured.ok) throw new Error(captured.reason)
const advanced = advanceWorkflow(workflow, captured.run, null, 2500)
if (!advanced.ok) throw new Error(advanced.reason)
run = advanced.run
console.log('after capture+advance:', run.status, run.stepId, '— advances:', run.advances)

// ---------------------------------------------------------------------------
// 3. "Variables from earlier answers resolve correctly."
section('3. the captured answer rides the next prompt')
const ctx = createWorkflowTemplateContext(run)
const rendered = renderStepPrompt(workflow, run, ctx)
if (!rendered.ok) throw new Error(rendered.reason)
console.log(
  'next prompt (tokens: ' + String(rendered.tokens) + '):\n' + rendered.text.slice(0, 140) + '…'
)

// ---------------------------------------------------------------------------
// 4. "Resume works after reload."
section('4. the resume round-trip')
const json = serializeWorkflowRun(run)
const resumed = parseWorkflowRun(json, workflow)
if (!resumed.ok) throw new Error(JSON.stringify(resumed.violations))
console.log(
  'resumed:',
  resumed.run.stepId,
  resumed.run.status,
  '— variables:',
  Object.keys(resumed.run.variables).join(', ')
)
const tampered = parseWorkflowRun(json.replace('plan-implement-review', 'other'), workflow)
console.log('tampered resume:', tampered.ok ? 'ACCEPTED (BUG)' : 'rejected')

// ---------------------------------------------------------------------------
// 5. "Library of built-in workflows."
section('5. the built-in library')
for (const doc of BUILTIN_WORKFLOWS) {
  const p = parseWorkflow(doc.source)
  console.log(' -', doc.id, p.ok ? '(parses clean)' : '(VIOLATIONS)')
}

console.log('\nM95 example done.')
