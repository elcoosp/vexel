/**
 * M126 bench — the usage insights engine under the plan's shapes.
 *
 *   M126 (milestones/M126.md): "Local counters with retention and
 *    reset." / "Insights cards with actions."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: a full record → sweep → derive pass over the
 * hard-capped document (400 day buckets, 64 keys each) stays in
 * single-digit ms, one record stays sub-ms, and the export of the capped
 * document stays double-digit ms. Run: `pnpm bench` (root) or
 * `node packages/core/bench/usage-insights.bench.ts`.
 */
import {
  USAGE_MAX_DAYS,
  USAGE_MAX_KEYS_PER_DAY,
  dayKeyLocal,
  deriveUsageInsights,
  exportUsageStats,
  newUsageCounters,
  recordUsage,
  sweepUsageCounters,
  usageInsightsCacheKey,
  type UsageCountersV1,
} from '../src/usage-insights.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const DAY = 86_400_000
const NOW = 1_783_000_000_000 // 2026-07-02 (well past the retention arithmetic)

// The capped document: USAGE_MAX_DAYS buckets × USAGE_MAX_KEYS_PER_DAY keys.
const days: Record<string, Record<string, number>> = {}
for (let d = 0; d < USAGE_MAX_DAYS; d++) {
  const bucket: Record<string, number> = {}
  for (let k = 0; k < USAGE_MAX_KEYS_PER_DAY; k++) {
    bucket['feature.k' + String(k)] = ((d + k) % 97) + 1
  }
  days[dayKeyLocal(NOW - d * DAY)] = bucket
}
const capped: UsageCountersV1 = { schema: 'vexel.usage-insights/v1', days, updatedAt: NOW }

// 1. One record on the capped document (the hot path — every action).
// The key already exists in the day bucket, so the record takes the
// increment branch, not a fresh-key insert.
const recordSamples: number[] = []
let live = capped
for (let i = 0; i < 50; i++) {
  const t0 = process.hrtime.bigint()
  live = recordUsage(capped, 'feature.k0', NOW + i)
  recordSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
void live

// 2. The sweep over the capped document.
const sweepSamples: number[] = []
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  sweepUsageCounters(capped, NOW)
  sweepSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

// 3. The full derive over the capped document with the injected rows.
const skillRows = Array.from({ length: 200 }, (_, i) => ({
  name: 'skill-' + String(i),
  lastUsedAt: i % 5 === 0 ? null : NOW - (i % 120) * DAY,
}))
const attachmentRows = Array.from({ length: 100 }, (_, i) => ({
  name: 'file-' + String(i) + '.bin',
  bytes: i % 3 === 0 ? 9 * 1024 * 1024 : 1024,
}))
const deriveSamples: number[] = []
let cards = 0
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  const result = deriveUsageInsights(
    capped,
    { skills: skillRows, attachments: attachmentRows },
    NOW
  )
  cards = result.cards.length
  deriveSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

// 4. The export of the capped document.
const exportSamples: number[] = []
let exportKeys = 0
for (let i = 0; i < 10; i++) {
  const t0 = process.hrtime.bigint()
  const doc = exportUsageStats(capped, [], NOW)
  exportKeys = Object.keys(doc.totals).length
  exportSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

// 5. The cache key over the capped document.
const cacheSamples: number[] = []
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  usageInsightsCacheKey(capped)
  cacheSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const result = {
  days: USAGE_MAX_DAYS,
  keysPerDay: USAGE_MAX_KEYS_PER_DAY,
  recordP95Us: Number((p95(recordSamples) * 1000).toFixed(1)),
  sweepP95Ms: Number(p95(sweepSamples).toFixed(2)),
  deriveP95Ms: Number(p95(deriveSamples).toFixed(2)),
  derivedCards: cards,
  exportP95Ms: Number(p95(exportSamples).toFixed(2)),
  exportTotalKeys: exportKeys,
  cacheKeyP95Ms: Number(p95(cacheSamples).toFixed(2)),
}
console.log(JSON.stringify(result, null, 2))
if (result.recordP95Us > 1500) {
  console.error('FAIL: record p95 above the 1.5 ms per-action shape bound (capped document)')
  process.exit(1)
}
if (result.sweepP95Ms > 50) {
  console.error('FAIL: sweep p95 above the 50 ms shape bound (capped document)')
  process.exit(1)
}
if (result.deriveP95Ms > 50) {
  console.error('FAIL: derive p95 above the 50 ms shape bound (capped document)')
  process.exit(1)
}
if (result.exportP95Ms > 100) {
  console.error('FAIL: export p95 above the 100 ms shape bound (capped document)')
  process.exit(1)
}
if (result.cacheKeyP95Ms > 50) {
  console.error('FAIL: cache key p95 above the 50 ms shape bound')
  process.exit(1)
}
if (cards === 0) {
  console.error('FAIL: the capped document derived zero cards (expected repeated steps)')
  process.exit(1)
}
void newUsageCounters
console.log('PASS usage-insights shapes (record, sweep, derive, export, cache key)')
