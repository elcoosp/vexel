/**
 * M62 bench — the copy model seams.
 *
 * The copy actions ride the observer-driven rail, so the seams they add
 * must stay far under the surfaces' budgets even on a full 310-turn
 * thread: the model-based Markdown conversion (scope task 2), the M47
 * context wrap ("Copy as context" using core formats), and the clipboard
 * fallback decision table. A 310-turn conversion must complete in ≤ 25 ms
 * p95 (the whole-thread copy budget the old DOM scraper already cleared),
 * one context wrap in ≤ 1 ms p95, and the write-plan table in ≤ 0.05 ms
 * p95 — the shortcut path pays all three on every keystroke.
 */
import {
  copyAsContext,
  clipboardWritePlan,
  turnToMarkdown,
  type ThreadTurnSource,
} from '../src/features/copy-model.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_THREAD_MS = 25
const BUDGET_CONTEXT_MS = 1
const BUDGET_PLAN_MS = 0.05

let ok = true

/** A 310-turn thread: the first 302 detached (index-backed), 8 recent live. */
function threadSources(): ThreadTurnSource[] {
  const turns: ThreadTurnSource[] = []
  for (let i = 0; i < 310; i++) {
    const detached = i < 302
    turns.push({
      ordinal: i,
      detached,
      prompt: detached ? null : 'question ' + i + ' about the vite config and its plugins',
      blocks: detached
        ? [
            {
              kind: 'text',
              text: 'detached turn ' + i + ' about the vite build and the chunk strategy',
            },
          ]
        : [
            { kind: 'heading', text: 'Setup ' + i, level: 2 },
            { kind: 'text', text: 'Install the dependencies first for turn ' + i + '.' },
            { kind: 'list', text: 'npm install\npnpm install' },
            { kind: 'table', text: 'name | version\nvite | 5.1.0\nrollup | 4.9.0' },
            {
              kind: 'citation',
              text: 'Vite guide',
              href: 'https://vite.dev/guide/' + String(i),
            },
            { kind: 'code', text: 'const x = ' + String(i), language: 'ts' },
          ],
    })
  }
  return turns
}

const sources = threadSources()

// 1. the whole-thread clean Markdown conversion.
const threadSamples: number[] = []
let lastThread = ''
for (let i = 0; i < 50; i++) {
  const t0 = process.hrtime.bigint()
  lastThread = sources.map((turn) => turnToMarkdown(turn, 'turn')).join('\n\n')
  threadSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const threadP95 = percentile95(threadSamples)
console.log(
  '  310-turn conversion p95: ' +
    threadP95.toFixed(3) +
    ' ms (budget ' +
    String(BUDGET_THREAD_MS) +
    ' ms, output ' +
    String(lastThread.length) +
    ' chars)'
)
if (lastThread.length < 1000) throw new Error('conversion regression: empty output')
if (threadP95 > BUDGET_THREAD_MS) ok = false

// 2. one turn → the M47 context block (the shortcut path).
const live = sources[sources.length - 1]!
const liveMarkdown = turnToMarkdown(live, 'turn')
const contextSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const wrapped = copyAsContext({ ordinal: live.ordinal, markdown: liveMarkdown })
  if (wrapped.truncated) throw new Error('context regression: unexpected truncation')
  contextSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const contextP95 = percentile95(contextSamples)
console.log(
  '  context wrap p95: ' +
    contextP95.toFixed(3) +
    ' ms (budget ' +
    String(BUDGET_CONTEXT_MS) +
    ' ms)'
)
if (contextP95 > BUDGET_CONTEXT_MS) ok = false

// 3. the clipboard write-plan decision table.
const planSamples: number[] = []
for (let i = 0; i < 1000; i++) {
  const t0 = process.hrtime.bigint()
  const plan = clipboardWritePlan({ asyncClipboard: true, execCommand: true }, i * 100)
  if (plan.strategy !== 'async-clipboard') throw new Error('plan regression')
  planSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const planP95 = percentile95(planSamples)
console.log(
  '  write-plan p95: ' + planP95.toFixed(4) + ' ms (budget ' + String(BUDGET_PLAN_MS) + ' ms)'
)
if (planP95 > BUDGET_PLAN_MS) ok = false

if (!ok) {
  console.error('copy model bench: BUDGET FAILURE')
  process.exit(1)
}
console.log('copy model bench: ok')
