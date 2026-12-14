/**
 * M133 budget bench (milestones/M133.md). The plan's test plan pins
 * "Perf." — this bench pins the pure-half budgets the cell UI and the
 * runner seams sit on: the run-plan gate (the per-run decision must be
 * far below one frame), the output capping (a full 1 MiB output must cap
 * in the same budget), and the SVG sanitizer (every display payload goes
 * through it before the DOM ever sees it).
 *
 * Run: `pnpm bench` (the root chain) or
 * `node packages/core/bench/notebook.bench.ts`.
 */
import { performance } from 'node:perf_hooks'
import {
  NOTEBOOK_OUTPUT_BYTES_MAX,
  NOTEBOOK_OUTPUT_LINES_MAX,
  capNotebookOutput,
  planNotebookRun,
  sanitizeNotebookSvg,
} from '../src/notebook.ts'

const ITERATIONS = 400
const PLAN_P95_BUDGET_MS = 1
const CAP_P95_BUDGET_MS = 10
const SANITIZE_P95_BUDGET_MS = 10

const p95 = (samples: number[]): number => {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

function check(name: string, budget: number, samples: number[]): void {
  const value = p95(samples)
  const verdict = value <= budget ? 'ok' : 'OVER BUDGET'
  console.log(`  ${name}: p95 ${value.toFixed(3)} ms (budget ${budget} ms) — ${verdict}`)
  if (value > budget) process.exitCode = 1
}

// ---- Fixtures -------------------------------------------------------------

const cell = {
  id: 'cell-bench',
  language: 'python',
  code: Array.from({ length: 40 }, (_, i) => `x${String(i)} = ${String(i)} * ${String(i)}`).join(
    '\n'
  ),
}

const bigOutput = [
  {
    kind: 'stdout' as const,
    text: Array.from({ length: NOTEBOOK_OUTPUT_LINES_MAX * 2 }, (_, i) => `line ${String(i)}`).join(
      '\n'
    ),
  },
  { kind: 'stdout' as const, text: 'x'.repeat(NOTEBOOK_OUTPUT_BYTES_MAX) },
]

const chart =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><title>latency</title>' +
  Array.from(
    { length: 40 },
    (_, i) =>
      `<rect x="${String(i * 10)}" y="${String(200 - i * 4)}" width="8" height="${String(i * 4)}" fill="#4338ca"></rect>`
  ).join('') +
  '</svg>'

// ---- Plan gate -------------------------------------------------------------

const planSamples: number[] = []
for (let i = 0; i < ITERATIONS; i += 1) {
  const t0 = performance.now()
  const verdict = planNotebookRun({ cell, grants: ['exec'] })
  const t1 = performance.now()
  if (!verdict.ok) throw new Error('plan refused in bench fixture')
  planSamples.push(t1 - t0)
}

// ---- Output capping --------------------------------------------------------

const capSamples: number[] = []
for (let i = 0; i < ITERATIONS; i += 1) {
  const t0 = performance.now()
  const capped = capNotebookOutput(bigOutput)
  const t1 = performance.now()
  if (!capped.truncated) throw new Error('cap lost the truncation flag in bench fixture')
  capSamples.push(t1 - t0)
}

// ---- SVG sanitizer ---------------------------------------------------------

const svgSamples: number[] = []
for (let i = 0; i < ITERATIONS; i += 1) {
  const t0 = performance.now()
  const res = sanitizeNotebookSvg(chart)
  const t1 = performance.now()
  if (!res.ok) throw new Error('benign chart refused in bench fixture')
  svgSamples.push(t1 - t0)
}

console.log(`M133 notebook bench (${String(ITERATIONS)} iterations, p95):`)
check('run-plan gate (import scan + grant + caps)', PLAN_P95_BUDGET_MS, planSamples)
check('output cap over 2 MiB hostile output', CAP_P95_BUDGET_MS, capSamples)
check('svg sanitizer over a 40-bar chart', SANITIZE_P95_BUDGET_MS, svgSamples)
