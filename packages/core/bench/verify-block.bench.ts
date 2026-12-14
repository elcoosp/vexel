/**
 * M118 bench — the verify planner under the plan's budget.
 *
 *   M118 (milestones/M118.md): "Resource and time limits via sandbox." /
 *   "Caching by content hash." — the plan sets no per-plan numeric
 *   budget; the wire budget rides the 150 s catalog timeout and the
 *   toolchain itself. What must stay cheap is the PLANNER (every Verify
 *   click runs it before any byte lands), the cache key (every repeat
 *   click re-derives it) and the run summarizer (every result renders
 *   through it). Pinned here on realistic shapes: a 2000-line TS module
 *   planned + keyed, and a 400-line toolchain output summarized.
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/verify-block.bench.ts`.
 */
import {
  planVerifyRun,
  summarizeVerifyRun,
  verifyCacheKey,
  type VerifyEngineRun,
} from '../src/verify-block.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

// 1. A realistic 2000-line TS module (imports + calls), planned + keyed.
const lines: string[] = [
  "import { debounce } from './util.ts'",
  'type Handler = (ev: Event) => void',
]
for (let i = 0; i < 1998; i++) {
  lines.push('const out' + String(i) + ': number = ' + String(i % 97) + ' + ' + String(i))
}
const bigBlock = lines.join('\n')

const planSamples: number[] = []
let lastOverlay = ''
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  const plan = planVerifyRun({ language: 'ts', code: bigBlock, path: 'src/main.ts' })
  if (!plan.ok) {
    console.error('FAIL: the bench module refused to plan')
    process.exit(1)
  }
  lastOverlay = plan.overlayPath
  planSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const keySamples: number[] = []
let lastKey = ''
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  lastKey = verifyCacheKey({ language: 'ts', code: bigBlock, path: 'src/main.ts' })
  keySamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

// 2. A 400-line toolchain failure output, summarized.
const findings: string[] = []
for (let i = 0; i < 400; i++) {
  findings.push(
    'src/main.ts(' +
      String(i) +
      ',7): error TS2' +
      String(100 + (i % 90)) +
      ': injected failure ' +
      String(i)
  )
}
const run: VerifyEngineRun = {
  status: 'ok',
  exitCode: 2,
  signal: null,
  stdout: '',
  stderr: findings.join('\n'),
  truncated: false,
  durationMs: 5432,
  pid: 42,
}
const summarizeSamples: number[] = []
let lastFindings = 0
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  const report = summarizeVerifyRun(run, { language: 'ts' })
  lastFindings = report.findings.length
  summarizeSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const result = {
  blockLines: lines.length,
  planP95Ms: Number(p95(planSamples).toFixed(3)),
  cacheKeyP95Ms: Number(p95(keySamples).toFixed(3)),
  cacheKey: lastKey,
  overlayPath: lastOverlay,
  outputLines: findings.length,
  summarizeP95Ms: Number(p95(summarizeSamples).toFixed(3)),
  findingsCapped: lastFindings,
}
console.log(JSON.stringify(result, null, 2))
if (result.planP95Ms >= 10) {
  console.error('FAIL: planner p95 above the 10 ms shape bound (every Verify click waits for it)')
  process.exit(1)
}
if (result.cacheKeyP95Ms >= 1) {
  console.error('FAIL: cache key p95 above the 1 ms shape bound')
  process.exit(1)
}
if (result.summarizeP95Ms >= 1) {
  console.error('FAIL: summarizer p95 above the 1 ms shape bound')
  process.exit(1)
}
if (result.findingsCapped !== 40) {
  console.error('FAIL: the summarizer did not honor the 40-findings cap')
  process.exit(1)
}
if (!result.cacheKey.startsWith('v1-ts-') || result.overlayPath !== 'src/main.ts') {
  console.error('FAIL: the plan shape is broken (key/overlay)')
  process.exit(1)
}
console.log('PASS verify-block shapes (plan < 10 ms, key/summarize < 1 ms, findings cap)')
