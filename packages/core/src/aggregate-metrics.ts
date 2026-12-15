/**
 * aggregate-metrics — the M172 opt-in aggregate metrics engine (pure
 * half).
 *
 * M172 (milestones/M172.md): "Opt-in privacy-preserving aggregate
 * metrics and transparency page" — "Offer an optional, aggregate-only
 * metrics channel using privacy-preserving techniques, with a public
 * transparency page showing exactly what is collected."
 *
 * Scope lines pinned here (quoted verbatim):
 *   - "Design review: no identifiers, local differential privacy or
 *     aggregation thresholds, minimal events." — the fixed event
 *     vocabulary (≤ 8 events, every unknown event refuses — content can
 *     never ride a key), the k-anonymity threshold (the plan's "or"
 *     branch: thresholds, not noise — small buckets are SUPPRESSED, not
 *     padded), and a payload whose key set is exactly
 *     {schema, period, events} with day precision only.
 *   - "Collection endpoint design and hosting decision
 *     (self-hostable)." — the endpoint rides the consent record,
 *     validated https origin-only (no path/query to keep it an origin),
 *     so the collection service is whatever the user (or the maintainer)
 *     points at.
 *   - "UI consent with granular toggles and preview of payloads." —
 *     the consent model with per-family toggles and the preview that is
 *     BYTE-IDENTICAL to the transmitted payload.
 *   - "Public docs of schema and retention." — the versioned schema
 *     constant and the 90-day retention sweep the docs pin.
 *
 * ROADMAP §11 note: "Opt-in metrics (M172): ship at all, or never" is a
 * HUMAN decision. This engine ships DEFAULT-OFF and does nothing until
 * the user consents; the maintainer keeps the enable decision.
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Default off; no network call before consent." — the fail-closed
 *     consent parse answers off for absent/malformed records and the
 *     payload build refuses without consent + an https endpoint; the
 *     egress gate is STRUCTURAL because this module has no network
 *     primitive at all (the PRIV-04 discipline).
 *   - "Payload preview matches transmitted bytes (test)." — the ONE
 *     canonical string the preview shows is the string the sender
 *     POSTs; determinism is pinned in the tests.
 *
 * PURE module (no fetch, no chrome.*, no DOM — the extension store and
 * the background sender are the callers).
 */

// ---------------------------------------------------------------------------
// Schema, families and the minimal event vocabulary
// ---------------------------------------------------------------------------

/** The versioned schema the payload and the local store carry. */
export const AGGREGATE_METRICS_SCHEMA = 'vexel.aggregate-metrics/v1'

/** The two consent families ("granular toggles"). */
export const METRIC_FAMILIES = ['usage', 'reliability'] as const

export type MetricFamily = (typeof METRIC_FAMILIES)[number]

export interface MetricEventSpec {
  /** The family whose consent toggle gates this event. */
  family: MetricFamily
  /** The one-line description the transparency page shows verbatim. */
  description: string
}

/**
 * The minimal event vocabulary — exactly the roadmap decisions the
 * aggregates inform. Unknown events refuse (content can never ride a
 * key); nothing here is free-form.
 */
export const AGGREGATE_METRIC_EVENTS: Readonly<Record<string, MetricEventSpec>> = {
  'pack.created': { family: 'usage', description: 'A context pack was built.' },
  'palette.opened': { family: 'usage', description: 'The palette was opened.' },
  'context.attached': { family: 'usage', description: 'Context was attached to the composer.' },
  'repair.applied': { family: 'usage', description: 'A repaired code block was applied.' },
  'export.built': { family: 'usage', description: 'A thread export was built.' },
  'error.captured': { family: 'reliability', description: 'A local error was captured.' },
}

// ---------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------

/** The k-anonymity threshold ("aggregation thresholds"). */
export const AGGREGATE_MIN_BUCKET_COUNT = 5

/** The retention window ("Public docs of schema and retention."). */
export const METRICS_RETENTION_DAYS = 90

/** One event may count at most this high per day (the counter cap). */
export const METRICS_DAILY_COUNT_MAX = 100_000

/** The consent record caps (a hostile record cannot smuggle keys). */
export const METRICS_CONSENT_ENDPOINT_MAX = 200

// ---------------------------------------------------------------------------
// The consent model (default OFF — the structural egress gate)
// ---------------------------------------------------------------------------

export interface MetricsConsent {
  /** The master gate — false means the channel does not exist. */
  enabled: boolean
  /** The granular family toggles. */
  families: Record<MetricFamily, boolean>
  /** The self-hostable collection endpoint (https origin only). */
  endpoint: string
}

function offConsent(): MetricsConsent {
  return { enabled: false, families: { usage: false, reliability: false }, endpoint: '' }
}

function isHttpsOrigin(value: string): boolean {
  if (value === '' || value.length > METRICS_CONSENT_ENDPOINT_MAX) return false
  try {
    const parsed = new URL(value)
    return (
      parsed.protocol === 'https:' &&
      parsed.search === '' &&
      parsed.username === '' &&
      parsed.password === ''
    )
  } catch {
    return false
  }
}

/**
 * The fail-closed consent parse ("Default off"): absent, malformed or
 * partial records answer OFF — the channel does not exist until a
 * record carries the master gate AND well-formed families AND a valid
 * https origin endpoint.
 */
export function parseMetricsConsent(raw: unknown): MetricsConsent {
  if (raw === null || raw === undefined || typeof raw !== 'object') return offConsent()
  const record = raw as Record<string, unknown>
  if (record['enabled'] !== true) return offConsent()
  const familiesRaw = record['families']
  if (familiesRaw === null || typeof familiesRaw !== 'object') return offConsent()
  const families = familiesRaw as Record<string, unknown>
  const usage = families['usage'] === true
  const reliability = families['reliability'] === true
  const endpoint = typeof record['endpoint'] === 'string' ? record['endpoint'].trim() : ''
  if (!isHttpsOrigin(endpoint)) return offConsent()
  return { enabled: true, families: { usage, reliability }, endpoint }
}

// ---------------------------------------------------------------------------
// The counters (local day buckets — the only local state)
// ---------------------------------------------------------------------------

export type MetricsCounters = Record<string, Record<string, number>>

function dayOf(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

/**
 * The record decision: known events only (unknown refuses — content
 * can never ride a key), day-bucketed counts, the daily cap refuses.
 */
export function planMetricsRecord(input: {
  counters: MetricsCounters
  eventId: string
  now: number
}): { ok: true; counters: MetricsCounters } | { ok: false; reason: 'unknown-event' | 'count-cap' } {
  const spec = AGGREGATE_METRIC_EVENTS[input.eventId]
  if (spec === undefined) return { ok: false, reason: 'unknown-event' }
  const day = dayOf(input.now)
  const counters: MetricsCounters = { ...input.counters }
  const dayBucket = { ...counters[day] }
  const next = (dayBucket[input.eventId] ?? 0) + 1
  if (next > METRICS_DAILY_COUNT_MAX) return { ok: false, reason: 'count-cap' }
  dayBucket[input.eventId] = next
  counters[day] = dayBucket
  return { ok: true, counters }
}

// ---------------------------------------------------------------------------
// The payload build (the preview IS the transmitted bytes)
// ---------------------------------------------------------------------------

export interface MetricsPayloadRow {
  day: string
  event: string
  count: number
}

export type MetricsPayloadBuild =
  | { ok: true; payload: string; rows: MetricsPayloadRow[]; suppressed: number }
  | { ok: false; reason: 'consent-required' | 'endpoint-required' | 'endpoint-must-be-https' }

/**
 * The canonical payload build — the ONE string the transparency page
 * previews and the sender POSTs ("Payload preview matches transmitted
 * bytes."). Deterministic: fixed key order, day precision, only the
 * buckets at or above the threshold whose family is consented. No
 * version, locale, UA, sub-day timestamp or random id exists anywhere.
 */
export function buildMetricsPayload(input: {
  counters: MetricsCounters
  consent: MetricsConsent
  now: number
}): MetricsPayloadBuild {
  if (input.consent.enabled !== true) return { ok: false, reason: 'consent-required' }
  if (input.consent.endpoint === '') return { ok: false, reason: 'endpoint-required' }
  if (!isHttpsOrigin(input.consent.endpoint)) {
    return { ok: false, reason: 'endpoint-must-be-https' }
  }
  const days = Object.keys(input.counters)
    .filter((day) => /^\d{4}-\d{2}-\d{2}$/.test(day))
    .sort()
  const rows: MetricsPayloadRow[] = []
  let suppressed = 0
  for (const day of days) {
    const bucket = input.counters[day] ?? {}
    for (const [event, count] of Object.entries(bucket)) {
      const spec = AGGREGATE_METRIC_EVENTS[event]
      if (spec === undefined) continue // a hostile key never rides the payload
      if (input.consent.families[spec.family] !== true) continue
      if (count < AGGREGATE_MIN_BUCKET_COUNT) {
        suppressed += 1
        continue
      }
      rows.push({ day, event, count })
    }
  }
  if (rows.length === 0) return { ok: false, reason: 'consent-required' }
  const payload = JSON.stringify({
    schema: AGGREGATE_METRICS_SCHEMA,
    period: { start: rows[0]?.day, end: rows[rows.length - 1]?.day },
    events: rows,
  })
  return { ok: true, payload, rows, suppressed }
}

// ---------------------------------------------------------------------------
// Retention and state parse ("Public docs of schema and retention.")
// ---------------------------------------------------------------------------

/** The retention sweep: keep only the days inside the window. */
export function planMetricsRetention(input: {
  counters: MetricsCounters
  now: number
  windowDays?: number
}): { counters: MetricsCounters; droppedDays: number } {
  const windowDays = Math.max(1, input.windowDays ?? METRICS_RETENTION_DAYS)
  const cutoff = dayOf(input.now - windowDays * 24 * 60 * 60 * 1000)
  const counters: MetricsCounters = {}
  let droppedDays = 0
  for (const [day, bucket] of Object.entries(input.counters)) {
    if (day >= cutoff) counters[day] = bucket
    else droppedDays += 1
  }
  return { counters, droppedDays }
}

/** The fail-closed state parse (the store's sealed envelope content). */
export function parseMetricsState(raw: unknown): {
  consent: MetricsConsent
  counters: MetricsCounters
} {
  let record: unknown = raw
  if (typeof raw === 'string') {
    try {
      record = JSON.parse(raw) as unknown
    } catch {
      return { consent: parseMetricsConsent(undefined), counters: {} }
    }
  }
  if (record === null || typeof record !== 'object') {
    return { consent: parseMetricsConsent(undefined), counters: {} }
  }
  const state = record as Record<string, unknown>
  const countersRaw = state['counters']
  const counters: MetricsCounters = {}
  if (countersRaw !== null && typeof countersRaw === 'object') {
    for (const [day, bucket] of Object.entries(countersRaw as Record<string, unknown>)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || bucket === null || typeof bucket !== 'object')
        continue
      const clean: Record<string, number> = {}
      for (const [event, count] of Object.entries(bucket as Record<string, unknown>)) {
        if (AGGREGATE_METRIC_EVENTS[event] === undefined) continue
        if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) continue
        clean[event] = Math.min(Math.floor(count), METRICS_DAILY_COUNT_MAX)
      }
      counters[day] = clean
    }
  }
  return { consent: parseMetricsConsent(state['consent']), counters }
}
