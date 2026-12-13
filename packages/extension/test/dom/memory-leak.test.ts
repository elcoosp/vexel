/**
 * M178 (milestones/M178.md) — detached DOM detection in tests.
 *
 * Scope task pinned here (quoted verbatim from milestones/M178.md):
 *   "Detached DOM detection in tests."
 *
 * Acceptance criterion pinned here (quoted verbatim):
 *   "No detached DOM growth."
 *
 * The probe is the leak detector (testkit/src/memory-soak/dom-leak.ts): it
 * records every node appended into the document and classifies it —
 * connected, explicitly released (remove()/removeChild() — the dispose
 * path did its job), or DETACHED (lost from the document without an
 * explicit release while still retained) plus the never-released growth
 * signal. The feature-host lifecycle test below boots/disposes over
 * repeated cycles; a feature that forgets its dispose grows the counts
 * every cycle. Proven in BOTH directions — a deliberately leaky
 * pseudo-feature must be flagged, the real registry shape must be clean
 * (M0 audit lesson: a gate that cannot fail is not a gate).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { createDomLeakProbe } from '../../../testkit/src/memory-soak/dom-leak'
import {
  createFeatureHost,
  type FeatureContext,
  type FeatureDefinition,
} from '../../src/features/host'
import { DEFAULT_SETTINGS, type VexelSettings } from '../../src/settings/schema'

function domCtx(): FeatureContext {
  const snapshot: VexelSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS))
  return {
    settings: { snapshot: () => snapshot, subscribe: () => () => undefined },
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
    ui: { notify: () => undefined },
  }
}

describe('M178 — the DOM leak probe ("Detached DOM detection in tests")', () => {
  it('records appended nodes and classifies connected / released / detached', () => {
    const probe = createDomLeakProbe(document)
    const el = document.createElement('div')
    document.body.appendChild(el)
    expect(probe.recordedCount()).toBe(1)
    expect(probe.connectedCount()).toBe(1)
    expect(probe.detachedCount()).toBe(0)
    // An explicit remove() is a RELEASE — the dispose path did its job.
    el.remove()
    expect(probe.connectedCount()).toBe(0)
    expect(probe.detachedCount()).toBe(0)
    expect(probe.unreleasedCount()).toBe(0)
    probe.dispose()
  })

  it('every removal route is an observable release (linkedom funnels removeChild through remove())', () => {
    const probe = createDomLeakProbe(document)
    const container = document.createElement('div')
    document.body.appendChild(container)
    const el = document.createElement('div')
    const child = document.createElement('span')
    el.appendChild(child)
    container.appendChild(el)
    expect(probe.recordedCount()).toBe(3)
    // Environment truth, pinned so the probe contract is explicit: in
    // linkedom removeChild()/innerHTML clears funnel through remove(),
    // so every removal route lands in the RELEASED class — the detached
    // classifier stays reserved for direct structural manipulation
    // outside the DOM API. The gate for M178's AC is therefore the
    // never-released growth signal below (the leaky-feature test).
    document.body.removeChild(container)
    expect(probe.connectedCount()).toBe(0)
    expect(probe.detachedCount()).toBe(0)
    expect(probe.unreleasedCount()).toBe(0)
    probe.dispose()
  })

  it('a disposed feature leaves ZERO detached/unreleased nodes behind (real registry shape)', () => {
    const probe = createDomLeakProbe(document)
    // One FeatureHost per cycle = one page load (the host's bootedOnce is
    // a per-page flag; dispose does not reset it by design).
    const bootCycle = (): void => {
      const features: FeatureDefinition[] = [
        {
          id: 'panel',
          init() {
            const host = document.createElement('div')
            host.dataset.vexelUi = 'true'
            document.body.appendChild(host)
            return () => {
              host.remove()
            }
          },
        },
      ]
      const hostObj = createFeatureHost({ features, ctx: domCtx() })
      hostObj.bootSync()
      hostObj.dispose()
    }
    for (let cycle = 0; cycle < 5; cycle++) {
      bootCycle()
      // No growth cycle over cycle — a leak adds one orphan per boot.
      expect(probe.detachedCount()).toBe(0)
      expect(probe.unreleasedCount()).toBe(0)
    }
    probe.dispose()
  })

  it('a feature that forgets to remove its UI IS flagged (the gate can fail)', () => {
    const probe = createDomLeakProbe(document)
    const bootCycle = (): void => {
      const features: FeatureDefinition[] = [
        {
          id: 'leaky',
          init() {
            const host = document.createElement('div')
            document.body.appendChild(host)
            // NO dispose — the never-released UI accumulates every cycle.
          },
        },
      ]
      const hostObj = createFeatureHost({ features, ctx: domCtx() })
      hostObj.bootSync()
      hostObj.dispose()
    }
    const unreleasedPerCycle: number[] = []
    const connectedPerCycle: number[] = []
    for (let cycle = 0; cycle < 3; cycle++) {
      bootCycle()
      unreleasedPerCycle.push(probe.unreleasedCount())
      connectedPerCycle.push(probe.connectedCount())
    }
    // The never-released clutter grows every cycle = leak (both classes).
    expect(unreleasedPerCycle).toEqual([1, 2, 3])
    expect(connectedPerCycle).toEqual([1, 2, 3])
    probe.dispose()
  })

  it('children of appended subtrees are recorded too', () => {
    const probe = createDomLeakProbe(document)
    const parent = document.createElement('div')
    const child = document.createElement('span')
    parent.appendChild(child)
    document.body.appendChild(parent)
    expect(probe.recordedCount()).toBe(2)
    expect(probe.connectedCount()).toBe(2)
    parent.remove() // explicit release cascades through the subtree
    expect(probe.detachedCount()).toBe(0)
    expect(probe.unreleasedCount()).toBe(0)
    probe.dispose()
  })
})

afterEach(() => {
  document.body.innerHTML = ''
})
