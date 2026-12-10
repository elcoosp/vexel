/**
 * M186 (milestones/M186.md) — offline-first resilience and self-healing.
 *
 * Plan scope lines pinned here (quoted verbatim):
 *   "Degradation matrix per feature and dependency."
 *   "Auto-reconnect with backoff and state resync."
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Every failure mode in the matrix has tested behavior."
 *   - "No uncaught errors in failure runs."
 *
 * Shared resilience primitives (the plan's stated mitigation for the
 * milestone's complexity risk), pure and ports-injected like the rest of
 * `@vexel/core`:
 *
 * - `DEGRADATION_MATRIX` — the single source of truth for what a user can
 *   still do when a dependency fails. The doctor (M38), the health mirror
 *   (M5) and the diagnostics bundle (M5) all answer from this table so the
 *   status UX stays consistent across surfaces; `behavior` strings are
 *   technical English for logs and reports, never injected UI copy (the M5
 *   capture discipline).
 * - `createBackoffSchedule` — deterministic exponential backoff with a
 *   capped ceiling and bounded jitter (injected rng, so tests and the
 *   fuzz corpus are reproducible).
 * - `createReconnectController` — the auto-reconnect state machine over an
 *   injected probe + timer: probes, backs off between failures, resyncs
 *   dependent state exactly once on recovery, gives up after a bounded
 *   window and never throws — a throwing probe or listener degrades into
 *   the next state instead of escaping into the caller.
 */
import { createBackoffSchedule, type BackoffSchedule } from './backoff.ts'

export type DependencyFailure =
  | 'bridge-unreachable'
  | 'bridge-legacy'
  | 'network-offline'
  | 'storage-quota'
  | 'storage-corrupt'
  | 'adapter-drift'
  | 'catalog-chunk-failed'

export type Capability =
  | 'paste'
  | 'palette'
  | 'repair'
  | 'apply'
  | 'export'
  | 'attach'
  | 'search'
  | 'status'

export type DegradationLevel = 'full' | 'partial' | 'blocked'

export interface DegradationCell {
  capability: Capability
  level: DegradationLevel
  /** Technical English for diagnostics/logs — never injected UI copy. */
  behavior: string
}

/**
 * The degradation matrix (M186 scope: "Degradation matrix per feature and
 * dependency"). One row per dependency failure; one cell per capability the
 * failure can touch. `status` is never `blocked`: the product must always
 * be able to say what is wrong (the M38 doctor renders it).
 */
export const DEGRADATION_MATRIX: Readonly<Record<DependencyFailure, readonly DegradationCell[]>> = {
  'bridge-unreachable': [
    {
      capability: 'paste',
      level: 'full',
      behavior: 'paste works fully — it never needs the companion',
    },
    {
      capability: 'palette',
      level: 'full',
      behavior: 'palette works over extension-local skills and files',
    },
    {
      capability: 'repair',
      level: 'full',
      behavior: 'repair works on page content — it never needs the companion',
    },
    {
      capability: 'apply',
      level: 'blocked',
      behavior: 'apply/save-to-file needs the companion; the drawer offers the doctor',
    },
    {
      capability: 'export',
      level: 'full',
      behavior: 'export renders from the thread model — no companion needed',
    },
    {
      capability: 'attach',
      level: 'partial',
      behavior: '@-attach lists extension-known files; repo-side git context is unavailable',
    },
    {
      capability: 'search',
      level: 'full',
      behavior: 'search runs over the extension-local thread/skill caches',
    },
    {
      capability: 'status',
      level: 'partial',
      behavior: 'doctor marks the bridge unreachable with the start-bridge fix',
    },
  ],
  'bridge-legacy': [
    {
      capability: 'paste',
      level: 'full',
      behavior: 'paste works fully — it never needs the companion',
    },
    {
      capability: 'palette',
      level: 'full',
      behavior: 'palette works over extension-local skills and files',
    },
    {
      capability: 'repair',
      level: 'full',
      behavior: 'repair works on page content',
    },
    {
      capability: 'apply',
      level: 'partial',
      behavior: 'apply falls back to the legacy write path; preview+undo degrade',
    },
    {
      capability: 'export',
      level: 'full',
      behavior: 'export renders from the thread model',
    },
    {
      capability: 'attach',
      level: 'partial',
      behavior: '@-attach answers, but newer companion-only context is absent',
    },
    {
      capability: 'search',
      level: 'full',
      behavior: 'search runs over the extension-local caches',
    },
    {
      capability: 'status',
      level: 'partial',
      behavior: 'doctor warns the companion is outdated (update-bridge fix)',
    },
  ],
  'network-offline': [
    {
      capability: 'paste',
      level: 'full',
      behavior: 'paste queues locally and replays when the page stream resumes',
    },
    {
      capability: 'palette',
      level: 'full',
      behavior: 'palette runs on cached skills; remote skill fetch fails soft',
    },
    {
      capability: 'repair',
      level: 'full',
      behavior: 'repair works on already-rendered page content',
    },
    {
      capability: 'apply',
      level: 'full',
      behavior: 'apply works — the companion is loopback-only and unaffected',
    },
    {
      capability: 'export',
      level: 'full',
      behavior: 'export renders locally; upload targets (gist) are blocked',
    },
    {
      capability: 'attach',
      level: 'blocked',
      behavior: 'web clipper and live capture need the network; local files still attach',
    },
    {
      capability: 'search',
      level: 'full',
      behavior: 'search runs over the local index',
    },
    {
      capability: 'status',
      level: 'partial',
      behavior: 'doctor/mirror note the offline state; surfaces degrade to cached data',
    },
  ],
  'storage-quota': [
    {
      capability: 'paste',
      level: 'partial',
      behavior: 'paste keeps working; history retention evicts oldest first',
    },
    {
      capability: 'palette',
      level: 'full',
      behavior: 'palette works from memory; cache writes fail soft',
    },
    {
      capability: 'repair',
      level: 'full',
      behavior: 'repair is compute-only and unaffected by quota',
    },
    {
      capability: 'apply',
      level: 'full',
      behavior: 'apply writes go through the companion, not extension storage',
    },
    {
      capability: 'export',
      level: 'partial',
      behavior: 'export renders, but large saved bundles may fail the byte budget',
    },
    {
      capability: 'attach',
      level: 'partial',
      behavior: 'attachments ledger caps and evicts instead of failing writes',
    },
    {
      capability: 'search',
      level: 'full',
      behavior: 'search reads the existing index; index growth pauses',
    },
    {
      capability: 'status',
      level: 'partial',
      behavior: 'doctor warns at the quota ratio with the forget-data fix',
    },
  ],
  'storage-corrupt': [
    {
      capability: 'paste',
      level: 'partial',
      behavior: 'paste works; unreadable history recovers from the last-good backup or resets',
    },
    {
      capability: 'palette',
      level: 'full',
      behavior: 'palette works; skill cache self-heals from backup or rebuilds',
    },
    {
      capability: 'repair',
      level: 'full',
      behavior: 'repair is compute-only and unaffected',
    },
    {
      capability: 'apply',
      level: 'full',
      behavior: 'apply writes go through the companion, not extension storage',
    },
    {
      capability: 'export',
      level: 'partial',
      behavior: 'export renders; saved settings ride the self-heal fallback',
    },
    {
      capability: 'attach',
      level: 'partial',
      behavior: 'attachment ledger recovers from the last-good backup when one exists',
    },
    {
      capability: 'search',
      level: 'partial',
      behavior: 'search degrades to unindexed results while the index rebuilds',
    },
    {
      capability: 'status',
      level: 'full',
      behavior: 'the heal verdict is published to the resilience snapshot',
    },
  ],
  'adapter-drift': [
    {
      capability: 'paste',
      level: 'partial',
      behavior: 'paste falls back to the generic heuristic attach path',
    },
    {
      capability: 'palette',
      level: 'full',
      behavior: 'palette is DOM-independent',
    },
    {
      capability: 'repair',
      level: 'partial',
      behavior: 'repair switches to conservative heuristics when anchors miss',
    },
    {
      capability: 'apply',
      level: 'full',
      behavior: 'apply is companion-side and unaffected',
    },
    {
      capability: 'export',
      level: 'partial',
      behavior: 'export degrades to the reconstructed (non-authoritative) turns',
    },
    {
      capability: 'attach',
      level: 'full',
      behavior: 'attach works on user-selected files, not page-derived ones',
    },
    {
      capability: 'search',
      level: 'full',
      behavior: 'search runs over local stores',
    },
    {
      capability: 'status',
      level: 'partial',
      behavior: 'the canary reports drift and the adapter health matrix flags the site',
    },
  ],
  'catalog-chunk-failed': [
    {
      capability: 'paste',
      level: 'full',
      behavior: 'paste works; UI strings ride the inline en fallback',
    },
    {
      capability: 'palette',
      level: 'partial',
      behavior: 'palette opens on the en fallback catalog while the locale chunk retries',
    },
    {
      capability: 'repair',
      level: 'full',
      behavior: 'repair works; UI strings ride the en fallback',
    },
    {
      capability: 'apply',
      level: 'full',
      behavior: 'apply works; UI strings ride the en fallback',
    },
    {
      capability: 'export',
      level: 'full',
      behavior: 'export works; UI strings ride the en fallback',
    },
    {
      capability: 'attach',
      level: 'full',
      behavior: 'attach works; UI strings ride the en fallback',
    },
    {
      capability: 'search',
      level: 'full',
      behavior: 'search works; UI strings ride the en fallback',
    },
    {
      capability: 'status',
      level: 'partial',
      behavior: 'the mirror notes the locale chunk failure; retry on next activation',
    },
  ],
}

/** The tested behavior plan for one dependency failure. */
export function degradationPlan(failure: DependencyFailure): readonly DegradationCell[] {
  return DEGRADATION_MATRIX[failure] ?? []
}

/** The degradation level of one capability under one failure (unknown → full). */
export function capabilityLevel(failure: DependencyFailure, capability: string): DegradationLevel {
  const cell = DEGRADATION_MATRIX[failure]?.find((c) => c.capability === capability)
  return cell?.level ?? 'full'
}

export { createBackoffSchedule }
export type { BackoffSchedule } from './backoff.ts'

/* ------------------------------------------------------------------ */
/* Reconnect controller                                                */
/* ------------------------------------------------------------------ */

export type ReconnectState = 'idle' | 'probing' | 'waiting' | 'recovered' | 'given-up'

export interface ReconnectSnapshot {
  state: ReconnectState
  attempts: number
  lastProbeAt: number
  recoveredAt: number | null
}

export interface ReconnectPorts {
  /** One health probe; a resolved `true` is healthy. Throws are failures. */
  probe(): Promise<boolean>
  /** State transitions (also fired for 'probing' before each attempt). */
  onStateChange?(
    state: ReconnectState,
    info: { attempts: number; snapshot: ReconnectSnapshot }
  ): void
  /** State resync after a recovery — called exactly once per recovery. */
  onResync?(): void
  schedule?: BackoffSchedule
  /** Delay scheduler; returns a cancel. Defaults to setTimeout/clearTimeout. */
  timer?(ms: number, cb: () => void): () => void
  now?: () => number
  /** Backoff shape (used when `schedule` is not supplied). */
  baseMs?: number
  factor?: number
  maxMs?: number
  jitterRatio?: number
  rng?: () => number
  /** Give up after this many consecutive failures (default 8). */
  maxAttempts?: number
  /** Steady re-probe interval once healthy (default 30 s). */
  steadyMs?: number
}

export interface ReconnectController {
  start(): void
  stop(): void
  state(): ReconnectState
  attempts(): number
  snapshot(): ReconnectSnapshot
}

const DEFAULT_MAX_ATTEMPTS = 8
const DEFAULT_STEADY_MS = 30_000

/**
 * The auto-reconnect loop (M186 scope: "Auto-reconnect with backoff and
 * state resync"). A failure schedules the next probe at the backoff delay;
 * a success after failures resyncs dependent state once and drops into the
 * steady monitor. Nothing throws: every port error is contained into the
 * state machine (the "no uncaught errors in failure runs" acceptance).
 */
export function createReconnectController(ports: ReconnectPorts): ReconnectController {
  const now = ports.now ?? (() => Date.now())
  const timer =
    ports.timer ??
    ((ms: number, cb: () => void) => {
      const id = setTimeout(cb, ms)
      return () => clearTimeout(id)
    })
  const schedule =
    ports.schedule ??
    createBackoffSchedule({
      baseMs: ports.baseMs ?? 1000,
      factor: ports.factor ?? 2,
      maxMs: ports.maxMs ?? 60_000,
      jitterRatio: ports.jitterRatio ?? 0.1,
      rng: ports.rng,
    })
  const maxAttempts = ports.maxAttempts ?? DEFAULT_MAX_ATTEMPTS
  const steadyMs = ports.steadyMs ?? DEFAULT_STEADY_MS

  let state: ReconnectState = 'idle'
  let attempts = 0
  let lastProbeAt = 0
  let recoveredAt: number | null = null
  let cancelTimer: (() => void) | null = null
  let stopped = true

  function emit(next: ReconnectState, attemptCount: number): void {
    state = next
    const snapshot: ReconnectSnapshot = {
      state: next,
      attempts: attemptCount,
      lastProbeAt,
      recoveredAt,
    }
    try {
      ports.onStateChange?.(next, { attempts: attemptCount, snapshot })
    } catch {
      // Listener faults never break the loop (no uncaught errors).
    }
  }

  function clearTimer(): void {
    if (cancelTimer) {
      cancelTimer()
      cancelTimer = null
    }
  }

  function scheduleNext(ms: number): void {
    clearTimer()
    cancelTimer = timer(ms, () => {
      cancelTimer = null
      void runProbe()
    })
  }

  async function runProbe(): Promise<void> {
    if (stopped) return
    emit('probing', attempts)
    let healthy: boolean
    try {
      healthy = await ports.probe()
    } catch {
      healthy = false // a throwing probe is a failure, never an escape
    }
    if (stopped) return
    lastProbeAt = now()
    if (healthy) {
      const hadFailures = attempts > 0
      attempts = 0
      recoveredAt = now()
      emit('recovered', 0)
      if (hadFailures) {
        try {
          ports.onResync?.()
        } catch {
          // A failing resync must not restart the failure loop.
        }
      }
      scheduleNext(steadyMs)
      return
    }
    attempts += 1
    if (attempts >= maxAttempts) {
      emit('given-up', attempts)
      clearTimer()
      return
    }
    emit('waiting', attempts)
    scheduleNext(schedule.nextDelayMs(attempts))
  }

  return {
    start() {
      stopped = false
      attempts = 0
      clearTimer()
      void runProbe()
    },
    stop() {
      stopped = true
      clearTimer()
      state = 'idle'
    },
    state() {
      return state
    },
    attempts() {
      return attempts
    },
    snapshot(): ReconnectSnapshot {
      return { state, attempts, lastProbeAt, recoveredAt }
    },
  }
}
