/**
 * M199 (milestones/M199.md) — the release-candidate soak: "72 h soak with
 * diagnostics review."
 *
 * The soak runs the REAL extension wiring — `createVexelStores` (the M3
 * aggregate every context boots through), `createSettingsController` (the
 * M4 controller the options page and popup use), `defineResilientStore`
 * (the M186 backup mirror) and the M5 diagnostics bundle — through a
 * deterministic session clock: `hours × ticksPerHour` ticks of session
 * work (settings patches, recent-file churn, the corruption → heal drill)
 * with a diagnostics review every `epochHours`. CI runs the accelerated
 * clock (a tick costs microseconds, the 72 h window completes in
 * milliseconds); the wall-clock variant is the external sign-off row
 * (SOAK_WALL_CLOCK_SIGNOFF) — surfaced, never simulated.
 *
 * Detectors (M199 acceptance criteria, quoted verbatim):
 * - "No crash-loop or data-loss in soak/dogfood."
 *   - crash-loop: the same crash id present in ≥ 3 consecutive review
 *     epochs (the injected-crash control proves the detector fires).
 *   - data-loss: a written recent-file list that does not read back
 *     byte-identical after the corruption → heal round (the sabotaged-
 *     mirror control proves the detector fires).
 *
 * The diagnostics review leg re-uses the M5 invariants under sustained
 * load: the bridge section stays dropped (pairing state never leaves the
 * device) and the `/home/vexel-canary/...` path canary is purged from the
 * serialized bundle in every epoch.
 */
import {
  buildDiagnosticsBundle,
  serializeDiagnostics,
} from '../../../extension/src/logging/diagnostics.ts'
import { createLogger } from '../../../extension/src/logging/logger.ts'
import { createVexelStores } from '../../../extension/src/storage/namespaces.ts'
import {
  defineResilientStore,
  RESILIENT_BACKUP_SUFFIX,
} from '../../../extension/src/storage/resilient-store.ts'
import { memoryAreaPort, type StorageAreaLike } from '../../../extension/src/storage/store.ts'
import { createSettingsController } from '../../../extension/src/settings/store.ts'

/** The plan-pinned soak window: "72 h soak with diagnostics review." */
export const RC_SOAK_HOURS = 72 as const

/** Diagnostics review cadence: one M5 bundle review every 12 session-hours. */
export const RC_SOAK_EPOCH_HOURS = 12 as const

/** Session-work ticks per simulated hour (the accelerated clock's rate). */
export const RC_SOAK_TICKS_PER_HOUR = 4 as const

/** A crash id present in ≥ 3 consecutive epochs is a crash-loop. */
const CRASH_LOOP_STREAK = 3 as const

/** The path canary planted in the log ring (the M5 acceptance canary). */
const PATH_CANARY = '/home/vexel-canary/secret.txt'

export interface RcSoakOptions {
  /** Simulated session length (default 72 — the plan's window). */
  readonly hours?: number
  /** Diagnostics review cadence in session-hours (default 12). */
  readonly epochHours?: number
  /** Session-work ticks per simulated hour (default 4). */
  readonly ticksPerHour?: number
  /** Version recorded in the reviewed diagnostics bundles. */
  readonly version?: string
  /**
   * The planted-crash control: return a crash id to record (and log
   * through the real logger) on a tick, or null for a clean tick. The
   * green soak passes null; the crash-loop control returns a constant.
   */
  readonly crashInjector?: (tick: number) => string | null
  /**
   * The planted data-loss control: corrupt BOTH the primary envelope and
   * the M186 backup mirror at every tick, so the heal degrades to the
   * fallback and the read-back diverges from what was written.
   */
  readonly sabotageMirror?: boolean
}

/** One diagnostics review: the M5 invariants re-checked under load. */
export interface SoakEpoch {
  readonly hour: number
  readonly ticks: number
  readonly crashCounts: Record<string, number>
  readonly bridgeSectionDropped: boolean
  readonly pathCanarySurvived: boolean
  readonly logEntries: number
  /** Read-back mismatch after this epoch's corruption → heal round. */
  readonly dataLoss: boolean
  /** The distinct M186 heal verdicts observed during this epoch window. */
  readonly healVerdicts: readonly string[]
}

export interface RcSoakReport {
  readonly hours: number
  readonly epochHours: number
  readonly ticks: number
  readonly epochs: readonly SoakEpoch[]
  readonly diagnosticsReviewed: number
  readonly crashLoopDetected: boolean
  readonly crashLoopDetail: string | null
  readonly dataLossDetected: boolean
  readonly passed: boolean
  readonly failureDetail: string | null
}

/**
 * A chrome-shaped `StorageAreaLike` over a dump object — the shape
 * `createVexelStores` expects (the M64 drill's fixture). Reads and writes
 * mutate the caller's dump so the soak can corrupt the primary (and, for
 * the data-loss control, the mirror) on purpose.
 */
function chromeLikeAreaFromDump(dump: Record<string, unknown>): StorageAreaLike {
  return {
    get(keys, cb) {
      const names = Array.isArray(keys) ? keys : keys === null ? Object.keys(dump) : [keys]
      const items: Record<string, unknown> = {}
      for (const name of names) if (name in dump) items[name] = dump[name]
      cb(items)
    },
    set(items, cb) {
      Object.assign(dump, items)
      cb?.()
    },
    remove(keys, cb) {
      for (const name of Array.isArray(keys) ? keys : [keys]) delete dump[name]
      cb?.()
    },
  }
}

/**
 * Flush the resilient store's floating best-effort mirror. The soak's
 * chrome-shaped areas resolve their callbacks synchronously, so the
 * mirror's promise chain is pure microtasks — three `await` hops drain
 * it deterministically (a timer hop would cost a macrotask per tick and
 * multiply the 288-tick window's wall-clock for no extra guarantee).
 */
async function settle(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

/**
 * Run the release-candidate soak. Deterministic: the session clock is
 * derived from the tick index, never from `Date.now`, so two runs are
 * byte-identical.
 */
export async function runReleaseCandidateSoak(options: RcSoakOptions = {}): Promise<RcSoakReport> {
  const hours = options.hours ?? RC_SOAK_HOURS
  const epochHours = options.epochHours ?? RC_SOAK_EPOCH_HOURS
  const ticksPerHour = options.ticksPerHour ?? RC_SOAK_TICKS_PER_HOUR
  const version = options.version ?? 'rc-soak'

  const dump: Record<string, unknown> = {}
  const stores = createVexelStores({ local: chromeLikeAreaFromDump(dump) })
  const resilient = defineResilientStore(stores.recents.recentFiles, {
    area: stores.areas.local,
  })
  const controller = createSettingsController({ area: memoryAreaPort() })
  await controller.ready()

  const now = (tick: number) => Math.round((tick / ticksPerHour) * 3_600_000)
  const logger = createLogger({
    getLevel: () => 'info',
    now: () => now(currentTick),
    sink: () => {},
  })

  const crashes: Record<string, number> = {}
  const streaks = new Map<string, number>()
  const epochs: SoakEpoch[] = []
  let currentTick = 0
  let crashLoopDetail: string | null = null
  let dataLossDetected = false
  let dataLossDetail: string | null = null
  let diagnosticsFailure: string | null = null
  let tickFailure: string | null = null
  let epochVerdicts: string[] = []
  let epochCursor = 0

  const totalTicks = hours * ticksPerHour
  for (let tick = 0; tick < totalTicks && tickFailure === null; tick++) {
    currentTick = tick
    const hour = tick / ticksPerHour

    // Session work: the settings patch schedule (deterministic parity) and
    // the recent-file churn, both through the real controller/store.
    const parity = tick % 2 === 0
    const patched = await controller.applyPatch({
      repair: { autoFormat: parity },
      features: { paste: !parity },
    })
    if (!patched.ok) {
      tickFailure = `tick ${tick}: settings patch rejected (${patched.issues
        .map((i) => i.path)
        .join(', ')})`
      break
    }

    const entries = Array.from({ length: 3 }, (_, i) => ({
      name: `file-${tick}-${i}.ts`,
      relPath: `src/file-${tick}-${i}.ts`,
      isDir: false,
    }))
    const written = await resilient.set(entries)
    if (!written.ok) {
      tickFailure = `tick ${tick}: recent-file write failed (${written.code})`
      break
    }
    await settle()

    // The corruption → heal drill: the newer release wrote an envelope the
    // rolled-back store cannot read; the mirror must answer. In sabotage
    // mode the mirror itself is corrupted with a future-version envelope
    // too — a shape every parser refuses (the legacy-plaintext shape would
    // MIGRATE and heal, which would hide the data loss) — so the heal
    // degrades to the fallback: the planted data-loss the detector catches.
    dump[resilient.def.key] = { __vexelStore: 1, version: 99, updatedAt: 0, data: [] }
    if (options.sabotageMirror === true) {
      dump[resilient.def.key + RESILIENT_BACKUP_SUFFIX] = {
        __vexelStore: 1,
        version: 99,
        updatedAt: 0,
        data: [],
      }
    }
    const healed = await resilient.get()
    if (!healed.ok) {
      tickFailure = `tick ${tick}: heal read failed (${healed.code})`
      break
    }
    const verdicts = new Set<string>(epochVerdicts)
    verdicts.add(resilient.healVerdict())
    epochVerdicts = [...verdicts].sort()
    const dataLoss = JSON.stringify(healed.value) !== JSON.stringify(entries)
    if (dataLoss && !dataLossDetected) {
      dataLossDetected = true
      dataLossDetail = `data-loss at hour ${hour}: read-back diverged from the written entries (heal verdict ${resilient.healVerdict()})`
    }

    // The planted-crash control: record through the real logger + counters.
    const crashId = options.crashInjector?.(tick) ?? null
    if (crashId !== null) {
      crashes[crashId] = (crashes[crashId] ?? 0) + 1
      logger.error('rc-soak', `planted crash ${crashId}`, { crashId })
    }
    logger.info('rc-soak', `session tick ${tick} canary ${PATH_CANARY} in path`, undefined)

    // The diagnostics review: a baseline at hour 0, then one bundle per
    // epoch boundary — 0, 12, ..., 72 session-hours over the plan window.
    const epochBoundary = (tick + 1) % (epochHours * ticksPerHour) === 0
    const finalTick = tick === totalTicks - 1
    if (tick === 0 || epochBoundary || finalTick) {
      const reviewHour = tick === 0 ? 0 : finalTick ? hours : (tick + 1) / ticksPerHour
      epochCursor++
      const effective = await controller.getEffective()
      const bundle = buildDiagnosticsBundle({
        version,
        userAgent: 'vexel-rc-soak (deterministic session clock)',
        settings: effective,
        degraded: [],
        crashCounts: { ...crashes },
        logs: logger.dump(200),
        now: () => now(currentTick),
      })
      const serialized = serializeDiagnostics(bundle)
      const bridgeSectionDropped = !Object.hasOwn(bundle.settings, 'bridge')
      const pathCanarySurvived = serialized.includes('vexel-canary')
      if (!bridgeSectionDropped || pathCanarySurvived) {
        diagnosticsFailure = `diagnostics review at hour ${hour}: ${
          !bridgeSectionDropped ? 'bridge section leaked; ' : ''
        }${pathCanarySurvived ? 'path canary survived; ' : ''}`.trimEnd()
      }
      // Crash-loop: the same id present in ≥ 3 consecutive epochs.
      for (const [id, streak] of streaks) {
        const next = Object.hasOwn(crashes, id) && crashes[id] > 0 ? streak + 1 : 0
        streaks.set(id, next)
        if (next >= CRASH_LOOP_STREAK && crashLoopDetail === null) {
          crashLoopDetail = `crash-loop: ${id} recurred across ${next} consecutive epochs`
        }
      }
      for (const id of Object.keys(crashes)) {
        if (!streaks.has(id)) streaks.set(id, 1)
      }
      epochs.push({
        hour: reviewHour,
        ticks: tick + 1,
        crashCounts: { ...crashes },
        bridgeSectionDropped,
        pathCanarySurvived,
        logEntries: bundle.logs.length,
        dataLoss,
        healVerdicts: [...epochVerdicts],
      })
      epochVerdicts = []
    }
  }

  const failureDetail =
    tickFailure ?? dataLossDetail ?? crashLoopDetail ?? diagnosticsFailure ?? null

  return {
    hours,
    epochHours,
    ticks: Math.min(currentTick + 1, totalTicks),
    epochs,
    diagnosticsReviewed: epochs.length,
    crashLoopDetected: crashLoopDetail !== null,
    crashLoopDetail,
    dataLossDetected,
    passed:
      tickFailure === null &&
      !dataLossDetected &&
      crashLoopDetail === null &&
      diagnosticsFailure === null,
    failureDetail,
  }
}
