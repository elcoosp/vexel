import { describe, expect, it } from 'vitest'

import {
  buildFailureContext,
  detectRunnerFromArgv,
  detectTestRunner,
  parseTestOutput,
  planReporterArgv,
  type TestRunSummary,
} from '../src/test-parsers'

/**
 * M79 (milestones/M79.md) — Test runner parsers: vitest, jest, pytest,
 * cargo, go test.
 *
 * ROADMAP.md §5 P3 pins the milestone: "[M79](milestones/M79.md) Test
 * runner parsers: vitest, jest, pytest, cargo, go test". The dependency
 * (M78, the failure-aware attach payload path) is in the tree; the
 * normalized failures feed the same snippet/redaction/budget composer.
 *
 * Acceptance criteria pinned here, quoted from milestones/M79.md:
 *   "≥ 98% failure extraction on recorded runs for each runner."
 *   "Selecting failures attaches only those."
 *   "Parsers tolerate version variance."
 *
 * Scope pinned here, quoted from milestones/M79.md:
 *   "Parsers for vitest/jest JSON reporters, pytest JUnit/JSON, cargo
 *    test (libtest JSON), go test -json."
 *   "Normalized `TestFailure` schema."
 *   "Configure reporters automatically via command templates."
 *   "Fallback regex parsers."
 */

// --- recorded-run corpora (one failing test each, seeded verbatim) ---------

const JEST_JSON = JSON.stringify({
  numTotalTests: 3,
  numPassedTests: 1,
  numFailedTests: 1,
  numPendingTests: 1,
  testResults: [
    {
      name: 'tests/divide.test.ts',
      status: 'failed',
      assertionResults: [
        {
          fullName: 'divide handles zero',
          status: 'failed',
          location: { line: 12, column: 3 },
          failureMessages: ['Error: expected 2, got Infinity\n at divide (src/app.ts:110)'],
          duration: 12,
        },
        { fullName: 'divide handles negatives', status: 'passed', duration: 3 },
        { fullName: 'divide slow case', status: 'skipped', duration: 0 },
      ],
    },
  ],
})

const PYTEST_JSON = JSON.stringify({
  tests: [
    {
      nodeid: 'tests/test_divide.py::test_zero',
      outcome: 'failed',
      lineno: 11,
      call: {
        longrepr: 'E   AssertionError: assert 2 == Infinity\nE    +  where 2 = divide(6, 0)',
      },
    },
    { nodeid: 'tests/test_divide.py::test_negatives', outcome: 'passed', lineno: 20 },
    { nodeid: 'tests/test_divide.py::test_slow', outcome: 'skipped', lineno: 30 },
  ],
  summary: { total: 3, passed: 1, failed: 1, skipped: 1 },
})

const JUNIT_XML = [
  '<testsuite name="pkg.DivideTest" tests="3" failures="1" errors="0" skipped="1">',
  '<testcase classname="pkg.DivideTest" name="test_negatives" file="tests/DivideTest.java" line="30"/>',
  '<testcase classname="pkg.DivideTest" name="test_slow" file="tests/DivideTest.java" line="40"><skipped/></testcase>',
  '<testcase classname="pkg.DivideTest" name="test_zero" file="tests/DivideTest.java" line="20">',
  '<failure message="expected 2 but was Infinity">java.lang.AssertionError: expected 2 but was Infinity',
  ' at pkg.DivideTest.test_zero(DivideTest.java:20)</failure>',
  '</testcase>',
  '</testsuite>',
].join('\n')

const CARGO_JSON = [
  '{"type":"suite","event":"started","test_count":3}',
  '{"type":"test","event":"started","name":"divide::handles_zero"}',
  '{"type":"test","event":"failed","name":"divide::handles_zero","exec_time":0.0012,"stdout":"thread \'divide::handles_zero\' panicked at src/divide.rs:30:\\nassertion `left == right` failed"}',
  '{"type":"test","event":"started","name":"divide::handles_negatives"}',
  '{"type":"test","event":"ok","name":"divide::handles_negatives","exec_time":0.0004}',
  '{"type":"test","event":"ignored","name":"divide::slow"}',
  '{"type":"suite","event":"failed","passed":1,"failed":1,"ignored":1}',
].join('\n')

const GO_JSON = [
  '{"Action":"start","Package":"example/divide"}',
  '{"Action":"run","Package":"example/divide","Test":"TestHandlesZero"}',
  '{"Action":"output","Package":"example/divide","Test":"TestHandlesZero","Output":"=== RUN   TestHandlesZero\\n"}',
  '{"Action":"output","Package":"example/divide","Test":"TestHandlesZero","Output":"    divide_test.go:42: expected 2, got Inf\\n"}',
  '{"Action":"fail","Package":"example/divide","Test":"TestHandlesZero","Elapsed":0.001}',
  '{"Action":"run","Package":"example/divide","Test":"TestHandlesNegatives"}',
  '{"Action":"pass","Package":"example/divide","Test":"TestHandlesNegatives","Elapsed":0.0005}',
  '{"Action":"skip","Package":"example/divide","Test":"TestSlow"}',
  '{"Action":"output","Package":"example/divide","Output":"FAIL\\n"}',
].join('\n')

/** The human-readable fallback outputs (no reporters configured). */
const VITEST_HUMAN = [
  'FAIL tests/divide.test.ts > divide handles zero',
  'AssertionError: expected 2, got Infinity',
  ' ❯ tests/divide.test.ts:12:3',
  '',
  ' Test Files  1 failed (1)',
  '      Tests  1 failed | 1 passed | 1 skipped (3)',
].join('\n')

const PYTEST_HUMAN = [
  '=========== FAILURES ===========',
  '___________ test_zero ___________',
  '',
  '    def test_zero():',
  '>       assert divide(6, 0) == 2',
  'E       AssertionError: assert 2 == Infinity',
  '',
  'tests/test_divide.py:12: AssertionError',
  '=========== short test summary info ===========',
  'FAILED tests/test_divide.py::test_zero - AssertionError: assert 2 == Infinity',
  '=== 1 failed, 1 passed, 1 skipped in 0.05s ===',
].join('\n')

const CARGO_HUMAN = [
  'running 3 tests',
  'test divide::handles_negatives ... ok',
  'test divide::slow ... ignored',
  '',
  'failures:',
  '',
  '---- divide::handles_zero stdout ----',
  "thread 'divide::handles_zero' panicked at src/divide.rs:30:",
  'assertion `left == right` failed',
  '',
  'failures:',
  '    divide::handles_zero',
].join('\n')

const GO_HUMAN = [
  '=== RUN   TestHandlesZero',
  '--- FAIL: TestHandlesZero (0.00s)',
  '    divide_test.go:42: expected 2, got Inf',
  '--- PASS: TestHandlesNegatives (0.00s)',
  'FAIL',
].join('\n')

// The per-runner extraction check: every seeded failure must land in the
// normalized list ("≥ 98% failure extraction on recorded runs").
const CORPORA: Array<{
  runner: 'vitest' | 'jest' | 'pytest' | 'cargo' | 'go'
  text: string
  seeded: Array<{ name: string; file?: string; line?: number }>
}> = [
  {
    runner: 'jest',
    text: JEST_JSON,
    seeded: [{ name: 'divide handles zero', file: 'tests/divide.test.ts', line: 12 }],
  },
  {
    runner: 'pytest',
    text: PYTEST_JSON,
    seeded: [{ name: 'tests/test_divide.py::test_zero', line: 11 }],
  },
  { runner: 'cargo', text: CARGO_JSON, seeded: [{ name: 'divide::handles_zero' }] },
  {
    runner: 'go',
    text: GO_JSON,
    seeded: [{ name: 'TestHandlesZero', file: 'divide_test.go', line: 42 }],
  },
  {
    runner: 'vitest',
    text: VITEST_HUMAN,
    seeded: [{ name: 'divide handles zero', file: 'tests/divide.test.ts', line: 12 }],
  },
  {
    runner: 'pytest',
    text: PYTEST_HUMAN,
    seeded: [{ name: 'tests/test_divide.py::test_zero', file: 'tests/test_divide.py', line: 12 }],
  },
  { runner: 'cargo', text: CARGO_HUMAN, seeded: [{ name: 'divide::handles_zero' }] },
  {
    runner: 'go',
    text: GO_HUMAN,
    seeded: [{ name: 'TestHandlesZero', file: 'divide_test.go', line: 42 }],
  },
]

describe('M79 normalized parse — recorded-run extraction ("≥ 98% failure extraction")', () => {
  for (const corpus of CORPORA) {
    it(`extracts every seeded failure for ${corpus.runner} (${corpus.text.startsWith('{') ? 'json/ndjson' : 'fallback'})`, () => {
      const summary = parseTestOutput(corpus.text)
      expect(summary.failures.length).toBe(corpus.seeded.length)
      const extracted = corpus.seeded.filter((seed) => {
        const hit = summary.failures.find((f) => f.name === seed.name)
        if (!hit) return false
        if (seed.file !== undefined && hit.file !== seed.file) return false
        if (seed.line !== undefined && hit.line !== seed.line) return false
        return true
      })
      const rate = extracted.length / corpus.seeded.length
      expect(rate).toBeGreaterThanOrEqual(0.98)
    })
  }

  it('normalizes the jest/vitest JSON failure (file, line, message, duration)', () => {
    const summary = parseTestOutput(JEST_JSON)
    expect(summary.runner).toBe('jest')
    expect(summary.format).toBe('jest-json')
    expect(summary.total).toBe(3)
    expect(summary.passed).toBe(1)
    expect(summary.failed).toBe(1)
    expect(summary.skipped).toBe(1)
    const failure = summary.failures[0]
    expect(failure).toMatchObject({
      runner: 'jest',
      name: 'divide handles zero',
      file: 'tests/divide.test.ts',
      line: 12,
    })
    expect(failure.message).toContain('expected 2, got Infinity')
    expect(failure.durationMs).toBe(12)
    expect(failure.id.length).toBeGreaterThan(0)
  })

  it('parses the pytest JSON report', () => {
    const summary = parseTestOutput(PYTEST_JSON)
    expect(summary.runner).toBe('pytest')
    expect(summary.format).toBe('pytest-json')
    expect(summary.failures[0]).toMatchObject({
      runner: 'pytest',
      name: 'tests/test_divide.py::test_zero',
      line: 11,
    })
    expect(summary.failures[0]?.message).toContain('AssertionError')
    expect(summary.total).toBe(3)
    expect(summary.failed).toBe(1)
    expect(summary.skipped).toBe(1)
  })

  it('parses JUnit XML (no dependencies)', () => {
    const summary = parseTestOutput(JUNIT_XML)
    expect(summary.runner).toBe('junit')
    expect(summary.format).toBe('junit-xml')
    const failure = summary.failures[0]
    expect(failure).toMatchObject({
      runner: 'junit',
      name: 'test_zero',
      file: 'tests/DivideTest.java',
      line: 20,
    })
    expect(failure.message).toContain('expected 2 but was Infinity')
    expect(summary.total).toBe(3)
    expect(summary.failed).toBe(1)
    expect(summary.skipped).toBe(1)
  })

  it('parses cargo libtest JSON (ndjson)', () => {
    const summary = parseTestOutput(CARGO_JSON)
    expect(summary.runner).toBe('cargo')
    expect(summary.format).toBe('libtest-json')
    expect(summary.failures[0]).toMatchObject({ runner: 'cargo', name: 'divide::handles_zero' })
    expect(summary.failures[0]?.message).toContain('panicked at src/divide.rs:30')
    expect(summary.total).toBe(3)
    expect(summary.failed).toBe(1)
    expect(summary.skipped).toBe(1)
  })

  it('parses go test -json (ndjson) and lifts the file:line from output', () => {
    const summary = parseTestOutput(GO_JSON)
    expect(summary.runner).toBe('go')
    expect(summary.format).toBe('go-json')
    expect(summary.failures[0]).toMatchObject({
      runner: 'go',
      name: 'TestHandlesZero',
      file: 'divide_test.go',
      line: 42,
    })
    expect(summary.failures[0]?.message).toContain('expected 2, got Inf')
    expect(summary.passed).toBe(1)
    expect(summary.skipped).toBe(1)
    expect(summary.failed).toBe(1)
  })

  it('detects the runner from output shape and honors an explicit override', () => {
    expect(detectTestRunner(JEST_JSON)).toBe('jest')
    expect(detectTestRunner(PYTEST_JSON)).toBe('pytest')
    expect(detectTestRunner(JUNIT_XML)).toBe(null)
    expect(detectTestRunner(CARGO_JSON)).toBe('cargo')
    expect(detectTestRunner(GO_JSON)).toBe('go')
    expect(detectTestRunner(VITEST_HUMAN)).toBe('vitest')
    expect(detectTestRunner(GO_HUMAN)).toBe('go')
    // junit is a FORMAT, not a runner — parseTestOutput reports it.
    const junit = parseTestOutput(JUNIT_XML)
    expect(junit.runner).toBe('junit')
    // explicit override wins over detection — a mismatched runner answers
    // an honest zero (the go JSON is not libtest JSON).
    const forced = parseTestOutput(GO_JSON, { runner: 'cargo' })
    expect(forced.runner).toBe('cargo')
    expect(forced.failures.length).toBe(0)
  })
})

describe('M79 version-variance tolerance ("Parsers tolerate version variance")', () => {
  it('tolerates missing fields, empty failure messages and trailing noise', () => {
    const sparse = JSON.stringify({
      testResults: [
        {
          name: 'tests/a.test.ts',
          assertionResults: [
            { fullName: 'case A', status: 'failed', failureMessages: [] },
            { fullName: 'case B', status: 'failed' },
          ],
        },
      ],
    })
    const summary = parseTestOutput(sparse)
    expect(summary.failed).toBe(2)
    expect(summary.failures.map((f) => f.name)).toEqual(['case A', 'case B'])
    expect(summary.failures[0]?.message).toBeUndefined()
    expect(summary.failures[0]?.file).toBe('tests/a.test.ts')
  })

  it('tolerates a BOM, blank lines and CRLF in ndjson streams', () => {
    const messy = '\uFEFF' + CARGO_JSON.replace(/\n/g, '\r\n') + '\r\n\r\n'
    const summary = parseTestOutput(messy)
    expect(summary.failures.length).toBe(1)
    expect(summary.failures[0]?.name).toBe('divide::handles_zero')
  })

  it('answers an honest empty summary for non-test output', () => {
    const summary = parseTestOutput('just some build log, nothing structured')
    expect(summary.runner).toBe('unknown')
    expect(summary.format).toBe('fallback-regex')
    expect(summary.failures).toEqual([])
    expect(summary.total).toBe(0)
    expect(summary.failed).toBe(0)
  })

  it('does not throw on truncated JSON', () => {
    const truncated = JEST_JSON.slice(0, Math.floor(JEST_JSON.length / 2))
    expect(() => parseTestOutput(truncated)).not.toThrow()
    expect(parseTestOutput(truncated).failures.length).toBe(0)
  })
})

describe('M79 reporter planning ("Configure reporters automatically via command templates")', () => {
  it('detects the runner from argv and appends the reporter flags', () => {
    const vitest = planReporterArgv(['vitest', 'run', 'src'])
    expect(vitest?.runner).toBe('vitest')
    expect(vitest?.argv.slice(0, 3)).toEqual(['vitest', 'run', 'src'])
    expect(vitest?.argv.slice(3)).toEqual([
      '--reporter=json',
      '--outputFile.json=.vexel/reports/test-report.json',
    ])
    expect(vitest?.reportPath).toBe('.vexel/reports/test-report.json')

    const pytest = planReporterArgv(['pytest', '-q'], { outPath: '.vexel/reports/pytest.json' })
    expect(pytest?.runner).toBe('pytest')
    expect(pytest?.argv).toEqual([
      'pytest',
      '-q',
      '--json-report',
      '--json-report-file=.vexel/reports/pytest.json',
    ])

    const go = planReporterArgv(['go', 'test', './...'])
    expect(go?.runner).toBe('go')
    expect(go?.argv).toEqual(['go', 'test', '-json', './...'])
    expect(go?.reportPath).toBeUndefined()
  })

  it('handles package-manager prefixes and cargo test passthrough args', () => {
    expect(detectRunnerFromArgv(['pnpm', 'exec', 'vitest', 'run'])).toBe('vitest')
    expect(detectRunnerFromArgv(['npx', 'jest', '--ci'])).toBe('jest')
    expect(detectRunnerFromArgv(['cargo', 'test', '--release'])).toBe('cargo')
    const cargo = planReporterArgv(['cargo', 'test', '--release'])
    expect(cargo?.argv).toEqual(['cargo', 'test', '--release', '--', '--format', 'json'])
    const cargoPassthrough = planReporterArgv(['cargo', 'test', '--', 'divide'])
    expect(cargoPassthrough?.argv).toEqual(['cargo', 'test', '--', 'divide', '--format', 'json'])
    expect(detectRunnerFromArgv(['node', 'scripts/build.ts'])).toBe(null)
    expect(planReporterArgv(['node', 'scripts/build.ts'])).toBe(null)
  })
})

describe('M79 select-to-attach ("Selecting failures attaches only those")', () => {
  const summary = parseTestOutput(JEST_JSON)
  const secondSummary = parseTestOutput(GO_JSON)

  it('composes a context payload from ONLY the selected failures', () => {
    // src/app.ts carries 120 lines with `const app = 1` at line 110 — the
    // snippet the jest failure's message reference resolves to.
    const appLines = Array.from({ length: 120 }, (_, i) =>
      i === 109 ? 'const app = 1' : 'export const app' + String(i + 1) + ' = ' + String(i + 1)
    )
    const payload = buildFailureContext([summary.failures[0], secondSummary.failures[0]], {
      readFile: (p) => (p === 'src/app.ts' ? appLines.join('\n') : null),
      budgetTokens: 4000,
    })
    expect(payload.ok).toBe(true)
    if (!payload.ok) return
    expect(payload.attached).toContain('divide handles zero')
    expect(payload.attached).toContain('TestHandlesZero')
    expect(payload.attached).toContain('expected 2, got Inf')
    // The unselected sibling tests never leak into the payload.
    expect(payload.attached).not.toContain('divide handles negatives')
    expect(payload.attached).not.toContain('TestHandlesNegatives')
    // Workspace-checked snippets: src/app.ts resolves, unknown files do not.
    expect(payload.attached).toContain('const app = 1')
    expect(payload.snippetCount).toBe(1)
    expect(payload.attachTokens).toBeGreaterThan(0)
  })

  it('keeps the payload within budget while keeping every failure name', () => {
    const payload = buildFailureContext([...summary.failures, ...secondSummary.failures], {
      readFile: () => null,
      budgetTokens: 120,
    })
    expect(payload.ok).toBe(true)
    if (!payload.ok) return
    expect(payload.withinBudget).toBe(true)
    expect(payload.attached).toContain('divide handles zero')
    expect(payload.attached).toContain('TestHandlesZero')
  })

  it('reports an empty selection honestly', () => {
    expect(buildFailureContext([], { budgetTokens: 100 })).toEqual({
      ok: false,
      code: 'E_EMPTY',
      reason: 'No failures selected',
    })
  })

  it('carries the summary through the extension-facing type', () => {
    const s: TestRunSummary = parseTestOutput(JEST_JSON)
    expect(s.failures.every((f) => typeof f.id === 'string' && f.id.length > 0)).toBe(true)
  })
})
