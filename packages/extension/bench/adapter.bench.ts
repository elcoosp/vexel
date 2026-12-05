/**
 * M7 (milestones/M7.md) bench — the adapter query cost.
 *
 * Features call the adapter on hot paths (repair scans every streamed
 * mutation through `codeCards()`/`turns()`; the paste handler resolves the
 * composer per paste). Budget: any single adapter query <= 0.5 ms p95 on a
 * 30-turn fixture, and `detectAiModeFromUrl` <= 0.02 ms p95 (it runs in
 * `when` predicates on every reconcile).
 */
import { performance } from 'node:perf_hooks'
import { parseHTML } from 'linkedom'
import {
  createGoogleAiModeAdapter,
  detectAiModeFromUrl,
} from '../src/adapters/google-ai-mode/index.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]
}

function buildDoc(turns: number) {
  const parts: string[] = [
    '<form role="search"><div data-xid="aim-mars-input-plate"><textarea></textarea><button></button></div></form>',
  ]
  for (let i = 0; i < turns; i++) {
    parts.push(
      `<div class="CKgc1d" data-scope-id="turn" data-complete="true">` +
        `<div jsname="eFVkfb"><div jsname="y5v2y">Question ${i} about vite config</div></div>` +
        `<div data-subtree="aimc" data-container-id="main-col">` +
        `<p>Answer ${i} with details about vite config.</p>` +
        `<pre><code class="language-python">print(${i})</code></pre>` +
        `</div></div>`
    )
  }
  return parseHTML(`<!doctype html><html><body>${parts.join('')}</body></html>`)
}

const { document } = buildDoc(30)
const adapter = createGoogleAiModeAdapter({ doc: document })
adapter.detect()

function bench(name: string, fn: () => unknown, budgetMs: number): boolean {
  for (let i = 0; i < 300; i++) fn()
  const timings: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    fn()
    timings.push(performance.now() - t0)
  }
  timings.sort((a, b) => a - b)
  const p95 = percentile(timings, 95)
  const ok = p95 <= budgetMs
  console.log(`  ${name} p95:`, p95.toFixed(4), 'ms', ok ? '' : `(OVER ${budgetMs} ms budget)`)
  return ok
}

const results = [
  bench(
    'detectAiModeFromUrl (30-turn fixture)',
    () => detectAiModeFromUrl('https://www.google.com/search?udm=50&q=bench'),
    0.02
  ),
  bench('detect() structural', () => adapter.detect(), 0.5),
  bench('composer()', () => adapter.composer(), 0.5),
  bench('submitButton()', () => adapter.submitButton(), 0.5),
  bench('turns() x30', () => adapter.turns(), 0.5),
  bench('codeCards() x30', () => adapter.codeCards(), 0.5),
  bench('health()', () => adapter.health(), 0.5),
]
adapter.dispose()

const ok = results.every(Boolean)
console.log(
  ok
    ? 'BUDGET OK: adapter queries <= 0.5 ms p95, URL detection <= 0.02 ms p95 (M7 bench)'
    : 'BUDGET FAIL: adapter query over budget'
)
process.exit(ok ? 0 : 1)
