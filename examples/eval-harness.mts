/**
 * M139 example — the evaluation harness without a browser.
 *
 * Drives the pure harness the CI gate shares: the catalog that answers
 * "Every AI feature has an eval and a gate." (the M110/M115/M117/M120
 * features with their plan-pinned thresholds), the golden dataset
 * licensing review (an unreviewed dataset cannot gate — fail-closed),
 * the deterministic seeded runner (the repetition check refuses a
 * seed-sensitive eval loudly), the gate failure drill (a metric below
 * its threshold fails the suite, the overall verdict AND the model
 * upgrade — "Model upgrades require passing evals."), the human-rating
 * queue for the subjective evals, the release trend ledger with the
 * honest regression list ("Dashboard of trends."), and the byte-
 * deterministic report ("Reports published per release." — the M51
 * repair-accuracy precedent).
 *
 * A real deployment runs this in CI: `pnpm eval:report` replays the REAL
 * corpora through the same adapters and writes `docs/eval-report.md` +
 * `docs/eval-trends.json`; a failure exits 1.
 *
 * Run: node examples/eval-harness.mts
 */
import {
  AI_EVAL_CATALOG,
  DEFAULT_MODEL_PINS,
  planModelUpgrade,
  runEvalHarness,
  runEvalSuite,
  renderEvalReportMarkdown,
  newHumanRatingQueue,
  openHumanRating,
  submitHumanRating,
  humanRatingCoverage,
  newEvalTrendLedger,
  recordEvalTrend,
  deriveEvalTrends,
  evalHarnessCacheKey,
  type EvalAdapter,
  type GoldenDatasetMeta,
} from '../packages/core/src/eval-harness.ts'

const NOW = 1_700_000_000_000

console.log('schema: vexel.eval-harness/v1 · catalog features:', AI_EVAL_CATALOG.length)
for (const spec of AI_EVAL_CATALOG) {
  console.log(
    '  -',
    spec.feature,
    '(' + spec.milestone + ')',
    spec.evalId,
    '→ gates:',
    spec.gates.map((g) => g.metric + ' ' + g.op + ' ' + g.threshold).join(', '),
    '· subjectivity:',
    spec.subjectivity
  )
}

// 1. Golden datasets with licensing review — one unreviewed dataset
//    cannot gate (fail-closed licensing).
const datasets: GoldenDatasetMeta[] = [
  {
    evalId: 'autolabel/titles',
    feature: 'autolabel',
    license: 'MIT (repo-internal, human-rated sample)',
    reviewed: true,
    cases: 12,
    source: 'testkit',
  },
  {
    evalId: 'pii/recall-precision',
    feature: 'pii',
    license: 'MIT (repo-internal, labeled samples)',
    reviewed: true,
    cases: 24,
    source: 'testkit',
  },
  {
    evalId: 'grounding/hallucinations',
    feature: 'grounding',
    license: 'MIT (repo-internal, seeded blocks)',
    reviewed: true,
    cases: 14,
    source: 'testkit',
  },
  {
    evalId: 'security-lint/corpus',
    feature: 'security-lint',
    license: 'MIT (repo-internal, vulnerable/safe corpus)',
    reviewed: true,
    cases: 30,
    source: 'testkit',
  },
]

// 2. Deterministic adapters over the catalog's gate shapes.
const passingAdapters: EvalAdapter[] = [
  { evalId: 'autolabel/titles', run: () => ({ acceptableRatio: 0.92 }) },
  { evalId: 'pii/recall-precision', run: () => ({ recall: 0.95, precision: 0.9 }) },
  {
    evalId: 'grounding/hallucinations',
    run: () => ({ detectionRate: 0.95, falsePositiveRate: 0.05 }),
  },
  { evalId: 'security-lint/corpus', run: () => ({ detectionRate: 0.9, falsePositiveRate: 0.1 }) },
]

// 3. The determinism check: a seed-sensitive eval is refused loudly.
let flaky = false
const nondeterministic: EvalAdapter = {
  evalId: 'autolabel/titles',
  run() {
    flaky = !flaky
    return flaky ? { acceptableRatio: 0.9 } : { acceptableRatio: 0.5 }
  },
}
console.log('\n[determinism]')
try {
  runEvalSuite(nondeterministic, { seed: 3 })
  console.log('  refused: false')
} catch (err) {
  console.log('  refused:', err instanceof RangeError)
}

// 4. The full run — coverage is fail-closed (a missing adapter refuses
//    the overall pass even with every executed suite green).
const report = runEvalHarness(passingAdapters, datasets, { seed: 1 })
console.log('\n[harness run]')
for (const suite of report.suites) {
  console.log(
    '  ' + suite.feature.padEnd(14),
    Object.entries(suite.metrics)
      .map(([k, v]) => k + '=' + String(Number(v.toFixed(4))))
      .join(' '),
    '→',
    suite.passed ? 'PASS' : 'FAIL'
  )
}
console.log(
  '  missing:',
  report.missing,
  '· gaps:',
  report.datasetGaps,
  '· overall:',
  report.overallPassed
)
const again = runEvalHarness(passingAdapters, datasets, { seed: 1 })
console.log('  same seed byte-equal:', JSON.stringify(report) === JSON.stringify(again))

// 5. The gate failure drill: a failing suite refuses the model upgrade.
const failingReport = runEvalHarness(
  passingAdapters.map((a) =>
    a.evalId === 'security-lint/corpus'
      ? { ...a, run: () => ({ detectionRate: 0.6, falsePositiveRate: 0.1 }) }
      : a
  ),
  datasets,
  { seed: 1 }
)
const candidatePins = { ...DEFAULT_MODEL_PINS, pii: 'local-rules-ner@2' }
const refused = planModelUpgrade(DEFAULT_MODEL_PINS, candidatePins, failingReport)
const allowed = planModelUpgrade(DEFAULT_MODEL_PINS, candidatePins, {
  ...report,
  pins: candidatePins,
})
console.log('\n[upgrade workflow]')
console.log(
  '  failing eval refuses upgrade:',
  refused.ok === false,
  '· reasons:',
  refused.reasons.length
)
console.log('  passing eval under candidate pins allows it:', allowed.ok)

// 6. The human-rating queue (the subjective evals' workflow).
let queue = newHumanRatingQueue()
queue = openHumanRating(
  queue,
  [
    {
      id: 'r1',
      feature: 'autolabel',
      subject: 'Postgres planner tuning for jsonb queries',
      openedAt: NOW,
    },
  ],
  NOW
)
queue = submitHumanRating(
  queue,
  [{ id: 'r1', feature: 'autolabel', acceptable: true, ratedAt: NOW + 1, rater: 'user' }],
  NOW + 1
)
console.log('\n[human rating]')
console.log(
  '  pending:',
  queue.pending.length,
  '· rated:',
  queue.rated.length,
  '· coverage:',
  humanRatingCoverage(queue, 'autolabel/titles')
)

// 7. The trend dashboard: releases recorded, regressions named.
let ledger = newEvalTrendLedger()
ledger = recordEvalTrend(ledger, report, { release: 'v2.5.0', now: NOW })
ledger = recordEvalTrend(ledger, failingReport, { release: 'v2.5.1', now: NOW + 86_400_000 })
const trends = deriveEvalTrends(ledger)
console.log('\n[trends]')
const security = trends.features.find((f) => f.feature === 'security-lint')
console.log(
  '  security-lint series:',
  security?.passSeries.map((p) => (p ? 'pass' : 'FAIL')).join(' → ')
)
console.log('  regressions:', trends.regressions)
console.log('  cache key stable:', evalHarnessCacheKey(report) === evalHarnessCacheKey(report))

// 8. The published report — byte-deterministic, no timestamps.
const md = renderEvalReportMarkdown(report)
console.log('\n[report]')
console.log('  deterministic:', md === renderEvalReportMarkdown(again))
console.log('  carries no dates:', /\d{4}-\d{2}-\d{2}/.test(md) === false)
console.log(md.split('\n').slice(0, 14).join('\n'))
console.log('  … (the full report is what `pnpm eval:report` writes to docs/eval-report.md)')
