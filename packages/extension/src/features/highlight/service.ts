/**
 * M52 (milestones/M52.md) — the highlighting service (main-thread seam).
 *
 * Scope line pinned here (quoted verbatim): "Worker tokenization with
 * incremental updates for streaming tails." Budget line: "tokenization
 * of 1k lines < 15 ms in Worker" — the Worker runs the same pure
 * tokenizer the bench measures, so the budget is enforced on the exact
 * worker code path.
 *
 * Lifecycle contract mirrors the M36 fuzzy-search service (all injectable
 * for unit tests — no real Worker):
 * - spawn lazily on the first highlight, keep warm, terminate after the
 *   idle window;
 * - epoch/`release` seam: answers for released ids are dropped, never
 *   painted (the M36 acceptance-criterion pattern); an outstanding
 *   answer for a re-used id supersedes the same way;
 * - documented degradation: when no Worker is available (tests,
 *   restricted profiles) the SAME pure tokenizer runs synchronously on
 *   the main thread — identical tokens, `usingWorker()` reports it
 *   (PAT-04-style fallback, never a second opinion).
 *
 * Consumers: the M52 virtualized long-block view (./virtual.ts) and the
 * full-card render in code-highlight.ts. Streaming tails keep the
 * synchronous main-thread paint for small increments (per-frame budget,
 * AGENTS.md §3C); the worker's appendTail seam serves the virtual view's
 * growth updates, where the increment is a whole tail chunk.
 */
import { tokenizeCode, type HighlightLineTokens } from './tokenizer.ts'
import type { HighlightWorkerRequest, HighlightWorkerResponse } from './worker.ts'

export interface HighlightWorkerLike {
  postMessage(msg: HighlightWorkerRequest): void
  terminate(): void
  onmessage: ((ev: { data: HighlightWorkerResponse }) => void) | null
  onerror: ((ev: unknown) => void) | null
}

export type SpawnHighlightWorker = () => HighlightWorkerLike

export function spawnHighlightWorker(): HighlightWorkerLike {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  return worker as unknown as HighlightWorkerLike
}

export interface HighlightResult {
  /**
   * Worker-cache id for this block: pass it to `appendTail` so the worker
   * extends the cached tokenization instead of re-scanning the head.
   */
  id: number
  lines: HighlightLineTokens[]
}

export interface HighlightServiceDeps {
  spawn?: SpawnHighlightWorker
  /** Idle teardown window (the fuzzy service's keep-warm pattern). */
  warmMs?: number
}

export interface HighlightServiceLike {
  /** Tokenize a full block (worker when available, sync fallback else). */
  highlight(code: string, lang: string): Promise<HighlightResult>
  /**
   * Incremental streaming seam: tokenize only the appended tail of a
   * block previously highlighted under `id`. Empty when the id is
   * unknown to the worker (fresh spawn after death).
   */
  appendTail(id: number, tail: string): Promise<HighlightLineTokens[]>
  /** Drop outstanding answers for an id (stale paints). */
  release(id: number): void
  usingWorker(): boolean
  dispose(): void
}

/** Keep-warm default: a repair burst lasts seconds, not minutes. */
const DEFAULT_WARM_MS = 15_000

export function createHighlightService(deps: HighlightServiceDeps = {}): HighlightServiceLike {
  const warmMs = deps.warmMs ?? DEFAULT_WARM_MS
  const spawn = deps.spawn ?? spawnHighlightWorker

  let worker: HighlightWorkerLike | null = null
  let failed = false
  let seq = 0
  const pending = new Map<number, (lines: HighlightLineTokens[]) => void>()
  let idleTimer: ReturnType<typeof setTimeout> | null = null

  function scheduleIdle(): void {
    if (idleTimer !== null) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => teardown(), warmMs)
  }

  function teardown(): void {
    if (idleTimer !== null) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
    for (const resolve of pending.values()) resolve([])
    pending.clear()
    worker?.terminate()
    worker = null
  }

  function ensureWorker(): HighlightWorkerLike | null {
    if (worker) return worker
    if (failed) return null
    try {
      worker = spawn()
    } catch {
      // No Worker constructor (tests) or spawn refused: documented sync
      // fallback, one opinion — the same pure tokenizer runs here.
      failed = true
      return null
    }
    worker.onmessage = (ev) => {
      const msg = ev.data
      if (msg.kind === 'lines') {
        const resolve = pending.get(msg.id)
        // Epoch seam: dead ids are dropped, never painted (M36 AC pattern).
        if (resolve) {
          pending.delete(msg.id)
          resolve(msg.lines)
        }
      }
    }
    worker.onerror = () => {
      // Worker death: pending answers resolve empty (painters keep their
      // last good window), and the next call respawns lazily.
      teardown()
      failed = false
    }
    return worker
  }

  function post(
    request: HighlightWorkerRequest,
    fallback: () => HighlightLineTokens[]
  ): Promise<HighlightResult> {
    const target = ensureWorker()
    const id = request.kind === 'token' ? ++seq : request.id
    const posted: HighlightWorkerRequest = request.kind === 'token' ? { ...request, id } : request
    if (!target) return Promise.resolve({ id, lines: fallback() })
    scheduleIdle()
    return new Promise<HighlightResult>((resolve) => {
      // Supersede an outstanding answer for the same worker-cache id (the
      // M36 pattern applied per block): it resolves empty and its late
      // worker answer drops because the resolver was replaced.
      const old = pending.get(id)
      if (old) old([])
      pending.set(id, (lines) => resolve({ id, lines }))
      target.postMessage(posted)
    })
  }

  return {
    highlight(code: string, lang: string): Promise<HighlightResult> {
      return post({ kind: 'token', id: 0, code, lang }, () => tokenizeCode(code, lang))
    },
    appendTail(id: number, tail: string): Promise<HighlightLineTokens[]> {
      return post({ kind: 'appendTail', id, tail }, () => {
        // Sync fallback has no cross-call worker cache: degradation stays
        // best-effort (the painter keeps its last good window).
        return []
      }).then((res) => res.lines)
    },
    release(id: number): void {
      pending.delete(id)
    },
    usingWorker(): boolean {
      return worker !== null
    },
    dispose(): void {
      teardown()
    },
  }
}

let shared: HighlightServiceLike | null = null

/** The page-wide service (one Worker for every highlight consumer). */
export function getSharedHighlightService(): HighlightServiceLike {
  if (!shared) shared = createHighlightService()
  return shared
}
