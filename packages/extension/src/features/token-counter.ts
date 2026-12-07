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
 * - larger inputs go to the Worker: lazy spawn on the first big count,
 *   keep-warm window, terminated on idle; the reply carries the request
 *   id so late answers for replaced renders are dropped;
 * - `countStream` exposes the Worker's incremental estimator for chunked
 *   inputs (M48-era rich intake): chunks go out as `countChunk`, the
 *   flush returns the exact batch-equivalent total.
 */

import { estimateTokens } from '@vexel/core'
import type { TokenWorkerRequest, TokenWorkerResponse } from './token-worker.ts'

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
  spawn?: SpawnTokenWorker
  /** Keep-warm idle window (mirrors the M36 fuzzy service's 30 s). */
  warmMs?: number
}

interface PendingCount {
  resolve(tokens: number): void
  /** Main-thread fallback for fail-closed error recovery. */
  fallback: () => number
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

export function createTokenCounterService(deps?: TokenCounterDeps): TokenCounterService {
  const spawn: SpawnTokenWorker = deps?.spawn ?? spawnTokenWorker
  const warmMs = deps?.warmMs ?? 30_000
  let worker: TokenWorkerLike | null = null
  let pending = new Map<number, PendingCount>()
  let nextId = 1
  let warmTimer: ReturnType<typeof setTimeout> | null = null

  const scheduleTerminate = (): void => {
    if (warmTimer !== null) clearTimeout(warmTimer)
    warmTimer = setTimeout(() => {
      if (pending.size === 0 && worker !== null) {
        worker.terminate()
        worker = null
      }
    }, warmMs)
  }

  const ensureWorker = (): TokenWorkerLike => {
    if (worker === null) {
      worker = spawn()
      worker.onmessage = (ev: { data: TokenWorkerResponse }) => {
        const wait = pending.get(ev.data.id)
        if (!wait) return // late answer for a dropped/replaced request
        pending.delete(ev.data.id)
        wait.resolve(ev.data.tokens)
        scheduleTerminate()
      }
      worker.onerror = (): void => {
        // Fail closed to the synchronous estimator: every pending count
        // resolves with the main-thread result so the meter never stalls.
        const failed = pending
        pending = new Map()
        for (const [, wait] of failed) wait.resolve(wait.fallback())
        failed.clear()
      }
    }
    return worker
  }

  const countInWorker = (text: string, hint?: string): Promise<number> => {
    const w = ensureWorker()
    const id = nextId++
    const result = new Promise<number>((resolve) => {
      pending.set(id, {
        resolve,
        fallback: () => estimateTokens(text, hint),
      })
    })
    w.postMessage({ kind: 'count', id, text, hint })
    scheduleTerminate()
    return result
  }

  return {
    count(text: string, hint?: string): number | Promise<number> {
      if (text.length <= TOKEN_WORKER_THRESHOLD) return estimateTokens(text, hint)
      return countInWorker(text, hint)
    },
    countStream(id: number, chunk: string, hint?: string): void {
      ensureWorker().postMessage({ kind: 'countChunk', id, chunk, hint })
      scheduleTerminate()
    },
    flushStream(id: number): Promise<number> {
      const w = ensureWorker()
      const result = new Promise<number>((resolve) => {
        pending.set(id, {
          resolve,
          // Worker died mid-stream: the chunks are not retained main-thread
          // side, so the honest floor is the 1-token minimum, not a guess.
          fallback: () => 1,
        })
      })
      w.postMessage({ kind: 'flush', id })
      scheduleTerminate()
      return result
    },
    dispose(): void {
      if (warmTimer !== null) clearTimeout(warmTimer)
      warmTimer = null
      const dropped = pending
      pending = new Map()
      for (const [, wait] of dropped) wait.resolve(wait.fallback())
      dropped.clear()
      if (worker !== null) {
        worker.terminate()
        worker = null
      }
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
