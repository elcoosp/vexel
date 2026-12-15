/**
 * M180 (milestones/M180.md) bench — the stream-stability core's own cost.
 *
 * M180.md acceptance criteria pinned here (quoted verbatim):
 *   "CLS = 0 attributable to Vexel across fixtures." — the evaluator runs
 *   per fixture entry set, so its cost must be noise against a frame;
 *   "No visible flicker in recorded timelines (frame analysis)." — the
 *   render-ahead build+commit path is the mechanism, and its overhead on
 *   the live path must be noise.
 *
 * Budgets carry measured-run headroom (perf-budgets.json bumpPolicy):
 * the CLS evaluator over a 300-entry fixture <= 0.10 ms p95, a
 * build+commit round over 40 nodes <= 0.10 ms p95, the reservation
 * cache ops <= 0.02 ms p95.
 */
import { performance } from 'node:perf_hooks'
import {
  createRenderAheadBuffer,
  evaluateStreamCls,
  recordSurfaceHeight,
  reservedHeightFor,
  resetSurfaceReservations,
  type ClsEntry,
} from '../src/features/stream-stability.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]!
}

// 1. The CLS evaluator over a streaming-sized fixture (300 shifts across
//    interleaved sessions) — the per-fixture math the page runner shares.
const fixture: ClsEntry[] = []
for (let i = 0; i < 300; i++) {
  fixture.push({
    // A CLS-clean streaming fixture: per-session sums stay inside the
    // float-sum tolerance (the plan-zero budget with the documented 0.01).
    value: (i % 7) * 0.00002,
    startTime: i * 90,
    hadRecentInput: i % 11 === 0,
    vexelAttributable: i % 3 !== 0,
  })
}
const evalTimings: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = performance.now()
  const verdict = evaluateStreamCls(fixture)
  evalTimings.push(performance.now() - t0)
  if (!verdict.ok) throw new Error('evaluator sanity failed: ' + verdict.failures.join(' | '))
}
const evalP95 = percentile(
  evalTimings.slice().sort((a, b) => a - b),
  95
)
console.log(`stream-stability evaluator (300 entries): p95 ${evalP95.toFixed(4)} ms (budget 0.10)`)
if (evalP95 > 0.1) {
  console.error('FAIL: stream-stability evaluator over budget')
  process.exit(1)
}

// 2. Render-ahead round: 40-node builds through a fake frame queue — the
//    off-tree build + one swap commit path.
interface FakeNode {
  label: string
}
let flushCb: (() => void) | null = null
const onFrame = (cb: () => void): void => {
  flushCb = cb
}
const fakeHost = (): unknown => ({
  replaceChildren(...nodes: FakeNode[]) {
    if (nodes.length !== 40) throw new Error('build sanity failed')
  },
})
for (let i = 0; i < 200; i++) {
  const buffer = createRenderAheadBuffer({
    onFrame,
    host: fakeHost as () => HTMLElement,
  })
  for (let n = 0; n < 3; n++) {
    buffer.beginNext(() =>
      Array.from({ length: 40 }, (_, k) => ({ label: 'n' + k }) as unknown as Node)
    )
    flushCb?.()
    flushCb = null
  }
  if (buffer.stats().committed !== 3) throw new Error('buffer sanity failed')
  buffer.dispose()
}
const bufferTimings: number[] = []
for (let i = 0; i < 500; i++) {
  const buffer = createRenderAheadBuffer({
    onFrame,
    host: fakeHost as () => HTMLElement,
  })
  const t0 = performance.now()
  for (let n = 0; n < 3; n++) {
    buffer.beginNext(() =>
      Array.from({ length: 40 }, (_, k) => ({ label: 'n' + k }) as unknown as Node)
    )
    flushCb?.()
    flushCb = null
  }
  bufferTimings.push(performance.now() - t0)
  buffer.dispose()
}
const bufferP95 = percentile(
  bufferTimings.slice().sort((a, b) => a - b),
  95
)
console.log(
  `render-ahead build+commit round (3×40 nodes): p95 ${bufferP95.toFixed(4)} ms (budget 0.10)`
)
if (bufferP95 > 0.1) {
  console.error('FAIL: render-ahead round over budget')
  process.exit(1)
}

// 3. The reservation cache ops (record + read per mount).
resetSurfaceReservations()
for (let i = 0; i < 200; i++) recordSurfaceHeight('code-toolbar', 36 + (i % 3))
if (reservedHeightFor('code-toolbar') === null) throw new Error('cache sanity failed')
const cacheTimings: number[] = []
for (let i = 0; i < 2000; i++) {
  const t0 = performance.now()
  recordSurfaceHeight('code-toolbar', 38)
  reservedHeightFor('code-toolbar')
  cacheTimings.push(performance.now() - t0)
}
const cacheP95 = percentile(
  cacheTimings.slice().sort((a, b) => a - b),
  95
)
console.log(`reservation cache round (record+read): p95 ${cacheP95.toFixed(4)} ms (budget 0.02)`)
if (cacheP95 > 0.02) {
  console.error('FAIL: reservation cache over budget')
  process.exit(1)
}
resetSurfaceReservations()

console.log('stream-stability bench: all budgets within limits')
