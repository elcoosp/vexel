/**
 * M178 example — memory governance and the leak soak.
 *
 * Walks the seams milestones/M178.md added: the plan-pinned budget lines
 * ("8 h soak: heap growth < 5%/h after warm-up"; "500 turns keep Vexel
 * memory < 40 MB"), the bounded LRU that replaced the code-save merge-base
 * map, the WeakRef/FinalizationRegistry weak-value cache (registry port
 * injectable, so GC is simulated deterministically), the Worker-facing
 * MemoryGovernor pressure levels, and the soak harness's growth math over
 * a bounded vs leaky consumer — detection proven in both directions.
 *
 * Run: node examples/memory-soak.mts
 */
import {
  BoundedLruCache,
  MemoryGovernor,
  MEMORY_BUDGET_BYTES,
  WeakValueCache,
  type WeakRegistryFactory,
} from '../packages/core/src/memory.ts'
import { diffHeap, runMemorySoak } from '../packages/testkit/src/memory-soak/soak.ts'

console.log(
  'budgets: soak growth < 5%/h after warm-up; 500 turns < ' +
    MEMORY_BUDGET_BYTES / (1024 * 1024) +
    ' MB'
)

// 1. The bounded LRU (M178 scope: "bounded LRUs") — the shape the code-save
//    merge-base map now follows: 64 paths, retention flat no matter how
//    many distinct paths a long session writes.
const mergeBases = new BoundedLruCache<string, string>({ capacity: 64, sizeOf: (v) => v.length })
for (let i = 0; i < 500; i++) mergeBases.set('src/turn-' + i + '.ts', 'x'.repeat(2048))
console.log(
  'merge-base LRU: 500 distinct paths written → ' +
    mergeBases.size() +
    ' retained (' +
    mergeBases.stats().retainedBytes +
    ' bytes), evictions ' +
    mergeBases.stats().evictions
)

// 2. The weak-value cache (M178 scope: "WeakRef/FinalizationRegistry usage
//    where appropriate") with the injectable registry — GC simulated.
function fakeRegistry(): { factory: WeakRegistryFactory; collect(held: unknown): void } {
  const registered: Array<{ held: unknown }> = []
  let cleanup: ((held: unknown) => void) | null = null
  const factory: WeakRegistryFactory = (cb) => {
    cleanup = cb
    return {
      register(_target: object, held: unknown): void {
        registered.push({ held })
      },
      unregister(): boolean {
        return registered.pop() !== undefined
      },
    }
  }
  return { factory, collect: (held) => cleanup?.(held) }
}
const registry = fakeRegistry()
const weak = new WeakValueCache<string, { body: string }>({ registry: registry.factory })
weak.set('t1', { body: 'turn text' })
registry.collect('t1') // the GC collected the turn body
console.log(
  'weak cache: collected turn → get ' + String(weak.get('t1')),
  '— purgeDead ' + weak.purgeDead()
)

// 3. The Worker-facing governor (M178 scope: "Worker memory governance"):
//    consumers report retained bytes; pressure() classifies against the
//    plan's 40 MB line.
const governor = new MemoryGovernor({})
governor.setConsumer('turn-state', 500 * 48 * 1024) // ≈ 23.4 MB at 500 turns
console.log(
  'governor @500 turns: ' +
    governor.pressure().level +
    ' (' +
    (governor.pressure().ratio * 100).toFixed(0) +
    '% of budget)'
)
governor.setConsumer('turn-state', 500 * 96 * 1024) // ≈ 46.9 MB — unbounded leak
console.log('governor @leak: ' + governor.pressure().level + ' → drop evictable caches')

// 4. The soak harness ("Heap snapshot diffing across 8 h simulated
//    sessions"): bounded consumer passes, leaky consumer is FLAGGED.
function payload(turn: number): string {
  return 'turn ' + turn + ' ' + 'x'.repeat(48 * 1024)
}
const bounded = new BoundedLruCache<number, string>({ capacity: 500, sizeOf: (v) => v.length })
const okSoak = runMemorySoak({
  totalHours: 8,
  warmupHours: 2,
  turnsPerHour: 300,
  consumerTurn: (turn) => bounded.set(turn, payload(turn)),
  retainedBytes: () => bounded.stats().retainedBytes,
})
console.log('soak bounded: ' + okSoak.verdictLines.join(' | '))

const leaky = new Map<number, string>()
const badSoak = runMemorySoak({
  totalHours: 8,
  warmupHours: 2,
  turnsPerHour: 300,
  consumerTurn: (turn) => leaky.set(turn, payload(turn)),
  retainedBytes: () => {
    let bytes = 0
    for (const v of leaky.values()) bytes += v.length
    return bytes
  },
})
console.log('soak leaky: ' + badSoak.verdictLines.join(' | '))

// 5. The heap snapshot diff — the leak signal over a soak window.
const before = { Map: 40, HTMLElement: 120 }
const after = { Map: 55, HTMLElement: 118 }
const d = diffHeap(before, after)
console.log(
  'heap diff: net ' +
    d.netCount +
    ' objects → leakSuspect ' +
    String(d.leakSuspect) +
    ' (Map +' +
    d.byKind.Map +
    ', HTMLElement ' +
    d.byKind.HTMLElement +
    ')'
)

console.log('memory-soak example: bounded caches pass the soak, leaks are flagged')
