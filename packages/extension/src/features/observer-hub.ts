/**
 * M10 (milestones/M10.md) — the observer hub: one MutationObserver, dirty
 * roots, no polling.
 *
 *   "Implement `ObserverHub.subscribe({roots, filter, priority}, cb)` using
 *    one `MutationObserver` on the conversation root with
 *    childList/subtree/characterData and attribute filter; coalesce per
 *    animation frame; deliver `Set<Element>` of dirty turn roots."
 *   "Priority lanes: `user-visible` (rAF), `idle` (scheduler.postTask
 *    background with fallback), `lazy` (visibility-gated)."
 *   "Pause everything when `document.hidden`; resume with one catch-up
 *    pass."
 *   "Treat Google's custom events as optional hints only (accelerators),
 *    never as the sole trigger."
 *   "Add counters (observer callbacks/s, dirty set size, time per callback)
 *    to the perf lab hooks."
 *
 * Design:
 * - PURE module over injected ports (observer ctor, frame scheduler, idle
 *   scheduler, visibility) — the unit suite drives it deterministically
 *   with fakes; the DOM suite drives the real observer. `resolveRoot` is
 *   INJECTED site knowledge: the hub stays site-agnostic (the adapter's
 *   turn-root resolver is wired in content.ts), the hub is the scheduler.
 * - ONE MutationObserver over the conversation body. Vexel's own
 *   `data-vexel-*` attribute writes are filtered out — features never
 *   schedule themselves. When the last subscription leaves, the observer
 *   disconnects: an idle page costs 0 callbacks/s (the M10 budget).
 * - Dirty-root mapping: each mutation record maps to the resolved root of
 *   its target (fallback: the mutated element itself), deduped into a Set
 *   coalesced per animation frame, then delivered per lane:
 *   `user-visible` at the next frame; `idle` via the idle scheduler
 *   (scheduler.postTask background / setTimeout fallback); `lazy` only
 *   while the page is visible.
 * - Hidden page: mutations accumulate, nothing delivers; `resume()` (wired
 *   to visibilitychange) delivers ONE catch-up pass with the accumulated
 *   roots.
 * - `hint()` is an accelerator only: it pulls the next delivery into the
 *   current frame batch. With no pending mutations it is a no-op — the
 *   observer remains the sole source of dirty roots.
 * - `stats()` is the perf-lab hook payload: observer callbacks, deliveries,
 *   dirty-set peak, per-delivery wall time.
 */
import { AI_MODE_ANCHORS as A } from '../adapters/google-ai-mode/selectors.ts'
import {
  getSharedNetworkTracker,
  setNetworkIdleHubSource,
  type NetworkActivityTracker,
} from './network-idle.ts'

export type ObserverLane = 'user-visible' | 'idle' | 'lazy'

export interface HubSubscription {
  /** Delivery lane (M10: user-visible | idle | lazy). */
  priority: ObserverLane
  /** Restrict deliveries to these roots (a dirty root must be one of them). */
  roots?: Iterable<Element>
  /** Diagnostics label for the perf counters. */
  label?: string
}

export interface HubStats {
  /** MutationObserver callback invocations since hub creation. */
  observerCallbacks: number
  /** Deliveries to any subscriber since hub creation. */
  deliveries: number
  /** Largest dirty-root set size delivered (or pending). */
  dirtyMax: number
  /** Wall time of the most recent delivery fan-out (ms). */
  lastDeliveryMs: number
  /** Accelerator hints received. */
  hints: number
}

export interface ObserverHubPorts {
  doc: Document
  /**
   * Site knowledge: map a mutated node to its dirty root (the adapter's
   * turn resolver in production). Missing → the mutated element itself.
   */
  resolveRoot?: (node: Node) => Element | null
  observerCtor?: typeof MutationObserver
  requestFrame?: (cb: () => void) => unknown
  cancelFrame?: (handle: unknown) => void
  /** scheduler.postTask('background') or a setTimeout fallback. */
  scheduleIdle?: (cb: () => void) => unknown
  cancelIdle?: (handle: unknown) => void
  isVisible?: () => boolean
  /**
   * M9 — the page network tracker (boot installs the shared one over the
   * real resource-timing seam). Absent → `networkIdle()` abstains to true.
   */
  network?: NetworkActivityTracker
}

export interface ObserverHub {
  subscribe(sub: HubSubscription, cb: (dirty: Set<Element>) => void): () => void
  /** Accelerator: Google custom events (aimRenderComplete…) route here. */
  hint(): void
  /** visibilitychange → hidden: pause deliveries (mutations accumulate). */
  pause(): void
  /** visibilitychange → visible: one catch-up pass, then normal delivery. */
  resume(): void
  /**
   * M9 — "network idle from the observer hub": the page's network-activity
   * signal for the turn-state machine. Absent tracker → true (a missing
   * signal never fabricates streaming evidence).
   */
  networkIdle(): boolean
  stats(): HubStats
  dispose(): void
}

interface Subscriber {
  priority: ObserverLane
  roots: Set<Element> | null
  cb: (dirty: Set<Element>) => void
}

function defaultFrameScheduler(): {
  requestFrame: (cb: () => void) => unknown
  cancelFrame: (handle: unknown) => void
} {
  const raf =
    typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame
      : (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0)
  return {
    requestFrame: (cb: () => void) => raf(() => cb()),
    cancelFrame: (handle) => cancelAnimationFrame?.(handle as number),
  }
}

function defaultIdleScheduler(): {
  scheduleIdle: (cb: () => void) => unknown
  cancelIdle: (handle: unknown) => void
} {
  const scheduler = (
    globalThis as unknown as {
      scheduler?: { postTask: (cb: () => void, opts?: { priority?: string }) => Promise<unknown> }
    }
  ).scheduler
  if (scheduler?.postTask) {
    return {
      scheduleIdle: (cb) => void scheduler.postTask(cb, { priority: 'background' }),
      cancelIdle: () => undefined,
    }
  }
  return {
    scheduleIdle: (cb) => setTimeout(cb, 0),
    cancelIdle: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  }
}

export function createObserverHub(ports: ObserverHubPorts): ObserverHub {
  const doc = ports.doc
  // ELEMENT_NODE without a global Element (node env, fakes).
  const isElement = (node: Node): boolean => node.nodeType === 1
  const resolveRoot =
    ports.resolveRoot ?? ((node: Node) => (isElement(node) ? (node as unknown as Element) : null))
  // Dirty-root resolution walks ancestors (the adapter's closest() turn
  // lookup) — during streaming the same elements mutate dozens of times
  // per second, so cache the verdict per element. Turn roots are stable
  // for an element's lifetime in place (nodes append inside their turn,
  // they do not migrate across turns); a cached root that has since been
  // disconnected is re-resolved rather than trusted. The WeakMap key
  // dies with the element, so detached subtrees cost no memory.
  const rootCache = new WeakMap<Element, Element | null>()
  const resolveCached = (node: Node): Element | null => {
    const keyEl = isElement(node)
      ? (node as unknown as Element)
      : (((node as Node & { parentElement?: Element | null }).parentElement ??
          node) as unknown as Element)
    if (rootCache.has(keyEl)) {
      const cached = rootCache.get(keyEl) ?? null
      if (cached === null || cached.isConnected !== false) return cached
    }
    const root = resolveRoot(node)
    rootCache.set(keyEl, root)
    return root
  }
  const requestFrame = ports.requestFrame ?? defaultFrameScheduler().requestFrame
  const cancelFrame = ports.cancelFrame ?? defaultFrameScheduler().cancelFrame
  const scheduleIdle = ports.scheduleIdle ?? defaultIdleScheduler().scheduleIdle
  const cancelIdle = ports.cancelIdle ?? defaultIdleScheduler().cancelIdle
  const isVisible =
    ports.isVisible ??
    (() => doc.visibilityState === 'visible' || doc.visibilityState === undefined)

  const subscribers = new Set<Subscriber>()
  const stats: HubStats = {
    observerCallbacks: 0,
    deliveries: 0,
    dirtyMax: 0,
    lastDeliveryMs: 0,
    hints: 0,
  }

  let frameHandle: unknown = null
  const idleJobs = new Map<unknown, Batch>()
  let frameBatch: Batch | null = null
  let hintPending = false
  let paused = false
  let disposed = false
  let observer: MutationObserver | null = null

  interface Batch {
    roots: Set<Element>
    /** Still queued for the idle lane (drained by a hint → skip the job). */
    idlePending: boolean
  }

  function observeIfNeeded(): void {
    if (disposed || observer || !doc.body || subscribers.size === 0) return
    const ObserverCtor =
      ports.observerCtor ??
      (typeof MutationObserver !== 'undefined'
        ? MutationObserver
        : (doc.defaultView as unknown as { MutationObserver?: typeof MutationObserver } | null)
            ?.MutationObserver)
    if (!ObserverCtor) return
    observer = new ObserverCtor((records) => {
      stats.observerCallbacks++
      ingest(records)
    })
    // One observer, one target: childList/subtree/characterData plus
    // attributes (host completion markers flip via attribute writes).
    observer.observe(doc.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    })
  }

  function disconnectIfIdle(): void {
    if (subscribers.size > 0 || frameBatch || idleJobs.size > 0) return
    observer?.disconnect()
    observer = null
  }

  function ingest(records: MutationRecord[]): void {
    if (disposed) return
    let added = false
    for (const record of records) {
      // Attribute filter (Vexel-side): our own bookkeeping attributes never
      // schedule work — features must not loop through the hub.
      if (record.attributeName?.startsWith('data-vexel')) continue
      // Resolve from the record's moved nodes first (their enclosing root
      // is the real dirty root), falling back to the record target for
      // attribute/characterData flips. linkedom-style implementations
      // report the observed node as `target`, so the moved nodes are the
      // reliable signal in every environment.
      const consider = (node: Node): void => {
        const root = resolveCached(node)
        const candidate =
          root ??
          (isElement(node)
            ? (node as unknown as Element)
            : isElement(record.target)
              ? (record.target as unknown as Element)
              : null)
        if (candidate) {
          if (!frameBatch) frameBatch = { roots: new Set(), idlePending: false }
          frameBatch.roots.add(candidate)
          added = true
        }
      }
      let sawMoved = false
      for (const node of record.addedNodes ?? []) {
        sawMoved = true
        consider(node)
      }
      for (const node of record.removedNodes ?? []) {
        sawMoved = true
        consider(node)
      }
      if (!sawMoved) consider(record.target)
    }
    if (!added || !frameBatch) return
    stats.dirtyMax = Math.max(stats.dirtyMax, frameBatch.roots.size)
    scheduleFlush()
  }

  function scheduleFlush(): void {
    if (disposed || frameHandle !== null) return
    frameHandle = requestFrame(() => {
      frameHandle = null
      // A hint promotes the batch (idle lane delivers at the frame).
      flushFrame(hintPending)
    })
  }

  function deliver(subs: Subscriber[], roots: Set<Element>): void {
    if (subs.length === 0) return
    const start = performance.now()
    for (const sub of subs) {
      if (sub.roots) {
        const scoped = new Set<Element>()
        for (const el of roots) if (sub.roots.has(el)) scoped.add(el)
        if (scoped.size === 0) continue
        sub.cb(scoped)
      } else {
        sub.cb(new Set(roots))
      }
    }
    stats.deliveries++
    stats.lastDeliveryMs = performance.now() - start
  }

  function laneSubs(priority: ObserverLane): Subscriber[] {
    return [...subscribers].filter((s) => s.priority === priority)
  }

  /** Hidden pages keep the batch: resume() delivers the catch-up pass. */
  function hiddenOrPaused(): boolean {
    if (paused) return true
    if (!isVisible()) {
      paused = true
      return true
    }
    return false
  }

  function flushFrame(promote: boolean): void {
    if (disposed) return
    // Hidden pages keep the batch AND the promotion flag: resume()
    // delivers the catch-up pass with the same lane promotion.
    if (hiddenOrPaused()) return
    const batch = frameBatch
    frameBatch = null
    hintPending = false
    const visible = [...laneSubs('user-visible'), ...laneSubs('lazy')]
    const idle = laneSubs('idle')
    if (batch && visible.length > 0) deliver(visible, batch.roots)
    if (batch && idle.length > 0) {
      if (promote) {
        deliver(idle, batch.roots)
      } else {
        batch.idlePending = true
        const handle = scheduleIdle(() => {
          idleJobs.delete(handle)
          if (batch.idlePending && !disposed) deliver(idle, batch.roots)
          disconnectIfIdle()
        })
        idleJobs.set(handle, batch)
      }
    }
    disconnectIfIdle()
  }

  function connect(): void {
    observeIfNeeded()
  }

  connect()

  return {
    subscribe(sub: HubSubscription, cb: (dirty: Set<Element>) => void): () => void {
      if (disposed) return () => undefined
      const subscriber: Subscriber = {
        priority: sub.priority,
        roots: sub.roots ? new Set(sub.roots) : null,
        cb,
      }
      subscribers.add(subscriber)
      connect()
      return () => {
        subscribers.delete(subscriber)
        disconnectIfIdle()
      }
    },

    hint(): void {
      if (disposed) return
      stats.hints++
      // Accelerator only: with no pending mutations this is a no-op (the
      // observer is the sole source of dirty roots — never the events).
      if (!frameBatch && idleJobs.size === 0) return
      // Pull idle-pending batches into the next frame delivery.
      for (const [handle, batch] of idleJobs) {
        cancelIdle(handle)
        batch.idlePending = false
        if (!frameBatch) frameBatch = batch
        else for (const el of batch.roots) frameBatch.roots.add(el)
      }
      idleJobs.clear()
      hintPending = true
      scheduleFlush()
    },

    pause(): void {
      paused = true
    },

    resume(): void {
      if (disposed) return
      const wasPaused = paused
      paused = false
      // One catch-up pass with everything accumulated while hidden.
      if (wasPaused) flushFrame(hintPending)
    },

    networkIdle(): boolean {
      // M9 — the observation point delegates to the ports-injected tracker;
      // absent → true (a missing signal never fabricates streaming evidence).
      return ports.network?.isIdle() ?? true
    },

    stats(): HubStats {
      return { ...stats }
    },

    dispose(): void {
      disposed = true
      if (frameHandle !== null) cancelFrame(frameHandle)
      for (const handle of idleJobs.keys()) cancelIdle(handle)
      idleJobs.clear()
      frameHandle = null
      observer?.disconnect()
      observer = null
      subscribers.clear()
      frameBatch = null
    },
  }
}

// ---------------------------------------------------------------------------
// Shared hub singleton — ONE MutationObserver per page (same singleton
// pattern as the active adapter and the settings controller).
// ---------------------------------------------------------------------------

let shared: ObserverHub | null = null

/** content.ts wires the page hub (adapter resolver) once at boot. */
export function setSharedObserverHub(hub: ObserverHub | null): void {
  shared = hub
}

/** The shared page hub, lazily created over the global document. */
export function getSharedObserverHub(): ObserverHub | null {
  if (shared) return shared
  if (typeof document === 'undefined') return null
  shared = createObserverHub({
    doc: document,
    resolveRoot: (node) => {
      const el = node instanceof Element ? node : node.parentElement
      // Turn-root resolution via the ADAPTER'S anchor table — the only
      // site knowledge the hub is allowed (no selector literals here).
      if (!el) return null
      return el.closest(`${A.turnRoot}, ${A.turnRootFallback}`) as Element | null
    },
    // M9: the hub carries the page network tracker boot installs; the hub
    // answers `networkIdle()` for its consumers and installs itself as the
    // accessor's source so the adapter routes through the hub.
    network: getSharedNetworkTracker() ?? undefined,
  })
  setNetworkIdleHubSource(() => shared!.networkIdle())
  return shared
}

/** Test seam: drop the singleton so unrelated suites stay isolated. */
export function resetSharedObserverHub(): void {
  shared?.dispose()
  shared = null
  // The hub source must not outlive the hub it answers for.
  setNetworkIdleHubSource(null)
}
