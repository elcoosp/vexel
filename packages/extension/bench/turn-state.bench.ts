/**
 * M9 (milestones/M9.md) bench — the turn-state decision cost.
 *
 * Features consult `adapter.turnState()` on hot paths: the repair scan
 * evaluates the state per streaming card and the M10 hub will gate
 * deliveries on it. Budget: any single `turnState` decision <= 0.5 ms p95
 * on a 30-turn fixture (the same budget the M7 adapter queries carry), and
 * a full-thread sweep (30 turns) <= 4 ms p95.
 */
import { performance } from 'node:perf_hooks'
import { parseHTML } from 'linkedom'
import { createGoogleAiModeAdapter } from '../src/adapters/google-ai-mode/index.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]!
}

function buildDoc(turns: number) {
  const parts: string[] = [
    '<form role="search"><div data-xid="aim-mars-input-plate"><textarea></textarea><button type="button"></button></div></form>',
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
const turns = adapter.turns()

function sample(fn: () => unknown, iterations: number): number[] {
  const samples: number[] = []
  for (let i = 0; i < iterations; i++) {
    const start = performance.now()
    fn()
    samples.push(performance.now() - start)
  }
  return samples.sort((a, b) => a - b)
}

// Warmup
for (let i = 0; i < 200; i++) adapter.turnState(turns[0]!)

const single = sample(() => adapter.turnState(turns[turns.length - 1]!), 2_000)
const sweep = sample(() => {
  for (const t of turns) adapter.turnState(t)
}, 400)

const singleP95 = percentile(single, 95)
const sweepP95 = percentile(sweep, 95)
console.log('M9 turn-state bench (30-turn fixture)')
console.log('  single decision p95 :', singleP95.toFixed(4), 'ms  (budget <= 0.5)')
console.log('  full sweep p95      :', sweepP95.toFixed(4), 'ms  (budget <= 4)')

if (singleP95 > 0.5) {
  console.error('BUDGET FAIL: single turnState decision exceeds 0.5 ms p95')
  process.exit(1)
}
if (sweepP95 > 4) {
  console.error('BUDGET FAIL: full-thread turnState sweep exceeds 4 ms p95')
  process.exit(1)
}
console.log('  PASS')
adapter.dispose()
