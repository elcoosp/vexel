/**
 * M3 budget bench (milestones/M3.md): the facade sits on every read-modify-
 * write of extension state, so a get → update round-trip and a legacy
 * migration must stay far below the M2 rpc budget (0.3 ms p95).
 *
 * Measures, over 3000 iterations each, the p95 of:
 * 1. a plain get on an existing envelope,
 * 2. a locked update() round-trip (read → merge → write, in-memory port),
 * 3. a legacy v0.3.x raw read through the migration chain.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/storage.bench.ts`.
 */
import { performance } from 'node:perf_hooks'
import {
  defineStore,
  memoryAreaPort,
  memoryLockRunner,
  type StoreDef,
} from '../src/storage/store.ts'

interface RecentEntry {
  name: string
  relPath: string
  isDir: boolean
}

const RECENTS: StoreDef<RecentEntry[]> = {
  key: 'vexel:recent-files',
  version: 1,
  validate: (raw): raw is RecentEntry[] => Array.isArray(raw),
  migrations: { 0: (raw) => (Array.isArray(raw) ? raw : []) },
  fallback: [],
  maxBytes: 64 * 1024,
}

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))]
}

function measure(fn: () => Promise<unknown>, iterations: number): Promise<number[]> {
  return (async () => {
    const samples: number[] = []
    for (let i = 0; i < iterations; i++) {
      const t0 = performance.now()
      await fn()
      samples.push(performance.now() - t0)
    }
    samples.sort((a, b) => a - b)
    return samples
  })()
}

const ITERATIONS = 3000
const entries = Array.from({ length: 5 }, (_, i) => ({
  name: 'file' + i + '.ts',
  relPath: 'src/pkg' + i + '/file' + i + '.ts',
  isDir: false,
}))

// Warm-up + seeded state
const port = memoryAreaPort()
const locks = memoryLockRunner()
const store = defineStore(RECENTS, { area: port, locks, now: () => 1_000 })
await store.set(entries)

const legacyPort = memoryAreaPort({ 'vexel:recent-files': entries }) // raw v0.3.x shape
const legacyStore = defineStore(RECENTS, { area: legacyPort, locks: memoryLockRunner() })
await legacyStore.get()

const [getSamples, updateSamples, migrateSamples] = await Promise.all([
  measure(() => store.get(), ITERATIONS),
  measure(() => store.update((current) => [...current.slice(1), current[0]]), ITERATIONS),
  measure(() => legacyStore.get(), ITERATIONS),
])

console.log('M3 storage facade bench (' + ITERATIONS + ' iterations each):')
console.log('  get (envelope)           p95:', percentile(getSamples, 95).toFixed(4), 'ms')
console.log('  update (locked RMW)      p95:', percentile(updateSamples, 95).toFixed(4), 'ms')
console.log('  legacy migrate + get     p95:', percentile(migrateSamples, 95).toFixed(4), 'ms')
const worst = Math.max(
  percentile(getSamples, 95),
  percentile(updateSamples, 95),
  percentile(migrateSamples, 95)
)
const ok = worst <= 0.3
console.log(
  ok
    ? 'BUDGET OK: facade paths <= 0.3 ms p95 (M2 rpc budget)'
    : 'BUDGET FAIL: a facade path exceeds 0.3 ms p95'
)
process.exit(ok ? 0 : 1)
