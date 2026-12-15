/**
 * M172 example — the aggregate metrics channel without a browser.
 *
 * Walks the milestone the plan scopes ("Offer an optional,
 * aggregate-only metrics channel using privacy-preserving techniques,
 * with a public transparency page showing exactly what is collected.")
 * with the acceptance bar "Default off; no network call before
 * consent." / "Payload preview matches transmitted bytes (test).":
 *
 *   1. the fail-closed consent parse (absent/malformed → OFF);
 *   2. the structural egress refusal (no consent → no payload);
 *   3. the closed event vocabulary and the day-bucket counters;
 *   4. the k-anonymity suppression and the family gates;
 *   5. THE payload build — the preview IS the transmitted bytes;
 *   6. the retention sweep and the wipe.
 *
 * Run: node examples/aggregate-metrics.mts
 */
import {
  AGGREGATE_METRIC_EVENTS,
  buildMetricsPayload,
  parseMetricsConsent,
  parseMetricsState,
  planMetricsRecord,
  planMetricsRetention,
} from '../packages/core/src/aggregate-metrics.ts'

const NOW = Date.UTC(2029, 6, 14, 10, 0, 0)

// 1. The fail-closed consent parse.
console.log('1. the fail-closed consent parse (default OFF)')
console.log('   absent record :', JSON.stringify(parseMetricsConsent(undefined)))
console.log(
  '   malformed     :',
  JSON.stringify(parseMetricsConsent({ enabled: true, endpoint: 'http://insecure.example.com' }))
)

// 2. The structural egress refusal.
console.log('2. the structural egress refusal')
console.log(
  '   build without consent:',
  JSON.stringify(
    buildMetricsPayload({ counters: {}, consent: parseMetricsConsent(undefined), now: NOW })
  )
)

// 3. The closed vocabulary + the day-bucket counters.
console.log('3. the closed event vocabulary and the local counters')
for (const [event, spec] of Object.entries(AGGREGATE_METRIC_EVENTS)) {
  console.log('   ' + event.padEnd(18) + spec.family.padEnd(12) + spec.description)
}
let counters = {}
for (let i = 0; i < 7; i++) {
  const recorded = planMetricsRecord({ counters, eventId: 'pack.created', now: NOW })
  if (recorded.ok) counters = recorded.counters
}
const unknown = planMetricsRecord({ counters, eventId: 'page.scraped', now: NOW })
console.log('   unknown event refuses:', JSON.stringify(unknown))
console.log(
  '   counters today        :',
  JSON.stringify(counters[new Date(NOW).toISOString().slice(0, 10)])
)

// 4. The threshold + family gates.
console.log('4. the threshold and the family gates')
const consent = parseMetricsConsent({
  enabled: true,
  families: { usage: true, reliability: true },
  endpoint: 'https://metrics.example.com/ingest',
})
for (let i = 0; i < 2; i++) {
  const recorded = planMetricsRecord({ counters, eventId: 'error.captured', now: NOW })
  if (recorded.ok) counters = recorded.counters
}
const built = buildMetricsPayload({ counters, consent, now: NOW })
if (!built.ok) throw new Error('fixture must build')
console.log('   suppressed buckets (below 5):', built.suppressed)
console.log('   payload rows                :', JSON.stringify(built.rows))

// 5. THE payload — the preview IS the transmitted bytes.
console.log('5. the payload build (preview === transmitted bytes)')
console.log(built.payload.split(',').join(',\n   ').replace('{"', '   {"'))

// 6. Retention + wipe.
console.log('6. the retention sweep and the wipe')
for (let d = 100; d >= 0; d--) {
  const day = new Date(NOW - d * 86_400_000).toISOString().slice(0, 10)
  counters[day] = { 'pack.created': 9 }
}
const swept = planMetricsRetention({ counters, now: NOW })
console.log(
  '   days kept / dropped:',
  String(Object.keys(swept.counters).length) + ' / ' + String(swept.droppedDays)
)
console.log(
  '   garbage state parses to:',
  JSON.stringify(parseMetricsState('not even json').counters)
)
