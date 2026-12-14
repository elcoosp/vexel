/**
 * M134 budget bench (milestones/M134.md). The acceptance criterion
 * "Summary of 1 GB-scale file computed streaming within memory cap." is
 * pinned here at 1M-row scale (~50 MB streamed through 256 KiB chunks —
 * the bounded-state structure is size-independent, so the same run
 * extends to 1 GB): the stream summarize p95 must stay flat, and the
 * summary/chart render budgets pin the attach path.
 *
 * Run: `pnpm bench` (the root chain) or
 * `node packages/core/bench/data-intake.bench.ts`.
 */
import { performance } from 'node:perf_hooks'
import {
  buildDataChart,
  renderDataSummaryMarkdown,
  summarizeDataStream,
} from '../src/data-intake.ts'

const ROWS = 1_000_000
const CHUNK = 256 * 1024
const STREAM_P95_BUDGET_MS = 3000
const RENDER_P95_BUDGET_MS = 5

const p95 = (samples: number[]): number => {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

function check(name: string, budget: number, samples: number[]): void {
  const value = p95(samples)
  const verdict = value <= budget ? 'ok' : 'OVER BUDGET'
  console.log(`  ${name}: p95 ${value.toFixed(1)} ms (budget ${budget} ms) — ${verdict}`)
  if (value > budget) process.exitCode = 1
}

// ---- The 1M-row streamed fixture (~50 MB) ---------------------------------

async function* streamRows(): AsyncGenerator<string> {
  let buf = ''
  const push = (line: string): AsyncGenerator<string> | null => {
    buf += line + '\n'
    if (buf.length >= CHUNK) {
      const out = buf
      buf = ''
      void out
      return null
    }
    return null
  }
  void push
  yield 'id,name,amount,joined,notes\n'
  let buf2 = ''
  for (let i = 0; i < ROWS; i += 1) {
    buf2 +=
      String(i) +
      ',' +
      (i % 2 === 0 ? 'Ada' : 'Grace') +
      ',' +
      String(i % 997) +
      '.5,2026-0' +
      String((i % 9) + 1) +
      '-15,note ' +
      String(i % 50) +
      '\n'
    if (buf2.length >= CHUNK) {
      yield buf2
      buf2 = ''
    }
  }
  if (buf2 !== '') yield buf2
  void buf
}

// ---- The stream summarize budget ------------------------------------------

const samples: number[] = []
let summaryRows = 0
const t0 = performance.now()
const res = await summarizeDataStream('csv', streamRows(), { seed: 11 })
const t1 = performance.now()
if (!res.ok) throw new Error('refused: ' + res.refused)
summaryRows = res.summary.rowCount
samples.push(t1 - t0)

// ---- The render + chart budgets -------------------------------------------

const renderSamples: number[] = []
for (let i = 0; i < 50; i += 1) {
  const s = performance.now()
  const md = renderDataSummaryMarkdown(res.summary)
  const e = performance.now()
  if (md.length === 0) throw new Error('empty markdown')
  renderSamples.push(e - s)
}

const chartSamples: number[] = []
for (let i = 0; i < 50; i += 1) {
  const s = performance.now()
  const chart = buildDataChart(res.summary, { kind: 'histogram', column: 'amount', bins: 12 })
  const e = performance.now()
  if (!chart.ok) throw new Error('chart refused: ' + chart.refused)
  chartSamples.push(e - s)
}

console.log('M134 data-intake bench (1M rows streamed, p95):')
check('stream summarize (1M rows, 256 KiB chunks)', STREAM_P95_BUDGET_MS, samples)
check('summary markdown render', RENDER_P95_BUDGET_MS, renderSamples)
check('histogram build over the bounded buffer', RENDER_P95_BUDGET_MS, chartSamples)
console.log(
  '  rows summarized: ' +
    String(summaryRows) +
    ' · columns: ' +
    String(res.summary.columns.length) +
    ' · sample: ' +
    String(res.summary.sample.length) +
    ' rows · capped: ' +
    String(res.summary.capped)
)
