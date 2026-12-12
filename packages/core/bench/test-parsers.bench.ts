/**
 * M79 bench — the test-runner parsers and the select-to-attach compose.
 *
 * M79 (milestones/M79.md): "Parse common test runners into structured
 * failures (name, file, line, message, diff) for tidy context and
 * summary UI." This bench measures the parse path over a grown recorded
 * run (600 tests per runner, ~5% failing, the JSON/ndjson corpora the
 * reporter planning produces) and the failure-context compose over 30
 * selected failures — the path the summary surface pays per keystroke
 * (filter) and per selection change.
 *
 * Budget: parse <= 10 ms p95 per runner corpus (line splitting and the
 * go/cargo output accumulation dominate), the fallback regex reader
 * <= 10 ms p95 over the human output, and the 30-failure compose
 * <= 10 ms p95 (the M18-free path: fence + estimate only).
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/test-parsers.bench.ts`.
 */
import { buildFailureContext, parseTestOutput } from '../src/test-parsers.ts'

const ITERATIONS = 10
const TESTS = 600

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

/** A jest-style recorded run with 600 tests, ~5% failing. */
function jestCorpus(): string {
  const assertions = Array.from({ length: TESTS }, (_, i) => {
    const failing = i % 20 === 0
    return {
      fullName: 'suite::case ' + String(i),
      status: failing ? 'failed' : 'passed',
      location: { line: i + 1, column: 1 },
      failureMessages: failing
        ? [
            'Error: expected ' +
              String(i) +
              ', got ' +
              String(i + 1) +
              ' at src/m' +
              String(i % 40) +
              '.ts:' +
              String(i),
          ]
        : [],
      duration: 1 + (i % 9),
    }
  })
  return JSON.stringify({
    numTotalTests: TESTS,
    numPassedTests: TESTS - Math.ceil(TESTS / 20),
    numFailedTests: Math.ceil(TESTS / 20),
    testResults: [{ name: 'tests/all.test.ts', status: 'failed', assertionResults: assertions }],
  })
}

/** A go test -json stream over 600 tests with 30 failures. */
function goCorpus(): string {
  const lines: string[] = []
  for (let i = 0; i < TESTS; i++) {
    const name = 'Test' + String(i)
    lines.push(JSON.stringify({ Action: 'run', Package: 'example/m', Test: name }))
    const failing = i % 20 === 0
    if (failing) {
      lines.push(
        JSON.stringify({
          Action: 'output',
          Package: 'example/m',
          Test: name,
          Output:
            '    m' +
            String(i % 40) +
            '_test.go:' +
            String(i) +
            ': expected ' +
            String(i) +
            ', got ' +
            String(i + 1) +
            '\n',
        })
      )
      lines.push(
        JSON.stringify({ Action: 'fail', Package: 'example/m', Test: name, Elapsed: 0.001 })
      )
    } else {
      lines.push(
        JSON.stringify({ Action: 'pass', Package: 'example/m', Test: name, Elapsed: 0.0005 })
      )
    }
  }
  return lines.join('\n')
}

/** Human vitest output over 30 failures (the fallback path). */
function vitestHumanCorpus(): string {
  const lines = ['run started']
  for (let i = 0; i < 30; i++) {
    lines.push('FAIL tests/m' + String(i) + '.test.ts > suite::case ' + String(i))
    lines.push('AssertionError: expected ' + String(i) + ', got ' + String(i + 1))
    lines.push(' ❯ tests/m' + String(i) + '.test.ts:' + String(i + 1) + ':3')
    lines.push('')
  }
  lines.push(' Test Files  30 failed (1)')
  lines.push('      Tests  30 failed | 570 passed (600)')
  return lines.join('\n')
}

const CORPORA: Array<{ label: string; text: string; expectedFailures: number }> = [
  { label: 'jest-json', text: jestCorpus(), expectedFailures: 30 },
  { label: 'go-json', text: goCorpus(), expectedFailures: 30 },
  { label: 'vitest-fallback', text: vitestHumanCorpus(), expectedFailures: 30 },
]

const budgets: Record<string, number> = { 'jest-json': 10, 'go-json': 10, 'vitest-fallback': 10 }
const composeSamples: number[] = []
const appLines = Array.from(
  { length: 120 },
  (_, i) => 'export const app' + String(i + 1) + ' = ' + String(i + 1)
).join('\n')
const failures = parseTestOutput(CORPORA[0]?.text ?? '[]').failures.slice(0, 30)
if (failures.length !== 30)
  throw new Error('bench corpus drifted: ' + String(failures.length) + ' failures')

// Warm-up pass before sampling (the first parse pays JIT costs).
for (const c of CORPORA) parseTestOutput(c.text)
buildFailureContext(failures, {
  readFile: (p) => (p === 'src/m0.ts' ? appLines : null),
  budgetTokens: 20_000,
})

const parseResults: Array<{ label: string; p95: number; failures: number }> = []
for (const c of CORPORA) {
  const samples: number[] = []
  let seen = 0
  for (let i = 0; i < ITERATIONS; i++) {
    const t0 = performance.now()
    const summary = parseTestOutput(c.text)
    samples.push(performance.now() - t0)
    seen = summary.failures.length
  }
  const value = p95(samples)
  parseResults.push({ label: c.label, p95: value, failures: seen })
  if (seen !== c.expectedFailures) {
    console.error(
      'M79 test-parsers bench FAILED corpus ' +
        c.label +
        ': ' +
        String(seen) +
        ' failures (expected ' +
        String(c.expectedFailures) +
        ')'
    )
    process.exitCode = 1
  }
  if (value > (budgets[c.label] ?? 10)) {
    console.error(
      'M79 test-parsers bench FAILED budget ' +
        c.label +
        ': ' +
        value.toFixed(3) +
        ' > ' +
        String(budgets[c.label])
    )
    process.exitCode = 1
  }
}

for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const decision = buildFailureContext(failures, {
    readFile: (p) => (p === 'src/m0.ts' ? appLines : null),
    budgetTokens: 20_000,
  })
  composeSamples.push(performance.now() - t0)
  if (!decision.ok) throw new Error('bench compose refused: ' + decision.reason)
}
const composeP95 = p95(composeSamples)
if (composeP95 > 10) {
  console.error('M79 test-parsers bench FAILED compose budget: ' + composeP95.toFixed(3) + ' > 10')
  process.exitCode = 1
}

console.log(
  'M79 test-parsers — ' +
    parseResults
      .map(
        (r) => r.label + ' ' + r.p95.toFixed(3) + ' ms p95 (' + String(r.failures) + ' failures)'
      )
      .join(', ') +
    ', 30-failure compose ' +
    composeP95.toFixed(3) +
    ' ms p95'
)
