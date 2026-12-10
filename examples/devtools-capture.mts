/**
 * M170 example — the DevTools capture without a browser.
 *
 * Drives the pure seam the panel page and the composer share: the
 * unconditional header redaction ("Sensitive headers are always redacted
 * by default." — no setting, no flag, no code path can bypass it), the
 * per-section trimming caps ("Attach sizes bounded."), the selection
 * table (errors-only console, failed network, long tasks by default),
 * the provenance-stamped structured report ("Attach as structured text
 * with provenance.") and the attach gate (gesture → selection → cap → the
 * M18 outbound secret policy over the EDITED text).
 *
 * Run: node examples/devtools-capture.mts
 */
import {
  buildDevtoolsReport,
  DEVTOOLS_MAX_CHARS,
  planDevtoolsAttach,
  planDevtoolsSelection,
  redactHeaders,
  trimConsoleEntries,
  trimRequestEntries,
  trimPerfEntries,
  type DevtoolsConsoleEntry,
  type DevtoolsPerfEntry,
  type DevtoolsRequestEntry,
} from '../packages/extension/src/features/devtools-capture.ts'

console.log('== M170 DevTools capture ==')

// 1. The unconditional header redaction — the panel cannot leak what the
// redactor already removed.
const headers = {
  Authorization: 'Bearer sk-live-abc123',
  Cookie: 'session=secret-session-value',
  'X-Custom-Api-Key': 'another-secret',
  'Content-Type': 'application/json',
}
console.log('\n-- redactHeaders (always, no mode argument) --')
console.log(redactHeaders(headers))

// 2. The collected entries (what the panel's collectors normalize onto).
const consoleEntries: DevtoolsConsoleEntry[] = [
  {
    level: 'error',
    text: 'TypeError: x is not a function at boot (app.js:12)',
    at: Date.UTC(2029, 6, 14, 9, 59, 0),
  },
  {
    level: 'warning',
    text: 'Deprecation: the v1 route is deprecated',
    at: Date.UTC(2029, 6, 14, 9, 59, 30),
  },
  { level: 'log', text: 'app booted', at: Date.UTC(2029, 6, 14, 9, 58, 0) },
]
const requests: DevtoolsRequestEntry[] = [
  {
    url: 'https://api.example.com/v1/items',
    method: 'GET',
    status: 500,
    resourceType: 'xhr',
    durationMs: 340,
    responseSizeBytes: 1200,
    requestBodyBytes: 0,
    requestHeaders: headers,
    responseHeaders: { 'Set-Cookie': 'sid=leak-me; HttpOnly' },
  },
  {
    url: 'https://api.example.com/v1/health',
    method: 'GET',
    status: 200,
    resourceType: 'fetch',
    durationMs: 12,
    responseSizeBytes: 24,
    requestBodyBytes: 0,
    requestHeaders: { Accept: 'application/json' },
    responseHeaders: { 'Content-Type': 'application/json' },
  },
]
const perf: DevtoolsPerfEntry[] = [
  { name: 'long-task', entryType: 'longtask', startMs: 120, durationMs: 240 },
  { name: 'https://cdn.example.com/app.js', entryType: 'resource', startMs: 10, durationMs: 8 },
]

// 3. Trim + select (the panel's defaults: errors, failures, long tasks).
const trimmed = {
  console: trimConsoleEntries(consoleEntries),
  requests: trimRequestEntries(requests),
  perf: trimPerfEntries(perf),
}
const selection = planDevtoolsSelection({
  ...trimmed,
  mode: { console: 'errors-only', network: 'failed', perf: 'long' },
})
console.log('\n-- selection (defaults) --')
console.log('console entries:', selection.console.length, '(errors + warnings)')
console.log('network entries:', selection.requests.length, '(status ≥ 400)')
console.log('performance entries:', selection.perf.length, '(≥ 50 ms)')

// 4. The provenance report — headers arrive redacted, sections stamped.
const report = buildDevtoolsReport(
  { ...selection, dom: null },
  {
    tabUrl: 'https://app.example.com/dashboard',
    capturedAt: Date.UTC(2029, 6, 14, 10, 0, 0),
    title: 'Dashboard',
  }
)
console.log('\n-- buildDevtoolsReport --')
console.log(report)

// 5. The attach gate over the EDITED text (gesture → selection → cap → the
// M18 scan). The M18 scanner in this workspace flags live key shapes.
const gate = planDevtoolsAttach({
  gesture: true,
  hasEntries: selection.console.length > 0,
  markdown: report,
  secretMode: 'warn',
})
console.log('-- planDevtoolsAttach (warn mode) --')
console.log(gate.ok ? 'attach ok, redacted=' + gate.redacted : 'refused: ' + gate.reason)

const blocked = planDevtoolsAttach({
  gesture: true,
  hasEntries: true,
  markdown: 'token: sk-live-abcdefghijklmnop',
  secretMode: 'block',
})
console.log('block mode over a live key:', blocked.ok ? 'attached' : 'refused: ' + blocked.reason)

const overCap = planDevtoolsAttach({
  gesture: true,
  hasEntries: true,
  markdown: 'x'.repeat(DEVTOOLS_MAX_CHARS + 1),
  secretMode: 'warn',
})
console.log('over-cap report:', overCap.ok ? 'attached' : 'refused: ' + overCap.reason)

console.log(
  '\nM170: the panel composes exactly this report — nothing stored, nothing sent automatically.'
)
