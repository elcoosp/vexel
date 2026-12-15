/**
 * M42 (milestones/M42.md) — the main-thread token counter service.
 *
 * Scope line pinned here (quoted verbatim): "Worker execution for > 200 kB
 * inputs"; budget line: "Count 100 kB < 5 ms in Worker"; acceptance
 * criterion: "Large inputs never block the main thread."
 *
 * Responsibilities, all injectable for unit tests (no real Worker — the
 * same discipline as the M36 fuzzy service):
 * - inputs at or under {@link TOKEN_WORKER_THRESHOLD} count synchronously
 *   through @vexel/core's calibrated engine (an O(n) scan measured at
 *   ~1.3 ms p95 for 100 kB — under the Worker budget itself, so the
 *   offload only pays above the threshold);
 * - larger inputs go to the Worker: M179 (milestones/M179.md) routes the
 *   dispatch through the shared worker pool (features/worker-pool.ts) —
 *   one warm worker per executor page-wide ("Worker startup amortized"),
 *   lane-ordered queueing, abort propagation and the fail-closed
 *   main-thread fallback live in the pool now; the service keeps its API
 *   and its spawn escape hatch (`deps.spawn` builds a dedicated pool when
 *   no shared pool is registered, the pre-M179 shape);
 * - `countStream` exposes the Worker's incremental estimator for chunked
 *   inputs (M48-era rich intake): chunks go out as `countChunk` (pool
 *   `post` — settled when SENT), the flush awaits the exact
 *   batch-equivalent total.
 */

import { estimateTokens } from '@vexel/core'
import type { TokenWorkerRequest, TokenWorkerResponse } from './token-worker.ts'
import {
  createWorkerPool,
  getSharedWorkerPool,
  type PoolWorkerPort,
  type WorkerPool,
} from './worker-pool.ts'

/** Content lengths above this go to the Worker (M42 scope: "> 200 kB"). */
export const TOKEN_WORKER_THRESHOLD = 200_000

export interface TokenWorkerLike {
  postMessage(msg: TokenWorkerRequest): void
  terminate(): void
  onmessage: ((ev: { data: TokenWorkerResponse }) => void) | null
  onerror: ((ev: unknown) => void) | null
}

export type SpawnTokenWorker = () => TokenWorkerLike

export function spawnTokenWorker(): TokenWorkerLike {
  const worker = new Worker(new URL('./token-worker.ts', import.meta.url), { type: 'module' })
  return worker as unknown as TokenWorkerLike
}

export interface TokenCounterDeps {
  /** Pre-M179 escape hatch: spawns a dedicated one-executor pool. */
  spawn?: SpawnTokenWorker
  /** Explicit pool injection (tests); defaults to the shared M179 pool. */
  pool?: WorkerPool
  /** Keep-warm idle window for the dedicated pool (shared pool owns its own). */
  warmMs?: number
}

export interface TokenCounterService {
  /** Calibrated count: synchronous under the threshold, Worker above it. */
  count(text: string, hint?: string): number | Promise<number>
  /**
   * Chunked counting for streaming edits: push chunks (Worker-only path,
   * chunks never re-scan the prefix), flush returns the exact total.
   */
  countStream(id: number, chunk: string, hint?: string): void
  flushStream(id: number): Promise<number>
  /** Stop the keep-warm timer and terminate the Worker (feature dispose). */
  dispose(): void
}

/** The executor key this service owns inside the shared pool. */
const TOKEN_EXECUTOR = 'token'

const isResultFor = (reply: unknown, id: number): reply is TokenWorkerResponse =>
  typeof reply === 'object' &&
  reply !== null &&
  'kind' in reply &&
  (reply as TokenWorkerResponse).kind === 'result' &&
  'id' in reply &&
  (reply as TokenWorkerResponse).id === id

export function createTokenCounterService(deps?: TokenCounterDeps): TokenCounterService {
  const spawn: SpawnTokenWorker = deps?.spawn ?? spawnTokenWorker
  const warmMs = deps?.warmMs ?? 30_000
  // M179: the shared pool is the default route (worker startup amortized
  // page-wide); an explicit `deps.pool` wins for tests; the legacy
  // `deps.spawn` builds a dedicated pool so existing injectors keep the
  // exact same behavior.
  const owned = deps?.pool ?? getSharedWorkerPool()
  const pool: WorkerPool =
    owned ??
    createWorkerPool({
      factory: () => spawn() as unknown as PoolWorkerPort,
      warmMs,
    })
  const ownsPool = owned === undefined
  let nextId = 1

  const countInWorker = (text: string, hint?: string): Promise<number> => {
    const id = nextId++
    return pool.run<number>({
      executor: TOKEN_EXECUTOR,
      message: { kind: 'count', id, text, hint } satisfies TokenWorkerRequest,
      completes: (reply) => isResultFor(reply, id),
      decode: (reply) => (reply as TokenWorkerResponse).tokens,
      // Fail closed to the synchronous estimator: every degraded count
      // resolves with the main-thread result so the meter never stalls.
      fallback: () => estimateTokens(text, hint),
    })
  }

  return {
    count(text: string, hint?: string): number | Promise<number> {
      if (text.length <= TOKEN_WORKER_THRESHOLD) return estimateTokens(text, hint)
      return countInWorker(text, hint)
    },
    countStream(id: number, chunk: string, hint?: string): void {
      // Fire-and-forget push through the pool: settles when SENT, keeping
      // the one-in-flight ordering with a concurrent flush round trip.
      void pool
        .post({
          executor: TOKEN_EXECUTOR,
          message: { kind: 'countChunk', id, chunk, hint } satisfies TokenWorkerRequest,
        })
        .catch(() => {
          // A disposed/cancelled push loses nothing: the flush fallback
          // answers the honest 1-token floor (chunks are never retained
          // main-thread side).
        })
    },
    flushStream(id: number): Promise<number> {
      return pool.run<number>({
        executor: TOKEN_EXECUTOR,
        message: { kind: 'flush', id } satisfies TokenWorkerRequest,
        completes: (reply) => isResultFor(reply, id),
        decode: (reply) => (reply as TokenWorkerResponse).tokens,
        // Worker degraded mid-stream: the chunks are not retained
        // main-thread side, so the honest floor is the 1-token minimum.
        fallback: () => 1,
      })
    },
    dispose(): void {
      // Only a service-owned pool dies with the service: the shared pool
      // outlives individual features (that is the amortization point).
      if (ownsPool) pool.dispose()
    },
  }
}

/**
 * Drop-in refinement for the M41 meter: counts every pending item through
 * the service and returns the settles. The panel drives this after each
 * render — deferred items carry the byte-ratio placeholder until their
 * Worker answer (deterministic same-engine) patches the ledger via
 * `refineAttachmentTokens`.
 */
export interface TokenRefinement {
  id: string
  tokens: number
}

export async function refinePendingTokens(
  service: TokenCounterService,
  pendingItems: ReadonlyArray<{ id: string; name: string; content: string }>
): Promise<TokenRefinement[]> {
  const out: TokenRefinement[] = []
  for (const item of pendingItems) {
    const counted = service.count(item.content, item.name)
    const tokens = typeof counted === 'number' ? counted : await counted
    out.push({ id: item.id, tokens: Math.max(1, tokens) })
  }
  return out
}
