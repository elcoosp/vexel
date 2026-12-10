/**
 * M171 bench — the local error-capture pure path.
 *
 * Sanitization runs AT CAPTURE (every global error hook invocation — the
 * window error path is latency-critical and must never be the reason a
 * page stutters), the grouping runs per viewer refresh over the capped
 * store, and the bundle build runs on the explicit share click. Budgets
 * keep the capture invisible and the viewer instant.
 */
import {
  buildErrorBundle,
  errorSignature,
  groupErrors,
  groupingReduction,
  planErrorRetention,
  sanitizeErrorRecord,
  type ErrorRecordInput,
  type SanitizedErrorRecord,
} from '../src/features/error-capture.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

// Measured baselines on the CI-class runner (Node 24, linux x64): the
// capture-time sanitize stays far below a frame, the store-cap grouping
// and the share bundle land in low single-digit milliseconds — the
// budgets pin that scale with headroom, never the raw measurement.
const BUDGET_SANITIZE_MS = 0.5
const BUDGET_GROUP_MS = 5
const BUDGET_SIGNATURE_MS = 0.05
const BUDGET_RETENTION_MS = 2
const BUDGET_BUNDLE_MS = 5

let ok = true
function check(label: string, value: number, budget: number): void {
  const pass = value <= budget
  if (!pass) ok = false
  console.log(
    '  ' +
      label +
      ': ' +
      value.toFixed(4) +
      ' ms p95 (budget ≤ ' +
      budget +
      ' ms) — ' +
      (pass ? 'ok' : 'FAIL')
  )
}

// 1. the capture-time sanitize (realistic record: 2 kB message, 20 frames,
// a context map with content-shaped keys to drop)
const hostile: ErrorRecordInput = {
  name: 'TypeError',
  message: 'render failed ' + 'detail '.repeat(300),
  stack: Array.from(
    { length: 20 },
    (_, i) => '    at fn' + i + ' (/home/u/proj/src/f' + i + '.ts:1:1)'
  ).join('\n'),
  scope: 'repair',
  context: { prompt: 'PROMPT-CANARY', fileContent: 'FILE-CANARY', turnCount: 42 },
}
const sanitizeSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const record = sanitizeErrorRecord(hostile, Date.now())
  if (record.message.includes('PROMPT-CANARY')) throw new Error('sanitize regression')
  sanitizeSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const sanitizeP95 = percentile95(sanitizeSamples)

// 2. the signature (per record at capture/group time)
const record = sanitizeErrorRecord(hostile, Date.now())
const sigSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const sig = errorSignature(record)
  if (!sig.startsWith('TypeError|')) throw new Error('signature regression')
  sigSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const sigP95 = percentile95(sigSamples)

// 3. the grouping over the store cap (500 records — the M171 acceptance
// corpus shape: 500 records over ~15 signatures, ≥ 80% reduction)
const records: SanitizedErrorRecord[] = []
for (let i = 0; i < 500; i++) {
  const kind = i % 15
  records.push(
    sanitizeErrorRecord(
      {
        name: 'Error' + (kind === 0 ? '' : String(kind)),
        message: 'failure kind ' + kind + ' at turn ' + (i % 97),
        stack: 'Error: k' + kind + '\n    at fn' + kind + ' (src/f.ts:1:1)',
        scope: 'corpus',
      },
      Date.now() + i
    )
  )
}
const groupSamples: number[] = []
let reduction = 0
for (let i = 0; i < 50; i++) {
  const t0 = process.hrtime.bigint()
  const groups = groupErrors(records)
  reduction = groupingReduction(records.length, groups.length)
  if (reduction < 0.8) throw new Error('grouping acceptance regression')
  groupSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const groupP95 = percentile95(groupSamples)

// 4. the retention plan over the cap
const retentionSamples: number[] = []
for (let i = 0; i < 50; i++) {
  const t0 = process.hrtime.bigint()
  const kept = planErrorRetention(records, { now: Date.now() })
  if (kept.length > 500) throw new Error('retention regression')
  retentionSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const retentionP95 = percentile95(retentionSamples)

// 5. the share bundle over the grouped view
const groups = groupErrors(records)
const bundleSamples: number[] = []
for (let i = 0; i < 50; i++) {
  const t0 = process.hrtime.bigint()
  const bundle = buildErrorBundle(groups, {
    extensionVersion: '0.4.0',
    userAgent: 'fixture',
    platform: 'Linux x86_64',
    locale: 'en',
    generatedAt: Date.now(),
  })
  if (!bundle.includes('# Vexel error report')) throw new Error('bundle regression')
  bundleSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const bundleP95 = percentile95(bundleSamples)

check('sanitizeErrorRecord (2 kB msg, 20 frames, hostile context)', sanitizeP95, BUDGET_SANITIZE_MS)
check('errorSignature', sigP95, BUDGET_SIGNATURE_MS)
check(
  'groupErrors over 500 records (reduction ' + (reduction * 100).toFixed(0) + '%)',
  groupP95,
  BUDGET_GROUP_MS
)
check('planErrorRetention over 500 records', retentionP95, BUDGET_RETENTION_MS)
check('buildErrorBundle over the grouped view', bundleP95, BUDGET_BUNDLE_MS)

console.log(
  ok ? 'M171 error-capture bench: all budgets ok' : 'M171 error-capture bench: BUDGET FAIL'
)
if (!ok) process.exit(1)
