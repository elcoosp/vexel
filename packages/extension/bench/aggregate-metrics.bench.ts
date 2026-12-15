/**
 * M172 bench — the aggregate-metrics pure path.
 *
 *   M172 (milestones/M172.md): "Payload preview matches transmitted
 *   bytes (test)." / "aggregation thresholds".
 *
 * The payload build runs on EVERY transparency-page render (the
 * preview is the acceptance criterion — the exact transmitted bytes),
 * the record decision runs per instrumented feature event, and the
 * retention sweep runs per status read. Budgets keep the whole path far
 * below an interaction latency so the preview can never be the
 * bottleneck of the transparency page.
 */
import {
  buildMetricsPayload,
  parseMetricsConsent,
  parseMetricsState,
  planMetricsRecord,
  planMetricsRetention,
  type MetricsCounters,
} from '@vexel/core'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))] ?? 0
}

let ok = true
function check(label: string, value: number, budget: number): void {
  if (value > budget) ok = false
  console.log(
    '  ' +
      label +
      ' p95: ' +
      value.toFixed(4) +
      ' ms (budget ' +
      budget +
      ' ms)' +
      (value > budget ? ' — FAIL' : '')
  )
}

const NOW = Date.UTC(2029, 6, 14, 10, 0, 0)
const CONSENT = parseMetricsConsent({
  enabled: true,
  families: { usage: true, reliability: true },
  endpoint: 'https://metrics.example.com/ingest',
})

// The 90-day worst case: every day, every known event, at the threshold.
const COUNTERS: MetricsCounters = {}
for (let d = 0; d < 90; d++) {
  const day = new Date(NOW - d * 86_400_000).toISOString().slice(0, 10)
  COUNTERS[day] = {
    'pack.created': 10,
    'palette.opened': 10,
    'context.attached': 10,
    'repair.applied': 10,
    'export.built': 10,
    'error.captured': 10,
  }
}

const recordSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const recorded = planMetricsRecord({ counters: COUNTERS, eventId: 'pack.created', now: NOW })
  if (!recorded.ok) throw new Error('fixture must record')
  recordSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('record decision', p95(recordSamples), 0.05)

const buildSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const built = buildMetricsPayload({ counters: COUNTERS, consent: CONSENT, now: NOW })
  if (!built.ok) throw new Error('fixture must build')
  buildSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('payload build (90 days × 6 events)', p95(buildSamples), 2)

const sweepSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const swept = planMetricsRetention({ counters: COUNTERS, now: NOW })
  if (swept.droppedDays !== 0) throw new Error('fixture must keep the window')
  sweepSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('retention sweep (90 days)', p95(sweepSamples), 1)

const stateSamples: number[] = []
const stateJson = JSON.stringify({ consent: CONSENT, counters: COUNTERS })
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const parsed = parseMetricsState(stateJson)
  if (Object.keys(parsed.counters).length !== 90) throw new Error('fixture must parse')
  stateSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('state parse (fail-closed)', p95(stateSamples), 2)

console.log(ok ? '  OK' : '  FAIL')
if (!ok) process.exit(1)
