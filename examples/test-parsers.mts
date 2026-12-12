/**
 * M79 example — test runner parsers: vitest, jest, pytest, cargo, go.
 *
 * Walks the surface M79 introduces (milestones/M79.md) over recorded-run
 * corpora for all five runners, plus the fallback regex readers:
 *
 *   parseTestOutput   -> the normalized TestFailure schema (name, file,
 *                         line, message) from the jest JSON, pytest JSON
 *                         report, JUnit XML, cargo libtest JSON and
 *                         `go test -json` streams
 *   version variance  -> sparse fields, BOM/CRLF ndjson, truncated JSON
 *                         and non-test logs all answer honest summaries
 *   fallback parsers  -> the same failures lifted from human output when
 *                         no reporter was configured
 *   planReporterArgv  -> the "configure reporters automatically" seam:
 *                         a command argv gains the JSON reporter flags
 *                         (pnpm/npx prefixes and cargo `--` passthrough
 *                         handled)
 *   select-to-attach  -> the summary model over selected failures ONLY
 *                         ("Selecting failures attaches only those"),
 *                         with workspace-checked snippets from the
 *                         failure messages and the token meter
 *
 * Run: node examples/test-parsers.mts
 */
import {
  buildFailureContext,
  detectRunnerFromArgv,
  parseTestOutput,
  planReporterArgv,
} from '../packages/core/src/test-parsers.ts'

const show = (label: string, value: unknown): void => {
  console.log(label, JSON.stringify(value))
}

const JEST_JSON = JSON.stringify({
  numTotalTests: 3,
  numFailedTests: 1,
  testResults: [
    {
      name: 'tests/divide.test.ts',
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

const GO_JSON = [
  '{"Action":"run","Package":"example/divide","Test":"TestHandlesZero"}',
  '{"Action":"output","Package":"example/divide","Test":"TestHandlesZero","Output":"    divide_test.go:42: expected 2, got Inf\\n"}',
  '{"Action":"fail","Package":"example/divide","Test":"TestHandlesZero","Elapsed":0.001}',
  '{"Action":"pass","Package":"example/divide","Test":"TestHandlesNegatives","Elapsed":0.0005}',
].join('\n')

const PYTEST_HUMAN = [
  '=========== FAILURES ===========',
  '    def test_zero():',
  '>       assert divide(6, 0) == 2',
  'E       AssertionError: assert 2 == Infinity',
  'tests/test_divide.py:12: AssertionError',
  'FAILED tests/test_divide.py::test_zero - AssertionError: assert 2 == Infinity',
  '=== 1 failed, 1 passed in 0.05s ===',
].join('\n')

// 1 — the five structured readers (jest JSON + go JSON shown; junit and
// cargo libtest ride the same normalized schema).
for (const [label, text] of [
  ['jest-json', JEST_JSON],
  ['go-json', GO_JSON],
] as const) {
  const summary = parseTestOutput(text)
  show('[' + label + ']', {
    runner: summary.runner,
    total: summary.total,
    failed: summary.failed,
    failure: summary.failures[0],
  })
}

// 2 — the fallback regex reader: the same pytest failure from HUMAN
// output (no reporter configured).
const fallback = parseTestOutput(PYTEST_HUMAN)
show('[pytest fallback]', {
  runner: fallback.runner,
  format: fallback.format,
  failure: fallback.failures[0],
})

// 3 — version variance: truncated JSON answers an honest empty summary.
const truncated = parseTestOutput(JEST_JSON.slice(0, 40))
show('[truncated json]', { runner: truncated.runner, failures: truncated.failures.length })

// 4 — "Configure reporters automatically via command templates."
for (const argv of [
  ['pnpm', 'exec', 'vitest', 'run'],
  ['cargo', 'test', '--', 'divide'],
  ['go', 'test', './...'],
  ['node', 'scripts/build.ts'],
] as const) {
  show(
    '[reporter plan ' + argv.join(' ') + ']',
    planReporterArgv([...argv]) ?? detectRunnerFromArgv(argv)
  )
}

// 5 — "Selecting failures attaches only those": the summary model
// composes the payload from the selected failures only, with
// workspace-checked snippets (src/app.ts carries 120 lines) and the
// token meter.
const appLines = Array.from({ length: 120 }, (_, i) =>
  i === 109 ? 'const app = 1' : 'export const app' + String(i + 1) + ' = ' + String(i + 1)
)
const jest = parseTestOutput(JEST_JSON)
const selected = [jest.failures[0]]
const payload = buildFailureContext(selected, {
  readFile: (p) => (p === 'src/app.ts' ? appLines.join('\n') : null),
  budgetTokens: 4000,
})
if (!payload.ok) throw new Error('demo compose refused: ' + payload.reason)
show(
  '[selection]',
  selected.map((f) => f.name)
)
show('[attach]', {
  tokens: payload.attachTokens,
  budget: payload.budgetTokens,
  withinBudget: payload.withinBudget,
  snippets: payload.snippetCount,
  containsSelected: payload.attached.includes('divide handles zero'),
  containsUnselected: payload.attached.includes('divide handles negatives'),
})
console.log(
  '[payload sections]',
  payload.attached
    .split('\n')
    .filter((l) => l.startsWith('#') || l.startsWith('Fix') || l.includes('lines'))
    .join(' | ')
)
