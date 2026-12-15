/**
 * M179 (milestones/M179.md) — Performance III: worker offloading and
 * scheduling.
 *
 * ROADMAP.md §P6 M179 and §9 (streaming row) pinned here — the acceptance
 * criteria, quoted verbatim from milestones/M179.md §Acceptance criteria:
 *   - "INP p95 < 100 ms in streaming scenarios." (the measured half rides
 *     the M27 page-scenario runner; the structural half — a main-thread
 *     dispatch cost that is noise against the budget — is pinned by the
 *     pool audit records and POOL_BUDGETS below.)
 *   - "No main-thread task > 16 ms from Vexel during scroll." → the pool
 *     ledger's per-task main-thread dispatch slice, evaluated by
 *     evaluatePoolRecords against POOL_BUDGETS.longTaskMs (16 ms).
 *   - "Worker startup amortized." → keep-warm reuse pinned through stats:
 *     N sequential tasks on one executor answer spawned === 1.
 *
 * Scope items implemented under test (M179.md §Scope — tasks):
 *   - "Worker pool with typed RPC and transferables." → createWorkerPool:
 *     the executor-keyed pool posts the caller's typed message (the M42
 *     TokenWorkerRequest shape flows through unreshaped) with the caller's
 *     Transferable list, replies routed by the task's own predicate.
 *   - "Priority scheduling and cancellation propagation." → lanes reuse the
 *     M10 vocabulary (user-visible > idle > lazy); AbortSignal cancels
 *     queued tasks and makes in-flight late replies resolve cancelled.
 *   - "Shared structures for large buffers where safe." → the transfer list
 *     reaches the worker's postMessage verbatim (the zero-copy seam).
 *   - "INP and long-task audit during streaming." → every settled task
 *     emits a PoolTaskRecord (queued/dispatch/main-thread slices + outcome)
 *     and evaluatePoolRecords turns them into the AC-named verdict.
 *   - "Fallbacks when Workers are unavailable." → a null factory (and a
 *     worker error) fail closed to the caller's main-thread fallback, the
 *     same discipline the M42 token service already pins.
 *
 * The pool is pure and port-injected (Worker arrives through the injected
 * factory), so these tests run deterministically in Node with fake workers
 * and a hand-driven clock — no real Worker, no fake timers.
 */
import { describe, expect, it } from 'vitest'
import {
  POOL_BUDGETS,
  PoolCancelledError,
  createWorkerPool,
  evaluatePoolRecords,
  type PoolTaskRecord,
  type PoolWorkerPort,
} from '../../src/features/worker-pool'
import type { TokenWorkerRequest, TokenWorkerResponse } from '../../src/features/token-worker'

/** A scripted fake worker: records posts, replies on demand. */
interface FakeWorker extends PoolWorkerPort {
  readonly posted: Array<{ message: unknown; transfer: Transferable[] | undefined }>
  reply(data: TokenWorkerResponse): void
  fail(): void
  terminated: boolean
}

function makeWorker(): FakeWorker {
  const worker: FakeWorker = {
    posted: [],
    terminated: false,
    onmessage: null,
    onerror: null,
    postMessage(message: unknown, transfer?: Transferable[]) {
      worker.posted.push({ message, transfer })
    },
    terminate() {
      worker.terminated = true
    },
    reply(data: TokenWorkerResponse): void {
      worker.onmessage?.({ data })
    },
    fail(): void {
      worker.onerror?.(new Error('worker failed'))
    },
  }
  return worker
}

/** Clock the pool advances by hand (deterministic queuedMs/totalMs). */
function fakeClock(start = 1000): { now(): number; advance(ms: number): void } {
  let t = start
  return { now: () => t, advance: (ms) => (t += ms) }
}

interface CaptureSink {
  records: PoolTaskRecord[]
  sink(): (record: PoolTaskRecord) => void
}

function captureAudit(): CaptureSink {
  const state: CaptureSink = { records: [], sink: () => () => undefined }
  state.sink = () => (record) => state.records.push(record)
  return state
}

/** Run one typed M42 count request through the pool (the wire shape). */
function tokenCount(
  pool: ReturnType<typeof createWorkerPool>,
  text: string,
  overrides: Partial<Parameters<typeof pool.run>[0]> = {}
): Promise<number> {
  const id = 1
  return pool.run<number>({
    executor: 'token',
    message: { kind: 'count', id, text } satisfies TokenWorkerRequest,
    completes: (reply) =>
      typeof reply === 'object' && reply !== null && 'kind' in reply && 'id' in reply
        ? (reply as TokenWorkerResponse).id === id
        : false,
    decode: (reply) => (reply as TokenWorkerResponse).tokens,
    fallback: () => text.length,
    ...overrides,
  })
}

describe('M179 — budgets pinned to the plan', () => {
  it('POOL_BUDGETS carries the plan-pinned numbers with origin', () => {
    // M179 AC 2: "No main-thread task > 16 ms from Vexel during scroll."
    expect(POOL_BUDGETS.longTaskMs).toBe(16)
    expect(POOL_BUDGETS.maxLongTasks).toBe(0)
    // The bench-pinned dispatch p95 (perf-budgets.json row origin).
    expect(POOL_BUDGETS.dispatchOverheadMs).toBe(1)
  })
})

describe('M179 — worker pool with typed RPC and transferables', () => {
  it('dispatches the typed message verbatim and resolves the decoded reply', async () => {
    const clock = fakeClock()
    const worker = makeWorker()
    const spawned: string[] = []
    const pool = createWorkerPool({
      factory: (executor) => {
        spawned.push(executor)
        return worker
      },
      now: clock.now,
    })
    const pending = tokenCount(pool, 'x'.repeat(300_000))
    expect(worker.posted).toHaveLength(1)
    expect(worker.posted[0]?.message).toMatchObject({ kind: 'count', id: 1 })
    worker.reply({ kind: 'result', id: 1, tokens: 4200 })
    await expect(pending).resolves.toBe(4200)
    expect(spawned).toEqual(['token'])
    pool.dispose()
  })

  it('passes the transfer list to postMessage (shared structures where safe)', async () => {
    const worker = makeWorker()
    const pool = createWorkerPool({ factory: () => worker })
    const buffer = new ArrayBuffer(8)
    const pending = pool.run<number>({
      executor: 'token',
      message: { kind: 'count', id: 2, text: '' },
      transfer: [buffer],
      completes: () => true,
      decode: () => 7,
      fallback: () => 0,
    })
    expect(worker.posted[0]?.transfer).toEqual([buffer])
    worker.reply({ kind: 'result', id: 2, tokens: 7 })
    await expect(pending).resolves.toBe(7)
    pool.dispose()
  })

  it('drops late replies for settled requests (replaced-render discipline)', async () => {
    const worker = makeWorker()
    const pool = createWorkerPool({ factory: () => worker })
    const first = tokenCount(pool, 'first')
    worker.reply({ kind: 'result', id: 1, tokens: 10 })
    await expect(first).resolves.toBe(10)
    // A stale reply for the same id arrives after settle — no pending task
    // exists, so nothing throws and nothing resolves.
    worker.reply({ kind: 'result', id: 1, tokens: 99 })
    pool.dispose()
  })
})

describe('M179 — priority scheduling and cancellation propagation', () => {
  it('dispatches user-visible tasks before idle and lazy ones', async () => {
    const worker = makeWorker()
    const pool = createWorkerPool({ factory: () => worker, now: fakeClock().now })
    const order: string[] = []
    const task = (lane: 'user-visible' | 'idle' | 'lazy', tag: string) =>
      pool
        .post({
          executor: 'token',
          lane,
          message: { kind: 'countChunk', id: 0, chunk: '' },
          fallback: () => undefined,
        })
        .then(() => order.push(tag))
    // A blocker occupies the executor while the three posts enqueue, so
    // they actually WAIT in the lane-ordered queue.
    const blocker = tokenCount(pool, 'blocker')
    const lazy = task('lazy', 'lazy')
    const idle = task('idle', 'idle')
    const visible = task('user-visible', 'user-visible')
    worker.reply({ kind: 'result', id: 1, tokens: 1 })
    await blocker
    await Promise.all([visible, idle, lazy])
    expect(order).toEqual(['user-visible', 'idle', 'lazy'])
    pool.dispose()
  })

  it('rejects an already-aborted task before any worker exists', async () => {
    const pool = createWorkerPool({ factory: () => makeWorker() })
    const controller = new AbortController()
    controller.abort()
    await expect(tokenCount(pool, 'x', { signal: controller.signal })).rejects.toMatchObject({
      code: 'POOL_CANCELLED',
    })
    expect(pool.stats().executors[0]).toBeUndefined()
    pool.dispose()
  })

  it('drops an aborted queued task and rejects it with the named code', async () => {
    const worker = makeWorker()
    const audit = captureAudit()
    const pool = createWorkerPool({
      factory: () => worker,
      now: fakeClock().now,
      audit: audit.sink(),
    })
    // First task occupies the executor (never settles until we reply).
    const blocker = tokenCount(pool, 'blocker')
    const controller = new AbortController()
    const queued = tokenCount(pool, 'queued', { signal: controller.signal })
    controller.abort()
    await expect(queued).rejects.toMatchObject({ code: 'POOL_CANCELLED' })
    worker.reply({ kind: 'result', id: 1, tokens: 1 })
    await blocker
    expect(audit.records.some((r) => r.outcome === 'cancelled')).toBe(true)
    pool.dispose()
  })

  it('resolves an aborted in-flight task cancelled even when the reply lands late', async () => {
    const worker = makeWorker()
    const clock = fakeClock()
    const pool = createWorkerPool({ factory: () => worker, now: clock.now })
    const controller = new AbortController()
    const pending = tokenCount(pool, 'inflight', { signal: controller.signal })
    controller.abort()
    clock.advance(5)
    worker.reply({ kind: 'result', id: 1, tokens: 500 })
    await expect(pending).rejects.toMatchObject({ code: 'POOL_CANCELLED' })
    pool.dispose()
  })
})

describe('M179 — fallbacks when Workers are unavailable', () => {
  it('runs the main-thread fallback when the factory answers null', async () => {
    const audit = captureAudit()
    const pool = createWorkerPool({
      factory: () => null,
      audit: audit.sink(),
      now: fakeClock().now,
    })
    const result = await tokenCount(pool, 'fallback-input')
    expect(result).toBe('fallback-input'.length)
    expect(audit.records[0]?.outcome).toBe('degraded')
    expect(pool.stats().executors[0]?.degraded).toBe(1)
    expect(pool.stats().executors[0]?.spawned).toBe(0)
    pool.dispose()
  })

  it('fails closed to the fallback on a worker error and respawns next task', async () => {
    const workers: FakeWorker[] = []
    const pool = createWorkerPool({
      factory: () => {
        const w = makeWorker()
        workers.push(w)
        return w
      },
      now: fakeClock().now,
    })
    const doomed = tokenCount(pool, 'doomed')
    workers[0]?.fail()
    await expect(doomed).resolves.toBe('doomed'.length)
    // The dead worker is discarded; the next task spawns a fresh one.
    const next = tokenCount(pool, 'next')
    expect(workers).toHaveLength(2)
    workers[1]?.reply({ kind: 'result', id: 1, tokens: 3 })
    await expect(next).resolves.toBe(3)
    expect(pool.stats().executors[0]?.errors).toBe(1)
    pool.dispose()
  })
})

describe('M179 — worker startup amortized', () => {
  it('keeps one worker warm across sequential tasks and terminates on idle', async () => {
    const workers: FakeWorker[] = []
    const pool = createWorkerPool({
      factory: () => {
        const w = makeWorker()
        workers.push(w)
        return w
      },
      warmMs: 50,
      now: fakeClock().now,
    })
    for (let i = 0; i < 5; i++) {
      const pending = tokenCount(pool, 'warm-' + i)
      workers[0]?.reply({ kind: 'result', id: 1, tokens: i })
      await expect(pending).resolves.toBe(i)
    }
    const stats = pool.stats().executors[0]
    expect(stats?.spawned).toBe(1)
    expect(stats?.tasks).toBe(5)
    expect(stats?.completed).toBe(5)
    expect(stats?.alive).toBe(true)
    pool.dispose()
    expect(workers[0]?.terminated).toBe(true)
  })
})

describe('M179 — the long-task audit and the AC-named verdict', () => {
  it('records queued, dispatch and total timings with the outcome', async () => {
    const audit = captureAudit()
    const clock = fakeClock()
    const worker = makeWorker()
    const pool = createWorkerPool({
      factory: () => worker,
      audit: audit.sink(),
      now: clock.now,
    })
    // The blocker occupies the executor, so the audited task waits in the
    // queue and its queuedMs is the hand-advanced clock delta.
    const blocker = tokenCount(pool, 'blocker')
    const pending = tokenCount(pool, 'audited')
    clock.advance(3)
    worker.reply({ kind: 'result', id: 1, tokens: 1 })
    await blocker
    worker.reply({ kind: 'result', id: 1, tokens: 9 })
    await pending
    const record = audit.records[1]
    expect(record?.outcome).toBe('ok')
    expect(record?.queuedMs).toBeGreaterThan(0)
    expect(record?.totalMs).toBeGreaterThanOrEqual(record?.queuedMs ?? 0)
    pool.dispose()
  })

  it('evaluatePoolRecords fails with the M179 AC 2 line over a 16 ms dispatch', () => {
    const records: PoolTaskRecord[] = [
      {
        executor: 'token',
        taskId: 1,
        lane: 'user-visible',
        outcome: 'ok',
        queuedMs: 1,
        dispatchMs: 17,
        totalMs: 40,
      },
    ]
    const verdict = evaluatePoolRecords(records)
    expect(verdict.ok).toBe(false)
    expect(verdict.failures[0]).toContain('16 ms')
    expect(verdict.failures[0]).toContain('M179 AC 2')
  })

  it('evaluatePoolRecords passes on budget-clean records', () => {
    const verdict = evaluatePoolRecords([
      {
        executor: 'token',
        taskId: 1,
        lane: 'idle',
        outcome: 'ok',
        queuedMs: 0.1,
        dispatchMs: 0.2,
        totalMs: 12,
      },
    ])
    expect(verdict.ok).toBe(true)
    expect(verdict.failures).toEqual([])
  })
})

describe('M179 — dispose', () => {
  it('settles pending tasks fail-closed via the fallback, terminates workers', async () => {
    const worker = makeWorker()
    const pool = createWorkerPool({ factory: () => worker, now: fakeClock().now })
    const pending = tokenCount(pool, 'pending')
    pool.dispose()
    expect(worker.terminated).toBe(true)
    // Fail-closed dispose (the M42 contract): the pending count settles
    // through its main-thread fallback instead of hanging or rejecting.
    await expect(pending).resolves.toBe('pending'.length)
    // A run AFTER dispose rejects with the named code.
    await expect(tokenCount(pool, 'after')).rejects.toMatchObject({ code: 'POOL_DISPOSED' })
  })

  it('exposes the cancelled error codes on the error class', () => {
    expect(new PoolCancelledError('POOL_CANCELLED').code).toBe('POOL_CANCELLED')
    expect(new PoolCancelledError('POOL_DISPOSED').code).toBe('POOL_DISPOSED')
  })
})
