/**
 * M195 (milestones/M195.md) — the benchmarks report pipeline
 * (`pnpm benchmarks:report`).
 *
 * Loads the committed CI artifacts, re-computes the cheap pure metrics in
 * process (the M51 corpus replay + the M139 harness, seed 1), builds the
 * fail-closed dashboard and writes:
 *
 *   docs/benchmarks.md    — the public markdown dashboard;
 *   docs/benchmarks.json  — the machine-readable twin the docs-site
 *                           benchmarks page renders.
 *
 * Exit 1 on any problem (stale committed report, unbudgeted scenario,
 * unlicensed corpus, missing audit row) — the dashboard never silently
 * passes. Byte-deterministic outputs (no timestamps), so the committed
 * files only change when the artifacts do ("Dashboards update
 * automatically per release" — ci.yml and release.yml run this after the
 * artifact-refreshing gates).
 *
 * Run: pnpm benchmarks:report
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  BENCHMARKS_MD_PATH,
  BENCHMARKS_TWIN_PATH,
  buildBenchmarkDashboard,
  readBenchmarkInputs,
  renderBenchmarksMarkdown,
  renderBenchmarksTwinJson,
} from '../packages/testkit/src/benchmarks/dashboard.ts'

const ROOT = path.resolve(import.meta.dirname, '..')

const inputs = readBenchmarkInputs(ROOT)
const twin = buildBenchmarkDashboard(inputs)

const mdPath = path.join(ROOT, BENCHMARKS_MD_PATH)
const twinPath = path.join(ROOT, BENCHMARKS_TWIN_PATH)
fs.writeFileSync(mdPath, renderBenchmarksMarkdown(twin) + '\n', 'utf8')
fs.writeFileSync(twinPath, renderBenchmarksTwinJson(twin), 'utf8')

console.log('benchmarks dashboard: release ' + twin.release)
for (const claim of twin.claims) {
  console.log(
    '  ' + claim.id.padEnd(18) + (claim.passed ? 'PASS' : 'FAIL') + ' — ' + claim.measured
  )
}
console.log('  corpora: ' + String(twin.corpora.length) + ' rows (versioned + licensed)')
console.log('wrote ' + BENCHMARKS_MD_PATH + ' and ' + BENCHMARKS_TWIN_PATH)

for (const problem of twin.problems) {
  console.error('PROBLEM: ' + problem)
}
for (const claim of twin.claims) {
  if (!claim.passed) console.error('CLAIM FAIL: ' + claim.id + ' — ' + claim.headline)
}
if (!twin.passed) {
  console.error('FAIL: the M195 benchmarks dashboard is not green (fail-closed)')
  process.exit(1)
}
