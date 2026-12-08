/**
 * embeddings-manager — the M106 background-side embedding manager.
 *
 *   M106 scope: "Worker pipeline with quantization (int8) and batching."
 *   / "Embedding store with model-version tagging and re-embed migration."
 *   / "Throughput targets and thermal safeguards." / Acceptance:
 *   "Model upgrade triggers background re-embed with progress." /
 *   Budget: "idle memory released within 60 s."
 *
 * The PURE decision tables live in `embeddings.ts`; this module owns the
 * PORTS and wires them through those tables (exactly the ai-manager.ts
 * discipline):
 * - the engine runs in a dedicated module Worker bundled from THIS
 *   extension package (lazy start, never remote code), with the 60 s idle
 *   unload the M106 budget prescribes;
 * - the vector store rides the sealed `vexel:embeddings:v1` envelope (the
 *   M20/M94/M108 discipline — embeddings are derived user content);
 * - syncSources executes planReEmbedBatch batch by batch: progress is
 *   derived from the store (records already carrying the target model),
 *   so it survives calls and restarts without a side channel;
 * - every failure answers a typed degradation, never a throw.
 */
import {
  CURRENT_EMBEDDING_MODEL,
  EMBEDDING_BATCH_MAX_ITEMS,
  EMBEDDING_IDLE_UNLOAD_MS,
  EMBEDDING_SYNC_MAX_BATCHES,
  EMBEDDING_WORKER_TIMEOUT_MS,
  EMBEDDING_DIM,
  emptyEmbeddingStore,
  isEmbeddingStore,
  planEmbedRun,
  planReEmbedBatch,
  removeEmbeddings,
  upsertEmbedding,
  type EmbeddingRecordV1,
  type EmbeddingStoreV1,
} from './embeddings.ts'
import { shouldIdleUnload, type GovernorInputs } from './ai-capability.ts'
import { getVexelStores } from '../storage/namespaces.ts'
import { vaultDecrypt, vaultEncrypt } from '../privacy/vault-client'

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

export interface QuantizedVectorWire {
  vec: string
  normQ: number
  scale: number
  dim: number
  chunks?: number
}

export type EmbeddingWorkerReply =
  | { ok: true; vectors: QuantizedVectorWire[] }
  | { ok: false; reason: string }

export interface EmbeddingWorkerRequest {
  texts: string[]
  dim?: number
}

interface EmbeddingWorkerLike {
  postMessage(msg: unknown): void
  terminate(): void
  addEventListener(type: 'message', cb: (ev: MessageEvent<unknown>) => void): void
}

export interface EmbeddingsManagerPorts {
  /** Create the engine Worker (tests inject a fake; production builds
   * `new Worker(new URL('./embeddings-worker.ts', import.meta.url))`). */
  engineWorkerFactory?: () => EmbeddingWorkerLike | null
  /** The sealed-at-rest vector store (the caller owns seal/unseal). */
  loadStore: () => Promise<EmbeddingStoreV1>
  saveStore: (store: EmbeddingStoreV1) => Promise<boolean>
  /** `navigator.getBattery()` (null = unavailable — never blocks). */
  battery: () => Promise<{ level: number; charging: boolean } | null>
  /** `navigator.connection.saveData`. */
  saveData: () => boolean
  now?: () => number
}

// ---------------------------------------------------------------------------
// The engine worker manager (lazy, idle-unloaded within 60 s)
// ---------------------------------------------------------------------------

interface PendingEmbed {
  resolve: (reply: EmbeddingWorkerReply) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export interface EmbeddingWorkerManager {
  run(req: EmbeddingWorkerRequest, timeoutMs: number): Promise<EmbeddingWorkerReply>
  dispose(): void
}

export function createEmbeddingWorkerManager(
  factory: () => EmbeddingWorkerLike | null,
  idleUnloadMs: number,
  now: () => number = () => Date.now()
): EmbeddingWorkerManager {
  let worker: EmbeddingWorkerLike | null = null
  let seq = 0
  let pending = new Map<number, PendingEmbed>()
  let lastUsedAt = 0
  let busy = false
  let unloadTimer: ReturnType<typeof setTimeout> | undefined

  function start(): EmbeddingWorkerLike | null {
    if (worker) return worker
    worker = factory()
    if (!worker) return null
    worker.addEventListener('message', (ev: MessageEvent<unknown>) => {
      const data = ev.data as { id?: number; reply?: EmbeddingWorkerReply } | null
      if (!data || typeof data.id !== 'number' || !data.reply) return
      const entry = pending.get(data.id)
      if (!entry) return
      pending.delete(data.id)
      clearTimeout(entry.timer)
      busy = pending.size > 0
      entry.resolve(data.reply)
    })
    return worker
  }

  function dispose(): void {
    if (unloadTimer) clearTimeout(unloadTimer)
    unloadTimer = undefined
    for (const [, entry] of pending) {
      clearTimeout(entry.timer)
      entry.reject(new Error('engine unloaded'))
    }
    pending = new Map()
    busy = false
    worker?.terminate()
    worker = null
  }

  return {
    run(req, timeoutMs) {
      const target = start()
      if (!target) return Promise.reject(new Error('engine worker unavailable'))
      if (unloadTimer) clearTimeout(unloadTimer)
      lastUsedAt = now()
      busy = true
      seq += 1
      const id = seq
      return new Promise<EmbeddingWorkerReply>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          busy = pending.size > 0
          reject(new Error('engine deadline exceeded'))
        }, timeoutMs)
        pending.set(id, { resolve, reject, timer })
        target.postMessage({ id, req })
      }).finally(() => {
        lastUsedAt = now()
        busy = pending.size > 0
        unloadTimer = setTimeout(() => {
          if (shouldIdleUnload({ lastUsedAt, now: now(), idleUnloadMs, busy })) dispose()
        }, idleUnloadMs)
      })
    },
    dispose,
  }
}

// ---------------------------------------------------------------------------
// The manager
// ---------------------------------------------------------------------------

export interface EmbeddingSourceInput {
  id: string
  text: string
}

export interface EmbeddingSyncOptions {
  /** The opt-in (`embeddings.enabled`, default off) — re-checked here. */
  enabled: boolean
  maxBatches?: number
  batchSize?: number
}

export interface EmbeddingSyncOutcome {
  ok: boolean
  reason?:
    | 'disabled'
    | 'governor-blocked'
    | 'empty'
    | 'store-unavailable'
    | 'engine-unavailable'
    | 'save-failed'
  embedded: number
  done: number
  total: number
  percent: number
  complete: boolean
  staleRemoved: number
}

export function createEmbeddingsManager(ports: EmbeddingsManagerPorts) {
  const now = ports.now ?? (() => Date.now())
  let engine: EmbeddingWorkerManager | null = null

  function workerManager(): EmbeddingWorkerManager | null {
    if (!engine) {
      if (!ports.engineWorkerFactory) return null
      engine = createEmbeddingWorkerManager(
        ports.engineWorkerFactory,
        EMBEDDING_IDLE_UNLOAD_MS,
        now
      )
    }
    return engine
  }

  async function embedBatch(
    texts: string[]
  ): Promise<{ ok: true; vectors: QuantizedVectorWire[] } | { ok: false; reason: string }> {
    const manager = workerManager()
    if (!manager) return { ok: false, reason: 'engine-unavailable' }
    try {
      const reply = await manager.run({ texts }, EMBEDDING_WORKER_TIMEOUT_MS)
      if (!reply.ok) return { ok: false, reason: reply.reason }
      return { ok: true, vectors: reply.vectors }
    } catch {
      return { ok: false, reason: 'engine-unavailable' }
    }
  }

  return {
    /** Embed arbitrary texts through the engine (no store interaction). */
    async embedTexts(
      texts: readonly string[],
      env: { enabled: boolean }
    ): Promise<{ ok: true; vectors: QuantizedVectorWire[] } | { ok: false; reason: string }> {
      const governor: GovernorInputs = {
        battery: await ports.battery().catch(() => null),
        saveData: ports.saveData(),
      }
      const run = planEmbedRun({ enabled: env.enabled, texts, governor })
      if (!run.ok) return { ok: false, reason: run.reason }
      return embedBatch([...texts])
    },

    /**
     * Acceptance 3 executed: bring the store up to date with the live
     * source set at the current model version — embed todo batches (up to
     * `maxBatches` per call), drop stale entries, flip the store's model
     * version when complete, and answer the progress table.
     */
    async syncSources(
      sources: readonly EmbeddingSourceInput[],
      opts: EmbeddingSyncOptions
    ): Promise<EmbeddingSyncOutcome> {
      const empty: EmbeddingSyncOutcome = {
        ok: false,
        embedded: 0,
        done: 0,
        total: 0,
        percent: 0,
        complete: false,
        staleRemoved: 0,
      }
      const governor: GovernorInputs = {
        battery: await ports.battery().catch(() => null),
        saveData: ports.saveData(),
      }
      const run = planEmbedRun({ enabled: opts.enabled, texts: ['sync'], governor })
      if (!run.ok)
        return {
          ...empty,
          ok: false,
          reason: run.reason === 'disabled' ? 'disabled' : 'governor-blocked',
        }
      if (sources.length === 0) return { ...empty, ok: false, reason: 'empty' }

      let store: EmbeddingStoreV1
      try {
        const loaded = await ports.loadStore()
        store = isEmbeddingStore(loaded) ? loaded : emptyEmbeddingStore(CURRENT_EMBEDDING_MODEL)
      } catch {
        return { ...empty, ok: false, reason: 'store-unavailable' }
      }

      const batchSize = opts.batchSize ?? EMBEDDING_BATCH_MAX_ITEMS
      const maxBatches = opts.maxBatches ?? EMBEDDING_SYNC_MAX_BATCHES
      const textById = new Map(sources.map((s) => [s.id, s.text]))
      const sourceIds = sources.map((s) => s.id)

      let embedded = 0
      let staleRemoved = 0

      // Stale cleanup first: entries whose source vanished leave the store
      // (the retention is the source set's, never a side channel).
      const first = planReEmbedBatch(
        store,
        { model: CURRENT_EMBEDDING_MODEL, sourceIds },
        batchSize
      )
      if (first.staleIds.length > 0) {
        store = removeEmbeddings(store, first.staleIds)
        staleRemoved = first.staleIds.length
        if (!(await ports.saveStore(store))) {
          return { ...empty, ok: false, reason: 'save-failed', staleRemoved }
        }
      }

      for (let i = 0; i < maxBatches; i++) {
        const plan = planReEmbedBatch(
          store,
          { model: CURRENT_EMBEDDING_MODEL, sourceIds },
          batchSize
        )
        if (plan.batch.length === 0) break
        const texts = plan.batch.map((id) => textById.get(id) ?? '')
        const result = await embedBatch(texts)
        if (!result.ok) {
          const after = planReEmbedBatch(
            store,
            { model: CURRENT_EMBEDDING_MODEL, sourceIds },
            batchSize
          )
          return {
            ok: false,
            // The worker's reason is diagnostic text; the wire answers the
            // typed degradation (a failed engine is an unavailable engine).
            reason: 'engine-unavailable',
            embedded,
            done: after.done,
            total: after.total,
            percent: after.percent,
            complete: after.complete,
            staleRemoved,
          }
        }
        result.vectors.forEach((vector, idx) => {
          const id = plan.batch[idx]
          if (!id) return
          const record: EmbeddingRecordV1 = {
            id,
            source: 'library',
            model: CURRENT_EMBEDDING_MODEL,
            dim: vector.dim || EMBEDDING_DIM,
            normQ: vector.normQ,
            scale: vector.scale,
            vec: vector.vec,
            chunks: vector.chunks ?? 1,
            updatedAt: now(),
          }
          store = upsertEmbedding(store, record)
        })
        embedded += plan.batch.length
        if (!(await ports.saveStore(store))) {
          const after = planReEmbedBatch(
            store,
            { model: CURRENT_EMBEDDING_MODEL, sourceIds },
            batchSize
          )
          return {
            ok: false,
            reason: 'save-failed',
            embedded,
            done: after.done,
            total: after.total,
            percent: after.percent,
            complete: after.complete,
            staleRemoved,
          }
        }
      }

      const final = planReEmbedBatch(
        store,
        { model: CURRENT_EMBEDDING_MODEL, sourceIds },
        batchSize
      )
      if (final.complete && store.model !== CURRENT_EMBEDDING_MODEL) {
        store = { ...store, model: CURRENT_EMBEDDING_MODEL }
        await ports.saveStore(store)
      }
      return {
        ok: true,
        embedded,
        done: final.done,
        total: final.total,
        percent: final.percent,
        complete: final.complete,
        staleRemoved,
      }
    },

    /** Drop the vectors of removed sources (library delete/clear paths). */
    async removeSources(ids: readonly string[]): Promise<boolean> {
      try {
        const loaded = await ports.loadStore()
        const store = isEmbeddingStore(loaded) ? loaded : emptyEmbeddingStore()
        return await ports.saveStore(removeEmbeddings(store, ids))
      } catch {
        return false
      }
    },

    /** The privacy reset (Forget-everything + the panel's clear action). */
    async clear(): Promise<boolean> {
      return ports.saveStore(emptyEmbeddingStore(CURRENT_EMBEDDING_MODEL))
    },

    /** Test/engine seam: unload the engine worker now. */
    dispose(): void {
      engine?.dispose()
      engine = null
    },
  }
}

// ---------------------------------------------------------------------------
// The per-context manager singleton (background wiring)
// ---------------------------------------------------------------------------

/** The per-context singleton handle (mirrors ai-manager.ts). */
let singleton: ReturnType<typeof createEmbeddingsManager> | null = null

/**
 * The production ports: the engine Worker is a bundled extension-package
 * asset (never remote code, the M105 pattern), and the vector store rides
 * the sealed `vexel:embeddings:v1` envelope through the offscreen vault —
 * plaintext vectors exist only in memory and on the rpc wire. A vault or
 * parse failure loads as the EMPTY store (fail closed toward rebuildable
 * vectors, never plaintext fallback).
 */
export function getEmbeddingsManager(): ReturnType<typeof createEmbeddingsManager> {
  if (!singleton) {
    singleton = createEmbeddingsManager({
      engineWorkerFactory: () =>
        new Worker(new URL('./embeddings-worker.ts', import.meta.url), { type: 'module' }),
      loadStore: async () => {
        const res = await getVexelStores().embeddings.vectors.get()
        if (!res.ok) throw new Error('embeddings store unavailable')
        const { enc, updatedAt } = res.value
        if (updatedAt === 0 && enc.iv === '' && enc.ct === '') return emptyEmbeddingStore()
        const plain = await vaultDecrypt(enc)
        if (plain === null) throw new Error('vault unavailable')
        const parsed: unknown = JSON.parse(plain)
        return isEmbeddingStore(parsed) ? parsed : emptyEmbeddingStore()
      },
      saveStore: async (store) => {
        const enc = await vaultEncrypt(JSON.stringify(store))
        if (!enc) return false
        const res = await getVexelStores().embeddings.vectors.set({ enc, updatedAt: Date.now() })
        return res.ok
      },
      battery: async () => {
        const getBattery = (
          globalThis as unknown as {
            navigator?: { getBattery?: () => Promise<{ level: number; charging: boolean }> }
          }
        ).navigator?.getBattery
        if (!getBattery) return null
        try {
          const battery = await getBattery()
          return { level: battery.level, charging: battery.charging }
        } catch {
          return null
        }
      },
      saveData: () =>
        ((
          globalThis as unknown as {
            navigator?: { connection?: { saveData?: boolean } }
          }
        ).navigator?.connection?.saveData ?? false) === true,
    })
  }
  return singleton
}
