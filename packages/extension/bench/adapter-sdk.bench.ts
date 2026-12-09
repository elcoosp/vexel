/**
 * M155 budget bench (milestones/M155.md).
 *
 * The conformance suite runs over the fixture corpus on every bootstrap
 * and in CI — it must stay invisible. Measures, over 400 iterations each,
 * the p95 of:
 * 1. runConformance over a real adapter bound to a synthetic fixture,
 * 2. toV2 (the capability inference),
 * 3. buildAdapterFeatureMatrix + renderMatrixMarkdown,
 * 4. formatConformanceDiagnostics over a failing report,
 * 5. standardHealth (the ledger projection).
 *
 * Budgets: the full rule set over one fixture ≤ 5 ms p95, toV2 ≤ 0.05 ms
 * p95, the matrix build+render ≤ 0.5 ms p95, the diagnostics format
 * ≤ 0.5 ms p95, standardHealth ≤ 0.01 ms p95.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/adapter-sdk.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import { parseHTML } from 'linkedom'

import { createGoogleAiModeAdapter } from '../src/adapters/google-ai-mode/index.ts'
import { defineAdapter, standardHealth, toV2 } from '../src/adapters/v2/contract.ts'
import { formatConformanceDiagnostics, runConformance } from '../src/adapters/v2/conformance.ts'
import { buildAdapterFeatureMatrix, renderMatrixMarkdown } from '../src/adapters/v2/matrix.ts'

const ITERATIONS = 400

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))] ?? 0
}

function measure(fn: () => void): number[] {
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const t0 = performance.now()
    fn()
    samples.push(performance.now() - t0)
  }
  return samples
}

function check(name: string, samples: number[], budgetMs: number): void {
  const p95 = percentile(samples, 95)
  const verdict = p95 <= budgetMs ? 'OK' : 'FAIL'
  console.log(`${verdict}  ${name}: p95 ${p95.toFixed(4)} ms (budget ${budgetMs} ms)`)
  if (p95 > budgetMs) process.exitCode = 1
}

const FIXTURE_HTML = `<!doctype html><html><body>
<form role="search">
  <div data-xid="aim-mars-input-plate">
    <textarea aria-label="Composer"></textarea>
    <button type="button"></button>
  </div>
</form>
<div class="CKgc1d" data-scope-id="turn" data-complete="true">
  <div jsname="eFVkfb"><div jsname="y5v2y">How do I pack a repo?</div></div>
  <div data-subtree="aimc" data-container-id="main-col">
    <p>Run the pack command.</p>
    <pre><code class="language-python">print("hello")</code></pre>
  </div>
</div>
</body></html>`

// The adapter under bench: one construction, the rules re-run per sample.
const doc = parseHTML(FIXTURE_HTML).document
const raw = createGoogleAiModeAdapter({ doc })
const v2 = toV2(raw)

// 1. The full conformance run over one fixture.
check(
  'runConformance (real adapter, one fixture)',
  measure(() => runConformance(v2)),
  5
)

// 2. The capability inference.
check(
  'toV2 (v1 shim)',
  measure(() => toV2(raw)),
  0.05
)

// 3. The matrix build + render.
const matrix = (): string => renderMatrixMarkdown(buildAdapterFeatureMatrix([v2]))
matrix()
check('matrix build + render (1 adapter)', measure(matrix), 0.5)

// 4. The diagnostics formatter over a failing report.
const lying = defineAdapter(
  {
    id: 'google-ai-mode',
    label: 'AI Mode',
    capabilities: {
      composer: true,
      attachments: true,
      streaming: true,
      'code-model': false,
      history: false,
    },
  },
  raw
)
const failingReport = runConformance(lying)
check(
  'formatConformanceDiagnostics (failing report)',
  measure(() => formatConformanceDiagnostics(failingReport)),
  0.5
)

// 5. The standardized health projection.
const ledger = raw.health()
check(
  'standardHealth (projection)',
  measure(() => standardHealth(v2, ledger)),
  0.01
)
