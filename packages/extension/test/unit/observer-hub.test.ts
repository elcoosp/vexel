/**
 * M10 (milestones/M10.md) — the observer hub: one MutationObserver, dirty
 * roots, no polling.
 *
 * M10.md scope pinned here:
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
 * M10.md acceptance criteria pinned here:
 *   - "No `setInterval` and no `PerformanceObserver` in feature code." —
 *     pinned by test/unit/no-feature-timers.test.ts.
 *
 * The hub is a PURE module over injected ports (observer ctor, rAF, idle
 * scheduler, visibility) — the unit suite drives it deterministically with
 * fakes, exactly like the logger's injected clock.
 */
import { describe, expect, it } from 'vitest'
import {
  createObserverHub,
  type ObserverHub,
  type ObserverHubPorts,
} from '../../src/features/observer-hub.ts'

/** Minimal MutationObserver fake: tests push record batches synchronously. */
class FakeMutationObserver {
  static instances: FakeMutationObserver[] = []
  callback: (mutations: MutationRecord[]) => void
  observed: { target: Node; options?: unknown } | null = null
  disconnected = false
  constructor(callback: (mutations: MutationRecord[]) => void) {
    this.callback = callback
    FakeMutationObserver.instances.push(this)
  }
  observe(target: Node, options?: unknown): void {
    this.observed = { target, options }
  }
  disconnect(): void {
    this.disconnected = true
  }
}

interface FakeEnv {
  ports: ObserverHubPorts
  frames: Array<() => void>
  idleJobs: Array<() => void>
  visible: boolean
  flushFrame(): void
  flushIdle(): void
  emit(mutations: Array<{ target: Node; attributeName?: string }>): void
}

function makeEnv(overrides?: Partial<ObserverHubPorts>): FakeEnv {
  const env: FakeEnv = {
    frames: [],
    idleJobs: [],
    visible: true,
    flushFrame() {
      const jobs = [...env.frames]
      env.frames = []
      for (const job of jobs) job()
    },
    flushIdle() {
      const jobs = [...env.idleJobs]
      env.idleJobs = []
      for (const job of jobs) job()
    },
    emit(mutations) {
      const obs = FakeMutationObserver.instances[0]
      obs?.callback(
        mutations.map(
          (m) => ({ target: m.target, attributeName: m.attributeName }) as MutationRecord
        )
      )
    },
  }
  FakeMutationObserver.instances = []
  const body = { nodeType: 1 } as unknown as Node
  env.ports = {
    doc: { body } as unknown as Document,
    observerCtor: FakeMutationObserver as unknown as typeof MutationObserver,
    requestFrame: (cb) => env.frames.push(cb),
    cancelFrame: () => undefined,
    scheduleIdle: (cb) => env.idleJobs.push(cb),
    cancelIdle: () => undefined,
    isVisible: () => env.visible,
    ...overrides,
  }
  return env
}

function unsubAll(hub: ObserverHub, unsubs: Array<() => void>): void {
  for (const u of unsubs) u()
}

describe('M10 — observer hub: coalescing and dirty roots', () => {
  it('mutations inside one frame coalesce into ONE delivery with a dirty-root set', () => {
    const env = makeEnv()
    const t1 = { name: 'turn-1' } as unknown as Element
    const t2 = { name: 'turn-2' } as unknown as Element
    const hub = createObserverHub({
      ...env.ports,
      resolveRoot: (node) => (node === t1 ? t1 : t2),
    })
    const delivered: Array<Set<Element>> = []
    const unsub = hub.subscribe({ priority: 'user-visible' }, (dirty) =>
      delivered.push(new Set(dirty))
    )
    env.emit([{ target: t1 }, { target: t2 }, { target: t1 }])
    expect(env.frames.length).toBe(1) // coalesced per animation frame
    env.flushFrame()
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toHaveLength(2) // deduped dirty roots
    unsub()
    hub.dispose()
  })

  it('mutations with no resolver deliver the mutated element itself', () => {
    const env = makeEnv()
    const el = { name: 'answer', nodeType: 1 } as unknown as Element
    const hub = createObserverHub(env.ports)
    const delivered: Array<Set<Element>> = []
    const unsub = hub.subscribe({ priority: 'user-visible' }, (dirty) => delivered.push(dirty))
    env.emit([{ target: el }])
    env.flushFrame()
    expect([...delivered[0]!]).toEqual([el])
    unsub()
    hub.dispose()
  })

  it('Vexel-owned attribute writes never create dirty roots (no feedback loops)', () => {
    const env = makeEnv()
    const el = { name: 'card' } as unknown as Element
    const hub = createObserverHub(env.ports)
    const delivered: Array<Set<Element>> = []
    const unsub = hub.subscribe({ priority: 'user-visible' }, (dirty) => delivered.push(dirty))
    env.emit([{ target: el, attributeName: 'data-vexel-repaired' }])
    env.flushFrame()
    expect(delivered).toHaveLength(0)
    unsub()
    hub.dispose()
  })

  it('no subscribers means the observer is disconnected (idle page: 0 callbacks/s)', () => {
    const env = makeEnv()
    const hub = createObserverHub(env.ports)
    const unsub = hub.subscribe({ priority: 'user-visible' }, () => undefined)
    unsub()
    expect(FakeMutationObserver.instances[0]!.disconnected).toBe(true)
    hub.dispose()
  })
})

describe('M10 — priority lanes', () => {
  it('user-visible deliveries flush with the frame, idle with the idle scheduler', () => {
    const env = makeEnv()
    const t1 = { name: 't1' } as unknown as Element
    const hub = createObserverHub({ ...env.ports, resolveRoot: () => t1 })
    const seen: Array<{ lane: string; at: 'frame' | 'idle' }> = []
    const unsubs = [
      hub.subscribe({ priority: 'user-visible' }, () => seen.push({ lane: 'uv', at: 'frame' })),
      hub.subscribe({ priority: 'idle' }, () => seen.push({ lane: 'idle', at: 'idle' })),
    ]
    env.emit([{ target: t1 }])
    env.flushFrame()
    expect(seen.map((s) => s.lane)).toEqual(['uv'])
    env.flushIdle()
    expect(seen.map((s) => s.lane)).toEqual(['uv', 'idle'])
    unsubAll(hub, unsubs)
    hub.dispose()
  })

  it('root-scoped subscriptions only see their own dirty roots', () => {
    const env = makeEnv()
    const t1 = { name: 't1' } as unknown as Element
    const t2 = { name: 't2' } as unknown as Element
    const hub = createObserverHub({
      ...env.ports,
      resolveRoot: (node) => (node === t1 ? t1 : t2),
    })
    const seenT1: Array<Set<Element>> = []
    const unsubs = [hub.subscribe({ priority: 'user-visible', roots: [t1] }, (d) => seenT1.push(d))]
    env.emit([{ target: t2 }])
    env.flushFrame()
    expect(seenT1).toHaveLength(0)
    env.emit([{ target: t1 }])
    env.flushFrame()
    expect(seenT1).toHaveLength(1)
    unsubAll(hub, unsubs)
    hub.dispose()
  })
})

describe('M10 — hidden pause and catch-up', () => {
  it('a hidden page accumulates dirty roots and delivers ONE catch-up on resume', () => {
    const env = makeEnv()
    const t1 = { name: 't1' } as unknown as Element
    const t2 = { name: 't2' } as unknown as Element
    const hub = createObserverHub({
      ...env.ports,
      resolveRoot: (node) => (node === t1 ? t1 : t2),
    })
    const delivered: Array<Set<Element>> = []
    const unsub = hub.subscribe({ priority: 'user-visible' }, (d) => delivered.push(d))
    env.visible = false
    env.emit([{ target: t1 }])
    env.emit([{ target: t2 }])
    env.flushFrame()
    expect(delivered).toHaveLength(0) // paused while hidden
    env.visible = true
    hub.resume() // visibilitychange wiring calls this
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toHaveLength(2) // the accumulated catch-up pass
    unsub()
    hub.dispose()
  })

  it('lazy lane delivers only while visible (queued otherwise)', () => {
    const env = makeEnv()
    const t1 = { name: 't1' } as unknown as Element
    const hub = createObserverHub({ ...env.ports, resolveRoot: () => t1 })
    const deliveries: number[] = []
    const unsub = hub.subscribe({ priority: 'lazy' }, () => deliveries.push(1))
    env.visible = false
    env.emit([{ target: t1 }])
    env.flushFrame()
    expect(deliveries).toHaveLength(0) // hidden: queued, not delivered
    env.visible = true
    hub.resume()
    expect(deliveries).toHaveLength(1) // the queued catch-up
    unsub()
    hub.dispose()
  })
})

describe('M10 — hints are accelerators, never the sole trigger', () => {
  it('a hint with no pending mutations delivers nothing', () => {
    const env = makeEnv()
    const hub = createObserverHub(env.ports)
    const delivered: number[] = []
    const unsub = hub.subscribe({ priority: 'user-visible' }, () => delivered.push(1))
    hub.hint()
    env.flushFrame()
    expect(delivered).toHaveLength(0)
    unsub()
    hub.dispose()
  })

  it('a hint pulls accumulated dirty roots into the next delivery', () => {
    const env = makeEnv()
    const t1 = { name: 't1' } as unknown as Element
    const hub = createObserverHub({ ...env.ports, resolveRoot: () => t1 })
    let deliveries = 0
    const unsub = hub.subscribe({ priority: 'idle' }, () => deliveries++)
    env.emit([{ target: t1 }])
    hub.hint() // accelerator: deliver at the frame instead of idle time
    env.flushFrame()
    expect(deliveries).toBe(1)
    unsub()
    hub.dispose()
  })
})

describe('M10 — dirty-root resolution is cached per element', () => {
  it('resolves the same mutated element once across batches (streaming storms)', () => {
    const env = makeEnv()
    const t1 = { name: 'turn-1' } as unknown as Element
    const inner = { name: 'inner' } as unknown as Element
    let resolveCalls = 0
    const hub = createObserverHub({
      ...env.ports,
      resolveRoot: (node) => {
        resolveCalls++
        return node === inner ? t1 : null
      },
    })
    const delivered: Array<Set<Element>> = []
    const unsub = hub.subscribe({ priority: 'user-visible' }, (dirty) =>
      delivered.push(new Set(dirty))
    )
    // Three separate streaming batches all mutate the same inner element:
    // the expensive closest()-walk must run once, not per record.
    for (let i = 0; i < 3; i++) {
      env.emit([{ target: inner }])
      env.flushFrame()
    }
    expect(resolveCalls).toBe(1)
    expect(delivered.length).toBe(3)
    for (const dirty of delivered) expect(dirty.has(t1)).toBe(true)
    unsub()
    hub.dispose()
  })
})

describe('M10 — perf counters (the lab hooks)', () => {
  it('counts observer callbacks, deliveries, dirty-set peak and delivery time', () => {
    const env = makeEnv()
    const t1 = { name: 't1' } as unknown as Element
    const t2 = { name: 't2' } as unknown as Element
    const hub = createObserverHub({
      ...env.ports,
      resolveRoot: (node) => (node === t1 ? t1 : t2),
    })
    const unsub = hub.subscribe({ priority: 'user-visible' }, () => undefined)
    env.emit([{ target: t1 }])
    env.emit([{ target: t1 }, { target: t2 }])
    env.flushFrame()
    const stats = hub.stats()
    expect(stats.observerCallbacks).toBe(2)
    expect(stats.deliveries).toBe(1)
    expect(stats.dirtyMax).toBe(2)
    expect(stats.lastDeliveryMs).toBeGreaterThanOrEqual(0)
    unsub()
    hub.dispose()
  })
})

// ---------------------------------------------------------------------------
// M9 (milestones/M9.md) — "network idle from the observer hub". The hub is
// the page's observation point: it hosts the network tracker (ports-injected,
// the same purity rule as the observer ctor and the schedulers) and exposes
// `networkIdle()`. Absent tracker → true: a missing signal never fabricates
// streaming evidence.
// ---------------------------------------------------------------------------
import type { NetworkActivityTracker } from '../../src/features/network-idle.ts'

describe('M9 — hub.networkIdle() (the observation point exposes the signal)', () => {
  function makeNetworkTracker(initiallyBusy: boolean): NetworkActivityTracker {
    let busy = initiallyBusy
    return {
      markActivity: () => {
        busy = true
      },
      isIdle: () => !busy,
      isBusy: () => busy,
      lastActivityAt: () => (busy ? 1 : null),
      windowMs: () => 600,
      dispose: () => {
        busy = false
      },
    }
  }

  it('delegates to the ports-injected tracker (busy → false)', () => {
    const env = makeEnv()
    const hub = createObserverHub({ ...env.ports, network: makeNetworkTracker(true) })
    expect(hub.networkIdle()).toBe(false)
    hub.dispose()
  })

  it('delegates to the ports-injected tracker (idle → true)', () => {
    const env = makeEnv()
    const hub = createObserverHub({ ...env.ports, network: makeNetworkTracker(false) })
    expect(hub.networkIdle()).toBe(true)
    hub.dispose()
  })

  it('abstains to true with no tracker (degenerate envs, tests)', () => {
    const env = makeEnv()
    const hub = createObserverHub(env.ports)
    expect(hub.networkIdle()).toBe(true)
    hub.dispose()
  })
})
