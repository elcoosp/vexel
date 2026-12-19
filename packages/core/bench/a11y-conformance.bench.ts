/**
 * M174 bench — the accessibility conformance engine under the plan's shapes.
 *
 *   M174 (milestones/M174.md): "SR matrix testing scripts" / "Publish
 *   conformance report" / "Regression guard additions."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: the full matrix build (4 screen readers × 11 core flows,
 * concrete run sheets), the results validation over the committed 44-card
 * file, the axe ingestion over the committed sweep artifact and the VPAT
 * build + markdown render all stay in low single-digit ms — the SR matrix
 * renders on demand in the CLI, and the report is regenerated per release,
 * never per keystroke. Run: `pnpm bench` (root) or
 * `node packages/core/bench/a11y-conformance.bench.ts`.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  AXE_REPORT_SCHEMA,
  buildSrMatrix,
  buildVpat,
  ingestAxeReport,
  renderVpatMarkdown,
  validateSrResults,
} from '../src/a11y-conformance.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const ROOT = path.resolve(import.meta.dirname, '../../..')
const DOCS_A11Y = path.join(ROOT, 'docs', 'a11y')
const axe = JSON.parse(fs.readFileSync(path.join(DOCS_A11Y, 'axe-results.json'), 'utf8'))
const sr = JSON.parse(fs.readFileSync(path.join(DOCS_A11Y, 'sr-matrix.json'), 'utf8'))
const remediation = JSON.parse(fs.readFileSync(path.join(DOCS_A11Y, 'remediation.json'), 'utf8'))
if (axe.schema !== AXE_REPORT_SCHEMA) throw new Error('committed axe artifact has a foreign schema')

// The dirty-sweep ingestion (the regression-guard path) over a synthetic
// violation set — the committed artifact is clean by construction.
const dirty = {
  schema: AXE_REPORT_SCHEMA,
  surfaces: axe.surfaces.map((s: { surface: string; violations: unknown[] }) =>
    s.surface === 'popup'
      ? { surface: s.surface, violations: [{ id: 'color-contrast', impact: 'serious', nodes: 3 }] }
      : s
  ),
}

const matrixSamples: number[] = []
const validateSamples: number[] = []
const ingestSamples: number[] = []
const vpatSamples: number[] = []
const renderSamples: number[] = []
let matrix: ReturnType<typeof buildSrMatrix> | undefined
let validation: ReturnType<typeof validateSrResults> | undefined
let report: ReturnType<typeof buildVpat> | undefined

for (let i = 0; i < 50; i++) {
  let t0 = process.hrtime.bigint()
  matrix = buildSrMatrix()
  matrixSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)

  t0 = process.hrtime.bigint()
  validation = validateSrResults(sr)
  validateSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)

  t0 = process.hrtime.bigint()
  ingestAxeReport(dirty)
  ingestSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)

  t0 = process.hrtime.bigint()
  report = buildVpat({ axe, sr, remediation: remediation.findings })
  vpatSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)

  t0 = process.hrtime.bigint()
  renderVpatMarkdown(report!)
  renderSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const result = {
  cards: matrix?.length ?? 0,
  committedResultsValid: validation?.ok === true,
  pendingCards: validation?.pending.length ?? 0,
  committedSweepClean: ingestAxeReport(axe).allClean,
  overall: report?.overall ?? 'unbuilt',
  matrixP95Ms: Number(p95(matrixSamples).toFixed(3)),
  validateP95Ms: Number(p95(validateSamples).toFixed(3)),
  ingestP95Ms: Number(p95(ingestSamples).toFixed(3)),
  vpatBuildP95Ms: Number(p95(vpatSamples).toFixed(3)),
  vpatRenderP95Ms: Number(p95(renderSamples).toFixed(3)),
}
console.log(JSON.stringify(result, null, 2))
if (result.cards !== 44) {
  console.error('FAIL: the matrix must cover 4 screen readers × 11 core flows = 44 cards')
  process.exit(1)
}
if (!result.committedResultsValid || !result.committedSweepClean) {
  console.error('FAIL: the committed artifacts must validate (results valid, sweep clean)')
  process.exit(1)
}
if (result.matrixP95Ms > 2) {
  console.error('FAIL: matrix build p95 above the 2 ms shape bound')
  process.exit(1)
}
if (result.vpatBuildP95Ms > 5) {
  console.error('FAIL: VPAT build p95 above the 5 ms shape bound')
  process.exit(1)
}
if (result.vpatRenderP95Ms > 2) {
  console.error('FAIL: VPAT render p95 above the 2 ms shape bound')
  process.exit(1)
}
console.log('PASS a11y-conformance shapes (matrix, validation, ingestion, VPAT build + render)')
