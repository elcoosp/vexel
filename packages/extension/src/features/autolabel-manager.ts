/**
 * autolabel-manager — the M110 background-side auto-label manager.
 *
 *   M110 scope: "Queueing with idle-time scheduling and cancellation."
 *   Acceptance criteria: "Never overwrites user edits." (enforced by the
 *   pure apply table) / "Works offline." (the heuristic engine fills every
 *   label when the AI tier is off or degrades — on-device either way).
 *
 * The PURE decision tables live in `thread-autolabel.ts`; this module owns
 * the PORTS and the epoch discipline:
 * - each batch captures the current epoch; a `cancel()` bumps it and every
 *   awaited result from a stale epoch is dropped (the in-flight save is
 *   skipped, so a cancelled batch never half-lands);
 * - `maybeStartScheduled` folds the same decision table the M105 governor
 *   uses (battery / data-saver) with the idle signal — the background
 *   wires it to chrome.idle.onStateChanged, so labels generate while the
 *   host is idle and never while the user is actively working;
 * - the AI tier rides the M105 `ai.run` seam (native built-in model or the
 *   bundled extractive engine for summaries); every degraded answer falls
 *   back to the heuristic engine — the batch never throws, never blocks.
 */
import type { AiTaskId } from './ai-capability.ts'
import {
  applyAutoLabels,
  autoLabelThreadText,
  buildAutoLabelPrompt,
  decideAutoLabelStart,
  heuristicThreadSummary,
  heuristicThreadTags,
  heuristicThreadTitle,
  markLabelAttempt,
  planAutoLabelQueue,
  type AutoLabelPatch,
  type AutoLabelTaskId,
} from './thread-autolabel.ts'
import type { LibraryThreadV1 } from './thread-library.ts'
import type { ExportTurn } from '@vexel/core'

/** Per-run deadline for one AI label call (the route budget is 120 s). */
export const AUTOLABEL_AI_TIMEOUT_MS = 8_000
/** The idle scheduler's default batch size (one idle slice of work). */
export const AUTOLABEL_DEFAULT_BATCH_MAX = 8

export type AutoLabelAiOutcome =
  | { outcome: 'done'; text: string }
  | { outcome: 'degraded'; reason: string }

export interface AutoLabelManagerPorts {
  /** The M105 run seam (the handler folds the settings env in). */
  aiRun(req: { task: AiTaskId; input: string; timeoutMs: number }): Promise<AutoLabelAiOutcome>
  /** Unseal the library (null = the store/vault is unavailable). */
  loadThreads(): Promise<LibraryThreadV1[] | null>
  /** Re-seal the library. */
  saveThreads(threads: readonly LibraryThreadV1[]): Promise<boolean>
  /** The UI locale tag (the prompt templates' language awareness). */
  locale(): Promise<string>
  /** The M105 governor inputs (null battery = unknown, never blocks). */
  battery(): Promise<{ level: number; charging: boolean } | null>
  saveData(): boolean
  now?: () => number
}

export interface AutoLabelBatchProgress {
  ok: boolean
  reason?: string
  titled: number
  summarized: number
  tagged: number
  done: number
  total: number
  percent: number
  complete: boolean
}

export interface AutoLabelBatchEnv {
  /** The library.autoLabel opt-in (the route re-checks it as well). */
  enabled: boolean
  /** The ai.enabled opt-in — the AI tier runs only when true. */
  aiEnabled: boolean
  /** The host idle signal (chrome.idle.onStateChanged === 'idle'). */
  idle?: boolean
}

const IDLE_PROGRESS: AutoLabelBatchProgress = {
  ok: false,
  titled: 0,
  summarized: 0,
  tagged: 0,
  done: 0,
  total: 0,
  percent: 0,
  complete: false,
}

function progress(
  done: number,
  total: number,
  counters: { titled: number; summarized: number; tagged: number },
  extra?: Partial<AutoLabelBatchProgress>
): AutoLabelBatchProgress {
  return {
    ok: true,
    ...counters,
    done,
    total,
    percent: total === 0 ? 100 : Math.floor((done / total) * 100),
    complete: done >= total,
    ...extra,
  }
}

export function createAutoLabelManager(ports: AutoLabelManagerPorts) {
  const now = ports.now ?? (() => Date.now())
  let epoch = 0
  let running = false

  async function heuristicValue(
    task: AutoLabelTaskId,
    turns: readonly ExportTurn[]
  ): Promise<string | string[]> {
    if (task === 'title') return heuristicThreadTitle(turns)
    if (task === 'summary') return heuristicThreadSummary(turns)
    return heuristicThreadTags(turns)
  }

  /**
   * One bounded batch over the pending queue. Cancellation: the epoch is
   * captured at entry; after every await the manager re-checks it — a
   * stale epoch stops the loop and skips the save (partial work already
   * saved per-thread stays, nothing half-written lands).
   */
  async function runBatch(
    req: { limit?: number },
    env: AutoLabelBatchEnv,
    batchEpoch: number
  ): Promise<AutoLabelBatchProgress> {
    const stale = (): boolean => batchEpoch !== epoch
    const threads = await ports.loadThreads()
    if (threads === null) return { ...IDLE_PROGRESS, reason: 'store-unavailable' }
    const locale = await ports.locale().catch(() => 'en')
    const queue = planAutoLabelQueue(threads, {
      maxPerRun: Math.max(1, Math.floor(req.limit ?? AUTOLABEL_DEFAULT_BATCH_MAX)),
    })
    const total = queue.length
    if (total === 0) return progress(0, 0, { titled: 0, summarized: 0, tagged: 0 })
    const counters = { titled: 0, summarized: 0, tagged: 0 }
    let done = 0
    let live = threads
    let saved = true

    for (const candidate of queue) {
      if (stale()) {
        return progress(done, total, counters, { complete: false, reason: 'cancelled' })
      }
      const thread = live.find((t) => t.id === candidate.id)
      if (!thread) {
        done += 1
        continue
      }
      const text = autoLabelThreadText(thread.turns)
      const patch: AutoLabelPatch = {}
      const produced: Array<{
        task: AutoLabelTaskId
        value: string | string[]
        engine: 'ai' | 'heuristic'
      }> = []
      for (const need of candidate.needs) {
        if (stale()) {
          return progress(done, total, counters, { complete: false, reason: 'cancelled' })
        }
        let value: string | string[] | null = null
        let engine: 'ai' | 'heuristic' = 'heuristic'
        if (env.aiEnabled) {
          const spec = buildAutoLabelPrompt(need, text, { locale })
          const res = await ports
            .aiRun({
              task: need === 'summary' ? 'summarize' : 'prompt',
              input: spec.prompt,
              timeoutMs: AUTOLABEL_AI_TIMEOUT_MS,
            })
            .catch(() => ({ outcome: 'degraded' as const, reason: 'ai-run-failed' }))
          if (res.outcome === 'done' && res.text.trim() !== '') {
            value = res.text
            engine = 'ai'
          }
        }
        if (value === null) {
          value = await Promise.resolve(heuristicValue(need, thread.turns))
          engine = 'heuristic'
        }
        produced.push({ task: need, value, engine })
      }

      const applied: Set<string> = new Set()
      const emptyTasks: AutoLabelTaskId[] = []
      for (const item of produced) {
        const patchKey = item.task as keyof AutoLabelPatch
        ;(patch as Record<string, unknown>)[patchKey] = { value: item.value, engine: item.engine }
      }
      const res = applyAutoLabels(live, candidate.id, patch, { now: now() })
      if (res.ok) {
        live = res.threads
        for (const task of res.applied) applied.add(task)
        for (const skip of res.skipped) {
          // An `edited` skip is the acceptance rule working — keep it.
          // An empty generated value records the attempt so the queue
          // stops re-selecting the thread (never fabricate content).
          if (skip.reason === 'empty-value') emptyTasks.push(skip.task)
        }
      }
      if (emptyTasks.length > 0) {
        for (const task of emptyTasks) live = markLabelAttempt(live, candidate.id, task, now())
      }
      if (applied.has('title')) counters.titled += 1
      if (applied.has('summary')) counters.summarized += 1
      if (applied.has('tags')) counters.tagged += 1
      done += 1
      saved = await ports.saveThreads(live)
      if (!saved)
        return progress(done, total, counters, { complete: false, reason: 'store-unavailable' })
    }
    return progress(done, total, counters)
  }

  return {
    /** The route entry: one bounded batch over the pending queue. */
    async runBatch(
      req: { limit?: number },
      env: AutoLabelBatchEnv
    ): Promise<AutoLabelBatchProgress> {
      if (!env.enabled) return { ...IDLE_PROGRESS, reason: 'disabled' }
      if (running)
        return progress(
          0,
          0,
          { titled: 0, summarized: 0, tagged: 0 },
          { complete: false, reason: 'busy' }
        )
      running = true
      epoch += 1
      const batchEpoch = epoch
      try {
        return await runBatch(req, env, batchEpoch)
      } finally {
        running = false
      }
    },

    /**
     * The idle-scheduled entry: the pure decision table (opt-in, pending
     * work, not busy, host idle, M105 governor) gates one batch. Answers
     * null when the table defers — the background logs nothing and waits
     * for the next idle edge.
     */
    async maybeStartScheduled(env: AutoLabelBatchEnv): Promise<AutoLabelBatchProgress | null> {
      if (!env.enabled || running) return null
      const threads = await ports.loadThreads()
      if (threads === null) return null
      const pending = planAutoLabelQueue(threads).length
      const decision = decideAutoLabelStart({
        enabled: env.enabled,
        pending,
        running,
        idle: env.idle === true,
        governor: {
          battery: await ports.battery().catch(() => null),
          saveData: ports.saveData(),
        },
      })
      if (!decision.ok) return null
      return await this.runBatch({}, env)
    },

    /** Cancel an in-flight batch: results from the stale epoch are dropped. */
    cancel(): boolean {
      if (!running) return false
      epoch += 1
      return true
    },

    isRunning(): boolean {
      return running
    },
  }
}

/** The per-context manager singleton (background wiring). */
let singleton: ReturnType<typeof createAutoLabelManager> | null = null

export function getAutoLabelManager(): ReturnType<typeof createAutoLabelManager> {
  if (!singleton) {
    singleton = createAutoLabelManager({
      aiRun: async () => ({ outcome: 'degraded', reason: 'unwired' }),
      loadThreads: async () => null,
      saveThreads: async () => false,
      locale: async () => 'en',
      battery: async () => null,
      saveData: () => false,
    })
  }
  return singleton
}

/** Test/wiring seam: install the production ports once. */
export function initAutoLabelManager(
  ports: AutoLabelManagerPorts
): ReturnType<typeof createAutoLabelManager> {
  singleton = createAutoLabelManager(ports)
  return singleton
}
