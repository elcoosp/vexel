/**
 * M178 (milestones/M178.md) — Performance II: memory, long threads and
 * leak soak.
 *
 * ROADMAP.md §P6 M178 and §9 (memory row) pinned here — the acceptance
 * criteria, quoted verbatim from milestones/M178.md §Acceptance criteria:
 *   - "8 h soak: heap growth < 5%/h after warm-up."   (the soak harness
 *     pins the math; the primitives here are what a bounded consumer runs)
 *   - "No detached DOM growth."                        (the probe + dom leak
 *     test live in packages/extension/test/dom)
 *   - "500 turns keep Vexel memory < 40 MB."           (the governor pins
 *     the 40 MB budget line from ROADMAP §2 outcome 2)
 *
 * Scope tasks implemented under test (M178.md §Scope — tasks):
 *   - "WeakRef/FinalizationRegistry usage where appropriate; bounded LRUs."
 *     → BoundedLruCache + WeakValueCache (pure, registry port injectable so
 *     GC is simulated deterministically).
 *   - "Worker memory governance." → MemoryGovernor: consumers report
 *     retained bytes against the plan budget; pressure levels drive cache
 *     drops (the seam a Worker host consults).
 */
import { describe, expect, it } from 'vitest'
import {
  BoundedLruCache,
  MemoryGovernor,
  WeakValueCache,
  MEMORY_BUDGET_BYTES,
  type WeakRegistryFactory,
} from '../src/memory'

describe('M178 AC 3 — "500 turns keep Vexel memory < 40 MB" (the budget line)', () => {
  it('MEMORY_BUDGET_BYTES is the plan-pinned 40 MB', () => {
    expect(MEMORY_BUDGET_BYTES).toBe(40 * 1024 * 1024)
  })

  it('a 500-turn session inside the budget reads ok, never over', () => {
    const governor = new MemoryGovernor({ budgetBytes: MEMORY_BUDGET_BYTES })
    // Modelled consumer: 500 turns × 48 KB retained (turn state + index)
    // ≈ 23.4 MB — under the plan's 40 MB line and under the 80% warn bar.
    governor.setConsumer('turn-state', 500 * 48 * 1024)
    const pressure = governor.pressure()
    expect(pressure.retainedBytes).toBe(500 * 48 * 1024)
    expect(pressure.level).toBe('ok')
    expect(pressure.level).not.toBe('over')
  })

  it('an unbounded 500-turn session over the budget reads over (the leak signal)', () => {
    const governor = new MemoryGovernor({ budgetBytes: MEMORY_BUDGET_BYTES })
    governor.setConsumer('turn-state', 500 * 96 * 1024) // 48 MB > 40 MB
    expect(governor.pressure().level).toBe('over')
  })

  it('pressure ratios and levels: ok under 80%, warn 80-99%, over at 100%', () => {
    const governor = new MemoryGovernor({ budgetBytes: 1000 })
    governor.setConsumer('a', 700)
    expect(governor.pressure().level).toBe('ok')
    governor.setConsumer('a', 850)
    expect(governor.pressure().level).toBe('warn')
    governor.setConsumer('a', 1000)
    expect(governor.pressure().level).toBe('over')
    expect(governor.pressure().ratio).toBeCloseTo(1.0)
  })

  it('multiple consumers accumulate; release removes them', () => {
    const governor = new MemoryGovernor({ budgetBytes: MEMORY_BUDGET_BYTES })
    governor.setConsumer('highlight', 1024)
    governor.setConsumer('recents', 2048)
    expect(governor.retainedBytes()).toBe(3072)
    governor.release('recents')
    expect(governor.retainedBytes()).toBe(1024)
  })
})

describe('M178 — bounded LRU ("bounded LRUs")', () => {
  it('evicts the least-recently-used entry beyond capacity', () => {
    const cache = new BoundedLruCache<string, number>({ capacity: 3 })
    cache.set('a', 1)
    cache.set('b', 2)
    cache.set('c', 3)
    expect(cache.get('a')).toBe(1) // a is now most-recent
    cache.set('d', 4) // evicts b, not a
    expect(cache.has('b')).toBe(false)
    expect(cache.has('a')).toBe(true)
    expect(cache.has('d')).toBe(true)
    expect(cache.size()).toBe(3)
  })

  it('reports hits, misses and evictions', () => {
    const cache = new BoundedLruCache<string, number>({ capacity: 1 })
    cache.set('a', 1)
    expect(cache.get('a')).toBe(1)
    expect(cache.get('zz')).toBeUndefined()
    cache.set('b', 2) // evicts a
    const stats = cache.stats()
    expect(stats.hits).toBe(1)
    expect(stats.misses).toBe(1)
    expect(stats.evictions).toBe(1)
  })

  it('retainedBytes uses sizeOf; clear resets to zero', () => {
    const cache = new BoundedLruCache<string, string>({ capacity: 4, sizeOf: (v) => v.length })
    cache.set('a', 'xxxx') // 4 bytes
    cache.set('b', 'yy') // 2 bytes
    expect(cache.stats().retainedBytes).toBe(6)
    cache.clear()
    expect(cache.stats().retainedBytes).toBe(0)
    expect(cache.size()).toBe(0)
  })

  it('onEvict fires with the evicted pair; delete does not count as eviction', () => {
    const evicted: Array<[string, number]> = []
    const cache = new BoundedLruCache<string, number>({
      capacity: 1,
      onEvict: (k, v) => evicted.push([k, v]),
    })
    cache.set('a', 1)
    cache.set('b', 2)
    expect(evicted).toEqual([['a', 1]])
    cache.delete('b')
    expect(evicted).toHaveLength(1)
    expect(cache.stats().evictions).toBe(1)
  })

  it('a capacity of zero stores nothing (defensive)', () => {
    const cache = new BoundedLruCache<string, number>({ capacity: 0 })
    cache.set('a', 1)
    expect(cache.size()).toBe(0)
    expect(cache.get('a')).toBeUndefined()
  })
})

describe('M178 — WeakRef/FinalizationRegistry cache ("WeakRef/FinalizationRegistry usage where appropriate")', () => {
  /** A deterministic FinalizationRegistry factory: the test simulates GC
   * by delivering the cache's cleanup callback for a chosen token. */
  function fakeRegistry() {
    const registered: Array<{ held: unknown }> = []
    let cleanup: ((held: unknown) => void) | null = null
    const factory: WeakRegistryFactory = (cb) => {
      cleanup = cb
      return {
        register(_target: object, held: unknown): void {
          registered.push({ held })
        },
        unregister(_token: unknown): boolean {
          return registered.pop() !== undefined
        },
      }
    }
    return {
      factory,
      /** Simulate the GC collecting the value registered under `held`. */
      collect(held: unknown): void {
        cleanup?.(held)
      },
      get size(): number {
        return registered.length
      },
    }
  }

  it('stores values as weak refs and dereferences them transparently', () => {
    const registry = fakeRegistry()
    const cache = new WeakValueCache<string, { body: string }>({ registry: registry.factory })
    const value = { body: 'turn text' }
    cache.set('t1', value)
    expect(cache.get('t1')).toBe(value)
    expect(cache.size()).toBe(1)
  })

  it('a collected value disappears on the next read and purgeDead sweep', () => {
    const registry = fakeRegistry()
    const cache = new WeakValueCache<string, { body: string }>({ registry: registry.factory })
    const value = { body: 'turn text' }
    cache.set('t1', value)
    registry.collect('t1') // GC collected the object → cleanup fires
    expect(cache.get('t1')).toBeUndefined()
    expect(cache.size()).toBe(0)
    expect(cache.purgeDead()).toBeGreaterThanOrEqual(0)
  })

  it('purgeDead drops dead entries without reads and reports the count', () => {
    const registry = fakeRegistry()
    const cache = new WeakValueCache<string, { n: number }>({ registry: registry.factory })
    const a = { n: 1 }
    const b = { n: 2 }
    cache.set('a', a)
    cache.set('b', b)
    registry.collect('a')
    expect(cache.purgeDead()).toBe(1)
    expect(cache.has('a')).toBe(false)
    expect(cache.has('b')).toBe(true)
  })

  it('unregister happens on explicit delete and dispose (no dangling cleanups)', () => {
    const registry = fakeRegistry()
    const cache = new WeakValueCache<string, { n: number }>({ registry: registry.factory })
    const a = { n: 1 }
    cache.set('a', a)
    expect(registry.size).toBe(1)
    cache.delete('a')
    expect(registry.size).toBe(0)
    cache.set('b', { n: 2 })
    cache.dispose()
    expect(registry.size).toBe(0)
    expect(cache.get('b')).toBeUndefined()
  })
})
