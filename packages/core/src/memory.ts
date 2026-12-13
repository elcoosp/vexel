/**
 * M178 (milestones/M178.md) — the memory governance primitives.
 *
 * Scope line pinned here (quoted verbatim):
 *   "WeakRef/FinalizationRegistry usage where appropriate; bounded LRUs." /
 *   "Worker memory governance."
 *
 * Acceptance criteria served (quoted verbatim):
 *   - "8 h soak: heap growth < 5%/h after warm-up." — the bounded LRU is
 *     the plateau primitive the soak harness drives (the soak math and the
 *     detached-DOM probe live in packages/testkit/src/memory-soak/).
 *   - "500 turns keep Vexel memory < 40 MB." — MEMORY_BUDGET_BYTES is the
 *     plan-pinned 40 MB line (ROADMAP §2 outcome 2: "500-turn thread <
 *     40 MB") and MemoryGovernor evaluates consumers against it; a Worker
 *     host consults `pressure()` before allocating or after a burst and
 *     drops caches at `warn`.
 *
 * Pure, dependency-free, allocation-light: the LRU is a single Map (Map
 * preserves insertion order, so recency is a delete+set), the weak cache
 * wraps WeakRef/FinalizationRegistry behind an injectable registry port so
 * the suite can simulate collection deterministically (GC itself is never
 * deterministic enough to gate on).
 */

/** The plan-pinned memory budget: ROADMAP §2 outcome 2 / M178 AC 3. */
export const MEMORY_BUDGET_BYTES = 40 * 1024 * 1024

export interface BoundedLruOptions<K, V> {
  /** Maximum entries; the oldest-by-recency entry is evicted beyond it. */
  readonly capacity: number
  /** Optional retained-byte estimator (feeds stats().retainedBytes). */
  readonly sizeOf?: (value: V) => number
  /** Eviction sink (stats, tracing, a persistence layer flushing state). */
  readonly onEvict?: (key: K, value: V) => void
}

export interface CacheStats {
  readonly hits: number
  readonly misses: number
  readonly evictions: number
  readonly retainedBytes: number
}

/**
 * A bounded LRU cache. Map iteration order = insertion order, so recency
 * is maintained by re-inserting on get — every operation stays O(1) and no
 * list nodes are allocated (the allocation-light shape the 500-turn budget
 * needs).
 */
export class BoundedLruCache<K, V> {
  private readonly map = new Map<K, V>()
  private readonly capacity: number
  private readonly sizeOf?: (value: V) => number
  private readonly onEvict?: (key: K, value: V) => void
  private hits = 0
  private misses = 0
  private evictions = 0

  constructor(options: BoundedLruOptions<K, V>) {
    this.capacity = Math.max(0, Math.floor(options.capacity))
    this.sizeOf = options.sizeOf
    this.onEvict = options.onEvict
  }

  get(key: K): V | undefined {
    const value = this.map.get(key)
    if (value === undefined) {
      this.misses++
      return undefined
    }
    this.hits++
    // Refresh recency: delete + set moves the entry to the tail.
    this.map.delete(key)
    this.map.set(key, value)
    return value
  }

  set(key: K, value: V): void {
    const existing = this.map.get(key)
    if (existing !== undefined) {
      this.map.delete(key)
    }
    this.map.set(key, value)
    while (this.map.size > this.capacity) {
      const oldest = this.map.keys().next()
      if (oldest.done === true) break
      const evicted = this.map.get(oldest.value)
      this.map.delete(oldest.value)
      this.evictions++
      if (evicted !== undefined) this.onEvict?.(oldest.value, evicted)
    }
  }

  has(key: K): boolean {
    return this.map.has(key)
  }

  delete(key: K): boolean {
    // An explicit delete is not an eviction (stats() distinguishes them —
    // a rising eviction count is a cache-pressure signal, not a lifecycle one).
    return this.map.delete(key)
  }

  clear(): void {
    this.map.clear()
  }

  size(): number {
    return this.map.size
  }

  stats(): CacheStats {
    let retainedBytes = 0
    if (this.sizeOf !== undefined) {
      for (const value of this.map.values()) retainedBytes += this.sizeOf(value)
    }
    return { hits: this.hits, misses: this.misses, evictions: this.evictions, retainedBytes }
  }
}

/**
 * The injectable FinalizationRegistry shape — a FACTORY that receives the
 * cache's cleanup callback and returns the registry instance. The real
 * browser/Node registry is `(cleanup) => new FinalizationRegistry(cleanup)`;
 * tests pass a fake so collection can be simulated deterministically (the
 * fake holds the callback and delivers it for a chosen token).
 */
export interface WeakRegistryInstance {
  register(target: object, heldValue: unknown, unregisterToken?: unknown): void
  unregister(unregisterToken: unknown): boolean
}

export type WeakRegistryFactory = (cleanup: (heldValue: unknown) => void) => WeakRegistryInstance

export interface WeakValueCacheOptions {
  /** Defaults to the global FinalizationRegistry. */
  readonly registry?: WeakRegistryFactory
}

/**
 * A weak-value cache: long-lived key registries (per-composer, per-turn
 * indexes) that must NOT pin the objects they index. Values are stored as
 * WeakRefs; collection is observed through the FinalizationRegistry and
 * the dead entry is swept on the next read or explicit `purgeDead()`.
 */
export class WeakValueCache<K, V extends object> {
  private readonly refs = new Map<K, WeakRef<V>>()
  // Real FinalizationRegistry semantics: by the time the cleanup callback
  // fires, the value is ALREADY unreachable (deref() answers undefined)
  // and delivery is asynchronous. So cleanup only MARKS the key dead; the
  // sweep happens on the next read or the explicit purgeDead() — which is
  // also what makes the unit suite deterministic (the fake registry
  // delivers the cleanup, the sweep stays testable).
  private readonly dead = new Set<K>()
  private readonly registry: WeakRegistryInstance
  private readonly cleanup = (held: unknown): void => {
    this.dead.add(held as K)
  }

  constructor(options: WeakValueCacheOptions = {}) {
    const makeRegistry =
      options.registry ??
      ((cleanup: (heldValue: unknown) => void) =>
        new FinalizationRegistry(cleanup) as unknown as WeakRegistryInstance)
    this.registry = makeRegistry(this.cleanup)
  }

  set(key: K, value: V): void {
    const existing = this.refs.get(key)
    if (existing !== undefined) {
      this.registry.unregister(existing.deref() ?? value)
    }
    this.dead.delete(key)
    this.refs.set(key, new WeakRef(value))
    // The unregisterToken must be an OBJECT (FinalizationRegistry rule) —
    // the value itself plays it; the KEY rides as heldValue. Dead/unknown
    // tokens unregister as a harmless no-op (false).
    this.registry.register(value, key, value)
  }

  get(key: K): V | undefined {
    if (this.dead.has(key)) {
      this.sweepKey(key)
      return undefined
    }
    const ref = this.refs.get(key)
    if (ref === undefined) return undefined
    const value = ref.deref()
    if (value === undefined) {
      // Collected but the cleanup has not fired yet — sweep now.
      this.sweepKey(key)
      return undefined
    }
    return value
  }

  has(key: K): boolean {
    return this.get(key) !== undefined
  }

  delete(key: K): boolean {
    this.dead.delete(key)
    const ref = this.refs.get(key)
    if (ref === undefined) return false
    this.registry.unregister(ref.deref() ?? key)
    this.refs.delete(key)
    return true
  }

  /** Explicit sweep; returns the number of dead entries dropped. */
  purgeDead(): number {
    let dropped = 0
    for (const key of this.dead) {
      const ref = this.refs.get(key)
      if (ref !== undefined) {
        this.registry.unregister(ref.deref() ?? key)
        this.refs.delete(key)
      }
      dropped++
    }
    this.dead.clear()
    for (const [key, ref] of this.refs) {
      if (ref.deref() === undefined) {
        this.registry.unregister(key)
        this.refs.delete(key)
        dropped++
      }
    }
    return dropped
  }

  /** Live (deref-able) entry count — dead-marked entries excluded. */
  size(): number {
    let live = 0
    for (const key of this.refs.keys()) {
      if (!this.dead.has(key) && this.refs.get(key)?.deref() !== undefined) live++
    }
    return live
  }

  /** Drop everything and unregister all tokens (host dispose path). */
  dispose(): void {
    for (const [key, ref] of this.refs) {
      this.registry.unregister(ref.deref() ?? key)
      this.refs.delete(key)
    }
    this.dead.clear()
  }

  private sweepKey(key: K): void {
    const ref = this.refs.get(key)
    if (ref !== undefined) {
      this.registry.unregister(ref.deref() ?? key)
      this.refs.delete(key)
    }
    this.dead.delete(key)
  }
}

export type MemoryPressureLevel = 'ok' | 'warn' | 'over'

export interface MemoryPressure {
  readonly level: MemoryPressureLevel
  /** retained / budget — ≥ 1 means the 40 MB line is crossed. */
  readonly ratio: number
  readonly retainedBytes: number
  readonly budgetBytes: number
}

export interface MemoryGovernorOptions {
  /** Defaults to MEMORY_BUDGET_BYTES (the plan's 40 MB). */
  readonly budgetBytes?: number
  /** The warn bar as a ratio of budget (default 0.8). */
  readonly warnAtRatio?: number
}

/**
 * Worker/host memory governance: named consumers report their retained
 * bytes; `pressure()` classifies against the plan budget. The contract for
 * a Worker host: consult `pressure()` before a big allocation or after a
 * burst — at `warn`, drop evictable caches; at `over`, refuse new optional
 * work until consumers release. Nothing here allocates per turn.
 */
export class MemoryGovernor {
  private readonly consumers = new Map<string, number>()
  private readonly budgetBytes: number
  private readonly warnAtRatio: number

  constructor(options: MemoryGovernorOptions = {}) {
    this.budgetBytes = options.budgetBytes ?? MEMORY_BUDGET_BYTES
    this.warnAtRatio = options.warnAtRatio ?? 0.8
  }

  /** Replace a consumer's retained-byte report (idempotent per consumer). */
  setConsumer(id: string, bytes: number): void {
    this.consumers.set(id, Math.max(0, bytes))
  }

  release(id: string): void {
    this.consumers.delete(id)
  }

  retainedBytes(): number {
    let sum = 0
    for (const bytes of this.consumers.values()) sum += bytes
    return sum
  }

  pressure(): MemoryPressure {
    const retainedBytes = this.retainedBytes()
    const ratio = retainedBytes / this.budgetBytes
    const level: MemoryPressureLevel =
      ratio >= 1 ? 'over' : ratio >= this.warnAtRatio ? 'warn' : 'ok'
    return { level, ratio, retainedBytes, budgetBytes: this.budgetBytes }
  }
}
