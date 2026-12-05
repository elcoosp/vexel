/**
 * M5 (milestones/M5.md) — error boundaries keep features independent.
 *
 * M5.md acceptance criterion pinned here:
 *   - "A thrown error inside the repair feature leaves palette, export and
 *     paste working (E2E with injected fault)." The full E2E harness runs in
 *     CI; this DOM suite injects the same fault at the same boundary
 *     (content.ts boots every feature through `guard.runInit`), asserting
 *     that the other features still initialize and the degraded state is
 *     reported for the popup indicator.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { createFeatureGuard } from '../../src/logging/guard'
import { createLogger } from '../../src/logging/logger'

interface FeatureState {
  inited: string[]
  disposed: string[]
}

function bootFeatures(guard: ReturnType<typeof createFeatureGuard>, state: FeatureState) {
  const inits: Record<string, () => () => void> = {
    'dom-booster': () => () => state.disposed.push('dom-booster'),
    palette: () => () => state.disposed.push('palette'),
    'code-repair': () => {
      throw new Error('injected fault: repair init exploded')
    },
    'thread-tools': () => () => state.disposed.push('thread-tools'),
    'code-save': () => () => state.disposed.push('code-save'),
  }
  for (const [name, init] of Object.entries(inits)) {
    const dispose = guard.runInit(name, init)
    if (dispose) state.inited.push(name)
  }
}

describe('M5 — an injected fault in code-repair leaves the other features alive', () => {
  const disposers: Array<() => void> = []

  afterEach(() => {
    for (const dispose of disposers) dispose()
    disposers.length = 0
  })

  it('palette/export/paste still boot; repair is degraded and reported', () => {
    const logger = createLogger({ getLevel: () => 'debug', now: () => 1 })
    const guard = createFeatureGuard({ logger, now: () => 1 })
    const state: FeatureState = { inited: [], disposed: [] }

    bootFeatures(guard, state)

    expect(state.inited.sort()).toEqual(['code-save', 'dom-booster', 'palette', 'thread-tools'])
    expect(guard.isDegraded('code-repair')).toBe(true)
    expect(guard.degraded()).toEqual(['code-repair'])
    // The fault was logged (English developer log), not swallowed.
    expect(logger.dump(10).some((e) => e.scope === 'code-repair')).toBe(true)
  })

  it('the degraded report is the popup indicator payload', () => {
    const logger = createLogger({ getLevel: () => 'debug', now: () => 1 })
    const guard = createFeatureGuard({ logger, now: () => 1 })
    const state: FeatureState = { inited: [], disposed: [] }
    bootFeatures(guard, state)
    // content.ts mirrors exactly this shape to chrome.storage for the popup.
    const report = {
      degraded: guard.degraded(),
      crashCounts: Object.fromEntries(
        guard.degraded().map((name) => [name, guard.crashCount(name)])
      ),
    }
    expect(report).toEqual({ degraded: ['code-repair'], crashCounts: { 'code-repair': 1 } })
  })
})
