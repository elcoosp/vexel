/**
 * M6 example — the feature host: registry, lifecycle, kill switches.
 *
 * The same FeatureHost runs the nine Vexel capabilities inside the content
 * script (features/registry.ts). Here it runs on synthetic features to show
 * the whole contract under plain node: topological boot order, cycle
 * detection, the per-feature kill switch flipping live, `?vexel=off` as the
 * page-level master switch, and reverse-order disposal.
 *
 * Run: node examples/feature-host.mts
 */
import {
  createFeatureHost,
  type FeatureContext,
  type FeatureDefinition,
} from '../packages/extension/src/features/host.ts'

// A minimal ctx: no chrome, no DOM — the host is a pure module (M6 design).
const ctx: FeatureContext = {
  settings: {
    snapshot: () => ({ features: { palette: true } }) as never,
    subscribe: () => () => undefined,
  },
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
      error: { code: 'BRIDGE_DOWN', message: 'example' },
    })) as FeatureContext['rpc'],
  adapter: undefined,
  scheduler: (fn) => fn(),
  ui: { showToast: () => undefined },
}

// Three capabilities with a declared dependency: the palette needs the
// recents cache hydrated first (the real registry declares the same edge).
let events: string[] = []
const features: FeatureDefinition[] = [
  {
    id: 'palette',
    deps: ['recents'],
    init: () => {
      events.push('init:palette (after its declared dep)')
      return () => events.push('dispose:palette')
    },
  },
  {
    id: 'recents',
    init: () => {
      events.push('init:recents')
      return () => events.push('dispose:recents')
    },
  },
]

const host = createFeatureHost({ features, ctx, url: () => 'https://example.test/search?q=1' })
host.bootSync()
console.log('boot order:', host.booted())
console.log(events.join('\n'))

// Cycle detection: a broken registry fails fast at construction.
try {
  createFeatureHost({
    features: [
      { id: 'a', deps: ['b'], init: () => undefined },
      { id: 'b', deps: ['a'], init: () => undefined },
    ],
    ctx,
  })
} catch (err) {
  console.log('cycle rejected:', (err as Error).message)
}

// Kill switch: flipping features.palette off disposes the feature
// synchronously (its UI goes away immediately); flipping it back on
// re-inits in dependency order.
events = []
let palette = true
const mutableCtx: FeatureContext = {
  ...ctx,
  settings: {
    snapshot: () => ({ features: { palette } }) as never,
    subscribe: () => () => undefined,
  },
}
const liveHost = createFeatureHost({
  features: [
    {
      id: 'palette',
      deps: ['recents'],
      init: () => {
        events.push('init:palette')
        return () => events.push('dispose:palette')
      },
    },
    { id: 'recents', init: () => undefined },
  ],
  ctx: mutableCtx,
})
liveHost.bootSync()
palette = false
liveHost.reconcile()
console.log('after kill switch:', events.join(' -> '), '| booted:', liveHost.booted())

// Master switch: ?vexel=off kills everything on the page.
let href = 'https://example.test/search?q=1&vexel=off'
const killed = createFeatureHost({
  features: [{ id: 'recents', init: () => undefined }],
  ctx,
  url: () => href,
})
killed.bootSync()
console.log('with ?vexel=off, booted:', killed.booted())
href = 'https://example.test/search?q=1'
killed.reconcile()
console.log('after navigating away from the kill URL, booted:', killed.booted())
killed.dispose()
