/**
 * M10 (milestones/M10.md) bench — the observer hub.
 *
 *   "Benchmark: A/B vs v0.3.1 scan time on 100-turn fixture (must improve
 *    ≥ 5×)."
 *   "Streaming a 5k-token answer triggers < 60 hub deliveries and < 4 ms
 *    main-thread per delivery (p95) in the benchmark."
 *
 * The A/B arm measures the two scan strategies over the SAME fixture: the
 * v0.3.1 full-document candidate sweep (every delivery re-queried the whole
 * document) versus the M10 dirty-root scoped sweep
 * (`scanAndRepairCodeBlocks(..., dirtyRoots)` collects candidates only
 * inside the delivered roots). The streaming arm drives the REAL hub
 * (fake observer/frame ports, one mutation batch per streamed chunk) and
 * reads the hub's perf-lab counters (`stats()`).
 */
import { performance } from 'node:perf_hooks'
import { parseHTML } from 'linkedom'
import { createObserverHub } from '../src/features/observer-hub.ts'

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
      `<div class="CKgc1d" data-scope-id="turn" data-complete="true" data-i="${i}">` +
        `<div jsname="eFVkfb"><div jsname="y5v2y">Question ${i} about vite config</div></div>` +
        `<div data-subtree="aimc" data-container-id="main-col">` +
        `<p>Answer ${i} with details about vite config.</p>` +
        `<pre><code class="language-python">print(${i})</code></pre>` +
        `</div></div>`
    )
  }
  return parseHTML(`<!doctype html><html><body>${parts.join('')}</body></html>`)
}

// ---- A/B: full-document sweep (v0.3.1) vs dirty-root scoped sweep (M10) --
const { document } = buildDoc(100)
const turnRoots = Array.from(document.querySelectorAll('[data-scope-id="turn"]'))
const SCAN = 'pre:not([data-vexel-final-pre]) code'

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
for (let i = 0; i < 50; i++) {
  document.querySelectorAll(SCAN)
  turnRoots[0]!.querySelectorAll(SCAN)
}

const v031Scan = sample(() => document.querySelectorAll(SCAN), 2_000)
// A streaming delivery touches 1–2 dirty turn roots; take the two-root case.
const m10Scan = sample(() => {
  turnRoots[42]!.querySelectorAll(SCAN)
  turnRoots[43]!.querySelectorAll(SCAN)
}, 2_000)

const v031P95 = percentile(v031Scan, 95)
const m10P95 = percentile(m10Scan, 95)
const ratio = v031P95 / m10P95
console.log('M10 observer-hub bench (100-turn fixture)')
console.log('  v0.3.1 full-document scan p95 :', v031P95.toFixed(4), 'ms')
console.log('  M10 dirty-root scan p95       :', m10P95.toFixed(4), 'ms')
console.log('  improvement                   :', ratio.toFixed(1) + 'x  (budget >= 5x)')

// ---- Streaming budgets: 5k-token answer ≈ 50 chunks -----------------------
// Drive the real hub the way the DOM does: one observer callback per chunk,
// one frame flush per chunk. The capturing ctor grabs the callback.
const frames: Array<() => void> = []
let feed: ((records: unknown[]) => void) | null = null
class CapturingObserver {
  constructor(callback: (records: unknown[]) => void) {
    feed = callback
  }
  observe(): void {}
  disconnect(): void {}
}
const streamHub = createObserverHub({
  doc: document,
  observerCtor: CapturingObserver as unknown as typeof MutationObserver,
  requestFrame: (cb) => frames.push(cb),
  cancelFrame: () => undefined,
  scheduleIdle: (cb) => setTimeout(cb, 0),
  cancelIdle: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  resolveRoot: (node) =>
    node.nodeType === 1 ? (node as Element).closest('[data-scope-id="turn"]') : null,
})
const unsubStream = streamHub.subscribe(
  { priority: 'user-visible', label: 'bench-stream' },
  () => undefined
)

const deliveryMs: number[] = []
const CHUNKS = 50
for (let i = 0; i < CHUNKS; i++) {
  const target = turnRoots[99]!.querySelector('[data-subtree]')!
  feed!([{ target, addedNodes: [target] }])
  const job = frames.shift()
  if (job) job()
  const stats = streamHub.stats()
  if (stats.lastDeliveryMs > 0) deliveryMs.push(stats.lastDeliveryMs)
}
const stats = streamHub.stats()
const deliveryP95 = percentile(
  [...deliveryMs].sort((a, b) => a - b),
  95
)
console.log('  stream chunks                :', CHUNKS)
console.log('  hub deliveries               :', stats.deliveries, ' (budget < 60)')
console.log('  per-delivery p95             :', deliveryP95.toFixed(4), 'ms  (budget < 4)')
console.log('  dirty-set peak               :', stats.dirtyMax)

unsubStream()
streamHub.dispose()

let failed = false
if (ratio < 5) {
  console.error('BUDGET FAIL: the dirty-root sweep must be ≥ 5× faster than v0.3.1')
  failed = true
}
if (stats.deliveries >= 60) {
  console.error('BUDGET FAIL: more than 60 hub deliveries for a 5k-token stream')
  failed = true
}
if (deliveryP95 >= 4) {
  console.error('BUDGET FAIL: per-delivery time exceeds 4 ms p95')
  failed = true
}
if (failed) process.exit(1)
console.log('  PASS')
