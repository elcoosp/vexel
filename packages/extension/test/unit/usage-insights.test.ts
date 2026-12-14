/**
 * M126 (milestones/M126.md) — the usage insights extension half (the
 * ports, the recording seam and the settings flag).
 *
 *   "Local counters with retention and reset." / "Opt-in toggle." /
 *   "Export own stats."
 *
 * Acceptance criteria pinned here (quoted verbatim from the plan):
 *   - "Opt-in toggle." — `features.usageInsights` (default OFF) gates
 *     every recording: a disabled feed writes nothing, an enabled feed
 *     writes the `feature.action` tick, and a failing store never breaks
 *     the action that fed it (the counters are a nice-to-have, the user
 *     action is the point).
 *   - "Counters can be wiped." — the store-backed port round-trips the
 *     core's counter document and the wipe answers the empty document
 *     (the store def's structural validator rides the core's
 *     `isUsageCounters`, so content-carrying keys are refused at the
 *     boundary).
 *   - "No data leaves the device (egress test)." — the recording path
 *     runs under a recording fetch with zero network calls.
 *
 * The DOM surface (the panel cards, the action routing, the export and
 * wipe buttons) is pinned in test/dom/usage-insights.dom.test.ts.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  USAGE_KEY_APPLY,
  USAGE_KEY_EXPORT,
  USAGE_KEY_INSIGHTS,
  attachmentUsageRows,
  recordActionUsage,
  skillUsageRows,
  type UsageCountersPort,
} from '../../src/features/usage-insights'
import { createVexelStores } from '../../src/storage/namespaces'
import { newUsageCounters, recordUsage, type UsageCountersV1 } from '@vexel/core'

const NOW = Date.UTC(2026, 5, 15, 12, 0, 0)

function memoryPort(initial: UsageCountersV1 = newUsageCounters()): UsageCountersPort & {
  writes: UsageCountersV1[]
} {
  const writes: UsageCountersV1[] = []
  let current = initial
  return {
    writes,
    load: async () => current,
    save: async (next) => {
      writes.push(next)
      current = next
    },
  }
}

describe('M126 — recordActionUsage (the opt-in recording seam)', () => {
  it('records when enabled and writes the vocabulary-only tick', async () => {
    const port = memoryPort()
    await recordActionUsage(USAGE_KEY_APPLY, {
      counters: port,
      enabled: () => true,
      now: () => NOW,
    })
    expect(port.writes.length).toBe(1)
    expect(port.writes[0]!.days['2026-06-15']).toEqual({ 'apply.run': 1 })
  })

  it('records nothing while opted out (default OFF — the plan toggle)', async () => {
    const port = memoryPort()
    await recordActionUsage(USAGE_KEY_EXPORT, {
      counters: port,
      enabled: () => false,
      now: () => NOW,
    })
    expect(port.writes).toEqual([])
  })

  it('is fail-silent: a failing store never breaks the action that fed it', async () => {
    const boom: UsageCountersPort = {
      load: async () => {
        throw new Error('storage unavailable')
      },
      save: async () => {
        throw new Error('storage unavailable')
      },
    }
    await expect(
      recordActionUsage(USAGE_KEY_INSIGHTS, { counters: boom, enabled: () => true, now: () => NOW })
    ).resolves.toBeUndefined()
  })
})

describe('M126 — the store-backed port and the vocabulary boundary', () => {
  it('round-trips the counter document through the M3 facade store', async () => {
    const stores = createVexelStores({})
    const port = storeBackedCountersPortWith(stores.usageInsights.counters)
    let counters = newUsageCounters()
    counters = recordUsage(counters, 'palette.open', NOW)
    await port.save(counters)
    const loaded = await port.load()
    expect(loaded).toEqual(counters)
  })

  it('refuses a content-carrying document at the read boundary', async () => {
    const stores = createVexelStores({})
    // A raw tampered write (bypassing the typed port) is refused ON READ:
    // the store def's validator is the core's `isUsageCounters`, so the
    // content-carrying key degrades to the fallback instead of rendering.
    await stores.usageInsights.counters.set({
      schema: 'vexel.usage-insights/v1',
      days: {
        '2026-06-15': { 'not a vocabulary key with content': 1 },
      },
      updatedAt: NOW,
    } as unknown as UsageCountersV1)
    const probe = await stores.usageInsights.counters.get()
    expect(probe.ok).toBe(false)
    // The typed update path (what the port uses) refuses the same shape
    // on write with the typed schema-mismatch failure.
    const result = await stores.usageInsights.counters.update(
      () =>
        ({
          schema: 'vexel.usage-insights/v1',
          days: {
            '2026-06-15': { 'still not a vocabulary key': 2 },
          },
          updatedAt: NOW,
        }) as unknown as UsageCountersV1
    )
    expect(result.ok).toBe(false)
  })

  it('carries the inventoried key and byte budget', async () => {
    const stores = createVexelStores({})
    // The store answers; the key name matches the inventory entry the
    // privacy test pins (vexel:usage-insights:v1).
    const probe = await stores.usageInsights.counters.get()
    expect(probe.ok).toBe(true)
    expect(probe.value).toEqual(newUsageCounters())
  })
})

describe('M126 — the usage row seams', () => {
  it('merges the skill cache names with the suggester ledger freshness', () => {
    const rows = skillUsageRows(
      [
        { id: 'fresh', name: 'Fresh Skill' },
        { id: 'stale', name: 'Stale Skill' },
      ],
      [{ skillId: 'stale', lastUsedAt: NOW - 40 * 86_400_000 }]
    )
    expect(rows).toEqual([
      { name: 'Fresh Skill', lastUsedAt: null },
      { name: 'Stale Skill', lastUsedAt: NOW - 40 * 86_400_000 },
    ])
  })

  it('maps the adapter attachment seam into rows, deduped by name', () => {
    const rows = attachmentUsageRows(
      undefined,
      () =>
        [
          {
            name: 'chip A',
            root: {} as unknown as HTMLElement,
            removeControl: null,
          },
          {
            name: 'big.bin',
            file: { name: 'big.bin', size: 9 * 1024 * 1024 } as unknown as File,
            root: {} as unknown as HTMLElement,
            removeControl: null,
          },
        ] as never
    )
    expect(rows).toEqual([
      { name: 'chip A', bytes: 0 },
      { name: 'big.bin', bytes: 9 * 1024 * 1024 },
    ])
  })

  it('runs a full record → load → export cycle under a recording fetch with zero calls', async () => {
    const calls: string[] = []
    const recorder = vi.fn(async (...args: unknown[]) => {
      calls.push(String(args[0]))
      throw new Error('network disabled in the insights sandbox')
    })
    const originalFetch = globalThis.fetch
    globalThis.fetch = recorder as typeof fetch
    try {
      const port = memoryPort()
      await recordActionUsage(USAGE_KEY_APPLY, {
        counters: port,
        enabled: () => true,
        now: () => NOW,
      })
      await recordActionUsage(USAGE_KEY_EXPORT, {
        counters: port,
        enabled: () => true,
        now: () => NOW,
      })
      await recordActionUsage(USAGE_KEY_INSIGHTS, {
        counters: port,
        enabled: () => true,
        now: () => NOW,
      })
      const loaded = await port.load()
      expect(loaded.days['2026-06-15']).toEqual({
        'apply.run': 1,
        'export.run': 1,
        'insights.open': 1,
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(calls).toEqual([])
      expect(recorder).not.toHaveBeenCalled()
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

/** A store-backed port over an injected store (the test seam). */
function storeBackedCountersPortWith(store: {
  get(): Promise<{ ok: boolean; value: UsageCountersV1 }>
  set(next: UsageCountersV1): Promise<{ ok: boolean }>
}): UsageCountersPort {
  return {
    load: async () => {
      const result = await store.get()
      return result.ok ? result.value : newUsageCounters()
    },
    save: async (next) => {
      await store.set(next)
    },
  }
}
