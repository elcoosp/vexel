/**
 * M170 (milestones/M170.md) — the DevTools capture semantics.
 *
 *   "Add a DevTools panel to attach console errors, failed requests, HAR
 *    excerpts and DOM snapshots with redaction."
 *
 * Scope lines pinned here (quoted verbatim):
 *   - "Collectors for console/network/performance traces with trimming."
 *     → the entry vocabularies are normalized HERE and every collection
 *     passes a cap (`trim*`): a long debugging session is bounded, never
 *     unbounded. The collectors themselves (chrome.devtools.*) stay in the
 *     panel page — this module is pure (no DOM, no chrome.*) so the tables
 *     are runnable headless by the tests, the bench and `examples/`.
 *   - "Redaction of cookies/tokens/headers by default." → header
 *     redaction is UNCONDITIONAL: the deny list plus the token-shaped name
 *     classes are not a setting and no code path can bypass them. The M18
 *     outbound scan (`secrets.scanMode`) still runs over the EDITED text
 *     at attach — body secrets never ride the report either.
 *   - "Attach as structured text with provenance." → every report line
 *     names its source (`[console.error]`, `[network] GET … → 500`,
 *     `[performance] …`, the bounded DOM fence) and the report opens with
 *     the `> Source:` / `> Captured:` header lines (the M129 discipline).
 *   - "Selection UI." → the per-section mode table
 *     (`planDevtoolsSelection`): console errors-only (default) or all,
 *     network failed-only (default) or all, performance long-only
 *     (default) or all.
 *
 * Acceptance criteria pinned here:
 *   - "Sensitive headers are always redacted by default." →
 *     `redactHeaders` takes no mode argument; the shape IS the guarantee.
 *   - "Attach sizes bounded." → per-entry caps, per-section caps, the
 *     DOM hard excerpt and the whole-report `DEVTOOLS_MAX_CHARS`;
 *     `planDevtoolsAttach` refuses over-cap attaches (never truncates
 *     silently).
 *   - "Works on Chrome/Edge/Firefox DevTools." → the pure layer is
 *     transport-free; the panel feature-detects `chrome.devtools` and
 *     degrades honestly (pinned in the dom suite).
 */
import { applySecretPolicy, fence, type SecretFinding } from '@vexel/core'
import type { SecretScanMode } from '../settings/schema'

// ---------------------------------------------------------------------------
// Shapes (the normalized entry vocabularies the collectors map onto)
// ---------------------------------------------------------------------------

export type DevtoolsConsoleLevel = 'error' | 'warning' | 'info' | 'log'

export interface DevtoolsConsoleEntry {
  level: DevtoolsConsoleLevel
  text: string
  /** Epoch ms (the collector stamps it; the report renders it). */
  at: number
}

export interface DevtoolsRequestEntry {
  url: string
  method: string
  status: number
  resourceType: string
  durationMs: number
  responseSizeBytes: number
  requestBodyBytes: number
  requestHeaders: Record<string, string>
  responseHeaders: Record<string, string>
}

export interface DevtoolsPerfEntry {
  name: string
  entryType: string
  startMs: number
  durationMs: number
}

// ---------------------------------------------------------------------------
// Caps ("Attach sizes bounded." — per-entry first, then per-section)
// ---------------------------------------------------------------------------

/** Entries kept per console capture (newest wins). */
export const DEVTOOLS_MAX_CONSOLE_ENTRIES = 200
/** Requests kept per capture (newest wins). */
export const DEVTOOLS_MAX_REQUEST_ENTRIES = 100
/** Performance entries kept per capture. */
export const DEVTOOLS_MAX_PERF_ENTRIES = 100
/** Characters kept per console line. */
export const DEVTOOLS_MAX_CONSOLE_TEXT = 2_000
/** Headers kept per request (each map is bounded). */
export const DEVTOOLS_MAX_HEADERS = 64
/** The DOM snapshot hard excerpt (the Goal's "DOM snapshots" are bounded). */
export const DEVTOOLS_MAX_DOM_CHARS = 8_192
/** The whole-report attach cap. */
export const DEVTOOLS_MAX_CHARS = 128_000
/** ≥ 50 ms tasks are the "performance traces" the panel surfaces. */
export const DEVTOOLS_LONG_TASK_MS = 50

// ---------------------------------------------------------------------------
// The unconditional header redaction (acceptance 1)
// ---------------------------------------------------------------------------

/**
 * The deny list — credential-bearing headers by canonical lower-case name
 * (provenance-commented, the M18 rule-table discipline). Anything on this
 * list is `[redacted]` in every report, everywhere, always.
 */
export const DEVTOOLS_SENSITIVE_HEADERS: readonly string[] = [
  'cookie',
  'set-cookie',
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'x-goog-api-key',
  'x-amz-security-token',
  'x-firebase-token',
  'private-token',
]

/**
 * The token-shaped name classes beyond the exact list: a header whose name
 * CONTAINS one of these fragments carries a credential in practice
 * (`X-Custom-Api-Key`, `X-Auth-Token`, `X-Session-Secret`), so the default
 * is deny. Matched lower-case on the folded name.
 */
const SENSITIVE_NAME_FRAGMENTS: readonly string[] = [
  'cookie',
  'authorization',
  'token',
  'api-key',
  'apikey',
  'api_key',
  'secret',
  'password',
  'credential',
]

/**
 * The sensitive-name verdict: an exact deny-list hit or a token-shaped
 * fragment hit. Hostile input (empty/odd names) answers sensitive — the
 * default is deny, never leak.
 */
export function isSensitiveHeaderName(name: string): boolean {
  const folded = name.trim().toLowerCase()
  if (folded === '') return true
  if (DEVTOOLS_SENSITIVE_HEADERS.includes(folded)) return true
  for (const fragment of SENSITIVE_NAME_FRAGMENTS) {
    if (folded.includes(fragment)) return true
  }
  return false
}

const REDACTED = '[redacted]'

/**
 * The unconditional header redaction. The function takes no mode argument
 * — the shape IS the acceptance ("Sensitive headers are always redacted by
 * default."): no setting, no flag, no code path can attach a credential
 * header value to a report.
 */
export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    out[name] = isSensitiveHeaderName(name) ? REDACTED : value
  }
  return out
}

// ---------------------------------------------------------------------------
// Trimming (scope: "…with trimming")
// ---------------------------------------------------------------------------

function boundText(text: string, cap: number): string {
  // Total length stays ≤ cap — the ellipsis lives INSIDE the bound
  // ("Attach sizes bounded." is a length contract, not an approximation).
  return text.length > cap ? text.slice(0, cap - 1) + '…' : text
}

function boundHeaderMap(headers: Record<string, string>): Record<string, string> {
  const entries = Object.entries(headers)
  const bounded: Record<string, string> = {}
  for (const [name, value] of entries.slice(0, DEVTOOLS_MAX_HEADERS)) {
    bounded[name] = boundText(value, 400)
  }
  return bounded
}

/** Newest-wins console ring with per-line text bounds. */
export function trimConsoleEntries(
  entries: readonly DevtoolsConsoleEntry[]
): DevtoolsConsoleEntry[] {
  const kept = entries.slice(-DEVTOOLS_MAX_CONSOLE_ENTRIES)
  return kept.map((entry) => ({ ...entry, text: boundText(entry.text, DEVTOOLS_MAX_CONSOLE_TEXT) }))
}

/** Newest-wins request ring with bounded header maps and URL. */
export function trimRequestEntries(
  entries: readonly DevtoolsRequestEntry[]
): DevtoolsRequestEntry[] {
  const kept = entries.slice(-DEVTOOLS_MAX_REQUEST_ENTRIES)
  return kept.map((entry) => ({
    ...entry,
    url: boundText(entry.url, 2_000),
    requestHeaders: boundHeaderMap(entry.requestHeaders),
    responseHeaders: boundHeaderMap(entry.responseHeaders),
  }))
}

/** Newest-wins performance ring. */
export function trimPerfEntries(entries: readonly DevtoolsPerfEntry[]): DevtoolsPerfEntry[] {
  return entries.slice(-DEVTOOLS_MAX_PERF_ENTRIES)
}

/** The DOM snapshot hard excerpt — the goal's snapshots stay bounded. */
export function trimDomSnapshot(html: string): string {
  if (html === '') return ''
  return boundText(html, DEVTOOLS_MAX_DOM_CHARS)
}

// ---------------------------------------------------------------------------
// The per-section selection table (scope: "Selection UI.")
// ---------------------------------------------------------------------------

export interface DevtoolsSectionMode {
  /** 'errors-only' (default) keeps error + warning lines. */
  console: 'errors-only' | 'all'
  /** 'failed' (default) keeps status ≥ 400 (status 0 = aborted, kept too). */
  network: 'failed' | 'all'
  /** 'long' (default) keeps ≥ DEVTOOLS_LONG_TASK_MS entries. */
  perf: 'long' | 'all'
}

export interface DevtoolsSelection {
  console: DevtoolsConsoleEntry[]
  requests: DevtoolsRequestEntry[]
  perf: DevtoolsPerfEntry[]
}

/**
 * The per-section selection decision: trim first (the caps hold in every
 * mode), then filter per the mode. Defaults are the safe ones — errors,
 * failures and long tasks — because the milestone's why-line is debugging
 * failures, not shipping the whole session.
 */
export function planDevtoolsSelection(inputs: {
  console: readonly DevtoolsConsoleEntry[]
  requests: readonly DevtoolsRequestEntry[]
  perf: readonly DevtoolsPerfEntry[]
  mode: DevtoolsSectionMode
}): DevtoolsSelection {
  const console = trimConsoleEntries(
    inputs.mode.console === 'all'
      ? inputs.console
      : inputs.console.filter((e) => e.level === 'error' || e.level === 'warning')
  )
  const requests = trimRequestEntries(
    inputs.mode.network === 'all'
      ? inputs.requests
      : inputs.requests.filter((r) => r.status >= 400 || r.status === 0)
  )
  const perf = trimPerfEntries(
    inputs.mode.perf === 'all'
      ? inputs.perf
      : inputs.perf.filter((p) => p.durationMs >= DEVTOOLS_LONG_TASK_MS)
  )
  return { console, requests, perf }
}

// ---------------------------------------------------------------------------
// The structured report (scope: "Attach as structured text with provenance.")
// ---------------------------------------------------------------------------

export interface DevtoolsReportMeta {
  tabUrl: string
  /** Epoch ms — rendered as the ISO `> Captured:` header line. */
  capturedAt: number
  title?: string
}

function sectionHeader(label: string, count: number): string {
  return '## ' + label + ' (' + String(count) + (count === 1 ? ' entry' : ' entries') + ')'
}

function formatConsole(entry: DevtoolsConsoleEntry): string {
  const stamp = new Date(entry.at).toISOString()
  return (
    '- [' +
    (entry.level === 'warning' ? 'console.warning' : 'console.' + entry.level) +
    '] ' +
    stamp +
    ' — ' +
    entry.text.replace(/\n+/g, ' / ')
  )
}

function formatRequest(entry: DevtoolsRequestEntry): string {
  const size =
    entry.responseSizeBytes >= 1024
      ? (entry.responseSizeBytes / 1024).toFixed(1) + ' kB'
      : String(entry.responseSizeBytes) + ' B'
  const status = entry.status === 0 ? 'aborted' : String(entry.status)
  const line =
    '- [network] ' +
    entry.method +
    ' ' +
    entry.url +
    ' → ' +
    status +
    ' (' +
    size +
    ', ' +
    String(entry.durationMs) +
    ' ms)'
  const sensitiveRequest = Object.entries(redactHeaders(entry.requestHeaders))
  const sensitiveResponse = Object.entries(redactHeaders(entry.responseHeaders))
  const headerLines: string[] = []
  for (const [name, value] of sensitiveRequest) {
    headerLines.push('  - request `' + name + ': ' + value + '`')
  }
  for (const [name, value] of sensitiveResponse) {
    headerLines.push('  - response `' + name + ': ' + value + '`')
  }
  return headerLines.length > 0 ? line + '\n' + headerLines.join('\n') : line
}

function formatPerf(entry: DevtoolsPerfEntry): string {
  return (
    '- [performance] ' +
    entry.name +
    ' (' +
    entry.entryType +
    ', ' +
    String(entry.durationMs) +
    ' ms)'
  )
}

/**
 * The report document: `# DevTools capture`, the `> Source:` / `> Captured:`
 * provenance header, then the selected sections. Header redaction happens
 * HERE (the render cannot leak what the redactor already removed), code-
 * shaped content rides the M1 core collision-safe `fence`, and an empty
 * selection renders the honest empty note instead of an empty attach.
 */
export function buildDevtoolsReport(
  selection: DevtoolsSelection & { dom: string | null },
  meta: DevtoolsReportMeta
): string {
  const lines: string[] = [
    '# DevTools capture',
    '',
    '> Source: ' + meta.tabUrl,
    '> Captured: ' + new Date(meta.capturedAt).toISOString(),
    '> From: Vexel DevTools panel — console, network, performance and DOM collectors.',
  ]
  if (meta.title) lines.push('> Page: ' + meta.title)
  const total =
    selection.console.length +
    selection.requests.length +
    selection.perf.length +
    (selection.dom !== null ? 1 : 0)
  if (total === 0) {
    lines.push('', 'Nothing selected — pick entries in the panel and collect again.', '')
    return lines.join('\n')
  }
  if (selection.console.length > 0) {
    lines.push('', sectionHeader('Console', selection.console.length))
    for (const entry of selection.console) lines.push(formatConsole(entry))
  }
  if (selection.requests.length > 0) {
    lines.push('', sectionHeader('Network', selection.requests.length))
    for (const entry of selection.requests) lines.push(formatRequest(entry))
  }
  if (selection.perf.length > 0) {
    lines.push('', sectionHeader('Performance', selection.perf.length))
    for (const entry of selection.perf) lines.push(formatPerf(entry))
  }
  if (selection.dom !== null) {
    const dom = trimDomSnapshot(selection.dom)
    if (dom !== '') {
      lines.push('', sectionHeader('DOM snapshot (bounded)', 1), '', fence(dom))
    }
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n') + '\n'
}

// ---------------------------------------------------------------------------
// The attach gate (bounded + the M18 outbound scan over the EDITED text)
// ---------------------------------------------------------------------------

export interface DevtoolsAttachInputs {
  /** The Attach click evidence (the panel button is the only producer). */
  gesture: boolean
  /**
   * At least one entry was selected by the last collect — the report text
   * is never the emptiness verdict (the empty note is prose, not data).
   */
  hasEntries: boolean
  /** The EDITED report text (the preview textarea's value). */
  markdown: string
  /** The M18 outbound scan mode (`secrets.scanMode`). */
  secretMode: SecretScanMode
}

export type DevtoolsAttachPlan =
  | {
      ok: true
      markdown: string
      redacted: boolean
      secretFindings: readonly SecretFinding[]
    }
  | {
      ok: false
      reason: 'gesture-required' | 'empty-selection' | 'empty' | 'over-cap' | 'blocked-secrets'
    }

/**
 * The attach gate, in order: gesture → selection → empty → the
 * whole-report cap → the M18 outbound secret policy (off/warn/redact/
 * block) over exactly the bytes about to attach. Over-cap refuses
 * (bounded means bounded — the user trims the selection, the panel never
 * truncates silently).
 */
export function planDevtoolsAttach(inputs: DevtoolsAttachInputs): DevtoolsAttachPlan {
  if (inputs.gesture !== true) return { ok: false, reason: 'gesture-required' }
  if (inputs.hasEntries !== true) return { ok: false, reason: 'empty-selection' }
  const markdown = inputs.markdown
  if (markdown.trim() === '') return { ok: false, reason: 'empty' }
  if (markdown.length > DEVTOOLS_MAX_CHARS) return { ok: false, reason: 'over-cap' }
  const policy = applySecretPolicy(markdown, inputs.secretMode)
  if (policy.action === 'blocked') return { ok: false, reason: 'blocked-secrets' }
  return {
    ok: true,
    markdown: policy.action === 'redacted' ? policy.content : markdown,
    redacted: policy.action === 'redacted',
    secretFindings: policy.findings,
  }
}
