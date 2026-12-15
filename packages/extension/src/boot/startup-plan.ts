/**
 * M177 (milestones/M177.md) — Performance deep-dive I: startup and first
 * interaction.
 *
 * M177.md scope line pinned here (quoted verbatim):
 *   "Move work to idle/worker; lazy-init rarely used features." /
 *   "Precompute static data at build time (locale, tokens, regex
 *   compilation)." / "Update budgets and CI gates."
 *
 * Acceptance criteria (quoted verbatim from M177.md §Acceptance criteria):
 *   - "Main-thread time at load ≤ 20 ms (p95, reference laptop)."
 *   - "Time to first palette open ≤ 50 ms."
 *   - "No long tasks (>50 ms) from Vexel at load."
 *
 * Design:
 * - PURE module: no chrome.*, no feature imports, no DOM. boot.ts builds the
 *   ledger and stages the idle phases; the lazy palette chunk marks the
 *   first open through the module-level active-ledger slot. Unit tests drive
 *   everything through injected `now`/`emit`/`schedule` ports, so the
 *   budgets are pinned deterministically in Node.
 * - STARTUP_PHASES is the "precompute static data at build time" deliverable:
 *   the boot schedule is a frozen, build-time-constant table (which phases
 *   exist, their stage and their deadline), not a runtime-assembled plan.
 *   The locale catalogs (lingui-compiled) and the tokens corpus (static TS
 *   data in @vexel/core) were already build-time artifacts; the schedule
 *   closes the remaining runtime-assembled boot seam.
 * - The ledger measures SYNCHRONOUS main-thread spans only: each
 *   begin/end pair brackets sync work, so the awaited settings/adapter
 *   fetches between phases never inflate the load budget (event-loop wait is
 *   not main-thread cost).
 * - The idle stager runs ONE task per idle callback with a deadline guard:
 *   a slice too short to fit the next task reschedules it, so deferred init
 *   cannot stack into a long task (AC 3's structural half; the measured half
 *   is the longtask observer in the M27 page-scenario runner).
 * - Marks/measures use the `vexel-boot:*` namespace (hyphenated — the `vexel:` namespace is reserved for chrome.storage keys, the M20 inventory guard scans those literals) and are what the M27
 *   page-scenario runner (`boot-startup` scenario) reads from the built
 *   extension: `vexel-boot:main-thread` (sum of critical spans) and
 *   `vexel-palette-first-open` (request → ready).
 */

/** The plan-pinned startup budgets (M177.md §Budgets + ROADMAP §9 startup row). */
export interface StartupBudgets {
  /** M177 AC 1: "Main-thread time at load ≤ 20 ms (p95, reference laptop)." */
  readonly mainThreadAtLoadMs: number
  /** M177 AC 2: "Time to first palette open ≤ 50 ms." */
  readonly paletteFirstOpenMs: number
  /** M177 AC 3: "No long tasks (>50 ms) from Vexel at load." */
  readonly maxLongTasksAtLoad: number
}

export const STARTUP_BUDGETS: StartupBudgets = {
  mainThreadAtLoadMs: 20,
  paletteFirstOpenMs: 50,
  maxLongTasksAtLoad: 0,
} as const

/** The task threshold the plan defines as a long task (M177 AC 3 wording). */
export const LONG_TASK_THRESHOLD_MS = 50 as const

export type StartupStage = 'critical' | 'idle'

/** One entry of the frozen build-time boot schedule. */
export interface StartupPhase {
  /** Stable id — the ledger key, the mark suffix and the diagnostics label. */
  readonly id: string
  /** `critical` counts toward the load budget; `idle` runs via the stager. */
  readonly stage: StartupStage
  /** Per-phase guard; a span over its deadline is flagged in the report. */
  readonly deadlineMs: number
}

/**
 * The build-time boot schedule (frozen — see the header note). Ids are the
 * phase names boot.ts brackets:
 * - `services` — FeatureContext services + adapter registration (sync tail;
 *   the awaited origin-grant/chunk fetches sit OUTSIDE the span).
 * - `locale` — initLocaleSync (lingui-compiled catalogs, build-time data).
 * - `surfaces` — the theme + viewport engines (first-paint-critical).
 * - `host` — createFeatureHost over VEXEL_FEATURES.
 * - `preload` — the composer-critical chunk preload hints (M11 pattern).
 * - `boot` — host.boot() (features themselves boot in idle via the M6 host).
 * - `health-mirror`, `page-purge`, `keyboard-inset` — the deferred
 *   rarely-needed init (M5 mirror, M21 legacy purge, M154 inset), moved off
 *   the load path per M177 scope task 2.
 * The critical deadlines sum to the 20 ms load budget — one guard per phase.
 */
export const STARTUP_PHASES: readonly StartupPhase[] = Object.freeze([
  { id: 'services', stage: 'critical', deadlineMs: 3 },
  { id: 'adapter', stage: 'critical', deadlineMs: 2 },
  { id: 'locale', stage: 'critical', deadlineMs: 3 },
  { id: 'surfaces', stage: 'critical', deadlineMs: 5 },
  { id: 'host', stage: 'critical', deadlineMs: 3 },
  { id: 'preload', stage: 'critical', deadlineMs: 2 },
  { id: 'boot', stage: 'critical', deadlineMs: 2 },
  { id: 'health-mirror', stage: 'idle', deadlineMs: 40 },
  { id: 'page-purge', stage: 'idle', deadlineMs: 40 },
  { id: 'keyboard-inset', stage: 'idle', deadlineMs: 40 },
  // M179 (milestones/M179.md): the shared worker pool's token executor
  // pre-spawns in idle ("Worker startup amortized") — the first large
  // count pays dispatch, never the Worker cold start.
  { id: 'worker-warm', stage: 'idle', deadlineMs: 40 },
] as const)

export type NowFn = () => number

/**
 * The emit seam: `mark` for instants (`vexel-boot:start`), `measure` for the
 * runner-readable spans (with the explicit span so the aggregate measures
 * land on the real timeline). Defaults to the platform performance timeline
 * when available (the built extension); tests inject a capture.
 */
export type StartupEmit = (
  kind: 'mark' | 'measure',
  name: string,
  timing?: { readonly start: number; readonly duration: number }
) => void

export interface StartupLedgerPorts {
  /** Deterministic clock (tests); default performance.now. */
  readonly now?: NowFn
  /** Emit sink (tests capture); default performance mark/measure. */
  readonly emit?: StartupEmit
}

export interface StartupPhaseReport {
  readonly id: string
  readonly stage: StartupStage
  readonly durationMs: number
  readonly overDeadline: boolean
}

export interface StartupLongTask {
  readonly startMs: number
  readonly durationMs: number
}

export interface StartupReport {
  /** Sum of CLOSED critical spans — the AC 1 number. */
  readonly mainThreadMs: number
  /** First palette request → ready span, or null when not yet observed. */
  readonly paletteFirstOpenMs: number | null
  /** Long tasks observed at load (fed by the longtask observer). */
  readonly longTasks: readonly StartupLongTask[]
  readonly phases: readonly StartupPhaseReport[]
}

export interface StartupVerdict {
  readonly ok: boolean
  /** Readable failure lines — the same text lands in the scenario report. */
  readonly failures: readonly string[]
}

const defaultNow: NowFn =
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? () => performance.now()
    : () => Date.now()

const defaultEmit: StartupEmit = (kind, name, timing) => {
  try {
    if (kind === 'mark') performance.mark(name)
    else if (timing !== undefined) performance.measure(name, timing)
    else performance.measure(name)
  } catch {
    // A missing timeline is a diagnostics gap, never a boot failure.
  }
}

const MEASURE_MAIN_THREAD = 'vexel-boot:main-thread'
const MEASURE_PALETTE_OPEN = 'vexel-palette-first-open'

/** The ledger: brackets boot phases, records the first palette open. */
export interface StartupLedger {
  beginPhase(id: string): void
  endPhase(id: string): void
  /** The palette trigger's request instant (the `/`/`@` press). */
  markPaletteRequested(): void
  /** The palette menu's attached instant (the mount path in the chunk). */
  markPaletteReady(): void
  /** Fed by the longtask observer; sub-threshold entries are ignored. */
  recordLongTask(task: StartupLongTask): void
  report(): StartupReport
}

interface OpenSpan {
  readonly id: string
  readonly stage: StartupStage
  readonly deadlineMs: number
  readonly start: number
}

export function createStartupLedger(ports: StartupLedgerPorts = {}): StartupLedger {
  const now = ports.now ?? defaultNow
  const emit = ports.emit ?? defaultEmit
  const closed: StartupPhaseReport[] = []
  const open = new Map<string, OpenSpan>()
  const longTasks: StartupLongTask[] = []
  let paletteRequestedAt: number | null = null
  let paletteFirstOpenMs: number | null = null

  emit('mark', 'vexel-boot:start')

  const flush = (span: OpenSpan, end: number): void => {
    open.delete(span.id)
    const durationMs = end - span.start
    closed.push({
      id: span.id,
      stage: span.stage,
      durationMs,
      overDeadline: durationMs > span.deadlineMs,
    })
    emit('measure', 'vexel-boot:phase/' + span.id, { start: span.start, duration: durationMs })
    if (span.stage === 'critical') {
      const total = closed
        .filter((p) => p.stage === 'critical')
        .reduce((sum, p) => sum + p.durationMs, 0)
      // Explicit start+duration keeps the aggregate measure on the timeline
      // even though the critical spans are not contiguous (awaits between).
      emit('measure', MEASURE_MAIN_THREAD, { start: span.start, duration: total })
    }
  }

  return {
    beginPhase(id) {
      const phase = STARTUP_PHASES.find((p) => p.id === id)
      open.set(id, {
        id,
        stage: phase?.stage ?? 'critical',
        deadlineMs: phase?.deadlineMs ?? STARTUP_BUDGETS.mainThreadAtLoadMs,
        start: now(),
      })
    },
    endPhase(id) {
      const span = open.get(id)
      if (span) flush(span, now())
    },
    markPaletteRequested() {
      if (paletteFirstOpenMs !== null) return
      paletteRequestedAt = now()
      emit('mark', 'vexel-palette-open-request')
    },
    markPaletteReady() {
      if (paletteRequestedAt === null || paletteFirstOpenMs !== null) return
      paletteFirstOpenMs = now() - paletteRequestedAt
      emit('measure', MEASURE_PALETTE_OPEN, {
        start: paletteRequestedAt,
        duration: paletteFirstOpenMs,
      })
    },
    recordLongTask(task) {
      if (task.durationMs <= LONG_TASK_THRESHOLD_MS) return
      longTasks.push({ startMs: task.startMs, durationMs: task.durationMs })
    },
    report() {
      const openSpans = [...open.values()].map((span) => ({
        id: span.id,
        stage: span.stage,
        durationMs: now() - span.start,
        overDeadline: now() - span.start > span.deadlineMs,
      }))
      return {
        mainThreadMs: closed
          .filter((p) => p.stage === 'critical')
          .reduce((sum, p) => sum + p.durationMs, 0),
        paletteFirstOpenMs,
        longTasks: [...longTasks],
        phases: [...closed, ...openSpans],
      }
    },
  }
}

/**
 * The verdict math (AC 1-3) — pure, so the unit suite and the M27 page
 * scenario share one evaluator. `paletteFirstOpenMs === null` is not a
 * failure: an interactive session that never opened the palette hasn't
 * exercised AC 2 (the page-scenario runner drives an explicit open).
 */
export function evaluateStartupReport(
  report: StartupReport,
  budgets: StartupBudgets = STARTUP_BUDGETS
): StartupVerdict {
  const failures: string[] = []
  if (report.mainThreadMs > budgets.mainThreadAtLoadMs) {
    failures.push(
      'main-thread at load ' +
        report.mainThreadMs.toFixed(2) +
        'ms > budget ' +
        budgets.mainThreadAtLoadMs +
        'ms (M177 AC 1)'
    )
  }
  if (
    report.paletteFirstOpenMs !== null &&
    report.paletteFirstOpenMs > budgets.paletteFirstOpenMs
  ) {
    failures.push(
      'palette first open ' +
        report.paletteFirstOpenMs.toFixed(2) +
        'ms > budget ' +
        budgets.paletteFirstOpenMs +
        'ms (M177 AC 2)'
    )
  }
  if (report.longTasks.length > budgets.maxLongTasksAtLoad) {
    failures.push(
      'long task(s) at load: ' +
        report.longTasks.length +
        ' > budget ' +
        budgets.maxLongTasksAtLoad +
        ' (M177 AC 3, >' +
        LONG_TASK_THRESHOLD_MS +
        'ms)'
    )
  }
  for (const phase of report.phases) {
    if (phase.overDeadline) {
      failures.push(
        'phase ' + phase.id + ' span ' + phase.durationMs.toFixed(2) + 'ms over its deadline'
      )
    }
  }
  return { ok: failures.length === 0, failures }
}

/** The deadline-shape of requestIdleCallback, without the DOM dependency. */
export type IdleDeadline = { timeRemaining(): number }
export type IdleScheduler = (cb: (deadline: IdleDeadline) => void) => void

export interface IdleStagerPorts {
  /** requestIdleCallback-shaped scheduler (boot.ts passes the M6 ctx seam). */
  readonly schedule: IdleScheduler
  readonly now?: NowFn
  /** Minimum slice required to run a task (default: the 8 ms frame budget). */
  readonly minSliceMs?: number
}

export interface StagedTask {
  readonly id: string
  readonly run: () => void
}

export interface IdleStager {
  /** Queue tasks; each runs in its OWN idle callback (never batched). */
  stage(tasks: readonly StagedTask[]): void
  pendingCount(): number
  /** Drop everything still pending (CONTEXT_INVALIDATED / host dispose). */
  dispose(): void
}

export function createIdleStager(ports: IdleStagerPorts): IdleStager {
  const minSliceMs = ports.minSliceMs ?? 8
  const queue: StagedTask[] = []
  // The stager brackets each task with a ledger phase exactly once per task
  // instance — the same phase id can legitimately be staged more than once
  // over a page's life (reconcile re-stages), so tracking is per-task, not
  // per-id.
  let disposed = false

  const pump = (): void => {
    // ONE outstanding idle callback at a time: every callback runs exactly
    // one task, so deferred init cannot batch into a long task.
    if (disposed || queue.length === 0) return
    ports.schedule((deadline) => {
      if (disposed) return
      const task = queue[0]
      if (task === undefined) return
      // The deadline guard: a slice that cannot fit the next task defers it
      // whole — staged init never runs half-done nor stacks into a long task.
      if (deadline.timeRemaining() < minSliceMs) {
        pump()
        return
      }
      queue.shift()
      const ledger = getActiveStartupLedger()
      ledger?.beginPhase(task.id)
      try {
        task.run()
      } finally {
        ledger?.endPhase(task.id)
        pump()
      }
    })
  }

  return {
    stage(tasks) {
      if (disposed) return
      queue.push(...tasks)
      pump()
    },
    pendingCount() {
      return queue.length
    },
    dispose() {
      disposed = true
      queue.length = 0
    },
  }
}

/**
 * The active-ledger slot: boot.ts registers its ledger; the lazy palette
 * chunk (and any deferred phase) marks through here. Module-scoped because
 * the content script is one module graph per page — no cross-context
 * sharing exists to invalidate.
 */
let activeLedger: StartupLedger | undefined

export function setActiveStartupLedger(ledger: StartupLedger | undefined): void {
  activeLedger = ledger
}

export function getActiveStartupLedger(): StartupLedger | undefined {
  return activeLedger
}
