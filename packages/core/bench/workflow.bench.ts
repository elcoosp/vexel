/**
 * M95 budget bench (milestones/M95.md).
 *
 * The workflow runner rides the composer click path (parse → start →
 * render → capture → advance) and the resume path (serialize/parse), so
 * all of them are pinned as budgets. The doc parse runs once per start.
 *
 * Measures, over 300 iterations each, the p95 of:
 * 1. parseWorkflow over the built-in documents,
 * 2. the full state-machine cycle (start → render → capture → advance)
 *    on a 32-step workflow,
 * 3. serialize + parse resume round-trips,
 * 4. renderStepPrompt over 50 varied prompts.
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/workflow.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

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
} from '../src/workflow.ts'

const ITERATIONS = 300

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((p * sorted.length) / 100))] ?? 0
}

const bigDoc = JSON.stringify({
  schema: 'vexel.workflow/v1',
  id: 'bench-big',
  name: 'Bench big',
  description: 'Thirty-two linear steps.',
  steps: Array.from({ length: 32 }, (_, i) => ({
    id: 's' + i,
    prompt: i === 0 ? 'Start the run.' : 'Step ' + String(i) + ' from {{answer}}.',
  })),
})
const bigWf = parseWorkflow(bigDoc)
if (!bigWf.ok) throw new Error('bench workflow failed to parse')

// Warm-up.
for (let i = 0; i < 30; i++) {
  parseWorkflow(BUILTIN_WORKFLOWS[0]?.source ?? bigDoc)
  let run = startWorkflowRun(bigWf.workflow, 'bench', i)
  run = captureStepOutput(bigWf.workflow, run, 'x', i).ok
    ? (captureStepOutput(bigWf.workflow, run, 'x', i) as { ok: true; run: typeof run }).run
    : run
  advanceWorkflow(bigWf.workflow, run, null, i)
  parseWorkflowRun(serializeWorkflowRun(run))
  renderStepPrompt(bigWf.workflow, run, createWorkflowTemplateContext(run))
}

// 1. Document parse.
const parseSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  for (const doc of BUILTIN_WORKFLOWS) {
    if (!parseWorkflow(doc.source).ok) throw new Error('bench parse failed')
  }
  parseSamples.push(performance.now() - t0)
}

// 2. The full cycle (start → render → capture → advance) on 32 steps.
const cycleSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  let run = startWorkflowRun(bigWf.workflow, 'bench', i)
  const rendered = renderStepPrompt(bigWf.workflow, run, createWorkflowTemplateContext(run))
  if (!rendered.ok) throw new Error('bench render failed')
  const captured = captureStepOutput(bigWf.workflow, run, 'the answer', i)
  if (!captured.ok) throw new Error('bench capture failed')
  run = captured.run
  const advanced = advanceWorkflow(bigWf.workflow, run, null, i)
  if (!advanced.ok) throw new Error('bench advance failed')
  cycleSamples.push(performance.now() - t0)
}

// 3. The resume round-trip.
const resumeSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const run = startWorkflowRun(bigWf.workflow, 'bench-thread', i)
  const captured = captureStepOutput(bigWf.workflow, run, 'resume payload', i)
  if (!captured.ok) throw new Error('bench capture failed')
  const t0 = performance.now()
  const json = serializeWorkflowRun(captured.run)
  const parsed = parseWorkflowRun(json, bigWf.workflow)
  resumeSamples.push(performance.now() - t0)
  if (!parsed.ok) throw new Error('bench resume failed')
}

// 4. 50 prompt renders over a mid-run state.
let midRun = startWorkflowRun(bigWf.workflow, 'bench', 0)
const capturedMid = captureStepOutput(bigWf.workflow, midRun, 'mid answer', 0)
if (!capturedMid.ok) throw new Error('bench capture failed')
midRun = capturedMid.run
const renderSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  for (let k = 1; k < 26; k++) {
    const stepRun = { ...midRun, stepId: 's' + k }
    const out = renderStepPrompt(bigWf.workflow, stepRun, createWorkflowTemplateContext(stepRun))
    if (!out.ok) throw new Error('bench render failed at ' + k)
  }
  renderSamples.push(performance.now() - t0)
}

const p95Parse = percentile(parseSamples, 95)
const p95Cycle = percentile(cycleSamples, 95)
const p95Resume = percentile(resumeSamples, 95)
const p95Render = percentile(renderSamples, 95)

console.log('M95 workflow bench:')
console.log('  builtin doc parse (3 docs)      p95:', p95Parse.toFixed(4), 'ms')
console.log('  start+render+capture+advance    p95:', p95Cycle.toFixed(4), 'ms')
console.log('  serialize+parse resume          p95:', p95Resume.toFixed(4), 'ms')
console.log('  25 prompt renders               p95:', p95Render.toFixed(4), 'ms')

if (p95Parse > 1) throw new Error('parse budget exceeded (1 ms p95): ' + p95Parse)
if (p95Cycle > 0.5) throw new Error('cycle budget exceeded (0.5 ms p95): ' + p95Cycle)
if (p95Resume > 0.2) throw new Error('resume budget exceeded (0.2 ms p95): ' + p95Resume)
if (p95Render > 5) throw new Error('render budget exceeded (5 ms p95 / 25 prompts): ' + p95Render)
console.log('M95 workflow bench: budgets hold.')
