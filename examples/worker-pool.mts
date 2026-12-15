/**
 * M179 example — the shared worker pool (milestones/M179.md).
 *
 * The scheduling/lifecycle/audit layer every Vexel worker rides: typed RPC
 * with per-executor protocols (the pool never reshapes messages), the M10
 * lane order (user-visible > idle > lazy), cancellation propagation with
 * named codes, fail-closed main-thread fallbacks, keep-warm amortization
 * and the long-task ledger the M27 page scenario evaluates.
 *
 * Run: node examples/worker-pool.mts
 */
import {
  POOL_BUDGETS,
  createWorkerPool,
  evaluatePoolRecords,
  type PoolTaskRecord,
  type PoolWorkerPort,
} from '../packages/extension/src/features/worker-pool.ts'
import type {
  TokenWorkerRequest,
  TokenWorkerResponse,
} from '../packages/extension/src/features/token-worker.ts'

/** A fake worker: echoes the calibrated count a real M42 body would answer. */
function echoTokenWorker(): PoolWorkerPort {
  let seq = 0
  return {
    onmessage: null,
    onerror: null,
    postMessage(message: unknown) {
      const request = message as TokenWorkerRequest
      seq += 1
      const tokens =
        request.kind === 'count'
          ? Math.ceil(request.text.length / 4)
          : request.kind === 'flush'
            ? 42
            : 0
      const reply: TokenWorkerResponse = { kind: 'result', id: request.id, tokens }
      queueMicrotask(() => this.onmessage?.({ data: reply }))
      void seq
    },
    terminate() {},
  }
}

const audit: PoolTaskRecord[] = []
const pool = createWorkerPool({
  factory: () => echoTokenWorker(),
  audit: (record) => audit.push(record),
})

// 1. Typed round trip — the M42 request shape flows through unreshaped.
const bigText = 'const answer = 42\n'.repeat(60_000)
const tokens = await pool.run<number>({
  executor: 'token',
  message: { kind: 'count', id: 1, text: bigText } satisfies TokenWorkerRequest,
  completes: (reply) => (reply as TokenWorkerResponse).id === 1,
  decode: (reply) => (reply as TokenWorkerResponse).tokens,
  fallback: () => Math.ceil(bigText.length / 4),
})
console.log('count:', tokens, 'tokens (worker route)')

// 2. Lane order — user-visible dispatches before idle even when enqueued later.
const order: string[] = []
const blocker = pool.run<number>({
  executor: 'token',
  message: { kind: 'count', id: 2, text: 'blocker' } satisfies TokenWorkerRequest,
  completes: (reply) => (reply as TokenWorkerResponse).id === 2,
  decode: () => 1,
  fallback: () => -1,
})
void pool
  .post({ executor: 'token', lane: 'lazy', message: { kind: 'countChunk', id: 3, chunk: 'x' } })
  .then(() => order.push('lazy'))
void pool
  .post({ executor: 'token', lane: 'idle', message: { kind: 'countChunk', id: 4, chunk: 'y' } })
  .then(() => order.push('idle'))
void pool
  .post({
    executor: 'token',
    lane: 'user-visible',
    message: { kind: 'countChunk', id: 5, chunk: 'z' },
  })
  .then(() => order.push('user-visible'))
await blocker
await new Promise((resolve) => setTimeout(resolve, 10))
console.log('lane order:', order.join(' -> '))

// 3. Cancellation propagation — an aborted queued task never reaches a worker.
const controller = new AbortController()
const blocker2 = pool.run<number>({
  executor: 'token',
  message: { kind: 'count', id: 6, text: 'hold' } satisfies TokenWorkerRequest,
  completes: () => true,
  decode: () => 1,
  fallback: () => -1,
})
void pool
  .post({
    executor: 'token',
    lane: 'idle',
    message: { kind: 'countChunk', id: 7, chunk: 'dropped' },
    signal: controller.signal,
  })
  .catch((err: unknown) => {
    console.log('queued task cancelled:', (err as { code?: string }).code)
  })
controller.abort()
await blocker2
await new Promise((resolve) => setTimeout(resolve, 10))

// 4. Amortization + the AC-named audit verdict.
console.log('stats:', JSON.stringify(pool.stats().executors))
const verdict = evaluatePoolRecords(audit)
console.log(
  'audit records:',
  audit.length,
  '| verdict ok:',
  verdict.ok,
  '| budget: dispatch <=',
  POOL_BUDGETS.dispatchOverheadMs,
  'ms p95, long task >',
  POOL_BUDGETS.longTaskMs,
  'ms fails (M179 AC 2)'
)
if (!verdict.ok) {
  console.error('FAIL: ' + verdict.failures.join(' | '))
  process.exit(1)
}
pool.dispose()
console.log('worker-pool example: done')
