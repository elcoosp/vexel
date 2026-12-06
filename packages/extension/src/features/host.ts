/**
 * M6 (milestones/M6.md) — the feature host: registry, lifecycle, kill
 * switches.
 *
 *   "Define `Feature {id, deps, init(ctx): Disposable, when: Predicate}` and
 *   a `FeatureHost` that topologically sorts, boots in idle time and disposes
 *   in reverse order." / "Add `ctx` services: `settings`, `log`, `rpc`,
 *   `adapter`, `scheduler`, `ui`." / "Add `when` predicates (AI-Mode only,
 *   not in iframes, setting enabled) evaluated lazily; SPA navigations
 *   re-evaluate predicates." / "Kill switches: per-feature setting +
 *   `?vexel=off` URL param + popup toggle."
 *
 * Design:
 * - PURE module: no chrome.*, no feature imports. `content.ts` builds the
 *   `FeatureContext` and hands the host the `VEXEL_FEATURES` registry
 *   (features/registry.ts), so content.ts itself contains no feature-specific
 *   logic (M6 acceptance criterion 3).
 * - Error boundaries compose with M5: every init runs behind the injected
 *   `FeatureGuard` (`runInit`), so a throwing init degrades exactly one
 *   feature and the rest still boot. A feature that init-degraded is NOT
 *   retried by `reconcile()` — retrying on every settings write would spam
 *   the crash log; a fresh boot (after `dispose()`) starts over.
 * - Kill switches read ONE dotted settings path per feature
 *   (`killSwitchPath`, default `features.<id>`) so the dedicated switches
 *   that pre-date M6 (`repair.enabled`, `virtualization.enabled`) keep their
 *   identity as the single source of truth — no duplicated boolean.
 * - Reconcile is the live-propagation seam: settings flips, `popstate` and
 *   `navigatesuccess` re-evaluate desired state, disposing (reverse boot
 *   order) what turned off and booting (dependency order) what turned on.
 *   Disabling a feature in settings removes its UI immediately because the
 *   dispose is synchronous.
 * - `?vexel=off` in the page URL is the master kill switch: nothing boots and
 *   everything booted disposes. It re-evaluates on every reconcile, so a SPA
 *   navigation away from a killed URL re-enables the features.
 * - The `adapter` slot is declared here and filled by M7 (adapters/) — the
 *   host never touches the site DOM itself.
 */
import { createFeatureGuard, type FeatureGuard } from '../logging/guard.ts'
import type { VexelLogger } from '../logging/logger.ts'
import type { SettingsController } from '../settings/store.ts'
import type { SiteAdapter } from '../adapters/types.ts'
import type { CatalogData, CatalogName, CatalogRequest } from '@vexel/protocol'
import type { Result, RpcOptions } from '@vexel/protocol'
import type { NotifyFn } from './notify'

/** The exact rpc() entry shape from @vexel/protocol (M2), as a ctx service. */
export type RpcFn = <M extends CatalogName>(
  name: M,
  payload: CatalogRequest<M>,
  opts?: RpcOptions
) => Promise<Result<CatalogData<M>>>

export interface FeatureContext {
  /** The M4 settings controller (snapshot + subscribe are the live seam). */
  settings: Pick<SettingsController, 'snapshot' | 'subscribe'>
  /** The M5 structured logger (level comes from advanced.debugLogging). */
  log: VexelLogger
  /** The M2 typed rpc client (the only module allowed to sendMessage). */
  rpc: RpcFn
  /**
   * The M7 site adapter; undefined means "no adapter registered" — features
   * fall back to generic DOM behavior.
   */
  adapter: SiteAdapter | undefined
  /** Idle-time scheduler (scheduler.postTask / requestIdleCallback / timeout). */
  scheduler(fn: () => void): void
  /** Shared UI services. */
  ui: { notify: NotifyFn }
}

export interface FeatureDefinition {
  /** Stable id — also the guard scope, the diagnostics key and the default
   * kill-switch leaf under `features.`. */
  id: string
  /** Declared dependencies; the host boots them first and disposes dependents
   * when a dependency is disposed (M6: hidden coupling surfaces as deps). */
  deps?: readonly string[]
  /** Init behind the error boundary; return a teardown or nothing. */
  init(ctx: FeatureContext): (() => void) | void
  /** Lazy eligibility predicate, re-evaluated on every reconcile. */
  when?: (ctx: FeatureContext) => boolean
  /** Dotted settings path acting as the kill switch (default `features.<id>`). */
  killSwitchPath?: string
}

export interface FeatureHostPorts {
  features: readonly FeatureDefinition[]
  ctx: FeatureContext
  /** Error-boundary guard; defaults to a guard over ctx.log. */
  guard?: FeatureGuard
  /** Current page href (defaults to window.location); enables `?vexel=off`. */
  url?: () => string | null | undefined
}

export interface FeatureHost {
  /** Schedule the boot through ctx.scheduler (idle time). Idempotent. */
  boot(): void
  /** Boot immediately (tests and hosts that already run idle). */
  bootSync(): void
  /** Re-evaluate kill switches + predicates; boot/dispose the difference. */
  reconcile(): void
  /** Booted feature ids in boot order (deps first). */
  booted(): string[]
  isBooted(id: string): boolean
  /** Degraded (crash-disabled) features — the popup indicator payload. */
  degraded(): string[]
  /** The guard behind every init (the health mirror reads it). */
  readonly guard: FeatureGuard
  /** Dispose everything booted (reverse order) + the host wiring. */
  dispose(): void
}

export function createFeatureHost(ports: FeatureHostPorts): FeatureHost {
  const { ctx } = ports
  const guard = ports.guard ?? createFeatureGuard({ logger: ctx.log })
  const byId = new Map<string, FeatureDefinition>()
  for (const def of ports.features) {
    if (byId.has(def.id)) throw new Error(`duplicate feature id: ${def.id}`)
    byId.set(def.id, def)
  }
  for (const def of ports.features) {
    for (const dep of def.deps ?? []) {
      if (!byId.has(dep)) {
        throw new Error(`feature "${def.id}" depends on unknown feature "${dep}"`)
      }
    }
  }

  // Topological order (deps first), stable for independent features.
  const order: FeatureDefinition[] = []
  const state = new Map<string, 'visiting' | 'done'>()
  const visit = (def: FeatureDefinition): void => {
    const mark = state.get(def.id)
    if (mark === 'done') return
    if (mark === 'visiting') {
      throw new Error(`feature dependency cycle detected at "${def.id}"`)
    }
    state.set(def.id, 'visiting')
    for (const dep of def.deps ?? []) visit(byId.get(dep) as FeatureDefinition)
    state.set(def.id, 'done')
    order.push(def)
  }
  for (const def of ports.features) visit(def)

  // Boot order = insertion order into `disposers`; dispose iterates reversed.
  const disposers = new Map<string, (() => void) | undefined>()
  let bootedOnce = false
  let disposed = false
  let unsubscribeSettings: (() => void) | null = null
  let navigationWired = false
  const onNavigate = (): void => reconcile()

  function currentHref(): string {
    const explicit = ports.url?.()
    if (explicit !== undefined && explicit !== null) return explicit
    if (typeof window !== 'undefined') return window.location?.href ?? ''
    return ''
  }

  function masterOff(): boolean {
    const href = currentHref()
    if (!href) return false
    try {
      return new URL(href).searchParams.get('vexel') === 'off'
    } catch {
      return false
    }
  }

  function enabledBySwitch(def: FeatureDefinition): boolean {
    const path = def.killSwitchPath ?? `features.${def.id}`
    let node: unknown = ctx.settings.snapshot()
    for (const part of path.split('.')) {
      if (!node || typeof node !== 'object') return true
      node = (node as Record<string, unknown>)[part]
    }
    // Absent leaf = enabled (forward compatibility with older stored docs).
    return node !== false
  }

  function whenOk(def: FeatureDefinition): boolean {
    if (!def.when) return true
    try {
      return def.when(ctx)
    } catch {
      // A broken predicate must never wedge the boot: treat as ineligible.
      return false
    }
  }

  function desired(def: FeatureDefinition): boolean {
    if (disposed || masterOff()) return false
    if (!enabledBySwitch(def)) return false
    if (!whenOk(def)) return false
    // Deps are desired transitively: disposing a dependency disposes its
    // dependents in the same reconcile pass, even mid-dispose (the dep is
    // still in `disposers` while the reverse iteration runs).
    for (const dep of def.deps ?? []) {
      const depDef = byId.get(dep)
      if (!depDef || !desired(depDef)) return false
    }
    return true
  }

  function bootOne(def: FeatureDefinition): void {
    const dispose = guard.runInit(def.id, () => def.init(ctx))
    if (guard.isDegraded(def.id)) return
    disposers.set(def.id, dispose)
  }

  function unboot(id: string): void {
    const dispose = disposers.get(id)
    disposers.delete(id)
    if (!dispose) return
    try {
      dispose()
    } catch {
      // Teardown of one feature must never block the others (M2 contract).
      ctx.log.warn(id, 'dispose threw; continuing teardown')
    }
  }

  function reconcile(): void {
    if (disposed) return
    // Dispose pass first (reverse boot order): dependents go before their
    // dependencies, matching the boot order.
    for (const id of Array.from(disposers.keys()).reverse()) {
      const def = byId.get(id)
      if (def && !desired(def)) unboot(id)
    }
    // Boot pass (dependency order): a dep boots before its dependents. A
    // dependent also requires its deps actually booted right now — a
    // degraded (crash-disabled) dep keeps its dependents from booting.
    for (const def of order) {
      if (disposers.has(def.id)) continue
      if (guard.isDegraded(def.id)) continue
      if (!desired(def)) continue
      if (!(def.deps ?? []).every((dep) => disposers.has(dep))) continue
      bootOne(def)
    }
  }

  const host: FeatureHost = {
    boot() {
      if (bootedOnce || disposed) return
      bootedOnce = true
      ctx.scheduler(() => {
        if (disposed) return
        wireHostEvents()
        reconcile()
      })
    },
    bootSync() {
      if (bootedOnce || disposed) return
      bootedOnce = true
      wireHostEvents()
      reconcile()
    },
    reconcile,
    booted() {
      return Array.from(disposers.keys())
    },
    isBooted(id) {
      return disposers.has(id)
    },
    degraded() {
      return guard.degraded()
    },
    guard,
    dispose() {
      if (disposed) return
      disposed = true
      if (unsubscribeSettings) {
        unsubscribeSettings()
        unsubscribeSettings = null
      }
      if (navigationWired) {
        navigationWired = false
        if (typeof window !== 'undefined') {
          window.removeEventListener('popstate', onNavigate)
          const nav = (window as unknown as { navigation?: EventTarget }).navigation
          nav?.removeEventListener('navigatesuccess', onNavigate)
        }
      }
      for (const id of Array.from(disposers.keys()).reverse()) unboot(id)
    },
  }

  function wireHostEvents(): void {
    if (navigationWired || disposed) return
    navigationWired = true
    // SPA navigations re-evaluate the `when` predicates (M6 scope). No
    // window in non-DOM runtimes (unit tests, examples): the subscription
    // below still reconciles kill switches.
    if (typeof window !== 'undefined') {
      window.addEventListener('popstate', onNavigate)
      const nav = (window as unknown as { navigation?: EventTarget }).navigation
      nav?.addEventListener('navigatesuccess', onNavigate)
    }
    // Settings flips (popup toggle, options page, managed policy) reconcile.
    unsubscribeSettings = ctx.settings.subscribe(() => reconcile())
  }

  return host
}
