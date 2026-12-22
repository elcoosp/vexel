/**
 * M195 example — the public benchmarks and transparency dashboard
 * without a CI room: the fail-closed dashboard core over the REAL repo
 * tree (the committed CI artifacts, the reproduction runs and the
 * cross-checks), headless.
 *
 * Walks the seams the milestone added:
 * 1. the reproduction runs — the M51 repair corpus replay + the M139
 *    harness (seed 1) re-computed in process, exactly what
 *    `pnpm eval:report` / `pnpm repair:report` publish,
 * 2. the committed artifacts — the perf-lab reports + baselines, the
 *    perf budgets, the M189 audit ledger, all read from the real tree,
 * 3. the fail-closed dashboard — every headline claim carries its
 *    artifact, reproduction command and methodology; a stale committed
 *    report, an unbudgeted scenario or an unlicensed corpus is a
 *    problem, never a silent pass (the drill plants one and watches the
 *    refusal),
 * 4. the trends — the per-release pass series with the honest
 *    regression list and the annotated over rows from the committed
 *    nightly record,
 * 5. the corpora manifest — versioned (content stamp) and licensed,
 * 6. the deterministic renders — the markdown dashboard and the
 *    machine-readable twin (schema vexel.benchmarks/v1) the docs-site
 *    page consumes.
 *
 * Run: node examples/benchmarks-dashboard.mts
 */
import {
  buildBenchmarkDashboard,
  readBenchmarkInputs,
  renderBenchmarksMarkdown,
  renderBenchmarksTwinJson,
  BENCHMARKS_TWIN_SCHEMA,
} from '../packages/testkit/src/benchmarks/dashboard.ts'

const ROOT = new URL('..', import.meta.url).pathname

console.log('== M195 benchmarks dashboard (fail-closed, byte-deterministic) ==\n')

// 1+2. The reproduction runs over the real committed artifacts.
console.log('loading the committed artifacts + running the reproduction runs…')
const inputs = readBenchmarkInputs(ROOT)

// 3. The dashboard build.
const twin = buildBenchmarkDashboard(inputs)
console.log('release: ' + twin.release + ' — schema ' + twin.schema)
for (const claim of twin.claims) {
  console.log(
    '  [' +
      (claim.passed ? 'pass' : 'FAIL') +
      '] ' +
      claim.id +
      ' — ' +
      claim.measured +
      '\n        artifact: ' +
      claim.artifact +
      ' · reproduce: ' +
      claim.reproduce
  )
}

// 4. The drill: plant a stale committed repair report and watch the refusal.
const stale = buildBenchmarkDashboard({
  ...inputs,
  repairCommitted: inputs.repairCommitted.replace(
    /Accuracy \(comparable\) \| \d+\.\d+%/,
    'Accuracy (comparable) | 91.00%'
  ),
})
console.log('\ndrill — stale committed report: passed=' + String(stale.passed))
for (const problem of stale.problems) console.log('  problem: ' + problem)

// 5. The corpora manifest.
console.log('\ncorpora (versioned + licensed): ' + String(twin.corpora.length) + ' rows')
for (const corpus of twin.corpora.slice(0, 3)) {
  console.log(
    '  ' +
      corpus.id +
      ' · stamp ' +
      corpus.stamp +
      ' · ' +
      String(corpus.cases) +
      ' cases · ' +
      corpus.license
  )
}

// 6. The deterministic renders.
const md = renderBenchmarksMarkdown(twin)
const json = renderBenchmarksTwinJson(twin)
console.log(
  '\nrender: docs/benchmarks.md ' +
    String(md.length) +
    ' bytes (timestamp-free: ' +
    String(!/\d{4}-\d{2}-\d{2}T\d{2}:/.test(md)) +
    ')'
)
console.log(
  'render: docs/benchmarks.json ' +
    String(json.length) +
    ' bytes (schema ' +
    BENCHMARKS_TWIN_SCHEMA +
    ')'
)
console.log('\nregressions annotated on the record:')
console.log(
  md
    .split('## Regressions (annotated)')[1]
    ?.split('##')[0]
    ?.trim()
    .split('\n')
    .slice(0, 4)
    .join('\n')
)

if (!twin.passed) {
  console.error('\nthe real tree dashboard is red: ' + twin.problems.join('; '))
  process.exitCode = 1
} else {
  console.log('\nPASS — every claim reproduced, every artifact fresh, every corpus licensed.')
}
