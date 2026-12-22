/**
 * M195 bench — the benchmarks dashboard's pure path.
 *
 * The dashboard build runs once per release (the reproduction runs: the
 * M51 corpus replay + the M139 harness + the artifact cross-checks), the
 * markdown + twin renderers run per dashboard emission, and the docs-site
 * body runs per site regeneration. Budgets keep the whole pipeline inside
 * one CI invocation — the transparency tooling must never be the reason
 * a release skips its dashboard.
 */
import {
  buildBenchmarkDashboard,
  renderBenchmarksMarkdown,
  renderBenchmarksSiteBody,
  renderBenchmarksTwinJson,
  readBenchmarkInputs,
  type BenchmarkTwin,
} from '../src/benchmarks/dashboard.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

// Measured baselines on the CI-class runner (Node 24, linux x64): the
// dashboard build dominates (corpus replay + harness + cross-checks),
// the renderers are string assembly over ~20 rows.
const BUDGET_BUILD_MS = 1500
const BUDGET_RENDER_MS = 2
const BUDGET_TWIN_MS = 1
const BUDGET_SITE_MS = 2

let ok = true
function check(label: string, value: number, budget: number): void {
  const pass = value <= budget
  if (!pass) ok = false
  console.log(
    '  ' +
      label +
      ': ' +
      value.toFixed(4) +
      ' ms p95 (budget ≤ ' +
      budget +
      ' ms) — ' +
      (pass ? 'ok' : 'FAIL')
  )
}

const ROOT = new URL('../../..', import.meta.url).pathname

// 1. the per-release dashboard build over the real committed artifacts
const buildSamples: number[] = []
let twin: BenchmarkTwin | null = null
for (let i = 0; i < 10; i++) {
  const t0 = process.hrtime.bigint()
  const built = buildBenchmarkDashboard(readBenchmarkInputs(ROOT))
  if (!built.passed) throw new Error('benchmarks regression: ' + built.problems.join('; '))
  twin = built
  buildSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
if (twin === null) throw new Error('dashboard build produced no twin')
check(
  'buildBenchmarkDashboard (real artifacts, reproduction runs)',
  percentile95(buildSamples),
  BUDGET_BUILD_MS
)

// 2. the markdown renderer (per dashboard emission)
const mdSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const md = renderBenchmarksMarkdown(twin)
  if (!md.includes('# Vexel public benchmarks')) throw new Error('markdown regression')
  mdSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('renderBenchmarksMarkdown', percentile95(mdSamples), BUDGET_RENDER_MS)

// 3. the machine-readable twin renderer
const twinSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const json = renderBenchmarksTwinJson(twin)
  if (!json.startsWith('{')) throw new Error('twin regression')
  twinSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('renderBenchmarksTwinJson', percentile95(twinSamples), BUDGET_TWIN_MS)

// 4. the docs-site page body (per site regeneration)
const siteSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const body = renderBenchmarksSiteBody(twin)
  if (!body.includes('<h1>Public benchmarks</h1>')) throw new Error('site body regression')
  siteSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('renderBenchmarksSiteBody', percentile95(siteSamples), BUDGET_SITE_MS)

console.log(ok ? 'benchmarks bench: PASS' : 'benchmarks bench: FAIL')
if (!ok) process.exitCode = 1
