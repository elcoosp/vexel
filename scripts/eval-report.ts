/**
 * M139 (milestones/M139.md) — "Thresholds as CI gates" + "Reports
 * published per release." / "Dashboard of trends."
 *
 * Runs the M139 evaluation harness over the four golden datasets (M110
 * autolabel titles, M115 PII recall/precision, M117 grounding
 * hallucinations, M120 security lint), writes the generated dashboard
 * `docs/eval-report.md` and updates the release trend ledger
 * `docs/eval-trends.json`. Fails closed: any failed suite, missing
 * coverage or licensing gap exits 1. The report body is byte-
 * deterministic (no timestamps — the M51 repair-accuracy precedent); the
 * ledger carries the release-tagged series the dashboard renders.
 *
 * Run: pnpm eval:report
 */
import fs from 'node:fs'
import {
  renderEvalReportMarkdown,
  runEvalHarness,
  deriveEvalTrends,
  newEvalTrendLedger,
  EVAL_TRENDS_SCHEMA,
  type EvalTrendLedgerV1,
} from '../packages/core/src/eval-harness.ts'
import { EVAL_ADAPTERS, GOLDEN_DATASETS } from '../packages/testkit/src/eval-corpus.ts'

const REPORT_PATH = new URL('../docs/eval-report.md', import.meta.url)
const TRENDS_PATH = new URL('../docs/eval-trends.json', import.meta.url)
const EXTENSION_PKG = new URL('../packages/extension/package.json', import.meta.url)

const version = (JSON.parse(fs.readFileSync(EXTENSION_PKG, 'utf8')) as { version: string }).version

function loadLedger(): EvalTrendLedgerV1 {
  try {
    const raw = JSON.parse(fs.readFileSync(TRENDS_PATH, 'utf8')) as unknown
    if (
      raw !== null &&
      typeof raw === 'object' &&
      (raw as { schema?: unknown }).schema === EVAL_TRENDS_SCHEMA &&
      Array.isArray((raw as { entries?: unknown }).entries)
    ) {
      return raw as EvalTrendLedgerV1
    }
  } catch {
    // Absent or corrupt ledger — start fresh (the report stays honest).
  }
  return newEvalTrendLedger()
}

const report = runEvalHarness(EVAL_ADAPTERS, GOLDEN_DATASETS, { seed: 1 })

// The trend ledger: one entry per release (deduped by release tag — the
// latest run of a release replaces its entry).
const release = 'v' + version
let ledger = loadLedger()
const recorded = new Map(ledger.entries.map((entry) => [entry.release, entry]))
const features: Record<string, { passed: boolean; metrics: Record<string, number> }> = {}
for (const suite of report.suites) {
  features[suite.feature] = { passed: suite.passed, metrics: { ...suite.metrics } }
}
for (const feature of report.missing) features[feature] = { passed: false, metrics: {} }
recorded.set(release, {
  release,
  recordedAt: 0,
  overallPassed: report.overallPassed,
  features,
})
ledger = {
  schema: EVAL_TRENDS_SCHEMA,
  entries: [...recorded.values()].sort((a, b) => a.release.localeCompare(b.release)),
}

// The dashboard: the deterministic harness report + the trend section.
const trends = deriveEvalTrends(ledger)
const trendLines: string[] = []
trendLines.push('## Trends (per release)')
trendLines.push('')
trendLines.push('| Feature | Releases | Pass series | Latest |')
trendLines.push('|---|---|---|---|')
for (const feature of trends.features) {
  trendLines.push(
    '| ' +
      feature.feature +
      ' | ' +
      String(feature.releases.length) +
      ' | ' +
      feature.passSeries.map((p) => (p ? 'pass' : 'FAIL')).join(' → ') +
      ' | ' +
      (feature.passSeries.length > 0 && feature.passSeries[feature.passSeries.length - 1]
        ? 'pass'
        : 'FAIL') +
      ' |'
  )
}
trendLines.push('')
trendLines.push(
  trends.regressions.length === 0
    ? 'No regressions: no feature passed in the previous release and failed in the latest.'
    : 'Regressions (passed previously, failing now): ' + trends.regressions.join(', ')
)
trendLines.push('')

fs.writeFileSync(REPORT_PATH, renderEvalReportMarkdown(report) + trendLines.join('\n'), 'utf8')
fs.writeFileSync(TRENDS_PATH, JSON.stringify(ledger, null, 2) + '\n', 'utf8')

console.log('eval report: ' + REPORT_PATH.pathname)
for (const suite of report.suites) {
  console.log(
    '  ' +
      suite.feature.padEnd(14) +
      Object.entries(suite.metrics)
        .map(([k, v]) => k + '=' + String(Number(v.toFixed(4))))
        .join(' ') +
      ' → ' +
      (suite.passed ? 'PASS' : 'FAIL')
  )
}
console.log('overall: ' + (report.overallPassed ? 'PASS' : 'FAIL'))
if (!report.overallPassed) {
  console.error('FAIL: the M139 eval gate failed (a suite, the coverage or the licensing review)')
  process.exit(1)
}
