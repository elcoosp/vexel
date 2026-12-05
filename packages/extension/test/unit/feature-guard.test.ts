/**
 * M5 (milestones/M5.md) — the feature guard (error boundaries).
 *
 * M5.md scope pins:
 *   "Add `guard(featureName, fn)` wrapper: catches, logs once per signature,
 *   auto-disables the feature after 3 crashes in 60 s and surfaces a quiet
 *   indicator in the popup."
 *
 * Acceptance criterion pinned here (and in the DOM isolation test):
 *   - "A thrown error inside the repair feature leaves palette, export and
 *     paste working" — verified at the init-boundary layer by
 *     test/dom/crash-isolation.test.ts with an injected fault.
 */
import { describe, expect, it, vi } from 'vitest'
import { createFeatureGuard } from '../../src/logging/guard'
import { createLogger } from '../../src/logging/logger'

function guardWithNow() {
  let t = 0
  const logger = createLogger({ getLevel: () => 'debug', now: () => t })
  const guard = createFeatureGuard({
    logger,
    now: () => t,
    windowMs: 60_000,
    maxCrashes: 3,
  })
  const tick = (ms: number) => {
    t += ms
  }
  return { guard, tick, logger }
}

describe('M5 — guard: crashes are logged once per signature', () => {
  it('repeated identical failures log once, distinct signatures log again', () => {
    const { guard, logger } = guardWithNow()
    const boom = () => {
      throw new TypeError('cannot read properties of undefined (reading x)')
    }
    // Two identical faults (below the 3-crash disable threshold): one log.
    for (let i = 0; i < 2; i++) expect(guard.run('repair', boom)).toBeUndefined()
    const other = () => {
      throw new RangeError('index out of range')
    }
    expect(guard.run('repair', other)).toBeUndefined()
    const crashLogs = logger.dump(50).filter((e) => e.msg.includes('feature fault'))
    expect(crashLogs).toHaveLength(2)
    expect(crashLogs[0].msg).toContain('TypeError')
    expect(crashLogs[1].msg).toContain('RangeError')
  })

  it('a non-throwing call is untouched and returns the value', () => {
    const { guard } = guardWithNow()
    expect(guard.run('palette', () => 42)).toBe(42)
    expect(guard.degraded()).toEqual([])
  })
})

describe('M5 — guard: crash-loop detector auto-disables after 3 faults in 60 s', () => {
  it('disables the feature after the third crash inside the window', () => {
    const { guard, tick } = guardWithNow()
    const onAutoDisable = vi.fn()
    guard.onAutoDisable(onAutoDisable)
    const boom = () => {
      throw new Error('stream exploded')
    }
    expect(guard.run('repair', boom)).toBeUndefined()
    expect(guard.run('repair', boom)).toBeUndefined()
    tick(10_000)
    expect(guard.run('repair', boom)).toBeUndefined()
    expect(guard.isDegraded('repair')).toBe(true)
    expect(guard.degraded()).toEqual(['repair'])
    expect(onAutoDisable).toHaveBeenCalledWith('repair')
    // After auto-disable the (broken) feature body never runs again — the
    // boundary short-circuits with the disable fallback (undefined).
    expect(guard.run('repair', () => 'disabled-fallback')).toBeUndefined()
  })

  it('crashes older than the window roll off: the feature keeps running', () => {
    const { guard, tick } = guardWithNow()
    const boom = () => {
      throw new Error('transient')
    }
    expect(guard.run('repair', boom)).toBeUndefined()
    tick(30_000)
    expect(guard.run('repair', boom)).toBeUndefined()
    tick(31_000)
    // The first crash is now outside the 60 s window.
    expect(guard.run('repair', boom)).toBeUndefined()
    expect(guard.isDegraded('repair')).toBe(false)
    tick(1_000)
    expect(guard.run('repair', boom)).toBeUndefined()
    expect(guard.isDegraded('repair')).toBe(true)
  })

  it('features degrade independently', () => {
    const { guard } = guardWithNow()
    const boom = () => {
      throw new Error('boom')
    }
    for (let i = 0; i < 3; i++) expect(guard.run('export', boom)).toBeUndefined()
    expect(guard.degraded()).toEqual(['export'])
    expect(guard.run('paste', () => 'ok')).toBe('ok')
  })

  it('runInit isolates a failing feature: returns undefined and marks it degraded', () => {
    const { guard } = guardWithNow()
    const dispose = guard.runInit('code-repair', () => {
      throw new Error('init fault')
    })
    expect(dispose).toBeUndefined()
    expect(guard.isDegraded('code-repair')).toBe(true)
    // A healthy init passes its dispose through.
    const ok = guard.runInit('palette', () => () => 'teardown')
    expect(ok?.()).toBe('teardown')
    expect(guard.isDegraded('palette')).toBe(false)
  })

  it('reset() clears the degraded state (manual re-enable seam)', () => {
    const { guard } = guardWithNow()
    const boom = () => {
      throw new Error('boom')
    }
    for (let i = 0; i < 3; i++) expect(guard.run('repair', boom)).toBeUndefined()
    guard.reset()
    expect(guard.degraded()).toEqual([])
    expect(guard.crashCount('repair')).toBe(0)
  })
})
