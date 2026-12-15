/**
 * M179 (milestones/M179.md) bench — the shared worker pool's own cost.
 *
 * M179.md acceptance criteria pinned here (quoted verbatim):
 *   "INP p95 < 100 ms in streaming scenarios." — the pool's main-thread
 *   overhead must stay noise against that budget; the measured half rides
 *   the M27 page-scenario runner, this bench pins the structural half.
 *   "No main-thread task > 16 ms from Vexel during scroll." — the pool's
 *   dispatch + settle slices are the only main-thread cost it adds.
 *   "Worker startup amortized." — the keep-warm reuse is pinned by the
 *   unit suite (stats: N tasks, spawned === 1); here the same warm-worker
 *   round trip is what is measured.
 *
 * Budgets carry measured-run headroom (perf-budgets.json bumpPolicy):
 * dispatch round trip (run → reply → decode) <= 1 ms p95, the lane-queued
 * drain (10 tasks behind a blocker) <= 1 ms p95, the audit verdict math
 * over 200 records <= 0.05 ms p95.
 */
import { performance } from 'node:perf_hooks'
import {
  POOL_BUDGETS,
  createWorkerPool,
  evaluatePoolRecords,
  type PoolTaskRecord,
  type PoolWorkerPort,
} from '../src/features/worker-pool.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]!
}

/** Echo worker: replies the fixed token count the moment a message lands. */
function echoWorker(tokens: number): PoolWorkerPort {
  return {
    onmessage: null,
    onerror: null,
    postMessage(message: unknown) {
      const request = message as { id: number }
      const reply = { data: { kind: 'result', id: request.id, tokens } }
      queueMicrotask(() => this.onmessage?.(reply))
    },
    terminate() {
      /* bench fake */
    },
  }
}

// 1. Dispatch round trip: the pool's own main-thread cost for one warm
//    executor (postMessage + reply route + decode). The echo resolves in a
//    microtask, so the measured slice is pool machinery + promise plumbing.
for (let i = 0; i < 100; i++) {
  const pool = createWorkerPool({ factory: () => echoWorker(42), warmMs: 60_000 })
  const value = await pool.run<number>({
    executor: 'token',
    message: { kind: 'count', id: i, text: 'x' },
    completes: (reply) => (reply as { id: number }).id === i,
    decode: (reply) => (reply as { tokens: number }).tokens,
    fallback: () => -1,
  })
  if (value !== 42) throw new Error('dispatch sanity failed')
  pool.dispose()
}
const dispatchTimings: number[] = []
{
  const pool = createWorkerPool({ factory: () => echoWorker(42), warmMs: 60_000 })
  await pool.run<number>({
    executor: 'token',
    message: { kind: 'count', id: 0, text: 'warm' },
    completes: () => true,
    decode: () => 0,
    fallback: () => -1,
  })
  for (let i = 0; i < 1000; i++) {
    const t0 = performance.now()
    const value = await pool.run<number>({
      executor: 'token',
      message: { kind: 'count', id: i, text: 'x' },
      completes: (reply) => (reply as { id: number }).id === i,
      decode: (reply) => (reply as { tokens: number }).tokens,
      fallback: () => -1,
    })
    dispatchTimings.push(performance.now() - t0)
    if (value !== 42) throw new Error('dispatch sanity failed')
  }
  pool.dispose()
}
const dispatchP95 = percentile(
  dispatchTimings.slice().sort((a, b) => a - b),
  95
)
console.log(
  `worker-pool dispatch round trip: p95 ${dispatchP95.toFixed(4)} ms (budget ${POOL_BUDGETS.dispatchOverheadMs})`
)
if (dispatchP95 > POOL_BUDGETS.dispatchOverheadMs) {
  console.error('FAIL: pool dispatch round trip over budget')
  process.exit(1)
}

// 2. Lane-queued drain: 10 posts queued behind an unresolved blocker, then
//    the blocker settles and the lane order drains (user-visible first).
interface FakeWorker extends PoolWorkerPort {
  reply(): void
}
for (let i = 0; i < 100; i++) {
  let settleBlocker: (() => void) | null = null
  const worker: FakeWorker = {
    onmessage: null,
    onerror: null,
    postMessage(message: unknown) {
      const request = message as { id: number }
      if (request.id === 0) {
        settleBlocker = () => this.onmessage?.({ data: { kind: 'result', id: 0, tokens: 1 } })
      } else {
        queueMicrotask(() =>
          this.onmessage?.({ data: { kind: 'result', id: request.id, tokens: 1 } })
        )
      }
    },
    terminate() {
      /* bench fake */
    },
    reply() {
      settleBlocker?.()
    },
  }
  const pool = createWorkerPool({ factory: () => worker, warmMs: 60_000 })
  const blocker = pool.run<number>({
    executor: 'token',
    message: { kind: 'count', id: 0, text: 'x' },
    completes: (reply) => (reply as { id: number }).id === 0,
    decode: () => 1,
    fallback: () => -1,
  })
  for (let n = 1; n <= 10; n++) {
    void pool.post({ executor: 'token', message: { kind: 'countChunk', id: n, chunk: '' } })
  }
  worker.reply()
  await blocker
  pool.dispose()
}
const laneTimings: number[] = []
for (let i = 0; i < 500; i++) {
  let settleBlocker: (() => void) | null = null
  const worker: FakeWorker = {
    onmessage: null,
    onerror: null,
    postMessage(message: unknown) {
      const request = message as { id: number }
      if (request.id === 0) {
        settleBlocker = () => this.onmessage?.({ data: { kind: 'result', id: 0, tokens: 1 } })
      } else {
        queueMicrotask(() =>
          this.onmessage?.({ data: { kind: 'result', id: request.id, tokens: 1 } })
        )
      }
    },
    terminate() {
      /* bench fake */
    },
    reply() {
      settleBlocker?.()
    },
  }
  const pool = createWorkerPool({ factory: () => worker, warmMs: 60_000 })
  const blocker = pool.run<number>({
    executor: 'token',
    message: { kind: 'count', id: 0, text: 'x' },
    completes: (reply) => (reply as { id: number }).id === 0,
    decode: () => 1,
    fallback: () => -1,
  })
  for (let n = 1; n <= 10; n++) {
    void pool.post({ executor: 'token', message: { kind: 'countChunk', id: n, chunk: '' } })
  }
  const t0 = performance.now()
  worker.reply()
  await blocker
  laneTimings.push(performance.now() - t0)
  pool.dispose()
}
const laneP95 = percentile(
  laneTimings.slice().sort((a, b) => a - b),
  95
)
console.log(`worker-pool lane drain (10 queued tasks): p95 ${laneP95.toFixed(4)} ms (budget 1)`)
if (laneP95 > 1) {
  console.error('FAIL: pool lane drain over budget')
  process.exit(1)
}

// 3. Verdict math over 200 settled records — the page-scenario evaluator.
const records: PoolTaskRecord[] = Array.from({ length: 200 }, (_, n) => ({
  executor: 'token',
  taskId: n,
  lane: n % 3 === 0 ? 'user-visible' : 'idle',
  outcome: 'ok',
  queuedMs: 0.01,
  dispatchMs: 0.02,
  totalMs: 2,
}))
if (!evaluatePoolRecords(records).ok) throw new Error('verdict sanity failed')
const verdictTimings: number[] = []
for (let i = 0; i < 1000; i++) {
  const t0 = performance.now()
  const verdict = evaluatePoolRecords(records)
  verdictTimings.push(performance.now() - t0)
  if (!verdict.ok) throw new Error('verdict sanity failed')
}
const verdictP95 = percentile(
  verdictTimings.slice().sort((a, b) => a - b),
  95
)
console.log(`pool verdict math (200 records): p95 ${verdictP95.toFixed(4)} ms (budget 0.05)`)
if (verdictP95 > 0.05) {
  console.error('FAIL: pool verdict math over budget')
  process.exit(1)
}

console.log('worker-pool bench: all budgets within limits')
