/**
 * core/test-parsers — the M79 test-runner parsers (pure half).
 *
 * M79 (milestones/M79.md): "Parse common test runners into structured
 * failures (name, file, line, message, diff) for tidy context and
 * summary UI."
 *
 * Design (ADR 0070):
 * - One normalized `TestFailure` schema; five recorded-output readers
 *   (jest/vitest JSON, pytest JSON report, JUnit XML, cargo libtest
 *   JSON, `go test -json`) plus per-runner fallback regex readers for
 *   the human output teams actually see when no reporter was configured.
 * - Version variance is tolerated by construction: readers count what
 *   they see when the summary block is missing, treat empty failure
 *   messages as absent, strip BOM/CRLF from ndjson, and never throw on
 *   truncated or non-test output (an honest empty summary instead).
 * - Lines are reported AS THE RUNNER REPORTS THEM (jest/py.test emit
 *   0-based locations, go/cargo 1-based) — the display layer labels
 *   provenance, it does not silently shift a source of truth.
 * - `planReporterArgv` is the "configure reporters automatically" seam:
 *   a pure argv transform per runner (detecting through pnpm/npx/yarn
 *   prefixes) that appends the JSON reporter flags and names the report
 *   path, so a command template gains structured output without hand
 *   editing `.vexel/config.toml`.
 * - `buildFailureContext` feeds the selected failures into the M78
 *   payload path (workspace-checked snippets, budget, redaction ride the
 *   same seam) — selecting failures attaches ONLY those.
 *
 * Pure logic only: no `node:` imports, no DOM.
 */
import { fence } from './fence.ts'
import { estimateTokens } from './tokens.ts'
import { extractFileLineReferences, isWorkspaceSafePath } from './command-output.ts'

/** The runners M79 covers; junit is a format (no argv identity). */
export type TestRunner = 'vitest' | 'jest' | 'pytest' | 'cargo' | 'go' | 'junit'

/** One normalized failing test (the M79 schema). */
export interface TestFailure {
  /** Stable within one summary: `${runner}:${name}@${file}:${line}`. */
  readonly id: string
  readonly runner: TestRunner
  /** The runner's test identity (full name / nodeid / module path). */
  readonly name: string
  /** Reported path, verbatim (workspace-checked downstream). */
  readonly file?: string
  /** Reported line, as the runner reports it (0- or 1-based). */
  readonly line?: number
  readonly message?: string
  readonly durationMs?: number
}

/** Which reader produced the summary. */
export type TestOutputFormat =
  | 'jest-json'
  | 'pytest-json'
  | 'junit-xml'
  | 'libtest-json'
  | 'go-json'
  | 'fallback-regex'

export interface TestRunSummary {
  readonly runner: TestRunner | 'unknown'
  readonly format: TestOutputFormat
  readonly total: number
  readonly passed: number
  readonly failed: number
  readonly skipped: number
  readonly failures: readonly TestFailure[]
}

export interface ParseTestOutputOptions {
  /** Force the reader (and the runner label) instead of detecting. */
  readonly runner?: TestRunner
}

function failureId(runner: string, name: string, file?: string, line?: number): string {
  return runner + ':' + name + '@' + (file ?? '') + ':' + String(line ?? '')
}

function tryParseJson(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function tryParseJsonLines(text: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  const cleaned = text.replace(/^\uFEFF/, '')
  for (const raw of cleaned.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line.startsWith('{')) continue
    try {
      const parsed: unknown = JSON.parse(line)
      if (typeof parsed === 'object' && parsed !== null) {
        out.push(parsed as Record<string, unknown>)
      }
    } catch {
      // A truncated or interleaved line is skipped, not fatal (variance).
    }
  }
  return out
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

// --- jest / vitest JSON reporters ------------------------------------------

function parseJestJson(
  text: string,
  runner: 'vitest' | 'jest',
  format: 'jest-json'
): TestRunSummary {
  const data = tryParseJson(text)
  if (!data) {
    return { runner, format, total: 0, passed: 0, failed: 0, skipped: 0, failures: [] }
  }
  const failures: TestFailure[] = []
  let passed = 0
  let skipped = 0
  let total = 0
  const results = Array.isArray(data.testResults)
    ? (data.testResults as Array<Record<string, unknown>>)
    : []
  for (const tr of results) {
    const file = str(tr.name)
    const assertions = Array.isArray(tr.assertionResults)
      ? (tr.assertionResults as Array<Record<string, unknown>>)
      : []
    for (const a of assertions) {
      const status = str(a.status) ?? 'unknown'
      total++
      if (status === 'passed') passed++
      else if (status === 'failed') {
        const messages = Array.isArray(a.failureMessages) ? (a.failureMessages as unknown[]) : []
        const message = messages.map(String).join('\n').trim()
        const location = (
          typeof a.location === 'object' && a.location !== null
            ? (a.location as Record<string, unknown>)
            : {}
        ) as Record<string, unknown>
        const name = str(a.fullName) ?? str(a.title) ?? 'unknown test'
        failures.push({
          id: failureId(runner, name, file, num(location.line)),
          runner,
          name,
          file,
          line: num(location.line),
          message: message !== '' ? message : undefined,
          durationMs: num(a.duration),
        })
      } else skipped++
    }
  }
  if (typeof data.numTotalTests === 'number') total = data.numTotalTests
  if (typeof data.numPassedTests === 'number') passed = data.numPassedTests
  if (typeof data.numFailedTests === 'number') {
    return {
      runner,
      format,
      total,
      passed,
      failed: data.numFailedTests,
      skipped: typeof data.numPendingTests === 'number' ? data.numPendingTests : skipped,
      failures,
    }
  }
  return { runner, format, total, passed, failed: failures.length, skipped, failures }
}

// --- pytest JSON report -----------------------------------------------------

function parsePytestJson(text: string): TestRunSummary {
  const data = tryParseJson(text)
  if (!data) {
    return {
      runner: 'pytest',
      format: 'pytest-json',
      total: 0,
      passed: 0,
      failed: 0,
      skipped: 0,
      failures: [],
    }
  }
  const failures: TestFailure[] = []
  let passed = 0
  let skipped = 0
  let total = 0
  const tests = Array.isArray(data.tests) ? (data.tests as Array<Record<string, unknown>>) : []
  for (const t of tests) {
    const outcome = str(t.outcome) ?? 'unknown'
    total++
    if (outcome === 'passed') passed++
    else if (outcome === 'failed') {
      const call = (
        typeof t.call === 'object' && t.call !== null ? (t.call as Record<string, unknown>) : {}
      ) as Record<string, unknown>
      const name = str(t.nodeid) ?? 'unknown test'
      failures.push({
        id: failureId('pytest', name, undefined, num(t.lineno)),
        runner: 'pytest',
        name,
        line: num(t.lineno),
        message: str(call.longrepr),
      })
    } else skipped++
  }
  const summary = (
    typeof data.summary === 'object' && data.summary !== null
      ? (data.summary as Record<string, unknown>)
      : {}
  ) as Record<string, unknown>
  return {
    runner: 'pytest',
    format: 'pytest-json',
    total: num(summary.total) ?? total,
    passed: num(summary.passed) ?? passed,
    failed: num(summary.failed) ?? failures.length,
    skipped: num(summary.skipped) ?? skipped,
    failures,
  }
}

// --- JUnit XML --------------------------------------------------------------

function xmlAttrs(source: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  for (const m of source.matchAll(/([\w:-]+)="([^"]*)"/g)) {
    if (m[1] !== undefined && m[2] !== undefined) attrs[m[1]] = m[2]
  }
  return attrs
}

function xmlNum(attrs: Record<string, string>, key: string): number | undefined {
  const raw = attrs[key]
  if (raw === undefined) return undefined
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : undefined
}

function parseJunitXml(text: string): TestRunSummary {
  const failures: TestFailure[] = []
  let passed = 0
  let skipped = 0
  let total = 0
  const cases = text.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)
  for (const m of cases) {
    const attrs = xmlAttrs(m[1] ?? '')
    const body = m[2] ?? ''
    total++
    const name = attrs.name ?? 'unknown test'
    const file = attrs.file !== '' ? attrs.file : undefined
    const line = xmlNum(attrs, 'line')
    const failureMatch = /<(?:failure|error)\b([^>]*)>([\s\S]*?)<\/(?:failure|error)>/.exec(body)
    if (failureMatch !== null) {
      const fAttrs = xmlAttrs(failureMatch[1] ?? '')
      const bodyText = (failureMatch[2] ?? '').trim()
      const message = [fAttrs.message, bodyText].filter((p) => p !== '').join('\n')
      failures.push({
        id: failureId('junit', name, file, line),
        runner: 'junit',
        name,
        file,
        line,
        message: message !== '' ? message : undefined,
      })
    } else if (/<skipped\b/.test(body)) {
      skipped++
    } else {
      passed++
    }
  }
  return {
    runner: 'junit',
    format: 'junit-xml',
    total,
    passed,
    failed: failures.length,
    skipped,
    failures,
  }
}

// --- cargo libtest JSON -----------------------------------------------------

function parseCargoLibtestJson(text: string): TestRunSummary {
  const failures: TestFailure[] = []
  let passed = 0
  let skipped = 0
  let total = 0
  let suiteTotals: { passed: number; failed: number; ignored: number } | null = null
  for (const entry of tryParseJsonLines(text)) {
    const type = str(entry.type)
    const event = str(entry.event)
    if (type === 'test' && typeof entry.name === 'string') {
      const name = entry.name
      // Only terminal events count — libtest emits a 'started' event per
      // test before the verdict, and counting it would inflate the total.
      if (event === 'ok') {
        total++
        passed++
      } else if (event === 'ignored') {
        total++
        skipped++
      } else if (event === 'failed') {
        total++
        const stdout = str(entry.stdout)
        failures.push({
          id: failureId('cargo', name),
          runner: 'cargo',
          name,
          message: stdout !== undefined ? stdout.trim() : undefined,
          durationMs:
            num(entry.exec_time) !== undefined
              ? Math.round((num(entry.exec_time) as number) * 1000)
              : undefined,
        })
      }
    } else if (type === 'suite' && event === 'failed') {
      suiteTotals = {
        passed: num(entry.passed) ?? 0,
        failed: num(entry.failed) ?? 0,
        ignored: num(entry.ignored) ?? 0,
      }
    } else if (type === 'suite' && event === 'ok') {
      suiteTotals = {
        passed: num(entry.passed) ?? passed,
        failed: 0,
        ignored: num(entry.ignored) ?? skipped,
      }
    }
  }
  const totals = suiteTotals ?? { passed, failed: failures.length, ignored: skipped }
  return {
    runner: 'cargo',
    format: 'libtest-json',
    total,
    passed: totals.passed,
    failed: totals.failed,
    skipped: totals.ignored,
    failures,
  }
}

// --- go test -json ----------------------------------------------------------

const GO_FILE_LINE = /^\s{4}([A-Za-z0-9_./@+-]+\.[A-Za-z]+):(\d+):/

function parseGoJson(text: string): TestRunSummary {
  const failures: TestFailure[] = []
  let passed = 0
  let skipped = 0
  const outputs = new Map<string, string[]>()
  for (const entry of tryParseJsonLines(text)) {
    const action = str(entry.Action)
    const test = str(entry.Test)
    if (action === undefined) continue
    if (action === 'output' && test !== undefined) {
      const out = str(entry.Output)
      if (out !== undefined) {
        const list = outputs.get(test) ?? []
        list.push(out)
        outputs.set(test, list)
      }
    } else if (action === 'pass' && test !== undefined) {
      passed++
    } else if (action === 'skip' && test !== undefined) {
      skipped++
    } else if (action === 'fail' && test !== undefined) {
      const chunks = (outputs.get(test) ?? []).join('')
      let file: string | undefined
      let line: number | undefined
      for (const outLine of chunks.split('\n')) {
        const m = GO_FILE_LINE.exec(outLine)
        if (m !== null) {
          file = m[1]
          line = Number(m[2])
          break
        }
      }
      const elapsed = num(entry.Elapsed)
      failures.push({
        id: failureId('go', test, file, line),
        runner: 'go',
        name: test,
        file,
        line,
        message: chunks.trim() !== '' ? chunks.trim() : undefined,
        durationMs: elapsed !== undefined ? Math.round(elapsed * 1000) : undefined,
      })
    }
  }
  return {
    runner: 'go',
    format: 'go-json',
    total: passed + failures.length + skipped,
    passed,
    failed: failures.length,
    skipped,
    failures,
  }
}

// --- fallback regex readers -------------------------------------------------

interface FallbackCounts {
  passed: number
  failed: number
  skipped: number
  total: number | undefined
}

function countSummaryLine(text: string): FallbackCounts | null {
  const m =
    /(\d+)\s+failed(?:[^\d]*?(\d+)\s+passed)?(?:[^\d]*?(\d+)\s+skipped)?(?:[^\d]*?\((\d+)\))?/i.exec(
      text
    )
  if (m === null) return null
  const failed = Number(m[1])
  const passed = m[2] !== undefined ? Number(m[2]) : 0
  const skipped = m[3] !== undefined ? Number(m[3]) : 0
  const total = m[4] !== undefined ? Number(m[4]) : undefined
  return { passed, failed, skipped, total }
}

function parseVitestFallback(text: string, runner: 'vitest' | 'jest'): TestRunSummary {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  const failures: TestFailure[] = []
  let passed = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const failMatch = /^FAIL\s+\S+\s*>\s*(.+?)\s*$/.exec(line)
    const glyphMatch = /^[✗✘✖×]\s*(.+?)(?:\s*\((\d+)\s*ms\))?\s*$/.exec(line)
    if (failMatch === null && glyphMatch === null) {
      if (/^\s*(?:✓|√|pass(?:ed)?)\b/i.test(line)) passed++
      continue
    }
    const name = (failMatch !== null ? failMatch[1] : glyphMatch?.[1]) ?? 'unknown test'
    const durationRaw = glyphMatch?.[2]
    let file: string | undefined
    let lineNo: number | undefined
    let message: string | undefined
    const probeLines = lines.slice(i + 1, Math.min(lines.length, i + 4))
    // Locations first (a `❯ file:line:col` line can trail the message),
    // then the first prose line that is not a summary header.
    for (const probe of probeLines) {
      const loc = /(?:❯|>)\s*([\w./@+-]+\.[A-Za-z]+):(\d{1,5})(?::\d{1,5})?/.exec(probe)
      if (loc !== null && file === undefined) {
        file = loc[1]
        lineNo = Number(loc[2])
      }
    }
    for (const probe of probeLines) {
      if (/(?:❯|>)\s*[\w./@+-]+\.[A-Za-z]+:\d{1,5}/.test(probe)) continue
      const trimmed = probe.trim()
      if (trimmed !== '' && !/^(?:Test Files|Tests|Duration)\b/.test(trimmed)) {
        message = trimmed
        break
      }
    }
    failures.push({
      id: failureId(runner, name, file, lineNo),
      runner,
      name,
      file,
      line: lineNo,
      message,
      durationMs: durationRaw !== undefined ? Number(durationRaw) : undefined,
    })
  }
  const counts = countSummaryLine(text)
  const failed = failures.length
  return {
    runner,
    format: 'fallback-regex',
    total: counts?.total ?? failed + passed,
    passed: Math.max(passed, counts?.passed ?? 0),
    failed,
    skipped: counts?.skipped ?? 0,
    failures,
  }
}

const PYTEST_NODEID = /^FAILED\s+([\w./@+-]+(?:::[\w[\]]+)+)\s*(?:-\s*(.+?))?\s*$/

function parsePytestFallback(text: string): TestRunSummary {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  const failures: TestFailure[] = []
  for (const line of lines) {
    const m = PYTEST_NODEID.exec(line)
    if (m === null) continue
    const name = m[1] ?? 'unknown test'
    const file = name.split('::')[0]
    let lineNo: number | undefined
    for (const probe of lines) {
      const loc = new RegExp(
        '^' + file.replace(/[.*+?${}()|[\]\\]/g, '\\$&') + ':(\\d{1,5}):'
      ).exec(probe)
      if (loc !== null) {
        lineNo = Number(loc[1])
        break
      }
    }
    failures.push({
      id: failureId('pytest', name, file, lineNo),
      runner: 'pytest',
      name,
      file,
      line: lineNo,
      message: m[2],
    })
  }
  const counts = countSummaryLine(text)
  const failed = failures.length
  return {
    runner: 'pytest',
    format: 'fallback-regex',
    total: counts?.total ?? failed + (counts?.passed ?? 0) + (counts?.skipped ?? 0),
    passed: counts?.passed ?? 0,
    failed,
    skipped: counts?.skipped ?? 0,
    failures,
  }
}

function parseCargoFallback(text: string): TestRunSummary {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  const failures: TestFailure[] = []
  let passed = 0
  let skipped = 0
  for (const line of lines) {
    if (/^test\s+[\w:]+\s+\.\.\.\s+ok\s*$/.test(line)) passed++
    else if (/^test\s+[\w:]+\s+\.\.\.\s+ignored\s*$/.test(line)) skipped++
  }
  const failStart = lines.findIndex((l) => l.trim() === 'failures:')
  if (failStart >= 0) {
    const names = new Set<string>()
    for (let i = lines.length - 1; i > failStart; i--) {
      const m = /^    ([\w:]+)\s*$/.exec(lines[i])
      if (m !== null && m[1] !== undefined) names.add(m[1])
    }
    for (const name of names) {
      const stdoutStart = lines.findIndex((l) => l.trim() === '---- ' + name + ' stdout ----')
      let message: string | undefined
      let file: string | undefined
      let lineNo: number | undefined
      if (stdoutStart >= 0) {
        const end = lines.findIndex((l) => l.trim() === 'failures:')
        const chunk = lines.slice(stdoutStart + 1, end > stdoutStart ? end : lines.length)
        message = chunk.join('\n').trim()
        const loc = /panicked at ([\w./@+-]+\.[A-Za-z]+):(\d{1,5})/.exec(message)
        if (loc !== null) {
          file = loc[1]
          lineNo = Number(loc[2])
        }
      }
      failures.push({
        id: failureId('cargo', name, file, lineNo),
        runner: 'cargo',
        name,
        file,
        line: lineNo,
        message: message !== '' ? message : undefined,
      })
    }
  }
  const failed = failures.length
  return {
    runner: 'cargo',
    format: 'fallback-regex',
    total: passed + failed + skipped,
    passed,
    failed,
    skipped,
    failures,
  }
}

const GO_FAIL = /^--- FAIL:\s*(\S+)/

function parseGoFallback(text: string): TestRunSummary {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  const failures: TestFailure[] = []
  let passed = 0
  let skipped = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const fail = GO_FAIL.exec(line)
    if (/^--- PASS:\s*(\S+)/.test(line)) passed++
    else if (/^--- SKIP:\s*(\S+)/.test(line)) skipped++
    if (fail === null) continue
    const name = fail[1] ?? 'unknown test'
    let file: string | undefined
    let lineNo: number | undefined
    const messageLines: string[] = []
    for (let j = i + 1; j < lines.length; j++) {
      const probe = lines[j]
      if (
        /^--- (?:PASS|FAIL|SKIP):/.test(probe) ||
        probe.trim() === 'FAIL' ||
        probe.trim() === 'PASS'
      )
        break
      const loc = /^\s{4}([\w./@+-]+\.[A-Za-z]+):(\d{1,5}):?\s*(.*)$/.exec(probe)
      if (loc !== null && file === undefined) {
        file = loc[1]
        lineNo = Number(loc[2])
      }
      if (probe.trim() !== '') messageLines.push(probe.trim())
    }
    failures.push({
      id: failureId('go', name, file, lineNo),
      runner: 'go',
      name,
      file,
      line: lineNo,
      message: messageLines.length > 0 ? messageLines.join('\n') : undefined,
    })
  }
  const failed = failures.length
  return {
    runner: 'go',
    format: 'fallback-regex',
    total: passed + failed + skipped,
    passed,
    failed,
    skipped,
    failures,
  }
}

// --- detection and dispatch -------------------------------------------------

const EMPTY_SUMMARY: TestRunSummary = {
  runner: 'unknown',
  format: 'fallback-regex',
  total: 0,
  passed: 0,
  failed: 0,
  skipped: 0,
  failures: [],
}

/**
 * Detect the runner from the output shape. JUnit XML is a FORMAT, not a
 * runner identity (no argv produces "junit") — detection answers null for
 * it and `parseTestOutput` dispatches on the shape.
 */
export function detectTestRunner(
  text: string
): 'vitest' | 'jest' | 'pytest' | 'cargo' | 'go' | null {
  if (/<testsuite\b/.test(text)) return null
  const trimmed = text.replace(/^\uFEFF/, '').trimStart()
  if (trimmed.startsWith('{')) {
    if (trimmed.includes('"testResults"')) return 'jest'
    if (trimmed.includes('"nodeid"') || trimmed.includes('"tests":')) return 'pytest'
    if (trimmed.includes('"type"') && trimmed.includes('"event"')) return 'cargo'
    if (trimmed.includes('"Action"')) return 'go'
    return null
  }
  if (/^--- (?:FAIL|PASS|SKIP):/m.test(text)) return 'go'
  if (/^FAIL\s+\S+\s*>/m.test(text) || /^[✗✘✖×]\s/m.test(text)) return 'vitest'
  if (/^FAILED\s+[\w./@+-]+::/m.test(text)) return 'pytest'
  if (/^failures:\s*$/m.test(text)) return 'cargo'
  return null
}

/**
 * Parse a recorded run into the normalized summary. Never throws: a
 * truncated payload or a non-test log answers an honest empty summary.
 */
export function parseTestOutput(text: string, opts?: ParseTestOutputOptions): TestRunSummary {
  const forced = opts?.runner
  if (forced === 'vitest' || forced === 'jest') {
    return parseJestJson(text, forced, 'jest-json')
  }
  if (forced === 'pytest') return parsePytestJson(text)
  if (forced === 'junit') return parseJunitXml(text)
  if (forced === 'cargo') return parseCargoLibtestJson(text)
  if (forced === 'go') return parseGoJson(text)

  const detected = detectTestRunner(text)
  // A detected runner still routes by SHAPE: JSON-ish output goes to the
  // structured reader, human output to that runner's fallback table —
  // a runner marker in prose never feeds JSON.parse.
  const structured =
    text
      .replace(/^\uFEFF/, '')
      .trimStart()
      .startsWith('{') || /<testsuite\b/.test(text)
  if (detected === 'jest' || detected === 'vitest') {
    return structured
      ? parseJestJson(text, detected, 'jest-json')
      : parseVitestFallback(text, detected)
  }
  if (detected === 'pytest') return structured ? parsePytestJson(text) : parsePytestFallback(text)
  if (detected === 'cargo')
    return structured ? parseCargoLibtestJson(text) : parseCargoFallback(text)
  if (detected === 'go') return structured ? parseGoJson(text) : parseGoFallback(text)
  if (detected === null && structured) {
    // JUnit XML is the only structured shape without a JSON runner
    // marker; truncated JSON (a cut stream) answers the honest empty
    // summary instead of claiming a runner it cannot parse.
    return /<testsuite\b/.test(text) ? parseJunitXml(text) : EMPTY_SUMMARY
  }

  // Fallback regex readers — detection tells us WHICH, the shape tells us
  // whether the structured readers even apply (human output never parses
  // as JSON, so a null detection here means try the regex tables).
  if (/^FAIL\s/m.test(text) || /^[✗✘✖×]/m.test(text)) return parseVitestFallback(text, 'vitest')
  if (/^FAILED\s/m.test(text)) return parsePytestFallback(text)
  if (/^--- FAIL:/m.test(text)) return parseGoFallback(text)
  if (/^failures:\s*$/m.test(text)) return parseCargoFallback(text)
  return EMPTY_SUMMARY
}

// --- reporter planning ("Configure reporters automatically") ----------------

const DEFAULT_REPORT_PATH = '.vexel/reports/test-report.json'
const PM_PREFIXES = new Set(['pnpm', 'npm', 'npx', 'yarn', 'bun', 'bunx', 'exec', 'run'])

export interface ReporterPlan {
  /** The argv with the reporter flags appended/inserted. */
  readonly argv: string[]
  /** Where the JSON report lands (stream reporters have none). */
  readonly reportPath?: string
  readonly runner: Exclude<TestRunner, 'junit'>
}

/** Detect the test runner from a command argv (pm prefixes skipped). */
export function detectRunnerFromArgv(argv: readonly string[]): Exclude<TestRunner, 'junit'> | null {
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? ''
    if (i === 0 && PM_PREFIXES.has(token)) continue
    if (token === 'exec' || token === 'run') continue
    if (token === 'vitest') return 'vitest'
    if (token === 'jest') return 'jest'
    if (token === 'pytest') return 'pytest'
    if (token === 'cargo' && argv[i + 1] === 'test') return 'cargo'
    if (token === 'go' && argv[i + 1] === 'test') return 'go'
    if (i > 0 && !PM_PREFIXES.has(token)) return null
  }
  return null
}

/**
 * Plan the reporter invocation for a configured command: the runner is
 * detected from the argv, the JSON reporter flags are appended (or, for
 * cargo's `--` passthrough and go's flag position, inserted) and the
 * report path is named. `null` when the argv runs no known test runner —
 * the command template keeps its user-authored shape.
 */
export function planReporterArgv(
  argv: readonly string[],
  opts?: { outPath?: string }
): ReporterPlan | null {
  const runner = detectRunnerFromArgv(argv)
  if (runner === null) return null
  const outPath = opts?.outPath ?? DEFAULT_REPORT_PATH
  const parts = [...argv]
  switch (runner) {
    case 'vitest':
      parts.push('--reporter=json', '--outputFile.json=' + outPath)
      return { argv: parts, reportPath: outPath, runner }
    case 'jest':
      parts.push('--json', '--outputFile=' + outPath)
      return { argv: parts, reportPath: outPath, runner }
    case 'pytest':
      parts.push('--json-report', '--json-report-file=' + outPath)
      return { argv: parts, reportPath: outPath, runner }
    case 'cargo': {
      const dashDash = parts.indexOf('--')
      if (dashDash === -1) parts.push('--', '--format', 'json')
      else parts.push('--format', 'json')
      return { argv: parts, runner }
    }
    case 'go': {
      const testIdx = parts.indexOf('test')
      parts.splice(testIdx + 1, 0, '-json')
      return { argv: parts, runner }
    }
    default:
      return null
  }
}

// --- select-to-attach (the M78 payload path) --------------------------------

export interface FailureContextResult {
  ok: true
  /** The composed payload (redaction/budget ride the M78 seam inputs). */
  readonly attached: string
  readonly attachTokens: number
  readonly budgetTokens: number
  readonly withinBudget: boolean
  readonly failureCount: number
  /** Workspace-checked snippets resolved into the payload. */
  readonly snippetCount: number
}

export type FailureContextDecision =
  | FailureContextResult
  | { ok: false; code: 'E_EMPTY'; reason: string }

export interface FailureContextOptions {
  /** The workspace-checked reader seam (M16/M21 transport). */
  readonly readFile?: (relPath: string) => string | null
  readonly budgetTokens: number
  /** The editable Instruction text for the composed payload. */
  readonly instruction?: string
}

const FAILURE_SNIPPET_CONTEXT = 3

function failureLang(file: string): string {
  const ext = (/\.([A-Za-z0-9]+)$/.exec(file)?.[1] ?? '').toLowerCase()
  const table: Record<string, string> = {
    ts: 'ts',
    tsx: 'tsx',
    js: 'js',
    mjs: 'js',
    py: 'python',
    go: 'go',
    rs: 'rust',
    java: 'java',
    rb: 'ruby',
    cs: 'csharp',
    c: 'c',
    cpp: 'cpp',
  }
  return table[ext] ?? ''
}

/**
 * Compose the attach payload from ONLY the selected failures (the M79
 * acceptance criterion). The structure rides the M78 path: workspace
 * snippets through the same reader seam, the M42 token estimate against
 * the budget (snippet context shrinks first; the failure list itself is
 * never dropped), the fixed English payload framing.
 */
export function buildFailureContext(
  failures: readonly TestFailure[],
  opts: FailureContextOptions
): FailureContextDecision {
  if (failures.length === 0) {
    return { ok: false, code: 'E_EMPTY', reason: 'No failures selected' }
  }
  const budgetTokens =
    Number.isFinite(opts.budgetTokens) && opts.budgetTokens > 0 ? Math.floor(opts.budgetTokens) : 0
  const readFile = opts.readFile
  const instruction =
    opts.instruction ?? 'Fix the selected test failures with the smallest correct patch.'

  const compose = (ctx: number): { text: string; snippetCount: number } => {
    const parts: string[] = [
      'Fix these test failures (' + String(failures.length) + ' selected)',
      '',
    ]
    let snippetCount = 0
    const seenWindows = new Set<string>()
    for (const f of failures) {
      parts.push('### ' + f.name)
      const loc =
        f.file !== undefined
          ? f.file + (f.line !== undefined ? ':' + String(f.line) : '')
          : undefined
      parts.push(loc !== undefined ? 'Location: ' + loc : 'Location: (not reported)')
      if (f.message !== undefined) parts.push(f.message)
      if (readFile !== undefined && ctx >= 0) {
        // Snippets come from the failure's own location AND from any
        // file:line reference inside its message (the M78 rule: resolve
        // against the workspace, list what did not resolve, fabricate
        // nothing).
        const targets: Array<{ file: string; line: number }> = []
        if (f.file !== undefined && f.line !== undefined)
          targets.push({ file: f.file, line: f.line })
        if (f.message !== undefined) {
          for (const ref of extractFileLineReferences(f.message))
            targets.push({ file: ref.path, line: ref.line })
        }
        for (const t of targets) {
          if (!isWorkspaceSafePath(t.file)) continue
          const content = readFile(t.file)
          if (content === null) continue
          const fileLines = content.replace(/^\uFEFF/, '').split('\n')
          if (t.line < 1 || t.line > fileLines.length) continue
          const start = Math.max(1, t.line - ctx)
          const end = Math.min(fileLines.length, t.line + ctx)
          const key = t.file + ':' + String(start) + ':' + String(end)
          if (seenWindows.has(key)) continue
          seenWindows.add(key)
          parts.push(t.file + ' lines ' + String(start) + '–' + String(end) + ':')
          parts.push(fence(fileLines.slice(start - 1, end).join('\n'), failureLang(t.file)))
          snippetCount++
        }
      }
      parts.push('')
    }
    parts.push('### Instruction', instruction)
    return { text: parts.join('\n'), snippetCount }
  }

  let ctx = FAILURE_SNIPPET_CONTEXT
  for (;;) {
    const attempt = compose(ctx)
    const attachTokens = estimateTokens(attempt.text)
    if (attachTokens <= budgetTokens || ctx < 0) {
      return {
        ok: true,
        attached: attempt.text,
        attachTokens,
        budgetTokens,
        withinBudget: attachTokens <= budgetTokens,
        failureCount: failures.length,
        snippetCount: attempt.snippetCount,
      }
    }
    ctx--
  }
}
