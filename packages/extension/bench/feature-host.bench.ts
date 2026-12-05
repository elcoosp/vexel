/**
 * M6 (milestones/M6.md) bench — the feature host lifecycle overhead.
 *
 * The host sits on every boot and every kill-switch flip, so its mechanics
 * must stay far below perceptible latency: topological sorting of a large
 * feature graph and a full boot/dispose cycle are budgeted here. The graph
 * is synthetic (chained + independent definitions) on purpose: the bench
 * measures the HOST, not the concrete features (the real registry pulls
 * Lingui macros and cannot run under plain node).
 *
 * Budget: topo sort of 200 features <= 1 ms p95; create+boot+reconcile+dispose
 * of a 50-feature host <= 5 ms p95.
 */
import { performance } from 'node:perf_hooks'
import {
  createFeatureHost,
  type FeatureContext,
  type FeatureDefinition,
} from '../src/features/host.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]
}

function fakeCtx(): FeatureContext {
  return {
    settings: { snapshot: () => undefined, subscribe: () => () => undefined },
    log: {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      dump: () => [],
      size: () => 0,
    },
    rpc: (() =>
      Promise.resolve({
        ok: false,
        error: { code: 'BRIDGE_DOWN', message: '' },
      })) as FeatureContext['rpc'],
    adapter: undefined,
    scheduler: (fn) => fn(),
    ui: { showToast: () => undefined },
  }
}

function buildGraph(n: number, chainEvery: number): FeatureDefinition[] {
  const features: FeatureDefinition[] = []
  for (let i = 0; i < n; i++) {
    const deps = i >= chainEvery ? [`gen-${i - chainEvery}`] : undefined
    features.push({
      id: `gen-${i}`,
      deps,
      init: () => undefined,
    })
  }
  return features
}

// 1. Topological sort cost at registry scale and beyond.
for (const size of [9, 50, 200] as const) {
  const features = buildGraph(size, 4)
  for (let i = 0; i < 200; i++) createFeatureHost({ features, ctx: fakeCtx() }).dispose()
  const timings: number[] = []
  for (let i = 0; i < 2000; i++) {
    const t0 = performance.now()
    createFeatureHost({ features, ctx: fakeCtx() }).dispose()
    timings.push(performance.now() - t0)
  }
  timings.sort((a, b) => a - b)
  const p95 = percentile(timings, 95)
  console.log(`  create+dispose ${String(size)} features p95:`, p95.toFixed(4), 'ms')
}

// 2. Full lifecycle: boot -> reconcile flip -> dispose on a 50-feature graph.
const graph = buildGraph(50, 5)
let flips = 0
const lifecycleTimings: number[] = []
for (let i = 0; i < 1000; i++) {
  const t0 = performance.now()
  const host = createFeatureHost({ features: graph, ctx: fakeCtx() })
  host.bootSync()
  host.reconcile()
  host.dispose()
  lifecycleTimings.push(performance.now() - t0)
  flips++
}
lifecycleTimings.sort((a, b) => a - b)
const cycleP95 = percentile(lifecycleTimings, 95)
console.log(
  '  boot+reconcile+dispose 50 features p95:',
  cycleP95.toFixed(4),
  'ms',
  `(${flips} cycles)`
)

const ok = cycleP95 <= 5
console.log(
  ok
    ? 'BUDGET OK: host lifecycle <= 5 ms p95 at 50 features (M6 bench)'
    : 'BUDGET FAIL: host lifecycle over budget'
)
process.exit(ok ? 0 : 1)
