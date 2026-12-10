/**
 * M170 (milestones/M170.md) — the DevTools capture pure tables (RED first).
 *
 * The roadmap index pins the milestone:
 *   "DevTools panel: console, network and DOM to composer"
 * and its goal line: "attach console errors, failed requests, HAR excerpts
 * and DOM snapshots with redaction."
 *
 * Acceptance criteria pinned here (quoted verbatim from the milestone):
 *   - "Sensitive headers are always redacted by default." → `redactHeaders`
 *     is UNCONDITIONAL: the deny list and the token-shaped name classes are
 *     not a setting and no code path can bypass them (the panel composes
 *     its preview through this function; the attach scan runs afterwards).
 *   - "Attach sizes bounded." → per-entry caps, per-section caps and the
 *     whole-report `DEVTOOLS_MAX_CHARS` cap; `planDevtoolsAttach` refuses
 *     over-cap attaches instead of truncating silently.
 *   - "Works on Chrome/Edge/Firefox DevTools." → the pure layer is
 *     transport-free; the panel feature-detects `chrome.devtools` and
 *     degrades honestly (pinned in the dom suite).
 */
import { describe, expect, it } from 'vitest'
import {
  buildDevtoolsReport,
  DEVTOOLS_MAX_CHARS,
  DEVTOOLS_SENSITIVE_HEADERS,
  isSensitiveHeaderName,
  planDevtoolsAttach,
  planDevtoolsSelection,
  redactHeaders,
  trimConsoleEntries,
  trimDomSnapshot,
  trimPerfEntries,
  trimRequestEntries,
  type DevtoolsConsoleEntry,
  type DevtoolsPerfEntry,
  type DevtoolsRequestEntry,
} from '../../src/features/devtools-capture.ts'
import { handleDevtoolsAttachRelay } from '../../src/background/devtools-net.ts'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const NOW = Date.UTC(2029, 6, 14, 10, 0, 0)

const consoleEntries: DevtoolsConsoleEntry[] = [
  { level: 'error', text: 'TypeError: x is not a function', at: NOW + 1 },
  { level: 'warning', text: 'Deprecation: use the v2 route', at: NOW + 2 },
  { level: 'log', text: 'app booted', at: NOW + 3 },
  { level: 'info', text: 'data loaded', at: NOW + 4 },
]

const requestEntries: DevtoolsRequestEntry[] = [
  {
    url: 'https://api.example.com/v1/items',
    method: 'GET',
    status: 500,
    resourceType: 'xhr',
    durationMs: 340,
    responseSizeBytes: 1200,
    requestBodyBytes: 0,
    requestHeaders: {
      Authorization: 'Bearer sk-live-abc123',
      'Content-Type': 'application/json',
      Cookie: 'session=secret-session-value',
    },
    responseHeaders: {
      'Set-Cookie': 'sid=leak-me; HttpOnly',
      'Content-Type': 'text/html',
    },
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

const perfEntries: DevtoolsPerfEntry[] = [
  { name: 'long-task', entryType: 'longtask', startMs: 120, durationMs: 240 },
  { name: 'https://cdn.example.com/app.js', entryType: 'resource', startMs: 10, durationMs: 8 },
]

// ---------------------------------------------------------------------------
// Acceptance 1 — "Sensitive headers are always redacted by default."
// ---------------------------------------------------------------------------

describe('M170 — sensitive headers are always redacted by default', () => {
  it('redacts every deny-listed header regardless of case', () => {
    const out = redactHeaders({
      authorization: 'Bearer x',
      COOKIE: 'a=b',
      'set-cookie': 'sid=1',
      'Proxy-Authorization': 'Basic y',
      'X-API-Key': 'k',
    })
    for (const name of Object.keys(out)) {
      expect(out[name]).toBe('[redacted]')
    }
  })

  it('redacts token-shaped header name classes, not only exact names', () => {
    expect(isSensitiveHeaderName('X-Custom-Api-Key')).toBe(true)
    expect(isSensitiveHeaderName('X-Auth-Token')).toBe(true)
    expect(isSensitiveHeaderName('X-Session-Secret')).toBe(true)
    expect(isSensitiveHeaderName('Private-Token')).toBe(true)
    expect(isSensitiveHeaderName('X-Csrf-Token')).toBe(true)
    // Neutral headers pass through untouched.
    expect(isSensitiveHeaderName('Content-Type')).toBe(false)
    expect(isSensitiveHeaderName('Accept')).toBe(false)
    expect(isSensitiveHeaderName('X-Request-Id')).toBe(false)
  })

  it('keeps neutral header values verbatim', () => {
    const out = redactHeaders({ 'Content-Type': 'application/json', Accept: 'text/html' })
    expect(out['Content-Type']).toBe('application/json')
    expect(out.Accept).toBe('text/html')
  })

  it('the deny list itself carries the credential-bearing names', () => {
    for (const name of ['cookie', 'set-cookie', 'authorization', 'proxy-authorization']) {
      expect(DEVTOOLS_SENSITIVE_HEADERS).toContain(name)
    }
  })

  it('redaction is not gated on any setting — the signature takes no mode', () => {
    // The function shape IS the acceptance: there is no opt-out argument.
    expect(redactHeaders.length).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// Bounded capture — per-entry and per-section caps ("Attach sizes bounded.")
// ---------------------------------------------------------------------------

describe('M170 — bounded capture', () => {
  it('trims console entries to the newest cap and bounds the text', () => {
    const many: DevtoolsConsoleEntry[] = Array.from({ length: 500 }, (_, i) => ({
      level: 'error',
      text: 'e' + i + ' ' + 'x'.repeat(4000),
      at: NOW + i,
    }))
    const kept = trimConsoleEntries(many)
    expect(kept.length).toBeLessThanOrEqual(200)
    expect(kept[kept.length - 1]!.text).toContain('e499') // newest kept
    expect(kept.every((e) => e.text.length <= 2000)).toBe(true)
  })

  it('trims request entries and bounds their header maps', () => {
    const many: DevtoolsRequestEntry[] = Array.from({ length: 400 }, (_, i) => ({
      url: 'https://api.example.com/' + i,
      method: 'GET',
      status: 404,
      resourceType: 'xhr',
      durationMs: i,
      responseSizeBytes: 10,
      requestBodyBytes: 0,
      requestHeaders: Object.fromEntries(Array.from({ length: 100 }, (_, h) => ['x-h' + h, 'v'])),
      responseHeaders: {},
    }))
    const kept = trimRequestEntries(many)
    expect(kept.length).toBeLessThanOrEqual(100)
    expect(Object.keys(kept[0]!.requestHeaders).length).toBeLessThanOrEqual(64)
  })

  it('trims perf entries to the cap', () => {
    const many: DevtoolsPerfEntry[] = Array.from({ length: 800 }, (_, i) => ({
      name: 'task-' + i,
      entryType: 'longtask',
      startMs: i,
      durationMs: 60,
    }))
    expect(trimPerfEntries(many).length).toBeLessThanOrEqual(100)
  })

  it('bounds the DOM snapshot to the hard excerpt cap', () => {
    const huge = '<html>' + '<div>content</div>'.repeat(10_000) + '</html>'
    expect(trimDomSnapshot(huge).length).toBeLessThanOrEqual(8192)
    expect(trimDomSnapshot('')).toBe('')
  })
})

// ---------------------------------------------------------------------------
// Selection defaults + report building (provenance + redaction)
// ---------------------------------------------------------------------------

describe('M170 — selection and report building', () => {
  it('defaults to errors-only console, failed requests and long tasks', () => {
    const plan = planDevtoolsSelection({
      console: consoleEntries,
      requests: requestEntries,
      perf: perfEntries,
      mode: { console: 'errors-only', network: 'failed', perf: 'long' },
    })
    expect(plan.console.map((e) => e.level)).toEqual(['error', 'warning'])
    expect(plan.requests.map((r) => r.status)).toEqual([500])
    expect(plan.perf.map((p) => p.name)).toEqual(['long-task'])
  })

  it('the all mode passes every entry', () => {
    const plan = planDevtoolsSelection({
      console: consoleEntries,
      requests: requestEntries,
      perf: perfEntries,
      mode: { console: 'all', network: 'all', perf: 'all' },
    })
    expect(plan.console.length).toBe(4)
    expect(plan.requests.length).toBe(2)
    expect(plan.perf.length).toBe(2)
  })

  it('the report carries provenance lines and never leaks sensitive headers', () => {
    const report = buildDevtoolsReport(
      {
        console: consoleEntries.filter((e) => e.level === 'error'),
        requests: requestEntries.filter((r) => r.status >= 400),
        perf: perfEntries.filter((p) => p.entryType === 'longtask'),
        dom: null,
      },
      { tabUrl: 'https://app.example.com/dashboard', capturedAt: NOW, title: 'Dashboard' }
    )
    expect(report).toContain('# DevTools capture')
    expect(report).toContain('> Source: https://app.example.com/dashboard')
    expect(report).toContain('> Captured: 2029-07-14T')
    // Provenance: the section + kind is named per entry.
    expect(report).toContain('[console.error]')
    expect(report).toContain('[network] GET https://api.example.com/v1/items → 500')
    expect(report).toContain('[performance] long-task')
    // The redaction contract: no credential value can reach the report.
    expect(report).not.toContain('sk-live-abc123')
    expect(report).not.toContain('secret-session-value')
    expect(report).not.toContain('leak-me')
    expect(report).toContain('[redacted]')
  })

  it('the DOM section renders bounded and fenced when captured', () => {
    const report = buildDevtoolsReport(
      { console: [], requests: [], perf: [], dom: '<main>hello</main>' },
      { tabUrl: 'https://app.example.com/', capturedAt: NOW, title: 'Home' }
    )
    expect(report).toContain('## DOM snapshot (bounded)')
    expect(report).toContain('<main>hello</main>')
    expect(report).toContain('```')
  })

  it('an empty selection renders the honest empty note', () => {
    const report = buildDevtoolsReport(
      { console: [], requests: [], perf: [], dom: null },
      { tabUrl: 'https://app.example.com/', capturedAt: NOW, title: 'Home' }
    )
    expect(report).toContain('Nothing selected')
  })
})

// ---------------------------------------------------------------------------
// The attach gate ("Attach sizes bounded." + the M18 outbound policy)
// ---------------------------------------------------------------------------

describe('M170 — planDevtoolsAttach', () => {
  it('refuses without the gesture evidence', () => {
    const plan = planDevtoolsAttach({
      gesture: false,
      hasEntries: true,
      markdown: 'x',
      secretMode: 'warn',
    })
    expect(plan).toEqual({ ok: false, reason: 'gesture-required' })
  })

  it('refuses when no entry was collected (the report prose is not data)', () => {
    const plan = planDevtoolsAttach({
      gesture: true,
      hasEntries: false,
      markdown: '# DevTools capture\n\nNothing selected',
      secretMode: 'warn',
    })
    expect(plan).toEqual({ ok: false, reason: 'empty-selection' })
  })

  it('refuses an empty report', () => {
    const plan = planDevtoolsAttach({
      gesture: true,
      hasEntries: true,
      markdown: '   ',
      secretMode: 'warn',
    })
    expect(plan).toEqual({ ok: false, reason: 'empty' })
  })

  it('refuses over the attach cap instead of truncating', () => {
    const plan = planDevtoolsAttach({
      gesture: true,
      hasEntries: true,
      markdown: 'x'.repeat(DEVTOOLS_MAX_CHARS + 1),
      secretMode: 'warn',
    })
    expect(plan).toEqual({ ok: false, reason: 'over-cap' })
  })

  it('redacts per the M18 scan mode over the EDITED text', () => {
    const plan = planDevtoolsAttach({
      gesture: true,
      hasEntries: true,
      markdown: 'token: sk-live-abcdefghijklmnop',
      secretMode: 'redact',
    })
    expect(plan.ok).toBe(true)
    if (plan.ok) expect(plan.redacted).toBe(true)
  })

  it('blocks per the M18 scan mode', () => {
    const plan = planDevtoolsAttach({
      gesture: true,
      hasEntries: true,
      markdown: 'token: sk-live-abcdefghijklmnop',
      secretMode: 'block',
    })
    expect(plan).toEqual({ ok: false, reason: 'blocked-secrets' })
  })
})

// ---------------------------------------------------------------------------
// The background relay (the panel → composer hand-off, the clipper pattern)
// ---------------------------------------------------------------------------

describe('M170 — the attach relay', () => {
  it('broadcasts only to http(s) tabs and reports the outcome', async () => {
    const sent: Array<{ tabId: number; markdown: string }> = []
    const outcome = await handleDevtoolsAttachRelay(
      {
        enabled: async () => true,
        tabsQuery: async () => [
          { id: 1, url: 'https://www.google.com/search?q=test&udm=50' },
          { id: 2, url: 'chrome://settings' },
          { id: 3 },
        ],
        sendToTab: async (tabId: number, message: { markdown: string }) => {
          sent.push({ tabId, markdown: message.markdown })
          return undefined
        },
      },
      { type: 'devtools-attach', markdown: 'report' }
    )
    expect(outcome).toEqual({ ok: true })
    expect(sent).toEqual([{ tabId: 1, markdown: 'report' }])
  })

  it('refuses when the kill switch is off (fail closed)', async () => {
    const outcome = await handleDevtoolsAttachRelay(
      {
        enabled: async () => false,
        tabsQuery: async () => [{ id: 1, url: 'https://www.google.com/search?udm=50' }],
        sendToTab: async () => undefined,
      },
      { type: 'devtools-attach', markdown: 'report' }
    )
    expect(outcome).toEqual({ ok: false, reason: 'disabled' })
  })
})
