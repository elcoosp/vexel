/**
 * M170 bench — the DevTools capture pure path.
 *
 * The report compose runs on EVERY panel collect (the collect → preview
 * budget is a keystroke-scale interaction, not a build step), the header
 * redaction runs per captured request, and the trims run per collect over
 * the session rings. Budgets keep the whole path far below the panel's
 * interaction latency so the capture can never be the bottleneck of a
 * debugging session.
 */
import {
  buildDevtoolsReport,
  planDevtoolsAttach,
  planDevtoolsSelection,
  redactHeaders,
  trimConsoleEntries,
  trimRequestEntries,
  type DevtoolsConsoleEntry,
  type DevtoolsPerfEntry,
  type DevtoolsRequestEntry,
} from '../src/features/devtools-capture.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

// Measured baselines on the CI-class runner (Node 24, linux x64): the
// redaction 100-header worst case, the caps'-worst-case report compose and
// the 1000-entry ring trims all land in the low single-digit milliseconds —
// the budgets pin that interaction scale with headroom, never the raw
// measurement.
const BUDGET_REDACT_MS = 1
const BUDGET_REPORT_MS = 5
const BUDGET_TRIM_MS = 5
const BUDGET_PLAN_MS = 1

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

// 1. the header redaction (100 headers per request, run per captured request)
const headerMap: Record<string, string> = {}
for (let i = 0; i < 100; i++) {
  headerMap['x-h-' + i] = 'value-' + i
}
headerMap['authorization'] = 'Bearer secret'
headerMap['cookie'] = 'a=b'
const redactSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const out = redactHeaders(headerMap)
  if (out.authorization !== '[redacted]') throw new Error('redaction regression')
  redactSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const redactP95 = percentile95(redactSamples)

// 2. the report compose (the collect-time path: 200 console + 100 requests
// + 100 perf entries, the caps' worst case)
const consoleEntries: DevtoolsConsoleEntry[] = Array.from({ length: 200 }, (_, i) => ({
  level: 'error',
  text: 'TypeError: entry ' + i + ' — ' + 'detail '.repeat(40),
  at: i,
}))
const requestEntries: DevtoolsRequestEntry[] = Array.from({ length: 100 }, (_, i) => ({
  url: 'https://api.example.com/v1/endpoint-' + i,
  method: 'GET',
  status: 500,
  resourceType: 'xhr',
  durationMs: 100 + i,
  responseSizeBytes: 1024,
  requestBodyBytes: 0,
  requestHeaders: { Authorization: 'Bearer x', 'Content-Type': 'application/json' },
  responseHeaders: { 'Set-Cookie': 'sid=x', 'Content-Type': 'text/html' },
}))
const perfEntries: DevtoolsPerfEntry[] = Array.from({ length: 100 }, (_, i) => ({
  name: 'task-' + i,
  entryType: 'longtask',
  startMs: i,
  durationMs: 60,
}))
const reportSamples: number[] = []
for (let i = 0; i < 50; i++) {
  const t0 = process.hrtime.bigint()
  const report = buildDevtoolsReport(
    { console: consoleEntries, requests: requestEntries, perf: perfEntries, dom: null },
    { tabUrl: 'https://app.example.com/', capturedAt: Date.now(), title: 'Fixture' }
  )
  if (!report.includes('[redacted]')) throw new Error('report redaction regression')
  reportSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const reportP95 = percentile95(reportSamples)

// 3. the trims over 1000-entry session rings (per collect)
const bigConsole: DevtoolsConsoleEntry[] = Array.from({ length: 1000 }, (_, i) => ({
  level: 'log',
  text: 'x'.repeat(3000),
  at: i,
}))
const bigRequests: DevtoolsRequestEntry[] = Array.from({ length: 1000 }, (_, i) => ({
  url: 'https://api.example.com/' + i,
  method: 'GET',
  status: 200,
  resourceType: 'fetch',
  durationMs: i,
  responseSizeBytes: 10,
  requestBodyBytes: 0,
  requestHeaders: Object.fromEntries(Array.from({ length: 100 }, (_, h) => ['x-h' + h, 'v'])),
  responseHeaders: {},
}))
const trimSamples: number[] = []
for (let i = 0; i < 50; i++) {
  const t0 = process.hrtime.bigint()
  const console = trimConsoleEntries(bigConsole)
  const requests = trimRequestEntries(bigRequests)
  if (console.length > 200 || requests.length > 100) throw new Error('trim regression')
  trimSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const trimP95 = percentile95(trimSamples)

// 4. the selection + attach plan decision tables (the per-collect gate)
const planSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const selection = planDevtoolsSelection({
    console: consoleEntries,
    requests: requestEntries,
    perf: perfEntries,
    mode: { console: 'errors-only', network: 'failed', perf: 'long' },
  })
  const plan = planDevtoolsAttach({
    gesture: true,
    hasEntries: selection.console.length > 0,
    markdown: 'x'.repeat(1000),
    secretMode: 'warn',
  })
  if (!plan.ok) throw new Error('plan regression')
  planSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const planP95 = percentile95(planSamples)

check('redactHeaders over 100 headers', redactP95, BUDGET_REDACT_MS)
check('buildDevtoolsReport over the caps (200+100+100)', reportP95, BUDGET_REPORT_MS)
check('trims over 1000-entry rings', trimP95, BUDGET_TRIM_MS)
check('selection + attach plan', planP95, BUDGET_PLAN_MS)

console.log(ok ? 'M170 devtools bench: all budgets ok' : 'M170 devtools bench: BUDGET FAIL')
if (!ok) process.exit(1)
