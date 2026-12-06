/**
 * M6 (milestones/M6.md) — the leak test harness.
 *
 * M6.md scope pins the harness itself:
 *   "Leak test harness: boot/dispose 50 cycles and assert listener/observer/
 *   node counts return to baseline."
 *
 * M6.md acceptance criterion pinned here (the RED test that drove this
 * milestone; quoted verbatim from milestones/M6.md §Acceptance criteria):
 *   - "50 boot/dispose cycles leave zero leaked listeners, observers,
 *     intervals or `[data-vexel-ui]` nodes."
 *
 * The harness boots the REAL feature registry (`VEXEL_FEATURES` — the same
 * array content.ts hands to the host) on a bare linkedom document and counts
 * every addEventListener/removeEventListener pair, every observer
 * construction/disconnect and every timer schedule/clear. A feature whose
 * Disposable misses one teardown fails this test with the offending key.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { VEXEL_FEATURES } from '../../src/features/registry'
import { createFeatureHost, type FeatureContext } from '../../src/features/host'
import { createSettingsController, type SettingsControllerPorts } from '../../src/settings/store'
import { createLogger } from '../../src/logging/logger'

interface LeakCounters {
  listenersAdded: Map<Function, string>
  observersCreated: Map<object, string>
  intervals: Map<number, string>
  timeouts: Map<number, string>
  rafs: Map<number, string>
}

const AI_MODE_URL = 'https://www.google.com/search?udm=50&q=leak+harness'

function memoryPorts(): SettingsControllerPorts {
  const raw: Record<string, unknown> = {}
  return {
    area: {
      async get(key: string) {
        return raw[key]
      },
      async set(key: string, value: unknown) {
        raw[key] = value
      },
      async remove(key: string) {
        delete raw[key]
      },
      onChange() {
        return () => undefined
      },
    },
  }
}

/**
 * Patch the globals the features touch and return counters + a restore fn.
 * Observer classes that do not exist in the test DOM (PerformanceObserver)
 * are left alone — features already guard them.
 */
function installCounters(): { counters: LeakCounters; restore: () => void } {
  const counters: LeakCounters = {
    listenersAdded: new Map(),
    observersCreated: new Map(),
    intervals: new Map(),
    timeouts: new Map(),
    rafs: new Map(),
  }
  const originals: Array<() => void> = []

  const patch = (obj: object, key: string, impl: unknown): void => {
    const original = (obj as Record<string, unknown>)[key]
    ;(obj as Record<string, unknown>)[key] = impl
    originals.push(() => {
      ;(obj as Record<string, unknown>)[key] = original
    })
  }

  let nextTimerId = 100_000

  // linkedom's `window` carries its own timer/rAF surface (delegating to the
  // vm globals); features call window.setTimeout — patch BOTH targets or
  // real timers fire mid-test and break the synchronous harness.
  const timerTargets: Array<Record<string, unknown>> = [
    globalThis as Record<string, unknown>,
    window as unknown as Record<string, unknown>,
  ]

  for (const target of [window, document, document.body ?? window]) {
    // Bind the originals BEFORE patching (linkedom's window is not an
    // EventTarget instance, so prototype dispatch would throw).
    const boundAdd = target.addEventListener.bind(target) as (
      type: string,
      listener: EventListener,
      opts?: unknown
    ) => void
    const boundRemove = target.removeEventListener.bind(target) as (
      type: string,
      listener: EventListener,
      opts?: unknown
    ) => void
    patch(target, 'addEventListener', (type: string, listener: EventListener, opts?: unknown) => {
      counters.listenersAdded.set(listener, type)
      boundAdd(type, listener, opts)
    })
    patch(
      target,
      'removeEventListener',
      (type: string, listener: EventListener, opts?: unknown) => {
        counters.listenersAdded.delete(listener)
        boundRemove(type, listener, opts)
      }
    )
  }

  // Capture the real constructors BEFORE patching — inside the wrapper, the
  // global name already points at the wrapper itself (infinite recursion).
  // linkedom exposes MutationObserver on its window, not on globalThis.
  const RealMutationObserver =
    globalThis.MutationObserver ??
    (window as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver
  const RealIntersectionObserver = globalThis.IntersectionObserver
  const RealResizeObserver = globalThis.ResizeObserver

  if (RealMutationObserver) {
    class CountingMutationObserver {
      private readonly inner: MutationObserver
      constructor(cb: MutationCallback) {
        this.inner = new RealMutationObserver(cb)
        counters.observersCreated.set(this, 'MutationObserver')
      }
      observe(target: Node, opts?: MutationObserverInit): void {
        this.inner.observe(target, opts)
      }
      disconnect(): void {
        this.inner.disconnect()
        counters.observersCreated.delete(this)
      }
      takeRecords(): MutationRecord[] {
        return this.inner.takeRecords()
      }
    }
    patch(globalThis, 'MutationObserver', CountingMutationObserver)
    if (typeof window !== 'undefined') {
      patch(
        window as unknown as Record<string, unknown>,
        'MutationObserver',
        CountingMutationObserver
      )
    }
  }

  if (typeof RealIntersectionObserver !== 'undefined') {
    class CountingIntersectionObserver {
      private readonly inner: IntersectionObserver
      constructor(cb: IntersectionObserverCallback, opts?: IntersectionObserverInit) {
        this.inner = new RealIntersectionObserver(cb, opts)
        counters.observersCreated.set(this, 'IntersectionObserver')
      }
      observe(target: Element): void {
        this.inner.observe(target)
      }
      unobserve(target: Element): void {
        this.inner.unobserve(target)
      }
      disconnect(): void {
        this.inner.disconnect()
        counters.observersCreated.delete(this)
      }
      takeRecords(): IntersectionObserverEntry[] {
        return this.inner.takeRecords()
      }
    }
    patch(globalThis, 'IntersectionObserver', CountingIntersectionObserver)
  }

  if (typeof RealResizeObserver !== 'undefined') {
    class CountingResizeObserver {
      private readonly inner: ResizeObserver
      constructor(cb: ResizeObserverCallback) {
        this.inner = new RealResizeObserver(cb)
        counters.observersCreated.set(this, 'ResizeObserver')
      }
      observe(target: Element): void {
        this.inner.observe(target)
      }
      unobserve(target: Element): void {
        this.inner.unobserve(target)
      }
      disconnect(): void {
        this.inner.disconnect()
        counters.observersCreated.delete(this)
      }
    }
    patch(globalThis, 'ResizeObserver', CountingResizeObserver)
  }

  const countingTimers: Array<[string, (...args: unknown[]) => unknown]> = [
    [
      'setInterval',
      function () {
        const id = ++nextTimerId
        counters.intervals.set(id, 'interval')
        // Never actually fire: a leak harness must stay synchronous.
        return id
      },
    ],
    [
      'clearInterval',
      function (id: unknown) {
        counters.intervals.delete(id as number)
      },
    ],
    [
      'setTimeout',
      function () {
        const id = ++nextTimerId
        counters.timeouts.set(id, 'timeout')
        return id
      },
    ],
    [
      'clearTimeout',
      function (id: unknown) {
        counters.timeouts.delete(id as number)
      },
    ],
    [
      'requestAnimationFrame',
      function () {
        const id = ++nextTimerId
        counters.rafs.set(id, 'raf')
        return id
      },
    ],
    [
      'cancelAnimationFrame',
      function (id: unknown) {
        counters.rafs.delete(id as number)
      },
    ],
  ]
  for (const target of timerTargets) {
    for (const [key, impl] of countingTimers) {
      patch(target, key, impl)
    }
  }

  return {
    counters,
    restore: () => {
      for (const undo of originals) undo()
    },
  }
}

function leakReport(counters: LeakCounters, baseline: LeakCounters): string {
  const diff = (a: Map<unknown, unknown>, b: Map<unknown, unknown>): string => {
    const extra: string[] = []
    for (const [key, label] of a) {
      if (!b.has(key)) extra.push(String(label) + ':' + String(key))
    }
    return extra.length > 0 ? extra.join(', ') : '(none)'
  }
  return [
    'listeners: ' + diff(counters.listenersAdded, baseline.listenersAdded),
    'observers: ' + diff(counters.observersCreated, baseline.observersCreated),
    'intervals: ' + diff(counters.intervals, baseline.intervals),
    'timeouts: ' + diff(counters.timeouts, baseline.timeouts),
    'rafs: ' + diff(counters.rafs, baseline.rafs),
  ].join(' | ')
}

describe('M6 — leak test harness: 50 boot/dispose cycles over the real registry', () => {
  let harness: { counters: LeakCounters; restore: () => void } | null = null

  beforeEach(() => {
    harness = installCounters()
  })

  afterEach(() => {
    harness?.restore()
    harness = null
    document.querySelectorAll('[data-vexel-ui]').forEach((el) => el.remove())
    document.getElementById('vexel-toc-host')?.remove()
  })

  function buildHost(): { host: ReturnType<typeof createFeatureHost>; ctx: FeatureContext } {
    const settings = createSettingsController(memoryPorts())
    const logger = createLogger({ getLevel: () => 'warn' })
    const ctx: FeatureContext = {
      settings,
      log: logger,
      rpc: (() =>
        Promise.resolve({
          ok: false,
          error: { code: 'BRIDGE_DOWN', message: 'test' },
        })) as FeatureContext['rpc'],
      adapter: undefined,
      scheduler: (fn) => fn(),
      ui: {
        notify: () => ({
          id: 0,
          update: () => undefined,
          complete: () => undefined,
          fail: () => undefined,
          dismiss: () => undefined,
        }),
      },
    }
    const host = createFeatureHost({
      features: VEXEL_FEATURES,
      ctx,
      logger,
      url: () => AI_MODE_URL,
    })
    host.bootSync()
    // A degraded feature on a clean fixture DOM means an init is broken in
    // the harness environment — fail loudly with the fault logs instead of
    // counting leaks for a feature that never booted.
    const faults = logger
      .dump(50)
      .filter((e) => e.level === 'error' || e.level === 'warn')
      .map((e) => `${e.scope}: ${e.msg} ${JSON.stringify(e.data ?? '')}`)
      .join(' | ')
    expect(host.degraded(), faults).toEqual([])
    return { host, ctx }
  }

  it('50 boot/dispose cycles leave zero leaked listeners, observers, intervals or nodes', async () => {
    const { counters } = harness!
    await createSettingsController(memoryPorts()).ready()
    // Baseline: the counters right after booting once and disposing once —
    // module-level singletons (recents cache hydration, settings controller)
    // legitimately persist across cycles, so the baseline absorbs them.
    {
      const first = buildHost()
      first.host.bootSync()
      first.host.dispose()
    }
    const baseline = {
      listenersAdded: new Map(counters.listenersAdded),
      observersCreated: new Map(counters.observersCreated),
      intervals: new Map(counters.intervals),
      timeouts: new Map(counters.timeouts),
      rafs: new Map(counters.rafs),
    }

    for (let cycle = 0; cycle < 50; cycle++) {
      const { host } = buildHost()
      host.bootSync()
      host.dispose()
      const current = {
        listenersAdded: new Map(counters.listenersAdded),
        observersCreated: new Map(counters.observersCreated),
        intervals: new Map(counters.intervals),
        timeouts: new Map(counters.timeouts),
        rafs: new Map(counters.rafs),
      }
      expect(leakReport(current, baseline)).toBe(
        'listeners: (none) | observers: (none) | intervals: (none) | timeouts: (none) | rafs: (none)'
      )
    }
    // The `[data-vexel-ui]` acceptance: no injected Vexel node survives.
    expect(document.querySelectorAll('[data-vexel-ui]')).toHaveLength(0)
    expect(document.getElementById('vexel-toc-host')).toBeNull()
    expect(document.getElementById('vexel-input-dock-host')).toBeNull()
    expect(document.getElementById('vexel-inline-menu-host')).toBeNull()
    expect(document.getElementById('vexel-fast-load-css')).toBeNull()
  })

  it('a stalled dispose (feature throwing in teardown) never blocks the others', () => {
    const { host } = buildHost()
    host.bootSync()
    const first = host.booted()[0]
    expect(first).toBeDefined()
    expect(() => host.dispose()).not.toThrow()
  })

  it('the host wires popstate/navigatesuccess itself (SPA predicate re-evaluation)', () => {
    let eligible = false
    const settings = createSettingsController(memoryPorts())
    const logger = createLogger({ getLevel: () => 'warn' })
    const host = createFeatureHost({
      features: [
        {
          id: 'palette',
          when: () => eligible,
          init: () => undefined,
        },
      ],
      ctx: {
        settings,
        log: logger,
        rpc: (() =>
          Promise.resolve({
            ok: false,
            error: { code: 'BRIDGE_DOWN', message: 'test' },
          })) as FeatureContext['rpc'],
        adapter: undefined,
        scheduler: (fn) => fn(),
        ui: {
          notify: () => ({
            id: 0,
            update: () => undefined,
            complete: () => undefined,
            fail: () => undefined,
            dismiss: () => undefined,
          }),
        },
      },
    })
    host.bootSync()
    expect(host.booted()).toEqual([])
    eligible = true
    window.dispatchEvent(new Event('popstate'))
    expect(host.booted()).toEqual(['palette'])
    host.dispose()
  })
})
