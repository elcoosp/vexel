import { t } from '@lingui/core/macro'
import { initLocaleSync } from './i18n'
import { onContextInvalidated, rpc } from '@vexel/protocol'
import { initPageTheme } from '@vexel/ui'
import { bindKeyboardInset, initViewport } from './features/viewport'
import { getSettingsController, getSettingsSnapshot, initLiveSettings } from './settings/store'
import { getVexelStores } from './storage/namespaces'
import { createLogger } from './logging/logger'
import { createHealthMirror } from './logging/health'
import { notify } from './features/notify'
import { noteAutomationGesture } from './features/automation-guardrails'
import { createFeatureHost, type FeatureContext } from './features/host'
import { VEXEL_FEATURES } from './features/registry'
import { createAdapterForPage } from './adapters/registry'
import { isCurrentOriginGranted } from './adapters/site-access'
import { createGoogleAiModeAdapter, setActiveAdapter } from './adapters/google-ai-mode/index'
import { animate } from './features/waapi'
import {
  createNetworkActivityTracker,
  setSharedNetworkTracker,
  sharedNetworkIdle,
} from './features/network-idle'
import { purgePageFsDatabases } from './fs-host/page-purge'
import {
  createIdleStager,
  createStartupLedger,
  evaluateStartupReport,
  setActiveStartupLedger,
  type IdleDeadline,
} from './boot/startup-plan'
import {
  createWorkerPool,
  getSharedWorkerPool,
  setSharedWorkerPool,
  type PoolWorkerFactory,
  type PoolWorkerPort,
} from './features/worker-pool'

/**
 * M11 (milestones/M11.md): boot.ts is the AI-Mode boot module — the chunk
 * the M11 content loader (`content.ts`) dynamically imports from
 * `chrome.runtime.getURL('boot.js')` once the page passes the activation
 * gate (an AI Mode conversation; M156/M157 widen the gate to the registry's
 * adapter hosts — gemini.google.com, chatgpt.com). Everything that used to
 * run unconditionally at `document_start` on every Google search page
 * lives here now; the loader runs nothing but the URL gate.
 *
 * The M6 contract still holds: this module builds the FeatureContext
 * services, boots the feature host over the VEXEL_FEATURES registry and
 * owns exactly two runtime concerns — the M5 health mirror and the M2
 * reload notice. Which features run, in which order, behind which kill
 * switches, lives in features/registry.ts and features/host.ts (M6
 * acceptance: "content.ts contains no feature-specific logic" — now
 * enforced against both the loader and this module by
 * test/unit/content-bundle-diet.test.ts).
 */

let reloadNoticeShown = false

function showReloadNotice(): void {
  if (reloadNoticeShown) return
  reloadNoticeShown = true
  const target = document.body || document.documentElement
  if (!target) return
  const notice = document.createElement('div')
  notice.dataset.vexelUi = 'true'
  notice.setAttribute('role', 'status')
  notice.textContent = t`Vexel was updated — reload the page to re-enable it.`
  Object.assign(notice.style, {
    position: 'fixed',
    bottom: '22px',
    right: '22px',
    maxWidth: 'min(420px, calc(100vw - 44px))',
    backgroundColor: 'var(--vx-surface)',
    color: 'var(--vx-on-surface)',
    border: '1px solid ' + 'var(--vx-border)',
    padding: '10px 14px',
    borderRadius: 'var(--vx-radius-pill)',
    fontSize: '12.5px',
    fontWeight: '500',
    fontFamily: 'var(--vx-font-sans)',
    boxShadow: 'var(--vx-shadow-floating)',
    zIndex: '2147483647',
    opacity: '0',
    transform: 'translateY(8px) scale(0.97)',
  })
  target.append(notice)
  animate(notice, { opacity: 1, y: 0, scale: 1 }, { preset: 'enter' })
}

const scheduleBackground = (fn: () => void): void => {
  const sched = (
    globalThis as unknown as {
      scheduler?: { postTask?: (cb: () => void, opts?: { priority?: string }) => void }
    }
  ).scheduler
  if (typeof sched?.postTask === 'function') {
    sched.postTask(fn, { priority: 'background' })
  } else if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(fn, { timeout: 300 })
  } else {
    window.setTimeout(fn, 120)
  }
}

/**
 * M9 (milestones/M9.md) — the real network-activity seam: resource-timing
 * entries (fetch/XHR/beacons arrive as one `resource` channel) tick the
 * shared tracker. Constructed HERE — the platform boot shell — because the
 * M10 guard bans `new PerformanceObserver` inside `src/features/` ("No
 * `setInterval` and no `PerformanceObserver` in feature code"); the tracker
 * itself stays pure over this injected subscription. Absent observer
 * (degenerate environments) → the tracker answers only through explicit
 * marks, which is the abstain-safe direction.
 */
function observeResourceActivity(onActivity: () => void): () => void {
  const Ctor = (
    globalThis as unknown as {
      PerformanceObserver?: new (cb: (list: { getEntries(): unknown[] }) => void) => {
        observe: (opts: { type: string; buffered?: boolean }) => void
        disconnect(): void
      }
    }
  ).PerformanceObserver
  if (!Ctor) return () => undefined
  const observer = new Ctor((list) => {
    if (list.getEntries().length > 0) onActivity()
  })
  try {
    observer.observe({ type: 'resource', buffered: false })
  } catch (error) {
    // An observer type the platform rejects is a degraded signal, not a
    // boot failure — the tracker abstains (context-free catch: the error
    // carries nothing actionable; the tracker simply never ticks).
    void error
    return () => undefined
  }
  return () => observer.disconnect()
}

// M9: install the page tracker before any feature or the adapter runs, so
// the lazy hub factory materializes with the tracker already in place.
setSharedNetworkTracker(createNetworkActivityTracker({ observeActivity: observeResourceActivity }))

/**
 * M177 (milestones/M177.md): the deadline-aware idle scheduler for the
 * startup stager — `scheduler.postTask` carries no idle-deadline shape, so
 * the stager gets the raw requestIdleCallback (timeout 500 ms so deferred
 * init still runs on a busy page) with a timer fallback that reports a full
 * slice. `bindKeyboardInset`-grade work only; the stager guards the slice.
 */
const scheduleStartupIdle = (cb: (deadline: IdleDeadline) => void): void => {
  const ric = (
    globalThis as unknown as {
      requestIdleCallback?: (
        cb: (deadline: IdleDeadline) => void,
        opts?: { timeout: number }
      ) => void
    }
  ).requestIdleCallback
  if (typeof ric === 'function') {
    ric(cb, { timeout: 500 })
  } else {
    window.setTimeout(() => cb({ timeRemaining: () => 16 }), 16)
  }
}

/**
 * M177: the startup ledger + idle stager. The ledger brackets the
 * synchronous boot phases from STARTUP_PHASES (the build-time schedule),
 * emits the `vexel:boot:*` marks/measures the M27 page-scenario runner
 * (`boot-startup`) evaluates against perf-budgets.json, and hands the lazy
 * palette chunk the first-open marks through the module-level slot. The
 * M177 budgets — "Main-thread time at load ≤ 20 ms", "Time to first palette
 * open ≤ 50 ms", "No long tasks (>50 ms) from Vexel at load" — are pinned in
 * boot/startup-plan.ts and mirrored into perf-budgets.json.
 */
const startupLedger = createStartupLedger()
setActiveStartupLedger(startupLedger)
const startupStager = createIdleStager({ schedule: scheduleStartupIdle })

/**
 * M5 (milestones/M5.md): the structured logger + health mirror publish the
 * degraded state for the popup indicator; the logger's level comes from
 * `advanced.debugLogging`.
 */
const logger = createLogger({
  getLevel: () => (getSettingsController().snapshot().advanced.debugLogging ? 'debug' : 'warn'),
})

/**
 * M6 (milestones/M6.md): the FeatureContext services — `settings`, `log`,
 * `rpc`, `adapter`, `scheduler`, `ui`. The `adapter` slot is filled by the
 * site adapter for THIS page (the M156/M157/M158/M159 registry dispatch —
 * gemini, chatgpt, claude, perplexity, AI Mode); until one registers,
 * features fall back to generic DOM behavior.
 */
// M7 (milestones/M7.md): the site adapter is the ONLY code that knows the
// site DOM. It backs the feature `when` predicates (site-scoped activation
// through `ctx.adapter?.detect()`), and the health mirror reads its anchor
// report. M156/M157/M158/M159: the registry picks the adapter from the page
// host — the loader gate only boots hosts the registry knows, so the
// fallback below is a degenerate-environment guard (no window), keeping the
// M7 google-ai-mode default instead of leaving features adapter-less.
// M9 (milestones/M9.md): the adapter's turn-state decision log rides the M5
// logger (debug-level) so false streaming positives are diagnosable from the
// diagnostics bundle.
// M158/M159: the claude/perplexity adapters ride the M11 lazy-chunk pattern
// (registry note), so the dispatch resolves through a promise — the boot
// flow below moves inside one async IIFE and awaits it (awaiting a sync
// adapter is free; the google-ai-mode default stays static so the AI-Mode
// hot path pays no chunk fetch).
void (async () => {
  // M160 (milestones/M160.md): the site-access ledger verdict for THIS
  // origin ("New origins require explicit permission") — only the generic
  // fallback consults it (unknown host + granted → the composer-only
  // heuristic adapter; the known-host table never does, the injection
  // layer already owns whether the page booted at all).
  const originGranted = await isCurrentOriginGranted()
  // M9: the turn-state machine reads "network idle from the observer hub"
  // through this accessor — `sharedNetworkIdle()` routes through the hub's
  // `networkIdle()` once the hub materializes and answers from the same
  // shared tracker before that (both abstain to idle when absent).
  const networkIdle = sharedNetworkIdle
  const adapter =
    (await createAdapterForPage({ logger, originGranted, networkIdle })) ??
    createGoogleAiModeAdapter({ logger, networkIdle })
  // M177: the sync spans below are bracketed against the STARTUP_PHASES
  // build-time schedule; the awaited chunk/settings fetches between spans
  // are event-loop wait, not main-thread cost, and stay outside.
  startupLedger.beginPhase('adapter')
  setActiveAdapter(adapter)
  startupLedger.endPhase('adapter')

  startupLedger.beginPhase('services')
  // M179 (milestones/M179.md): ONE shared worker pool — the executor
  // factory maps executor ids to their worker modules (the M42 token
  // executor first). Features route through the registered pool
  // (getSharedWorkerPool), so worker startup is amortized page-wide and
  // the long-task audit (evaluatePoolRecords) sees every dispatch. A
  // degenerate environment without Workers degrades every task to its
  // caller's main-thread fallback (the M179 fallback scope) instead of
  // failing boot.
  const sharedPoolFactory: PoolWorkerFactory = (executor) => {
    if (executor !== 'token' || typeof Worker === 'undefined') return null
    return new Worker(new URL('./features/token-worker.ts', import.meta.url), {
      type: 'module',
    }) as unknown as PoolWorkerPort
  }
  setSharedWorkerPool(createWorkerPool({ factory: sharedPoolFactory }))
  const ctx: FeatureContext = {
    settings: getSettingsController(),
    log: logger,
    rpc,
    adapter,
    scheduler: scheduleBackground,
    ui: { notify },
  }
  startupLedger.endPhase('services')

  startupLedger.beginPhase('host')
  const host = createFeatureHost({
    features: VEXEL_FEATURES,
    ctx,
    url: () => (typeof window !== 'undefined' ? (window.location?.href ?? '') : ''),
  })
  startupLedger.endPhase('host')

  /**
   * M11: preload hints for the likely-next chunks (M11.md: "Split chunks per
   * feature ... with preload hints for the likely next one"). The composer-
   * critical chunks — the palette dock mounts on the first `/` / `@` press and
   * the repair scanner runs on the first streamed turn — start fetching here,
   * overlapping the fetch with the settings/locale boot work below. The
   * FeatureHost imports the same chunks through features/registry.ts a tick
   * later; the module cache makes the second import free.
   */
  startupLedger.beginPhase('preload')
  void import('./features/palette.ts').catch(() => {
    logger.warn('boot', 'palette chunk preload failed; the registry will retry on boot')
  })
  void import('./features/code-repair.ts').catch(() => {
    logger.warn('boot', 'repair chunk preload failed; the registry will retry on boot')
  })
  startupLedger.endPhase('preload')

  /**
   * M2 (milestones/M2.md): on CONTEXT_INVALIDATED the host disposes every
   * booted feature in reverse order (BUG-23: no orphaned content script) and
   * the M5 health mirror stops mirroring.
   */
  let activeHealthMirror: ReturnType<typeof createHealthMirror> | null = null

  onContextInvalidated(() => {
    host.dispose()
    adapter.dispose()
    startupStager.dispose()
    // M179: the shared pool's workers die with the invalidated context —
    // terminate them explicitly and unregister so no feature routes a task
    // into a dead pool while the reload notice is up.
    getSharedWorkerPool()?.dispose()
    setSharedWorkerPool(undefined)
    if (activeHealthMirror) {
      activeHealthMirror.dispose()
      activeHealthMirror = null
    }
    showReloadNotice()
  })

  if (window === window.top) {
    startupLedger.beginPhase('locale')
    initLocaleSync()
    startupLedger.endPhase('locale')
    // M177: the deferred init (M5 health mirror, M21 legacy purge, M154
    // keyboard inset) leaves the load path — each runs in its OWN idle
    // callback through the deadline-guarded stager, so page load pays
    // neither their cost nor a long task for them. CONTEXT_INVALIDATED
    // disposes the stager above; a page unload needs no hook (idle tasks
    // die with the page).
    startupStager.stage([
      {
        id: 'health-mirror',
        run: () => {
          // M5: publish degraded features + crash counters + the redacted
          // log tail so the popup can show "N features degraded" and copy
          // diagnostics. Deferring by one idle tick cannot strand the
          // popup: it reads the mirrored state whenever it opens.
          activeHealthMirror = createHealthMirror({
            logger,
            guard: host.guard,
            area: getVexelStores().areas.local,
          })
        },
      },
      {
        id: 'page-purge',
        run: () => {
          // M21: one-time purge of the LEGACY page-origin handle databases
          // (the SEC-10 stop-gap store); the live handle now lives in the
          // extension origin (fs-host document). Delete-only, best-effort,
          // never wedges boot.
          void purgePageFsDatabases({
            getFlag: async () => {
              const area = getVexelStores().areas.local
              const raw = (await area.get('vexel:page-fs-purge-done')) as unknown
              return raw === true
            },
            setFlag: async () => {
              await getVexelStores().areas.local.set('vexel:page-fs-purge-done', true)
            },
          })
        },
      },
      {
        id: 'keyboard-inset',
        run: () => bindKeyboardInset(),
      },
      {
        // M179: pre-spawn the shared pool's token executor in idle — the
        // first large count pays dispatch, never the Worker cold start
        // ("Worker startup amortized", M179.md §Acceptance criteria).
        id: 'worker-warm',
        run: () => {
          getSharedWorkerPool()?.warm('token')
        },
      },
    ])
    // M4: the settings snapshot must exist before features read it; the async
    // load applies stored values to subscribers the moment it resolves.
    // M29: theme engine; M154: viewport engine — both re-attribute surfaces
    // before first paint, so they stay on the critical path (M177).
    startupLedger.beginPhase('surfaces')
    initLiveSettings()
    initPageTheme({
      doc: document,
      preference: () => getSettingsSnapshot().general.theme,
      onPreferenceChange: (cb) => getSettingsController().subscribe(() => cb()),
    })
    initViewport()
    startupLedger.endPhase('surfaces')
    startupLedger.beginPhase('boot')
    // M96: the trusted-gesture capture feeds the automation guardrails —
    // a capture-phase listener over the page document so synthetic
    // events (isTrusted === false) never enter the ledger and page-world
    // re-dispatches cannot forge a gesture.
    document.addEventListener('pointerdown', (ev) => noteAutomationGesture(ev), { capture: true })
    document.addEventListener('keydown', (ev) => noteAutomationGesture(ev), { capture: true })
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => host.boot(), { once: true })
    } else {
      host.boot()
    }
    startupLedger.endPhase('boot')
    // M177: the boot verdict rides the M5 logger — a budget breach is a
    // warn-level diagnostic (readable in the M5 diagnostics bundle), never
    // a boot failure.
    const verdict = evaluateStartupReport(startupLedger.report())
    if (!verdict.ok) {
      logger.warn('boot', 'startup budget exceeded: ' + verdict.failures.join('; '))
    }
  }
})()
