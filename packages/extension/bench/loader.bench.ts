/**
 * M11 (milestones/M11.md) bench — the loader gate and the boot critical
 * path.
 *
 * M11.md acceptance criterion pinned here (quoted verbatim):
 *   "Time-to-interactive of the composer features does not regress
 *   (benchmark)."
 *
 * The loader runs at `document_start` on every matched Google page, so its
 * decision must be effectively free, and the boot critical path (everything
 * boot.js does BEFORE the feature chunks resolve: adapter construction,
 * FeatureHost wiring over the registry shape) is the TTI proxy the composer
 * features hang off. Budgets:
 *   - loader gate decision <= 0.05 ms p95 (it is a URL parse + two params);
 *   - boot critical path (adapter + host construction, 9-feature registry
 *     shape) <= 5 ms p95 — the pre-M11 host construction measured ~0.2 ms
 *     (feature-host bench), the budget leaves headroom for the adapter.
 */
import { performance } from 'node:perf_hooks'
import { parseHTML } from 'linkedom'
import { shouldBootAiMode } from '../src/content.ts'
import { createGoogleAiModeAdapter } from '../src/adapters/google-ai-mode/index.ts'
import {
  createFeatureHost,
  type FeatureContext,
  type FeatureDefinition,
} from '../src/features/host.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]!
}

const URL_CLASSES = [
  ['https', ':', '//', 'www', '.google.com', '/'].join(''),
  ['https', ':', '//', 'www', '.google.com', '/search', '?q=typescript+union'].join(''),
  ['https', ':', '//', 'www', '.google.com', '/search', '?q=x&udm=50'].join(''),
  ['https', ':', '//', 'www', '.google.com', '/search', '?q=x&atvm=1'].join(''),
  ['https', ':', '//', 'www', '.google.com', '/search', '?q=x&udm=50&hl=fr'].join(''),
  ['', 'not a url'].join(''),
]

// 1. The gate decision cost (document_start, every matched page).
for (let i = 0; i < 500; i++) for (const u of URL_CLASSES) shouldBootAiMode(u)
const gateTimings: number[] = []
for (let i = 0; i < 2000; i++) {
  const t0 = performance.now()
  let hit = 0
  for (const u of URL_CLASSES) if (shouldBootAiMode(u)) hit++
  gateTimings.push(performance.now() - t0)
  if (hit !== 3) throw new Error(`gate sanity failed: ${hit}`)
}
const gateP95 = percentile(
  gateTimings.slice().sort((a, b) => a - b),
  95
)
console.log(`loader gate (6 URLs): p95 ${gateP95.toFixed(4)} ms (budget 0.05)`)
if (gateP95 > 0.05) {
  console.error('FAIL: loader gate over budget')
  process.exit(1)
}

// 2. Boot critical path: adapter construction + host wiring over the
// registry shape (the chunks have NOT resolved yet — that is the point).
const { document } = parseHTML(
  `<!doctype html><html><body><form role="search"><div data-xid="aim-mars-input-plate"><textarea></textarea><button type="button"></button></div></form></body></html>`
)
const adapter = createGoogleAiModeAdapter({ doc: document })
const ctx: FeatureContext = {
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
  adapter,
  scheduler: (fn) => fn(),
  ui: { showToast: () => undefined },
}
// 9 features, one dep — the registry shape without the Lingui macros.
const registryShape: FeatureDefinition[] = Array.from({ length: 9 }, (_, i) => ({
  id: `shape-${i}`,
  deps: i === 1 ? ['shape-0'] : undefined,
  init: () => undefined,
}))
for (let i = 0; i < 100; i++) {
  createGoogleAiModeAdapter({ doc: document })
  createFeatureHost({ features: registryShape, ctx, url: () => '' }).dispose()
}
const bootTimings: number[] = []
for (let i = 0; i < 1000; i++) {
  const t0 = performance.now()
  const a = createGoogleAiModeAdapter({ doc: document })
  const host = createFeatureHost({
    features: registryShape,
    ctx: { ...ctx, adapter: a },
    url: () => '',
  })
  host.dispose()
  bootTimings.push(performance.now() - t0)
}
const bootP95 = percentile(
  bootTimings.slice().sort((a, b) => a - b),
  95
)
console.log(`boot critical path (adapter + host): p95 ${bootP95.toFixed(4)} ms (budget 5)`)
if (bootP95 > 5) {
  console.error('FAIL: boot critical path over budget')
  process.exit(1)
}
console.log('OK: loader bench within budgets')
