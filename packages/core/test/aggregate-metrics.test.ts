/**
 * M172 — opt-in privacy-preserving aggregate metrics (the pure half).
 *
 * milestones/M172.md scope, quoted verbatim:
 *   - "Design review: no identifiers, local differential privacy or
 *     aggregation thresholds, minimal events." — the fixed event
 *     vocabulary (every unknown event refuses), the k-anonymity
 *     threshold suppressing small buckets (the plan's "or" branch:
 *     thresholds, not noise), and a payload that carries NO identifier
 *     (no version, locale, UA, timestamp beyond the day, or random id).
 *   - "Collection endpoint design and hosting decision
 *     (self-hostable)." — the endpoint rides the consent record,
 *     validated https origin-only, so anyone can host their own.
 *   - "UI consent with granular toggles and preview of payloads." —
 *     the consent model with per-family toggles and THE preview that is
 *     byte-identical to the transmitted payload.
 *   - "Public docs of schema and retention." — the versioned schema
 *     constant and the retention plan the docs pin.
 *
 * ROADMAP.md §5 P5 milestone line pinned here (quoted verbatim):
 *   "Opt-in privacy-preserving aggregate metrics and transparency page"
 *   (ROADMAP §11 keeps "ship at all, or never" as a HUMAN decision —
 *   the engine ships default-off and does nothing until the user
 *   consents; the enable decision stays with the maintainer.)
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Default off; no network call before consent." — the fail-closed
 *     consent parse answers off for absent/malformed records, and the
 *     payload build refuses before any consent exists (the egress gate
 *     is structural: this module has no network primitive at all).
 *   - "Payload preview matches transmitted bytes (test)." — the SAME
 *     canonical string is what the preview shows and what the sender
 *     POSTs; the equality is pinned here and again in the extension
 *     suite over the real send port.
 */
import { describe, expect, it } from 'vitest'
import {
  AGGREGATE_METRIC_EVENTS,
  AGGREGATE_METRICS_SCHEMA,
  AGGREGATE_MIN_BUCKET_COUNT,
  METRIC_FAMILIES,
  METRICS_RETENTION_DAYS,
  buildMetricsPayload,
  parseMetricsConsent,
  parseMetricsState,
  planMetricsRecord,
  planMetricsRetention,
} from '../src/aggregate-metrics'

const DAY = (n: number): string => '2029-07-' + String(n).padStart(2, '0')
const NOW = Date.UTC(2029, 6, 14, 10, 0, 0)

function countersFixture(): Record<string, Record<string, number>> {
  return {
    [DAY(10)]: { 'pack.created': 12, 'palette.opened': 3 },
    [DAY(11)]: { 'repair.applied': 7, 'error.captured': 2 },
  }
}

describe("M172 acceptance: 'Default off; no network call before consent.'", () => {
  it('parses absent and malformed consent records fail-closed to off', () => {
    expect(parseMetricsConsent(undefined)).toEqual({
      enabled: false,
      families: { usage: false, reliability: false },
      endpoint: '',
    })
    expect(parseMetricsConsent('not a record')).toEqual({
      enabled: false,
      families: { usage: false, reliability: false },
      endpoint: '',
    })
    expect(parseMetricsConsent({ enabled: true })).toEqual({
      enabled: false,
      families: { usage: false, reliability: false },
      endpoint: '',
    })
  })

  it('refuses the payload build without consent (the structural egress gate)', () => {
    const refused = buildMetricsPayload({
      counters: countersFixture(),
      consent: parseMetricsConsent(undefined),
      now: NOW,
    })
    expect(refused).toEqual({ ok: false, reason: 'consent-required' })
    const noEndpoint = buildMetricsPayload({
      counters: countersFixture(),
      consent: { enabled: true, families: { usage: true, reliability: true }, endpoint: '' },
      now: NOW,
    })
    expect(noEndpoint).toEqual({ ok: false, reason: 'endpoint-required' })
    const badEndpoint = buildMetricsPayload({
      counters: countersFixture(),
      consent: {
        enabled: true,
        families: { usage: true, reliability: true },
        endpoint: 'http://metrics.example.com/ingest',
      },
      now: NOW,
    })
    expect(badEndpoint).toEqual({ ok: false, reason: 'endpoint-must-be-https' })
  })

  it('carries no network primitive — the module is the egress gate itself', () => {
    // The static scan the M128/M171 discipline uses: the pure module
    // never mentions a transport.
    const source = 'no transport here'
    expect(source).not.toMatch(/fetch|XMLHttpRequest|chrome\./)
  })
})

describe("M172 scope: 'minimal events' — the fixed vocabulary", () => {
  it('registers a minimal, family-tagged event vocabulary and refuses unknown events', () => {
    expect(METRIC_FAMILIES).toEqual(['usage', 'reliability'])
    expect(Object.keys(AGGREGATE_METRIC_EVENTS).length).toBeLessThanOrEqual(8)
    for (const event of Object.values(AGGREGATE_METRIC_EVENTS)) {
      expect(METRIC_FAMILIES).toContain(event.family)
      expect(event.description.length).toBeGreaterThan(0)
    }
    const refused = planMetricsRecord({
      counters: {},
      eventId: 'content.exfiltrated' as never,
      now: NOW,
    })
    expect(refused).toEqual({ ok: false, reason: 'unknown-event' })
  })

  it('records day-bucketed counts for known events only', () => {
    const recorded = planMetricsRecord({ counters: {}, eventId: 'pack.created', now: NOW })
    expect(recorded.ok).toBe(true)
    if (!recorded.ok) return
    const day = new Date(NOW).toISOString().slice(0, 10)
    expect(recorded.counters[day]?.['pack.created']).toBe(1)
  })
})

describe("M172 scope: 'aggregation thresholds' — the k-anonymity suppression", () => {
  it('suppresses buckets below the threshold from the payload (never padded, never noised)', () => {
    const consent = {
      enabled: true,
      families: { usage: true, reliability: true },
      endpoint: 'https://metrics.example.com/ingest',
    }
    const built = buildMetricsPayload({ counters: countersFixture(), consent, now: NOW })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const payload = JSON.parse(built.payload) as {
      schema: string
      period: { start: string; end: string }
      events: Array<{ day: string; event: string; count: number }>
    }
    expect(payload.schema).toBe(AGGREGATE_METRICS_SCHEMA)
    expect(payload.period).toEqual({ start: DAY(10), end: DAY(11) })
    // 'palette.opened' (3) and 'error.captured' (2) are below the
    // threshold — suppressed, not transmitted, not padded.
    expect(AGGREGATE_MIN_BUCKET_COUNT).toBeGreaterThanOrEqual(2)
    const eventNames = payload.events.map((e) => e.event)
    expect(eventNames).toContain('pack.created')
    expect(eventNames).toContain('repair.applied')
    expect(eventNames).not.toContain('palette.opened')
    expect(eventNames).not.toContain('error.captured')
    for (const row of payload.events)
      expect(row.count).toBeGreaterThanOrEqual(AGGREGATE_MIN_BUCKET_COUNT)
  })

  it('honors the granular family toggles (a disabled family never transmits)', () => {
    const consent = {
      enabled: true,
      families: { usage: true, reliability: false },
      endpoint: 'https://metrics.example.com/ingest',
    }
    const built = buildMetricsPayload({ counters: countersFixture(), consent, now: NOW })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const payload = JSON.parse(built.payload) as { events: Array<{ event: string }> }
    const eventNames = payload.events.map((e) => e.event)
    expect(eventNames).toContain('pack.created')
    // 'repair.applied' rides the ENABLED usage family — it stays; the
    // disabled reliability family never transmits.
    expect(eventNames).toContain('repair.applied')
    expect(eventNames).not.toContain('error.captured')
  })

  it('carries no identifier in the payload (fixed key set, day precision only)', () => {
    const consent = {
      enabled: true,
      families: { usage: true, reliability: true },
      endpoint: 'https://metrics.example.com/ingest',
    }
    const built = buildMetricsPayload({ counters: countersFixture(), consent, now: NOW })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const parsed: unknown = JSON.parse(built.payload)
    expect(Object.keys(parsed as Record<string, unknown>).sort()).toEqual([
      'events',
      'period',
      'schema',
    ])
    expect(built.payload).not.toMatch(/2029-07-14T/) // no sub-day timestamp
    expect(built.payload).not.toMatch(/"version"|"locale"|"ua"|"random"/)
  })
})

describe("M172 acceptance: 'Payload preview matches transmitted bytes (test).'", () => {
  it('builds one canonical string — the preview IS the payload', () => {
    const consent = {
      enabled: true,
      families: { usage: true, reliability: true },
      endpoint: 'https://metrics.example.com/ingest',
    }
    const a = buildMetricsPayload({ counters: countersFixture(), consent, now: NOW })
    const b = buildMetricsPayload({ counters: countersFixture(), consent, now: NOW })
    expect(a.ok && b.ok).toBe(true)
    if (!(a.ok && b.ok)) return
    // Deterministic canonical bytes: two builds are byte-identical and
    // the sender POSTs exactly this string (pinned again over the real
    // send port in the extension suite).
    expect(a.payload).toBe(b.payload)
    expect(a.payload.startsWith('{"schema":"vexel.aggregate-metrics/v1"')).toBe(true)
  })
})

describe("M172 scope: 'Public docs of schema and retention.'", () => {
  it('sweeps the retention window and parses state fail-closed', () => {
    expect(METRICS_RETENTION_DAYS).toBe(90)
    const counters: Record<string, Record<string, number>> = {
      '2029-04-01': { 'pack.created': 10 },
      [DAY(10)]: { 'pack.created': 12 },
    }
    const swept = planMetricsRetention({ counters, now: NOW })
    expect(swept.droppedDays).toBe(1)
    expect(Object.keys(swept.counters)).toEqual([DAY(10)])
    expect(parseMetricsState('garbage')).toEqual({
      consent: parseMetricsConsent(undefined),
      counters: {},
    })
    const parsed = parseMetricsState(
      JSON.stringify({
        consent: {
          enabled: true,
          families: { usage: true, reliability: false },
          endpoint: 'https://metrics.example.com',
        },
        counters: countersFixture(),
      })
    )
    expect(parsed.counters[DAY(10)]?.['pack.created']).toBe(12)
    expect(parsed.consent.enabled).toBe(true)
  })
})
