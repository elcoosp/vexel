/**
 * M6 (milestones/M6.md) — the feature host: registry, lifecycle, kill
 * switches.
 *
 * ROADMAP.md §P1 M6 ("Feature registry, lifecycle and kill switches",
 * depends on M5) and M6.md scope pinned here:
 *   - "Define `Feature {id, deps, init(ctx): Disposable, when: Predicate}`
 *     and a `FeatureHost` that topologically sorts, boots in idle time and
 *     disposes in reverse order."
 *   - "Add `when` predicates (AI-Mode only, not in iframes, setting enabled)
 *     evaluated lazily; SPA navigations re-evaluate predicates."
 *   - "Kill switches: per-feature setting + `?vexel=off` URL param + popup
 *     toggle."
 *
 * Acceptance criteria pinned here (M6.md §Acceptance criteria):
 *   - "Disabling a feature in settings removes its UI immediately" — the
 *     reconcile pass disposes a booted feature as soon as its kill-switch
 *     setting flips (the leak harness proves the UI itself is gone).
 *   - `content.ts` contains no feature-specific logic — it only builds the
 *     `FeatureContext` and boots the host over `VEXEL_FEATURES`.
 */
import { describe, expect, it } from 'vitest'
import {
  createFeatureHost,
  type FeatureContext,
  type FeatureDefinition,
} from '../../src/features/host'
import { DEFAULT_SETTINGS, type VexelSettings } from '../../src/settings/schema'

type SettingsService = FeatureContext['settings']

function fakeCtx(settings?: SettingsService): FeatureContext {
  let snapshot: VexelSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS))
  return {
    settings: settings ?? {
      snapshot: () => snapshot,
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
}

describe('M6 — host: topological boot order and cycle detection', () => {
  it('boots in dependency order (deps first) and disposes in reverse', () => {
    const events: string[] = []
    const features: FeatureDefinition[] = [
      {
        id: 'palette',
        deps: ['recents'],
        init: () => {
          events.push('init:palette')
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
      {
        id: 'paste',
        init: () => {
          events.push('init:paste')
          return () => events.push('dispose:paste')
        },
      },
    ]
    const host = createFeatureHost({ features, ctx: fakeCtx() })
    host.bootSync()
    expect(events).toEqual(['init:recents', 'init:palette', 'init:paste'])
    expect(host.booted()).toEqual(['recents', 'palette', 'paste'])
    host.dispose()
    expect(events.slice(3)).toEqual(['dispose:paste', 'dispose:palette', 'dispose:recents'])
  })

  it('throws on a dependency cycle and on an unknown dependency', () => {
    const cycle: FeatureDefinition[] = [
      { id: 'a', deps: ['b'], init: () => undefined },
      { id: 'b', deps: ['a'], init: () => undefined },
    ]
    expect(() => createFeatureHost({ features: cycle, ctx: fakeCtx() })).toThrow(/cycle/)
    const missing: FeatureDefinition[] = [{ id: 'a', deps: ['nope'], init: () => undefined }]
    expect(() => createFeatureHost({ features: missing, ctx: fakeCtx() })).toThrow(
      /unknown feature/
    )
  })

  it('boots lazily through ctx.scheduler (idle time), not synchronously', () => {
    const features: FeatureDefinition[] = [{ id: 'paste', init: () => undefined }]
    let scheduled = 0
    const ctx = fakeCtx()
    ctx.scheduler = (fn) => {
      scheduled += 1
      fn()
    }
    const host = createFeatureHost({ features, ctx })
    host.boot()
    expect(scheduled).toBe(1)
    expect(host.booted()).toEqual(['paste'])
  })

  it('a feature without a Disposable (void init) is still tracked and disposed safely', () => {
    const features: FeatureDefinition[] = [{ id: 'recents', init: () => undefined }]
    const host = createFeatureHost({ features, ctx: fakeCtx() })
    host.bootSync()
    expect(host.booted()).toEqual(['recents'])
    expect(() => host.dispose()).not.toThrow()
  })
})

describe('M6 — host: kill switches', () => {
  it('a per-feature setting of false keeps the feature from booting (default features.<id>)', () => {
    const doc: VexelSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS))
    doc.features.palette = false
    const ctx = fakeCtx(staticSettings(doc))
    const features: FeatureDefinition[] = [
      { id: 'palette', init: () => undefined },
      { id: 'paste', init: () => undefined },
    ]
    const host = createFeatureHost({ features, ctx })
    host.bootSync()
    expect(host.booted()).toEqual(['paste'])
  })

  it('the dedicated legacy switches keep their identity (repair.enabled, virtualization.enabled)', () => {
    const doc: VexelSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS))
    doc.repair.enabled = false
    doc.virtualization.enabled = false
    const ctx = fakeCtx(staticSettings(doc))
    const features: FeatureDefinition[] = [
      { id: 'repair', killSwitchPath: 'repair.enabled', init: () => undefined },
      { id: 'virtualization', killSwitchPath: 'virtualization.enabled', init: () => undefined },
    ]
    const host = createFeatureHost({ features, ctx })
    host.bootSync()
    expect(host.booted()).toEqual([])
  })

  it('M6 acceptance: disabling a feature in settings disposes it immediately (UI removed live)', () => {
    const doc: VexelSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS))
    let disposed = 0
    const ctx = fakeCtx(liveSettings(doc))
    const features: FeatureDefinition[] = [
      {
        id: 'palette',
        init: () => () => {
          disposed += 1
        },
      },
    ]
    const host = createFeatureHost({ features, ctx })
    host.bootSync()
    expect(host.booted()).toEqual(['palette'])
    // The popup/options write flows through the controller's subscribers.
    const next = JSON.parse(JSON.stringify(doc)) as VexelSettings
    next.features.palette = false
    notifySettings(ctx, next, doc)
    expect(disposed).toBe(1)
    expect(host.booted()).toEqual([])
  })

  it('re-enabling a switch re-inits the feature (live propagation, both directions)', () => {
    const doc: VexelSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS))
    doc.features.palette = false
    let inits = 0
    const ctx = fakeCtx(liveSettings(doc))
    const host = createFeatureHost({
      features: [
        {
          id: 'palette',
          init: () => {
            inits += 1
            return () => undefined
          },
        },
      ],
      ctx,
    })
    host.bootSync()
    expect(host.booted()).toEqual([])
    const on = JSON.parse(JSON.stringify(doc)) as VexelSettings
    on.features.palette = true
    notifySettings(ctx, on, doc)
    expect(inits).toBe(1)
    expect(host.booted()).toEqual(['palette'])
  })

  it('`?vexel=off` is the page-level master kill switch (nothing boots, everything disposes)', () => {
    const features: FeatureDefinition[] = [
      { id: 'paste', init: () => undefined },
      { id: 'palette', init: () => undefined },
    ]
    let href = 'https://www.google.com/search?udm=50&q=test'
    const host = createFeatureHost({ features, ctx: fakeCtx(), url: () => href })
    host.bootSync()
    expect(host.booted()).toEqual(['paste', 'palette'])
    // SPA navigation to a killed URL disposes everything.
    href = 'https://www.google.com/search?udm=50&vexel=off'
    host.reconcile()
    expect(host.booted()).toEqual([])
    // Navigating back re-enables.
    href = 'https://www.google.com/search?udm=50'
    host.reconcile()
    expect(host.booted()).toEqual(['paste', 'palette'])
  })
})

describe('M6 — host: when predicates and SPA re-evaluation', () => {
  it('`when` is evaluated lazily at boot and re-evaluated on reconcile', () => {
    let aiMode = false
    let initCount = 0
    const ctx = fakeCtx()
    const features: FeatureDefinition[] = [
      {
        id: 'palette',
        when: () => aiMode,
        init: () => {
          initCount += 1
          return () => undefined
        },
      },
    ]
    const host = createFeatureHost({ features, ctx })
    host.bootSync()
    expect(initCount).toBe(0)
    aiMode = true
    // SPA navigation re-evaluates the predicates (M6 scope bullet).
    host.reconcile()
    expect(initCount).toBe(1)
    expect(host.booted()).toEqual(['palette'])
    aiMode = false
    host.reconcile()
    expect(host.booted()).toEqual([])
  })

  it('a feature is disposed when its dependency is disposed (declared coupling)', () => {
    const doc: VexelSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS))
    const ctx = fakeCtx(liveSettings(doc))
    const events: string[] = []
    const host = createFeatureHost({
      features: [
        {
          id: 'palette',
          deps: ['recents'],
          init: () => () => events.push('palette'),
        },
        { id: 'recents', init: () => () => events.push('recents') },
      ],
      ctx,
    })
    host.bootSync()
    const next = JSON.parse(JSON.stringify(doc)) as VexelSettings
    next.features.recents = false
    notifySettings(ctx, next, doc)
    // Reverse order: the dependent goes first, then the dependency.
    expect(events).toEqual(['palette', 'recents'])
    expect(host.booted()).toEqual([])
  })

  it('reconcile re-evaluates predicates (the popstate/navigatesuccess handlers call it — wiring pinned in the DOM leak suite)', () => {
    let aiMode = false
    const ctx = fakeCtx()
    const features: FeatureDefinition[] = [
      { id: 'palette', when: () => aiMode, init: () => undefined },
    ]
    const host = createFeatureHost({ features, ctx })
    host.bootSync()
    aiMode = true
    host.reconcile()
    expect(host.booted()).toEqual(['palette'])
  })
})

describe('M6 — host: error boundaries stay in place (M5 composition)', () => {
  it('a throwing init degrades only that feature; the others still boot', () => {
    const features: FeatureDefinition[] = [
      { id: 'paste', init: () => undefined },
      {
        id: 'repair',
        init: () => {
          throw new Error('injected fault')
        },
      },
      { id: 'palette', init: () => undefined },
    ]
    const host = createFeatureHost({ features, ctx: fakeCtx() })
    host.bootSync()
    expect(host.booted().sort()).toEqual(['palette', 'paste'])
    expect(host.degraded()).toEqual(['repair'])
  })
})

// ---------------------------------------------------------------------------
// settings fakes
// ---------------------------------------------------------------------------

function staticSettings(doc: VexelSettings): FeatureContext['settings'] {
  return {
    snapshot: () => doc,
    subscribe: () => () => undefined,
  }
}

function liveSettings(doc: VexelSettings): {
  snapshot(): VexelSettings
  subscribe(cb: (s: VexelSettings, prev: VexelSettings) => void): () => void
  __notify(next: VexelSettings, prev: VexelSettings): void
} {
  const subs = new Set<(s: VexelSettings, prev: VexelSettings) => void>()
  let current = doc
  return {
    // Like the real controller: snapshot() always reflects the latest
    // applied document, not the construction-time one.
    snapshot: () => current,
    subscribe: (cb) => {
      subs.add(cb)
      return () => subs.delete(cb)
    },
    __notify(next, prev) {
      current = next
      for (const cb of subs) cb(next, prev)
    },
  }
}

/** Notify a live-settings fake (the notify helper used by the tests above). */
function notifySettings(ctx: FeatureContext, next: VexelSettings, prev: VexelSettings): void {
  const service = ctx.settings as unknown as {
    __notify?: (next: VexelSettings, prev: VexelSettings) => void
  }
  service.__notify?.(next, prev)
}
