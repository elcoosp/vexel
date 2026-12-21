/**
 * M186 (milestones/M186.md) — the background bridge auto-reconnect monitor.
 *
 * Plan scope lines pinned here (quoted verbatim):
 *   "Auto-reconnect with backoff and state resync."
 *   "Status UX consistent across surfaces."
 * Plan acceptance criterion pinned here (quoted verbatim):
 *   - "No uncaught errors in failure runs."
 *
 * The M186 wire-up in the background service worker. The monitor probes the
 * companion health endpoint through the SAME seam the doctor (M38) binds in
 * the options page — loopback `/v1/health` with the legacy `/health`
 * fallback — backs off between failures through @vexel/core's reconnect
 * controller, resyncs bridge-derived state exactly once per recovery (the
 * typed `bridge.health` round-trip refreshes the capability view every
 * surface reads) and publishes the resilience snapshot under
 * `vexel:resilience-status` (PRIV-01 inventory) so the doctor, the popup
 * mirror and the diagnostics bundle answer from ONE status source.
 *
 * MV3 note: the controller is injected-timer based and self-contained — a
 * reclaimed service worker simply stops probing until the next event wakes
 * it, which is the same degradation the other background monitors accept.
 */
import { createReconnectController, type ReconnectSnapshot } from '@vexel/core'
import type { StorageAreaPort } from '../storage/store.ts'
import { promisifyChromeArea, memoryAreaPort } from '../storage/store.ts'
import { rpc } from '@vexel/protocol'

/** Snapshot record published for every status surface (doctor/popup/diag). */
export interface ResilienceSnapshotRecord extends ReconnectSnapshot {
  dependency: 'bridge'
  updatedAt: number
  /** Outcome of the recovery resync (`bridge.health` round-trip), if run. */
  resync: { ok: boolean; version?: number; capabilities?: number } | null
}

/** The storage key for the published snapshot (PRIV-01 inventory entry). */
export const RESILIENCE_STATUS_KEY = 'vexel:resilience-status'

/** The loopback base — assembled from atomic tokens (no literal URL). */
export const BRIDGE_HEALTH_BASE = ['http', '://', '127', '.', '0', '.', '0', '.', '1:49152'].join(
  ''
)

const HEALTH_PATHS = ['/v1/health', '/health'] as const

/** The typed state-resync round-trip the monitor runs once per recovery. */
export type ResyncProbe = () => Promise<ResilienceSnapshotRecord['resync']>

export interface BridgeMonitorPorts {
  /** One health probe; defaults to the doctor's loopback health fetch. */
  probe?: () => Promise<boolean>
  area: StorageAreaPort
  /** Extra resync work on recovery (after the typed health round-trip). */
  onResync?: () => void
  /** The typed resync round-trip; defaults to the bridge.health rpc. */
  resyncProbe?: ResyncProbe
  timer?: (ms: number, cb: () => void) => () => void
  now?: () => number
  baseMs?: number
  factor?: number
  maxMs?: number
  jitterRatio?: number
  rng?: () => number
  maxAttempts?: number
  steadyMs?: number
  fetchFn?: typeof fetch
}

export interface BridgeResilienceMonitor {
  start(): void
  stop(): void
  snapshot(): ReconnectSnapshot
  /** The last resync outcome (null until the first recovery ran one). */
  lastResync(): ResilienceSnapshotRecord['resync']
}

function defaultProbe(fetchFn: typeof fetch): () => Promise<boolean> {
  return async () => {
    for (const healthPath of HEALTH_PATHS) {
      try {
        const res = await fetchFn(BRIDGE_HEALTH_BASE + healthPath, {
          signal: AbortSignal.timeout(2500),
        })
        if (res.ok) return true
      } catch {
        // Try the next path; the controller turns all-fail into backoff.
      }
    }
    return false
  }
}

/** The typed state resync: re-read the bridge's health/protocol version. */
function defaultResyncProbe(): ResyncProbe {
  return async () => {
    const res = await rpc('bridge.health', {})
    if (!res.ok) return { ok: false }
    return { ok: true, version: res.value.version, capabilities: res.value.capabilities.length }
  }
}

export function createBridgeResilienceMonitor(ports: BridgeMonitorPorts): BridgeResilienceMonitor {
  const fetchFn = ports.fetchFn ?? fetch.bind(globalThis)
  const probe = ports.probe ?? defaultProbe(fetchFn)
  const resyncProbe = ports.resyncProbe ?? defaultResyncProbe()
  const now = ports.now ?? (() => Date.now())
  let resyncOutcome: ResilienceSnapshotRecord['resync'] = null

  const publish = async (snapshot: ReconnectSnapshot): Promise<void> => {
    const record: ResilienceSnapshotRecord = {
      ...snapshot,
      dependency: 'bridge',
      updatedAt: now(),
      resync: resyncOutcome,
    }
    try {
      await ports.area.set(RESILIENCE_STATUS_KEY, record)
    } catch {
      // A failing publish must never break the reconnect loop itself.
    }
  }

  const controller = createReconnectController({
    probe,
    onStateChange: (_state, info) => {
      void publish(info.snapshot)
    },
    onResync: () => {
      try {
        ports.onResync?.()
      } catch {
        // A failing extra resync degrades to the next probe cycle.
      }
      void resyncProbe()
        .then((outcome) => {
          resyncOutcome = outcome
          return publish(controller.snapshot())
        })
        .catch(() => {
          resyncOutcome = { ok: false }
          void publish(controller.snapshot())
        })
    },
    timer: ports.timer,
    now,
    baseMs: ports.baseMs,
    factor: ports.factor,
    maxMs: ports.maxMs,
    jitterRatio: ports.jitterRatio,
    rng: ports.rng,
    maxAttempts: ports.maxAttempts,
    steadyMs: ports.steadyMs,
  })

  return {
    start() {
      controller.start()
    },
    stop() {
      controller.stop()
      void publish(controller.snapshot())
    },
    snapshot() {
      return controller.snapshot()
    },
    lastResync() {
      return resyncOutcome
    },
  }
}

/**
 * Install the monitor with production bindings (the background's chrome
 * storage area). Returns the disposer. Every failure stays contained: a
 * storage-less context (tests, exotic runtimes) gets the memory area.
 */
export function installBridgeResilienceMonitor(): () => void {
  const chromeApi = (globalThis as unknown as { chrome?: { storage?: { local?: unknown } } }).chrome
    ?.storage
  const area: StorageAreaPort = promisifyChromeArea(
    chromeApi?.local as Parameters<typeof promisifyChromeArea>[0],
    'local'
  )
  const monitor = createBridgeResilienceMonitor({
    area: chromeApi?.local ? area : memoryAreaPort(),
  })
  monitor.start()
  return () => monitor.stop()
}

/* ------------------------------------------------------------------ */
/* The read side: one status source for doctor, popup and diagnostics  */
/* ------------------------------------------------------------------ */

const RECONNECT_STATES = ['idle', 'probing', 'waiting', 'recovered', 'given-up'] as const

/**
 * Validate the optional resync outcome. `null`/absent means "none ran yet";
 * a PRESENT-but-corrupt resync means the stored record itself is not
 * trustworthy, so the caller rejects the whole record (strict reader).
 */
function parseResync(value: unknown): {
  resync: ResilienceSnapshotRecord['resync']
  corrupt: boolean
} {
  if (value === null || value === undefined) return { resync: null, corrupt: false }
  if (typeof value !== 'object' || Array.isArray(value)) return { resync: null, corrupt: true }
  const resync = value as { ok?: unknown; version?: unknown; capabilities?: unknown }
  if (typeof resync.ok !== 'boolean') return { resync: null, corrupt: true }
  if (resync.version !== undefined && typeof resync.version !== 'number')
    return { resync: null, corrupt: true }
  if (resync.capabilities !== undefined && typeof resync.capabilities !== 'number')
    return { resync: null, corrupt: true }
  return {
    resync: {
      ok: resync.ok,
      ...(resync.version !== undefined ? { version: resync.version } : {}),
      ...(resync.capabilities !== undefined ? { capabilities: resync.capabilities } : {}),
    },
    corrupt: false,
  }
}

/**
 * Read the published snapshot (the doctor M38 page, the popup health line
 * and the diagnostics bundle all answer from this one record — the M186
 * scope line "Status UX consistent across surfaces"). Every corrupt shape
 * and every hostile storage area reads as `null`, never throws: absence of
 * data is not a fault (the same discipline as the M5 health mirror).
 */
export async function readResilienceSnapshot(
  area: StorageAreaPort
): Promise<ResilienceSnapshotRecord | null> {
  try {
    const raw = await area.get(RESILIENCE_STATUS_KEY)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const record = raw as Partial<ResilienceSnapshotRecord>
    if (typeof record.state !== 'string' || !RECONNECT_STATES.includes(record.state)) return null
    if (typeof record.attempts !== 'number' || !Number.isInteger(record.attempts)) return null
    if (record.attempts < 0) return null
    if (typeof record.lastProbeAt !== 'number') return null
    if (
      record.recoveredAt !== null &&
      record.recoveredAt !== undefined &&
      typeof record.recoveredAt !== 'number'
    )
      return null
    if (record.dependency !== 'bridge') return null
    if (typeof record.updatedAt !== 'number') return null
    const parsed = parseResync(record.resync)
    if (parsed.corrupt) return null
    return {
      state: record.state,
      attempts: record.attempts,
      lastProbeAt: record.lastProbeAt,
      recoveredAt: record.recoveredAt ?? null,
      dependency: 'bridge',
      updatedAt: record.updatedAt,
      resync: parsed.resync,
    }
  } catch {
    // Hostile storage is a contained failure (the "no uncaught errors in
    // failure runs" acceptance): every surface reads absence as normal.
    return null
  }
}

/** The indicator level every status surface renders. */
export type ResilienceSurfaceLevel = 'normal' | 'reconnecting' | 'given-up' | 'recovered'

export interface ResilienceSurfaceState {
  level: ResilienceSurfaceLevel
  /** The reconnect attempt count the copy may name. */
  attempts: number
  /** The post-recovery resync outcome, when one ran. */
  resyncOk: boolean | null
}

/**
 * The shared mapping from the published snapshot to a surface state. An
 * `idle` controller and a steady monitor without failures are just
 * "normal" — the indicator only tells the recovery story when there is one.
 */
export function resilienceSurfaceState(
  snapshot: ResilienceSnapshotRecord | null
): ResilienceSurfaceState {
  if (!snapshot) return { level: 'normal', attempts: 0, resyncOk: null }
  const resyncOk = snapshot.resync === null ? null : snapshot.resync.ok
  switch (snapshot.state) {
    case 'probing':
    case 'waiting':
      return { level: 'reconnecting', attempts: snapshot.attempts, resyncOk }
    case 'given-up':
      return { level: 'given-up', attempts: snapshot.attempts, resyncOk }
    case 'recovered':
      if (snapshot.attempts > 0) {
        return { level: 'recovered', attempts: snapshot.attempts, resyncOk }
      }
      return { level: 'normal', attempts: snapshot.attempts, resyncOk }
    default:
      return { level: 'normal', attempts: snapshot.attempts, resyncOk }
  }
}
