/**
 * M126 (milestones/M126.md) — Local usage insights and recommendations.
 *
 * "Provide a local-only dashboard of feature usage and suggest
 *  improvements (unused skills, large attachments, repeated manual
 *  steps)."
 *
 * Acceptance criteria pinned here (quoted verbatim from the plan):
 *   - "No data leaves the device (egress test)." — the engine runs under
 *     a recording fetch and observes zero network calls, and a static
 *     scan proves the module sources carry no network primitives.
 *   - "Counters can be wiped." — the full wipe answers the empty counter
 *     document (schema preserved) and a scoped wipe answers exactly the
 *     matching prefix removed.
 *   - "Insights actionable." — every derived card carries a non-empty
 *     action id the panel can route.
 *
 * Scope tasks served: "Local counters with retention and reset." (the
 * day-bucketed counters, the 90-day sweep and the wipes), "Insights
 * cards with actions." (the three card kinds the plan names: unused
 * skills, large attachments, repeated manual steps), "Export own
 * stats." (the versioned self-export). "Privacy inventory updates." and
 * the "Opt-in toggle." ride the extension half (the inventory entry and
 * the `features.usageInsights` flag, default OFF) and are pinned there.
 *
 * The plan's test plan: "Unit: counters." / "Privacy tests." (the
 * egress block below). The panel wiring is pinned in
 * packages/extension/test/unit/usage-insights.test.ts and
 * packages/extension/test/dom/usage-insights.dom.test.ts over the same
 * seam.
 *
 * Pure logic only: no `node:` imports, no DOM.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  LARGE_ATTACHMENT_BYTES,
  REPEAT_STEP_THRESHOLD,
  UNUSED_SKILL_DAYS,
  USAGE_INSIGHTS_VERSION,
  USAGE_MAX_DAYS,
  USAGE_MAX_KEYS_PER_DAY,
  USAGE_RETENTION_DAYS,
  dayKeyLocal,
  deriveUsageInsights,
  exportUsageStats,
  newUsageCounters,
  recordUsage,
  sweepUsageCounters,
  totalUses,
  usageInsightsCacheKey,
  wipeUsageCounters,
  type AttachmentUsageRow,
  type SkillUsageRow,
  type UsageCountersV1,
} from '../src/usage-insights.ts'

const DAY = 86_400_000
// A fixed instant whose LOCAL calendar day is stable in every CI timezone:
// 2026-06-15 12:00 UTC is midday everywhere between UTC-11 and UTC+12.
const NOW = Date.UTC(2026, 5, 15, 12, 0, 0)

function countersWith(
  days: Record<string, Record<string, number>>,
  updatedAt = NOW
): UsageCountersV1 {
  return { schema: USAGE_INSIGHTS_VERSION, days, updatedAt }
}

// ---------------------------------------------------------------------------
// Unit: counters ("Local counters with retention and reset.")
// ---------------------------------------------------------------------------

describe('M126 — local counters', () => {
  it('starts empty with the versioned schema', () => {
    const counters = newUsageCounters()
    expect(counters.schema).toBe(USAGE_INSIGHTS_VERSION)
    expect(counters.days).toEqual({})
    expect(counters.updatedAt).toBe(0)
  })

  it('derives the local day key from the timestamp (device-local, never UTC-forced)', () => {
    // The expectation is derived from the device's own calendar — the
    // engine must agree with it in every timezone, never force UTC.
    const expected = (ms: number): string => {
      const d = new Date(ms)
      return (
        String(d.getFullYear()) +
        '-' +
        String(d.getMonth() + 1).padStart(2, '0') +
        '-' +
        String(d.getDate()).padStart(2, '0')
      )
    }
    expect(dayKeyLocal(NOW)).toBe(expected(NOW))
    expect(dayKeyLocal(NOW - DAY)).toBe(expected(NOW - DAY))
    expect(dayKeyLocal(NOW + 3 * DAY)).toBe(expected(NOW + 3 * DAY))
    // Two instants 48 h apart always land on different local dates.
    expect(dayKeyLocal(NOW)).not.toBe(dayKeyLocal(NOW + 2 * DAY))
    expect(() => dayKeyLocal(Number.NaN)).toThrow(RangeError)
    expect(() => dayKeyLocal(-1)).toThrow(RangeError)
  })

  it('records into day buckets and accumulates counts', () => {
    let counters = newUsageCounters()
    counters = recordUsage(counters, 'palette.open', NOW)
    counters = recordUsage(counters, 'palette.open', NOW)
    counters = recordUsage(counters, 'export.run', NOW)
    expect(counters.days['2026-06-15']).toEqual({ 'palette.open': 2, 'export.run': 1 })
    expect(counters.updatedAt).toBe(NOW)
    // A different local day buckets separately.
    counters = recordUsage(counters, 'palette.open', NOW - DAY)
    expect(counters.days['2026-06-14']).toEqual({ 'palette.open': 1 })
    expect(totalUses(counters, 'palette.open')).toBe(3)
    expect(totalUses(counters, 'export.run')).toBe(1)
    expect(totalUses(counters, 'palette.')).toBe(3)
    expect(totalUses(counters, 'nothing.')).toBe(0)
  })

  it('rejects malformed action keys and non-finite timestamps (fail closed)', () => {
    const counters = newUsageCounters()
    expect(() => recordUsage(counters, 'palette', NOW)).toThrow(RangeError)
    expect(() => recordUsage(counters, 'Palette.Open', NOW)).toThrow(RangeError)
    expect(() => recordUsage(counters, 'palette..open', NOW)).toThrow(RangeError)
    expect(() => recordUsage(counters, 'palette.open', Number.NaN)).toThrow(RangeError)
    // An unknown-shaped document is refused, never repaired silently.
    expect(() =>
      recordUsage(
        { schema: 'nope', days: {}, updatedAt: 0 } as unknown as UsageCountersV1,
        'a.b',
        NOW
      )
    ).toThrow(RangeError)
  })

  it('enforces the per-day key cap and the per-key count cap honestly', () => {
    let counters = newUsageCounters()
    for (let i = 0; i < USAGE_MAX_KEYS_PER_DAY; i++) {
      counters = recordUsage(counters, 'step.k' + String(i), NOW)
    }
    expect(() => recordUsage(counters, 'step.overflow', NOW)).toThrow(RangeError)
    // One key saturates at the per-key cap; further records refuse.
    const full = countersWith({ '2026-06-15': { 'palette.open': 10_000 } })
    expect(() => recordUsage(full, 'palette.open', NOW)).toThrow(RangeError)
  })

  it('sweeps day buckets older than the 90-day retention window', () => {
    const days: Record<string, Record<string, number>> = {}
    days[dayKeyLocal(NOW - (USAGE_RETENTION_DAYS + 2) * DAY)] = { 'palette.open': 1 }
    days[dayKeyLocal(NOW - USAGE_RETENTION_DAYS * DAY)] = { 'palette.open': 1 }
    days[dayKeyLocal(NOW - DAY)] = { 'palette.open': 1 }
    days[dayKeyLocal(NOW)] = { 'palette.open': 1 }
    const swept = sweepUsageCounters(countersWith(days), NOW)
    // The boundary day (exactly retention days old) stays; everything
    // older than the window is gone.
    expect(Object.keys(swept.days).sort()).toEqual(
      [
        dayKeyLocal(NOW - DAY),
        dayKeyLocal(NOW),
        dayKeyLocal(NOW - USAGE_RETENTION_DAYS * DAY),
      ].sort()
    )
  })

  it('caps the stored day buckets at the hard limit (oldest dropped)', () => {
    // The retention sweep already bounds the past; the hard cap guards a
    // tampered store whose buckets lie AROUND the window (future-dated
    // buckets survive the cutoff), so build the oversized document there.
    const days: Record<string, Record<string, number>> = {}
    for (let i = -39; i < USAGE_MAX_DAYS + 10 - 39; i++) {
      days[dayKeyLocal(NOW + i * DAY)] = { 'palette.open': 1 }
    }
    const swept = sweepUsageCounters(countersWith(days), NOW)
    expect(Object.keys(swept.days).length).toBe(USAGE_MAX_DAYS)
    // The newest buckets survive; the oldest are gone.
    expect(swept.days[dayKeyLocal(NOW + (USAGE_MAX_DAYS + 10 - 40) * DAY)]).toBeDefined()
    expect(swept.days[dayKeyLocal(NOW - 39 * DAY)]).toBeUndefined()
  })

  it('wipes everything, preserving only the schema (AC: "Counters can be wiped.")', () => {
    const counters = recordUsage(countersWith({ '2026-06-15': { 'palette.open': 2 } }), 'a.b', NOW)
    const wiped = wipeUsageCounters(counters)
    expect(wiped.schema).toBe(USAGE_INSIGHTS_VERSION)
    expect(wiped.days).toEqual({})
    expect(wiped.updatedAt).toBe(0)
  })

  it('wipes one scope by key prefix and leaves the rest untouched', () => {
    const counters = countersWith({
      '2026-06-15': { 'palette.open': 2, 'export.run': 1 },
      '2026-06-14': { 'palette.open': 1 },
    })
    const wiped = wipeUsageCounters(counters, 'palette.')
    expect(wiped.days['2026-06-15']).toEqual({ 'export.run': 1 })
    // The emptied bucket is dropped from the document entirely.
    expect(wiped.days['2026-06-14']).toBeUndefined()
    expect(totalUses(wiped, 'palette.')).toBe(0)
    expect(totalUses(wiped, 'export.')).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// Insights cards ("Insights cards with actions.")
// ---------------------------------------------------------------------------

describe('M126 — insights derivation', () => {
  it('answers zero cards for an empty counter document (no invented insights)', () => {
    const result = deriveUsageInsights(newUsageCounters(), {}, NOW)
    expect(result.cards).toEqual([])
  })

  it('flags a repeated manual step only past the threshold, with the count', () => {
    const below = countersWith({ '2026-06-15': { 'export.run': REPEAT_STEP_THRESHOLD - 1 } })
    expect(deriveUsageInsights(below, {}, NOW).cards).toEqual([])
    const at = countersWith({
      '2026-06-15': { 'export.run': REPEAT_STEP_THRESHOLD },
      '2026-06-14': { 'export.run': 2 },
    })
    const cards = deriveUsageInsights(at, {}, NOW).cards
    expect(cards.length).toBe(1)
    const card = cards[0]!
    expect(card.kind).toBe('repeated-step')
    expect(card.action).toBe('record-skill')
    expect(card.actionKey).toBe('export.run')
    expect(card.count).toBe(REPEAT_STEP_THRESHOLD + 2)
    expect(card.evidence.some((line) => line.includes(String(REPEAT_STEP_THRESHOLD + 2)))).toBe(
      true
    )
    // The card id is stable for the same inputs (panel memoization).
    expect(deriveUsageInsights(at, {}, NOW).cards[0]!.id).toBe(card.id)
  })

  it('flags an unused skill: never used, or quiet past the 30-day window', () => {
    const skills: SkillUsageRow[] = [
      { name: 'fresh-skill', lastUsedAt: NOW - DAY },
      { name: 'stale-skill', lastUsedAt: NOW - (UNUSED_SKILL_DAYS + 2) * DAY },
      { name: 'never-used', lastUsedAt: null },
    ]
    const cards = deriveUsageInsights(newUsageCounters(), { skills }, NOW).cards
    // Alphabetical by name (deterministic; never-used and stale rank the same).
    const flagged = cards.filter((c) => c.kind === 'unused-skill').map((c) => c.label)
    expect(flagged).toEqual(['never-used', 'stale-skill'])
    for (const card of cards) {
      expect(card.action).toBe('skill-manager')
    }
  })

  it('flags large attachments at the byte threshold, largest first', () => {
    const attachments: AttachmentUsageRow[] = [
      { name: 'small.bin', bytes: 1024 },
      { name: 'big.bin', bytes: LARGE_ATTACHMENT_BYTES * 2 },
      { name: 'edge.bin', bytes: LARGE_ATTACHMENT_BYTES },
    ]
    const cards = deriveUsageInsights(newUsageCounters(), { attachments }, NOW).cards.filter(
      (c) => c.kind === 'large-attachment'
    )
    expect(cards.map((c) => c.label)).toEqual(['big.bin', 'edge.bin'])
    expect(cards[0]!.bytes).toBe(LARGE_ATTACHMENT_BYTES * 2)
    for (const card of cards) {
      expect(card.action).toBe('attachment-manager')
    }
  })

  it('is deterministic: same inputs, byte-equal cards in the same order', () => {
    const counters = countersWith({
      '2026-06-15': { 'palette.open': 9, 'export.run': 7 },
      '2026-06-14': { 'apply.run': 5 },
    })
    const env = {
      skills: [{ name: 'z-skill', lastUsedAt: null }] as SkillUsageRow[],
      attachments: [{ name: 'a.bin', bytes: LARGE_ATTACHMENT_BYTES * 3 }] as AttachmentUsageRow[],
    }
    const a = deriveUsageInsights(counters, env, NOW)
    const b = deriveUsageInsights(counters, env, NOW)
    expect(a.cards).toEqual(b.cards)
    expect(a.cards.map((c) => c.kind)).toEqual([
      'repeated-step',
      'repeated-step',
      'repeated-step',
      'unused-skill',
      'large-attachment',
    ])
    // Repeated steps order by count desc: palette.open (9) before apply.run (5).
    expect(a.cards.map((c) => c.label).slice(0, 3)).toEqual([
      'palette.open',
      'export.run',
      'apply.run',
    ])
  })

  it('respects the counts sweep: swept days no longer feed repeated-step cards', () => {
    const counters = sweepUsageCounters(countersWith({ '2025-01-01': { 'export.run': 99 } }), NOW)
    expect(deriveUsageInsights(counters, {}, NOW).cards).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Export own stats ("Export own stats.")
// ---------------------------------------------------------------------------

describe('M126 — export own stats', () => {
  it('exports a versioned, self-contained document with the totals and cards', () => {
    const counters = countersWith({ '2026-06-15': { 'palette.open': 2 } })
    const derived = deriveUsageInsights(counters, {}, NOW)
    const doc = exportUsageStats(counters, derived.cards, NOW)
    expect(doc.schema).toBe(USAGE_INSIGHTS_VERSION)
    expect(doc.exportedAt).toBe(NOW)
    expect(doc.totals['palette.open']).toBe(2)
    expect(doc.days).toEqual(counters.days)
    expect(doc.insights).toEqual(derived.cards)
    // The export round-trips through JSON (the clipboard/file seam).
    expect(JSON.parse(JSON.stringify(doc))).toEqual(doc)
  })

  it('exports exactly zero counts after a wipe', () => {
    const counters = recordUsage(newUsageCounters(), 'palette.open', NOW)
    const wiped = wipeUsageCounters(counters)
    const doc = exportUsageStats(wiped, [], NOW)
    expect(doc.totals).toEqual({})
    expect(doc.insights).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Privacy: "No data leaves the device (egress test)."
// ---------------------------------------------------------------------------

describe('M126 — egress: the engine never reaches the network', () => {
  it('runs record/derive/sweep/export under a recording fetch and observes zero calls', () => {
    const calls: string[] = []
    const recorder = vi.fn(async (...args: unknown[]) => {
      calls.push(String(args[0]))
      throw new Error('network disabled in the insights sandbox')
    })
    const originalFetch = globalThis.fetch
    globalThis.fetch = recorder as typeof fetch
    try {
      let counters = newUsageCounters()
      counters = recordUsage(counters, 'palette.open', NOW)
      counters = recordUsage(counters, 'palette.open', NOW + 1)
      counters = sweepUsageCounters(counters, NOW + 2)
      const derived = deriveUsageInsights(
        counters,
        {
          skills: [{ name: 's', lastUsedAt: null }],
          attachments: [{ name: 'a', bytes: LARGE_ATTACHMENT_BYTES }],
        },
        NOW + 3
      )
      const doc = exportUsageStats(counters, derived.cards, NOW + 4)
      void doc
      expect(calls).toEqual([])
      expect(recorder).not.toHaveBeenCalled()
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  // M26: skipped while Stryker mutates — source-text scans read the
  // INSTRUMENTED text in the mutator sandbox, so pattern bans would flag
  // Stryker's own glue rather than the module. The pristine scan runs in
  // every normal vitest pass and in CI.
  it.skipIf(process.cwd().includes('.stryker-tmp'))(
    'static scan: the engine sources contain no network primitives',
    () => {
      const text = readFileSync(
        path.resolve(import.meta.dirname, '../src/usage-insights.ts'),
        'utf8'
      )
      for (const pattern of [
        'fetch(',
        'XMLHttpRequest',
        'WebSocket',
        'sendBeacon',
        "from 'node:",
        'import( ',
        "from 'http",
        "require('http",
      ]) {
        expect(text.includes(pattern), `usage-insights.ts must not contain ${pattern}`).toBe(false)
      }
    }
  )

  it('cache key: stable for equal inputs, different for different days', () => {
    const a = countersWith({ '2026-06-15': { 'palette.open': 2 } })
    const b = countersWith({ '2026-06-15': { 'palette.open': 2 } })
    const c = countersWith({ '2026-06-15': { 'palette.open': 3 } })
    expect(usageInsightsCacheKey(a)).toBe(usageInsightsCacheKey(b))
    expect(usageInsightsCacheKey(a)).not.toBe(usageInsightsCacheKey(c))
  })
})
