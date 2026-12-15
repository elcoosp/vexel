/**
 * M179 (milestones/M179.md) — Performance III: worker offloading and
 * scheduling.
 *
 * M179.md scope lines pinned here (quoted verbatim):
 *   "Worker pool with typed RPC and transferables." /
 *   "Priority scheduling and cancellation propagation." /
 *   "Shared structures for large buffers where safe." /
 *   "INP and long-task audit during streaming." /
 *   "Fallbacks when Workers are unavailable."
 *
 * Acceptance criteria (quoted verbatim from M179.md §Acceptance criteria):
 *   - "INP p95 < 100 ms in streaming scenarios." (the measured half rides
 *     the M27 page-scenario runner; the structural half is the audit
 *     ledger below — every settled task records its main-thread dispatch
 *     slice, the number that must stay noise against the INP budget.)
 *   - "No main-thread task > 16 ms from Vexel during scroll." →
 *     POOL_BUDGETS.longTaskMs and the evaluatePoolRecords verdict.
 *   - "Worker startup amortized." → one worker per executor kept warm
 *     across tasks (stats: N tasks answer spawned === 1), terminated on
 *     the keep-warm idle window the M36/M42 managers already use.
 *
 * Design:
 * - PURE module over ports: no chrome.*, no DOM, no `new Worker` — the
 *   Worker arrives through the injected factory (the M36/M42 discipline),
 *   so unit tests drive everything with fake workers and a hand clock.
 * - The pool owns LIFECYCLE, SCHEDULING and AUDIT; each executor keeps its
 *   typed message protocol. The caller posts its real request shape (the
 *   M42 TokenWorkerRequest flows through unreshaped) and routes replies
 *   through its own `completes`/`decode` pair — the pool never guesses a
 *   second schema. ONE in-flight task per executor preserves message
 *   ordering for streaming protocols (countChunk … flush).
 * - Priority lanes reuse the M10 observer-hub vocabulary (user-visible >
 *   idle > lazy) so the codebase keeps ONE lane language.
 * - Cancellation propagates structurally: an aborted signal rejects queued
 *   tasks before dispatch, marks in-flight tasks so their late reply is
 *   dropped and the caller's promise rejects with the named code — the
 *   same late-answer-dropping discipline the M42 service pins.
 * - Fail-closed fallbacks: a null factory (Workers unavailable) or a
 *   worker error settles queued and in-flight tasks through the caller's
 *   main-thread fallback, never leaving a meter or render stalled.
 * - Records use the M177 ledger shape: queued/dispatch/total ms per task,
 *   evaluated by the shared evaluatePoolRecords verdict so the unit suite
 *   and the M27 page scenario agree on one budget math.
 */

/** The M10 lane vocabulary — one lane language across the codebase. */
export type PoolLane = 'user-visible' | 'idle' | 'lazy'

/** The port shape the pool needs; the real Worker satisfies it structurally. */
export interface PoolWorkerPort {
  postMessage(message: unknown, transfer?: Transferable[]): void
  terminate(): void
  onmessage: ((ev: { data: unknown }) => void) | null
  onerror: ((ev: unknown) => void) | null
}

/**
 * The worker factory seam. Returning null answers "Workers are
 * unavailable" (M179 fallback scope) — the pool degrades the task to the
 * caller's main-thread fallback instead of dispatching.
 */
export type PoolWorkerFactory = (executor: string) => PoolWorkerPort | null

export type PoolOutcome = 'ok' | 'cancelled' | 'degraded' | 'failed'

/** One settled task, as recorded by the audit sink (M177 ledger shape). */
export interface PoolTaskRecord {
  readonly executor: string
  readonly taskId: number
  readonly lane: PoolLane
  readonly outcome: PoolOutcome
  /** Enqueue → dispatch wait (queue time behind the lane order). */
  readonly queuedMs: number
  /** Main-thread slices only: postMessage + reply decode. */
  readonly dispatchMs: number
  /** Enqueue → settle. */
  readonly totalMs: number
}

export type PoolAuditSink = (record: PoolTaskRecord) => void

export type NowFn = () => number

/** The plan-pinned budgets (M179.md §Acceptance criteria + ROADMAP §9). */
export interface PoolBudgets {
  /** Bench-pinned p95 for the pool's own main-thread overhead. */
  readonly dispatchOverheadMs: number
  /** M179 AC 2: "No main-thread task > 16 ms from Vexel during scroll." */
  readonly longTaskMs: number
  readonly maxLongTasks: number
}

export const POOL_BUDGETS: PoolBudgets = {
  dispatchOverheadMs: 1,
  longTaskMs: 16,
  maxLongTasks: 0,
} as const

/** The named cancellation codes (the caller matches on `code`). */
export type PoolCancelledCode = 'POOL_CANCELLED' | 'POOL_DISPOSED'

export class PoolCancelledError extends Error {
  readonly code: PoolCancelledCode
  constructor(code: PoolCancelledCode) {
    super(code)
    this.name = 'PoolCancelledError'
    this.code = code
  }
}

export interface PoolRunOptions<R> {
  /** Executor key — the worker identity (one worker per executor). */
  readonly executor: string
  /** The executor's own typed request, posted verbatim. */
  readonly message: unknown
  /** M179 "shared structures where safe": reaches postMessage verbatim. */
  readonly transfer?: Transferable[]
  /** Default `user-visible` (the M10 lane order). */
  readonly lane?: PoolLane
  /** Cancellation propagation: queued → dropped; in-flight → late reply dropped. */
  readonly signal?: AbortSignal
  /** Does this reply settle THIS task? (request-id match at the call site) */
  readonly completes: (reply: unknown) => boolean
  readonly decode: (reply: unknown) => R
  /** Main-thread fallback (Workers unavailable / worker error). */
  readonly fallback: () => R
}

export interface PoolPostOptions {
  readonly executor: string
  readonly message: unknown
  readonly transfer?: Transferable[]
  readonly lane?: PoolLane
  readonly signal?: AbortSignal
  /** Fire-and-forget posts settle when SENT (streamed chunk pushes). */
  readonly fallback?: () => void
}

export interface PoolExecutorStats {
  readonly executor: string
  readonly spawned: number
  readonly tasks: number
  readonly completed: number
  readonly cancelled: number
  readonly degraded: number
  readonly errors: number
  readonly alive: boolean
}

export interface PoolStats {
  readonly executors: readonly PoolExecutorStats[]
}

export interface PoolVerdict {
  readonly ok: boolean
  /** Readable failure lines — the same text the page scenario reports. */
  readonly failures: readonly string[]
}

const LANE_RANK: Record<PoolLane, number> = {
  'user-visible': 0,
  idle: 1,
  lazy: 2,
}

const defaultNow: NowFn =
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? () => performance.now()
    : () => Date.now()

interface PoolTask {
  readonly id: number
  readonly executor: string
  readonly lane: PoolLane
  readonly signal: AbortSignal | undefined
  readonly message: unknown
  readonly transfer: Transferable[] | undefined
  readonly awaitsReply: boolean
  readonly completes: ((reply: unknown) => boolean) | undefined
  readonly decode: ((reply: unknown) => unknown) | undefined
  readonly fallback: () => unknown
  readonly enqueuedAt: number
  readonly resolve: (value: unknown) => void
  readonly reject: (err: unknown) => void
  dispatchedAt: number | null
  dispatchMs: number
  cancelled: boolean
  onAbort: (() => void) | null
}

interface ExecutorState {
  readonly executor: string
  worker: PoolWorkerPort | null
  inFlight: PoolTask | null
  queue: PoolTask[]
  spawned: number
  tasks: number
  completed: number
  cancelled: number
  degraded: number
  errors: number
  warmTimer: ReturnType<typeof setTimeout> | null
}

export interface WorkerPoolPorts {
  readonly factory: PoolWorkerFactory
  readonly now?: NowFn
  readonly audit?: PoolAuditSink
  /** Idle keep-warm window (the M36/M42 30 s default). */
  readonly warmMs?: number
}

export interface WorkerPool {
  /** Await a reply matched by `completes` (request/response round trip). */
  run<R>(options: PoolRunOptions<R>): Promise<R>
  /** Fire-and-forget push; settles when SENT (streamed chunk protocol). */
  post(options: PoolPostOptions): Promise<void>
  /** Pre-spawn an executor's worker (boot idle warm-up). */
  warm(executor: string): void
  stats(): PoolStats
  /** Terminate workers; pending tasks settle fail-closed via fallback. */
  dispose(): void
}

/**
 * The M179 verdict math over settled-task records — pure, so the unit
 * suite and the M27 page scenario share one evaluator (the M177 pattern).
 * AC 2 is pinned per task: a main-thread pool slice over the 16 ms long-task
 * line fails the report with the AC-named line.
 */
export function evaluatePoolRecords(
  records: readonly PoolTaskRecord[],
  budgets: PoolBudgets = POOL_BUDGETS
): PoolVerdict {
  const failures: string[] = []
  let longTasks = 0
  for (const record of records) {
    if (record.dispatchMs > budgets.longTaskMs) {
      longTasks += 1
      failures.push(
        'pool task ' +
          record.executor +
          '#' +
          record.taskId +
          ' main-thread dispatch ' +
          record.dispatchMs.toFixed(2) +
          'ms > ' +
          budgets.longTaskMs +
          ' ms (M179 AC 2: "No main-thread task > 16 ms from Vexel during scroll.")'
      )
    }
  }
  if (longTasks > budgets.maxLongTasks) {
    failures.push(
      'pool long task(s): ' + longTasks + ' > budget ' + budgets.maxLongTasks + ' (M179 AC 2)'
    )
  }
  return { ok: failures.length === 0, failures }
}

export function createWorkerPool(ports: WorkerPoolPorts): WorkerPool {
  const now = ports.now ?? defaultNow
  const audit = ports.audit
  const warmMs = ports.warmMs ?? 30_000
  const executors = new Map<string, ExecutorState>()
  let nextTaskId = 1
  let disposed = false

  const stateFor = (executor: string): ExecutorState => {
    let state = executors.get(executor)
    if (!state) {
      state = {
        executor,
        worker: null,
        inFlight: null,
        queue: [],
        spawned: 0,
        tasks: 0,
        completed: 0,
        cancelled: 0,
        degraded: 0,
        errors: 0,
        warmTimer: null,
      }
      executors.set(executor, state)
    }
    return state
  }

  const settle = (
    state: ExecutorState,
    task: PoolTask,
    outcome: PoolOutcome,
    error: unknown,
    value: unknown
  ): void => {
    const at = now()
    state.tasks += 1
    if (outcome === 'ok') state.completed += 1
    else if (outcome === 'cancelled') state.cancelled += 1
    else if (outcome === 'degraded') state.degraded += 1
    audit?.({
      executor: task.executor,
      taskId: task.id,
      lane: task.lane,
      outcome,
      queuedMs:
        task.dispatchedAt === null ? at - task.enqueuedAt : task.dispatchedAt - task.enqueuedAt,
      dispatchMs: task.dispatchMs,
      totalMs: at - task.enqueuedAt,
    })
    if (task.signal !== undefined && task.onAbort !== null) {
      task.signal.removeEventListener('abort', task.onAbort)
      task.onAbort = null
    }
    if (outcome === 'ok' || outcome === 'degraded') {
      if (error === undefined) task.resolve(value)
      else task.resolve(task.fallback())
    } else {
      task.reject(error)
    }
  }

  const cancelTask = (state: ExecutorState, task: PoolTask): void => {
    if (state.inFlight === task) {
      task.cancelled = true
      state.inFlight = null
    } else {
      const index = state.queue.indexOf(task)
      if (index >= 0) state.queue.splice(index, 1)
    }
    settle(state, task, 'cancelled', new PoolCancelledError('POOL_CANCELLED'), undefined)
    pump(state)
  }

  function bindSignal(state: ExecutorState, task: PoolTask): void {
    if (task.signal === undefined || task.signal.aborted) return
    task.onAbort = () => cancelTask(state, task)
    task.signal.addEventListener('abort', task.onAbort, { once: true })
  }

  const failExecutor = (state: ExecutorState): void => {
    state.errors += 1
    if (state.worker !== null) {
      try {
        state.worker.terminate()
      } catch {
        // A dead worker cannot be terminated twice — the discard below is
        // the recovery; the swallow keeps the fail-closed path total.
      }
      state.worker = null
    }
    const inFlight = state.inFlight
    state.inFlight = null
    const queued = state.queue
    state.queue = []
    if (inFlight !== null) {
      settle(state, inFlight, 'degraded', undefined, inFlight.fallback())
    }
    for (const task of queued) {
      settle(state, task, 'degraded', undefined, task.fallback())
    }
    pump(state)
  }

  const bindWorker = (state: ExecutorState, worker: PoolWorkerPort): void => {
    worker.onmessage = (ev: { data: unknown }) => {
      const task = state.inFlight
      if (task === null || task.completes === undefined || task.decode === undefined) return
      if (task.cancelled) return
      if (!task.completes(ev.data)) return
      const decodeStart = now()
      let value: unknown
      try {
        value = task.decode(ev.data)
      } catch (err) {
        state.inFlight = null
        settle(state, task, 'failed', err, undefined)
        pump(state)
        return
      }
      task.dispatchMs += now() - decodeStart
      state.inFlight = null
      settle(state, task, 'ok', undefined, value)
      pump(state)
    }
    worker.onerror = () => {
      failExecutor(state)
    }
  }

  const ensureWorker = (state: ExecutorState): PoolWorkerPort | null => {
    if (state.worker !== null) return state.worker
    let worker: PoolWorkerPort | null = null
    try {
      worker = ports.factory(state.executor)
    } catch {
      worker = null
    }
    if (worker === null) return null
    state.worker = worker
    state.spawned += 1
    bindWorker(state, worker)
    return worker
  }

  const dispatch = (state: ExecutorState, task: PoolTask): void => {
    const worker = ensureWorker(state)
    if (worker === null) {
      settle(state, task, 'degraded', undefined, task.fallback())
      pump(state)
      return
    }
    const sendStart = now()
    try {
      worker.postMessage(task.message, task.transfer)
    } catch (err) {
      state.inFlight = null
      settle(state, task, 'failed', err, undefined)
      pump(state)
      return
    }
    task.dispatchedAt = now()
    task.dispatchMs += task.dispatchedAt - sendStart
    if (!task.awaitsReply) {
      state.inFlight = null
      settle(state, task, 'ok', undefined, undefined)
      pump(state)
    }
  }

  function pump(state: ExecutorState): void {
    if (disposed) return
    if (state.inFlight !== null || state.queue.length === 0) {
      armIdleTerminate(state)
      return
    }
    const task = state.queue.shift()
    if (task === undefined) return
    if (task.signal?.aborted === true) {
      settle(state, task, 'cancelled', new PoolCancelledError('POOL_CANCELLED'), undefined)
      pump(state)
      return
    }
    state.inFlight = task
    dispatch(state, task)
  }

  const armIdleTerminate = (state: ExecutorState): void => {
    if (state.warmTimer !== null) clearTimeout(state.warmTimer)
    if (state.worker === null) return
    state.warmTimer = setTimeout(() => {
      state.warmTimer = null
      if (state.inFlight === null && state.queue.length === 0 && state.worker !== null) {
        state.worker.terminate()
        state.worker = null
      }
    }, warmMs)
  }

  const enqueue = (task: PoolTask, state: ExecutorState): void => {
    // Stable lane insertion: user-visible dispatches before idle, idle
    // before lazy; same-lane tasks keep FIFO order.
    const rank = LANE_RANK[task.lane]
    let index = state.queue.length
    while (index > 0 && LANE_RANK[state.queue[index - 1]!.lane] > rank) index -= 1
    state.queue.splice(index, 0, task)
    bindSignal(state, task)
    pump(state)
  }

  const buildTask = (
    options: {
      executor: string
      lane?: PoolLane
      signal?: AbortSignal
      message: unknown
      transfer?: Transferable[]
    },
    awaitsReply: boolean,
    completes: ((reply: unknown) => boolean) | undefined,
    decode: ((reply: unknown) => unknown) | undefined,
    fallback: () => unknown
  ): { task: PoolTask; promise: Promise<unknown> } => {
    let resolve!: (value: unknown) => void
    let reject!: (err: unknown) => void
    const promise = new Promise<unknown>((res, rej) => {
      resolve = res
      reject = rej
    })
    const task: PoolTask = {
      id: nextTaskId++,
      executor: options.executor,
      lane: options.lane ?? 'user-visible',
      signal: options.signal,
      message: options.message,
      transfer: options.transfer,
      awaitsReply,
      completes,
      decode,
      fallback,
      enqueuedAt: now(),
      resolve,
      reject,
      dispatchedAt: null,
      dispatchMs: 0,
      cancelled: false,
      onAbort: null,
    }
    return { task, promise }
  }

  return {
    run<R>(options: PoolRunOptions<R>): Promise<R> {
      if (disposed) return Promise.reject(new PoolCancelledError('POOL_DISPOSED'))
      if (options.signal?.aborted === true) {
        return Promise.reject(new PoolCancelledError('POOL_CANCELLED'))
      }
      const state = stateFor(options.executor)
      const { task, promise } = buildTask(
        options,
        true,
        options.completes,
        options.decode as (reply: unknown) => unknown,
        options.fallback
      )
      enqueue(task, state)
      return promise as Promise<R>
    },
    post(options: PoolPostOptions): Promise<void> {
      if (disposed) return Promise.reject(new PoolCancelledError('POOL_DISPOSED'))
      if (options.signal?.aborted === true) {
        return Promise.reject(new PoolCancelledError('POOL_CANCELLED'))
      }
      const state = stateFor(options.executor)
      const { task, promise } = buildTask(
        options,
        false,
        undefined,
        undefined,
        options.fallback ?? (() => undefined)
      )
      enqueue(task, state)
      return promise as Promise<void>
    },
    warm(executor) {
      if (disposed) return
      const state = stateFor(executor)
      if (ensureWorker(state) !== null && state.warmTimer !== null) {
        clearTimeout(state.warmTimer)
        state.warmTimer = null
      }
    },
    stats() {
      const rows: PoolExecutorStats[] = []
      for (const state of executors.values()) {
        rows.push({
          executor: state.executor,
          spawned: state.spawned,
          tasks: state.tasks,
          completed: state.completed,
          cancelled: state.cancelled,
          degraded: state.degraded,
          errors: state.errors,
          alive: state.worker !== null,
        })
      }
      return { executors: rows }
    },
    dispose() {
      disposed = true
      for (const state of executors.values()) {
        if (state.warmTimer !== null) {
          clearTimeout(state.warmTimer)
          state.warmTimer = null
        }
        const inFlight = state.inFlight
        state.inFlight = null
        const queued = state.queue
        state.queue = []
        // Fail-closed dispose (the M42 contract: pending counts "never
        // hang"): every pending task settles through its main-thread
        // fallback instead of rejecting. Only calls AFTER dispose reject
        // with the named POOL_DISPOSED code.
        if (inFlight !== null) {
          settle(state, inFlight, 'degraded', undefined, inFlight.fallback())
        }
        for (const task of queued) {
          settle(state, task, 'degraded', undefined, task.fallback())
        }
        if (state.worker !== null) {
          state.worker.terminate()
          state.worker = null
        }
      }
    },
  }
}

/**
 * The module-level shared pool slot: boot.ts registers the extension's ONE
 * pool; features (the M42 token service first) route through it so worker
 * startup is amortized page-wide. Module-scoped because the content script
 * is one module graph per page — the M177 ledger-slot precedent.
 */
let sharedPool: WorkerPool | undefined

export function setSharedWorkerPool(pool: WorkerPool | undefined): void {
  sharedPool = pool
}

export function getSharedWorkerPool(): WorkerPool | undefined {
  return sharedPool
}
