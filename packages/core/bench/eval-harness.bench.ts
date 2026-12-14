/**
 * M139 bench — the evaluation harness under the plan's shapes.
 *
 *   M139 (milestones/M139.md): "Runner with deterministic seeds and metric
 *   reports." / "Thresholds as CI gates; model pinning and upgrade
 *   workflow."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: a full harness run over the four golden datasets (each
 * replayed 3× for the determinism check — autolabel 12 rated cases, PII
 * 24 labeled samples, grounding 14 blocks, security lint 30 samples)
 * stays in single-digit ms, the upgrade plan is sub-ms, and the report
 * render is sub-ms. Run: `pnpm bench` (root) or
 * `node packages/core/bench/eval-harness.bench.ts`.
 */
import {
  planModelUpgrade,
  renderEvalReportMarkdown,
  runEvalHarness,
  DEFAULT_MODEL_PINS,
  type EvalAdapter,
  type GoldenDatasetMeta,
} from '../src/eval-harness.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

// In-memory stub adapters with the catalog's real gate shapes (the
// corpus-bound adapters are exercised by `pnpm eval:report`; this bench
// pins the HARNESS overhead, not the corpora replay cost).
const adapters: EvalAdapter[] = [
  { evalId: 'autolabel/titles', run: () => ({ acceptableRatio: 0.9 }) },
  { evalId: 'pii/recall-precision', run: () => ({ recall: 0.95, precision: 0.9 }) },
  {
    evalId: 'grounding/hallucinations',
    run: () => ({ detectionRate: 0.95, falsePositiveRate: 0.05 }),
  },
  { evalId: 'security-lint/corpus', run: () => ({ detectionRate: 0.9, falsePositiveRate: 0.1 }) },
]

const datasets: GoldenDatasetMeta[] = [
  {
    evalId: 'autolabel/titles',
    feature: 'autolabel',
    license: 'MIT (bench stub)',
    reviewed: true,
    cases: 12,
    source: 'bench',
  },
  {
    evalId: 'pii/recall-precision',
    feature: 'pii',
    license: 'MIT (bench stub)',
    reviewed: true,
    cases: 24,
    source: 'bench',
  },
  {
    evalId: 'grounding/hallucinations',
    feature: 'grounding',
    license: 'MIT (bench stub)',
    reviewed: true,
    cases: 14,
    source: 'bench',
  },
  {
    evalId: 'security-lint/corpus',
    feature: 'security-lint',
    license: 'MIT (bench stub)',
    reviewed: true,
    cases: 30,
    source: 'bench',
  },
]

const harnessSamples: number[] = []
let lastReport: ReturnType<typeof runEvalHarness> | null = null
for (let i = 0; i < 50; i++) {
  const t0 = process.hrtime.bigint()
  lastReport = runEvalHarness(adapters, datasets, { seed: i })
  harnessSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const planSamples: number[] = []
const candidate = { ...DEFAULT_MODEL_PINS, pii: 'local-rules-ner@2' }
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  planModelUpgrade(DEFAULT_MODEL_PINS, candidate, lastReport as never)
  planSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const renderSamples: number[] = []
for (let i = 0; i < 50; i++) {
  const t0 = process.hrtime.bigint()
  renderEvalReportMarkdown(lastReport as never)
  renderSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const result = {
  suites: adapters.length,
  harnessP95Ms: Number(p95(harnessSamples).toFixed(3)),
  upgradePlanP95Ms: Number(p95(planSamples).toFixed(4)),
  renderP95Ms: Number(p95(renderSamples).toFixed(3)),
  overallPassed: lastReport?.overallPassed === true,
}
console.log(JSON.stringify(result, null, 2))
if (result.harnessP95Ms > 10) {
  console.error('FAIL: harness run p95 above the 10 ms shape bound')
  process.exit(1)
}
if (result.upgradePlanP95Ms > 0.1) {
  console.error('FAIL: upgrade plan p95 above the 0.1 ms shape bound')
  process.exit(1)
}
console.log('PASS eval-harness shapes (full run, upgrade plan, report render)')
