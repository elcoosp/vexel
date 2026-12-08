/**
 * ai-manager — the M105 background-side capability manager.
 *
 *   M105 scope: "Unified `ai.run(task, input, opts)` with cancellation,
 *   streaming and timeouts." / "Fallback engine ... in a Worker, lazily
 *   fetched from extension package only, never remote code." / "Model
 *   manager UI: sizes, download, delete, storage usage, verification by
 *   hash." / "Resource governor: ... idle unload."
 *
 * The PURE decision tables live in `ai-capability.ts`; this module owns the
 * PORTS and wires them through those tables:
 * - the native port reads the browser's built-in AI surfaces
 *   (`Summarizer`/`Writer`/`Rewriter`/`LanguageModel`) defensively — every
 *   access is optional-chained, so a browser without them degrades instead
 *   of throwing;
 * - the fallback engine runs in a dedicated module Worker created from
 *   THIS extension package (lazy, never remote), with the idle unload the
 *   governor's `shouldIdleUnload` prescribes;
 * - the model records store (metadata only) persists what the manager
 *   panel displays: states, sizes, hashes;
 * - the run path executes the `planAiRun` verdict with an `AbortSignal`
 *   deadline — cancellation and the timeout ride the same signal.
 *
 * Every method is fail-soft: a missing port answers a typed degradation,
 * never a throw (M105 acceptance: "Every AI feature degrades gracefully").
 */
import {
  AI_APIS,
  detectCapabilities,
  normalizeAvailability,
  planAiRun,
  planModelDownload,
  shouldIdleUnload,
  verifyModelRecord,
  type AiApiCapability,
  type AiApiId,
  type AiModelRecord,
  type AiRunPlan,
  type AiRunRequest,
  type VerifyVerdict,
} from './ai-capability.ts'
import type { EngineReply, EngineRequest } from './ai-engine.ts'
import { getVexelStores, type AiModelRecordV1 } from '../storage/namespaces.ts'

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

/** The native built-in AI surface, probed where the host exposes it. */
export interface NativeAiPort {
  availability(api: AiApiId): Promise<unknown>
  run(
    api: AiApiId,
    input: string,
    opts: { signal: AbortSignal; streaming: boolean }
  ): Promise<string>
}

interface EngineWorkerLike {
  postMessage(msg: unknown): void
  terminate(): void
  addEventListener(type: 'message', cb: (ev: MessageEvent<unknown>) => void): void
}

export interface AiManagerPorts {
  /** The native port for THIS context, or null (service workers have none). */
  native: () => NativeAiPort | null
  /** Create the fallback engine Worker (tests inject a fake; production
   * builds `new Worker(new URL('./ai-engine-worker.ts', import.meta.url))`). */
  engineWorkerFactory?: () => EngineWorkerLike | null
  /** `navigator.storage.estimate()` (null = unavailable). */
  storageEstimate: () => Promise<{ usage: number; quota: number } | null>
  /** `navigator.getBattery()` (null = unavailable — never blocks). */
  battery: () => Promise<{ level: number; charging: boolean } | null>
  /** `navigator.connection.saveData`. */
  saveData: () => boolean
  /** Model records store access (the manager owns load+save shapes). */
  loadRecords: () => Promise<Record<string, AiModelRecord>>
  saveRecords: (records: Record<string, AiModelRecord>) => Promise<boolean>
  /** sha256 over the bundled engine source (null = package-verified only). */
  engineBundleHash?: () => Promise<string | null>
  now?: () => number
}

/** Settings folded into the manager's env (the handler reads the controller). */
export interface AiSettingsEnv {
  enabled: boolean
  allowFallbackEngine: boolean
  idleUnloadSeconds: number
}

// ---------------------------------------------------------------------------
// The production native port: defensive reads over the built-in AI globals
// ---------------------------------------------------------------------------

interface AvailabilityLike {
  availability?: (...args: unknown[]) => unknown
  create?: (...args: unknown[]) => unknown
}
interface SessionLike {
  summarize?: (text: string, opts?: Record<string, unknown>) => unknown
  prompt?: (text: string, opts?: Record<string, unknown>) => unknown
  write?: (text: string, opts?: Record<string, unknown>) => unknown
  rewrite?: (text: string, opts?: Record<string, unknown>) => unknown
  summarizeStreaming?: (text: string, opts?: Record<string, unknown>) => unknown
}

const API_GLOBAL_NAMES: Record<AiApiId, string> = {
  summarizer: 'Summarizer',
  writer: 'Writer',
  rewriter: 'Rewriter',
  prompt: 'LanguageModel',
}

const API_RUN_METHODS: Record<AiApiId, string> = {
  summarizer: 'summarize',
  writer: 'write',
  rewriter: 'rewrite',
  prompt: 'prompt',
}

function globalName(api: AiApiId): AvailabilityLike | undefined {
  return (globalThis as unknown as Record<string, AvailabilityLike | undefined>)[
    API_GLOBAL_NAMES[api]
  ]
}

/**
 * The default native port: availability probes and one-shot/streaming runs
 * against whatever built-in surface this context exposes. A missing surface
 * answers `unavailable` (detection), and a run attempt against one rejects —
 * the manager maps the rejection to the typed degraded outcome.
 */
export function globalThisNativeAiPort(): NativeAiPort {
  return {
    async availability(api) {
      const ctor = globalName(api)
      if (!ctor) return 'unavailable'
      try {
        return await Promise.resolve(ctor.availability?.())
      } catch {
        return 'unavailable'
      }
    },
    async run(api, input, { signal, streaming }) {
      const ctor = globalName(api)
      const create = ctor?.create
      if (!ctor || !create) throw new Error('built-in AI surface absent')
      const session = (await Promise.resolve(create.call(ctor, {}))) as SessionLike
      const method = API_RUN_METHODS[api]
      const runFn = session[method as keyof SessionLike]
      if (typeof runFn !== 'function') throw new Error('run method absent')
      if (streaming) {
        const streamFn =
          api === 'summarizer'
            ? session.summarizeStreaming
            : (session as Record<string, unknown>)[method + 'Streaming']
        if (typeof streamFn !== 'function') throw new Error('streaming method absent')
        // The streaming seam: the port joins the chunks — the manager's
        // timeout signal still cancels through the reader.
        const stream = (await Promise.resolve(
          (streamFn as (t: string, o?: Record<string, unknown>) => unknown).call(session, input, {
            signal,
          })
        )) as AsyncIterable<{ value?: string }>
        let out = ''
        for await (const chunk of stream) {
          if (signal.aborted) throw new Error('aborted')
          out += typeof chunk === 'string' ? chunk : (chunk?.value ?? '')
        }
        return out
      }
      const result = await Promise.resolve(
        (runFn as (t: string, o?: Record<string, unknown>) => unknown).call(session, input, {
          signal,
        })
      )
      if (typeof result !== 'string') throw new Error('unexpected native result shape')
      return result
    },
  }
}

// ---------------------------------------------------------------------------
// The fallback engine worker manager (lazy, idle-unloaded)
// ---------------------------------------------------------------------------

interface PendingRun {
  resolve: (reply: EngineReply) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export interface EngineWorkerManager {
  run(req: EngineRequest, timeoutMs: number): Promise<EngineReply>
  dispose(): void
}

/**
 * Lazily start the bundled engine Worker, run one request with a deadline,
 * and unload after `idleUnloadMs` of inactivity (the governor's idle
 * unload; the unload timer is cancelled by any new run).
 */
export function createEngineWorkerManager(
  factory: () => EngineWorkerLike | null,
  idleUnloadMs: number,
  now: () => number = () => Date.now()
): EngineWorkerManager {
  let worker: EngineWorkerLike | null = null
  let seq = 0
  let pending = new Map<number, PendingRun>()
  let lastUsedAt = 0
  let busy = false
  let unloadTimer: ReturnType<typeof setTimeout> | undefined

  function start(): EngineWorkerLike | null {
    if (worker) return worker
    worker = factory()
    if (!worker) return null
    worker.addEventListener('message', (ev: MessageEvent<unknown>) => {
      const data = ev.data as { id?: number; reply?: EngineReply } | null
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
    async run(req, timeoutMs) {
      const target = start()
      if (!target) throw new Error('engine worker unavailable')
      if (unloadTimer) clearTimeout(unloadTimer)
      lastUsedAt = now()
      busy = true
      seq += 1
      const id = seq
      return new Promise<EngineReply>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          busy = pending.size > 0
          reject(new Error('engine deadline exceeded'))
        }, timeoutMs)
        pending.set(id, { resolve, reject, timer })
        target.postMessage({ id, req })
      }).finally(() => {
        lastUsedAt = now()
        busy = false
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

export type AiRunOutcome =
  | { outcome: 'done'; engine: 'native' | 'extractive'; text: string }
  | { outcome: 'degraded'; reason: string }

const ENGINE_MODEL_ID = 'engine:extractive'

export function createAiManager(ports: AiManagerPorts) {
  const now = ports.now ?? (() => Date.now())
  const workers = new Map<string, EngineWorkerManager>()

  async function ensureEngineModel(): Promise<AiModelRecord> {
    const records = await ports.loadRecords()
    const existing = records[ENGINE_MODEL_ID]
    if (existing) return existing
    // The bundled engine ships inside the extension package: no download,
    // no bytes to fetch — registered and ready by construction.
    const record: AiModelRecord = {
      id: ENGINE_MODEL_ID,
      kind: 'engine',
      api: null,
      label: 'Bundled extractive engine',
      state: 'ready',
      bytes: null,
      sha256: null,
      updatedAt: now(),
    }
    return record
  }

  async function saveRecord(record: AiModelRecord): Promise<AiModelRecord> {
    const records = await ports.loadRecords()
    const next = { ...records, [record.id]: record }
    await ports.saveRecords(next)
    return record
  }

  return {
    /** The capability matrix (acceptance: typed result per API). */
    async capabilities(env: AiSettingsEnv): Promise<{
      apis: AiApiCapability[]
      fallback: boolean
    }> {
      const native = ports.native()
      const probes: Partial<Record<AiApiId, unknown>> = {}
      for (const api of AI_APIS) {
        if (!native) {
          probes[api] = 'unavailable'
          continue
        }
        try {
          probes[api] = await native.availability(api)
        } catch {
          probes[api] = 'unavailable'
        }
      }
      const caps = detectCapabilities(probes, { available: env.allowFallbackEngine })
      return { apis: AI_APIS.map((api) => caps[api]!), fallback: env.allowFallbackEngine }
    },

    /** Model records + the host storage estimate (manager UI inputs). */
    async models(): Promise<{
      models: AiModelRecord[]
      usage: { usage: number; quota: number } | null
    }> {
      const records = await ports.loadRecords()
      const engine = await ensureEngineModel()
      if (!records[ENGINE_MODEL_ID]) await saveRecord(engine)
      const list = Object.values(records).sort((a, b) => a.id.localeCompare(b.id))
      if (!list.some((m) => m.id === ENGINE_MODEL_ID)) list.push(engine)
      const usage = await ports.storageEstimate().catch(() => null)
      return { models: list, usage }
    },

    /** The consent-gated download (both gates enforced by the pure table). */
    async download(
      id: string,
      opts: { consent: boolean; sizeDisplayed: boolean }
    ): Promise<{ ok: boolean; reason?: string; state?: string }> {
      const records = await ports.loadRecords()
      const record = records[id] ?? (id === ENGINE_MODEL_ID ? await ensureEngineModel() : undefined)
      const plan = planModelDownload(record, opts)
      if (!plan.ok) return { ok: false, reason: plan.reason }
      // The engine bundle is part of the extension package — nothing to
      // fetch: mark it ready. A native model's download is performed by the
      // browser when the surface is created; the record flips to ready on
      // the next successful probe.
      const saved = await saveRecord({ ...plan.record, state: 'ready', updatedAt: now() })
      return { ok: true, state: saved.state }
    },

    /** Remove a model record (native models are browser-managed; we drop
     * our metadata row — the panel labels the action accordingly). */
    async remove(id: string): Promise<{ ok: boolean }> {
      if (id === ENGINE_MODEL_ID) return { ok: false }
      const records = await ports.loadRecords()
      if (!records[id]) return { ok: false }
      const next = { ...records }
      delete next[id]
      await ports.saveRecords(next)
      return { ok: true }
    },

    /** Hash verification (engine bundles) / browser-managed verdict (native). */
    async verify(id: string): Promise<{ verdict: VerifyVerdict }> {
      const records = await ports.loadRecords()
      const record = records[id] ?? (id === ENGINE_MODEL_ID ? await ensureEngineModel() : undefined)
      if (!record) return { verdict: 'browser-managed' }
      const observed =
        record.kind === 'engine' ? ((await ports.engineBundleHash?.()) ?? null) : null
      return { verdict: verifyModelRecord(record, observed) }
    },

    /** The unified run: plan through the pure table, execute the verdict. */
    async run(req: AiRunRequest, env: AiSettingsEnv): Promise<AiRunOutcome> {
      const native = ports.native()
      const probes: Partial<Record<AiApiId, unknown>> = {}
      for (const api of AI_APIS) {
        if (!native) {
          probes[api] = 'unavailable'
          continue
        }
        try {
          probes[api] = await native.availability(api)
        } catch {
          probes[api] = 'unavailable'
        }
      }
      const capabilities = detectCapabilities(probes, {
        available: env.allowFallbackEngine,
      })
      const plan: AiRunPlan = planAiRun(req, {
        enabled: env.enabled,
        capabilities,
        fallback: { available: env.allowFallbackEngine },
        governor: {
          battery: await ports.battery().catch(() => null),
          saveData: ports.saveData(),
        },
      })
      if (plan.kind === 'degraded') return { outcome: 'degraded', reason: plan.reason }
      if (plan.kind === 'native') {
        const port = native
        if (!port) return { outcome: 'degraded', reason: 'no-capability' }
        const controller = new AbortController()
        const deadline = setTimeout(() => controller.abort(), plan.timeoutMs)
        try {
          const text = await port.run(plan.api, req.input, {
            signal: controller.signal,
            streaming: plan.streaming,
          })
          return { outcome: 'done', engine: 'native', text }
        } catch {
          // A native failure is a degradation, not an error (acceptance 1).
          return { outcome: 'degraded', reason: 'no-capability' }
        } finally {
          clearTimeout(deadline)
        }
      }
      // Fallback: the bundled engine Worker (lazy, idle-unloaded).
      let manager = workers.get('extractive')
      if (!manager) {
        manager = createEngineWorkerManager(
          () => ports.engineWorkerFactory?.() ?? null,
          env.idleUnloadSeconds * 1000,
          now
        )
        workers.set('extractive', manager)
      }
      try {
        const reply = await manager.run(
          { task: req.task, input: req.input, maxSentences: 3 },
          plan.timeoutMs
        )
        if (!reply.ok) return { outcome: 'degraded', reason: 'no-capability' }
        return { outcome: 'done', engine: 'extractive', text: reply.text }
      } catch {
        return { outcome: 'degraded', reason: 'no-capability' }
      }
    },

    /** Test/engine seam: unload every engine worker now. */
    disposeEngines(): void {
      for (const [, manager] of workers) manager.dispose()
      workers.clear()
    },
  }
}

/** The per-context manager singleton (background wiring). */
let singleton: ReturnType<typeof createAiManager> | null = null

export function getAiManager(): ReturnType<typeof createAiManager> {
  if (!singleton) {
    singleton = createAiManager({
      native: () => globalThisNativeAiPort(),
      // The bundled engine Worker — an extension-package asset (never
      // remote code, M105 scope), lazily started on the first fallback run
      // and idle-unloaded by the governor.
      engineWorkerFactory: () =>
        new Worker(new URL('./ai-engine-worker.ts', import.meta.url), { type: 'module' }),
      storageEstimate: async () => {
        const storage = (
          globalThis as unknown as {
            navigator?: {
              storage?: { estimate?: () => Promise<{ usage?: number; quota?: number }> }
            }
          }
        ).navigator?.storage
        if (!storage?.estimate) return null
        const est = await storage.estimate()
        return { usage: est.usage ?? 0, quota: est.quota ?? 0 }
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
      loadRecords: async () => {
        const res = await getVexelStores().ai.models.get()
        return res.ok ? (res.value as Record<string, AiModelRecord>) : {}
      },
      saveRecords: async (records) => {
        const res = await getVexelStores().ai.models.set(records as Record<string, AiModelRecordV1>)
        return res.ok
      },
      engineBundleHash: async () => null,
    })
  }
  return singleton
}

// Re-exported for the panel's formatting helpers.
export { normalizeAvailability }
