/**
 * M174 (milestones/M174.md) — "Publish conformance report" + "Regression
 * guard additions" (the publishing half).
 *
 * Reads the committed evidence (docs/a11y/axe-results.json from the
 * real-browser sweep, docs/a11y/sr-matrix.json from the SR runs,
 * docs/a11y/remediation.json tracker) and regenerates the VPAT/ACR:
 * docs/a11y/vpat-wcag.md + its machine twin docs/a11y/vpat.json.
 *
 * Fails closed: a malformed artifact, an axe sweep that is not clean
 * (any serious/critical violation on any registered surface → those
 * findings are seeded into the remediation tracker and the gate refuses),
 * or an invalid SR results file exits 1. The output is byte-deterministic
 * (no timestamps) so the committed report only changes when the evidence
 * does (the M51 precedent).
 *
 * Run: pnpm a11y:report
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  REMEDIATION_SCHEMA,
  buildVpat,
  ingestAxeReport,
  renderVpatMarkdown,
  validateSrResults,
  type RemediationFinding,
  type RemediationFindingInput,
} from '../packages/core/src/a11y-conformance.ts'

const DOCS_A11Y = path.resolve(import.meta.dirname, '..', 'docs', 'a11y')

function readJson(file: string): unknown {
  const full = path.join(DOCS_A11Y, file)
  if (!fs.existsSync(full)) {
    console.error('a11y:report — missing artifact: docs/a11y/' + file)
    console.error('  axe-results.json is written by `VEXEL_AXE_REPORT=1 pnpm test:browser`;')
    console.error('  sr-matrix.json is scaffolded/validated by `pnpm a11y:sr`.')
    process.exit(1)
  }
  try {
    return JSON.parse(fs.readFileSync(full, 'utf8'))
  } catch (err) {
    console.error('a11y:report — malformed JSON in docs/a11y/' + file + ': ' + String(err))
    process.exit(1)
  }
}

const axe = readJson('axe-results.json')
const sr = readJson('sr-matrix.json')
const remediationFile = path.join(DOCS_A11Y, 'remediation.json')

// The tracker file: seeded from the sweep on first publish, then maintained
// by hand (the tracker owns status transitions; this script never invents one).
let remediation: {
  schema: string
  findings: readonly (RemediationFinding | RemediationFindingInput)[]
}
if (fs.existsSync(remediationFile)) {
  remediation = JSON.parse(fs.readFileSync(remediationFile, 'utf8')) as typeof remediation
  if (remediation.schema !== REMEDIATION_SCHEMA) {
    console.error('a11y:report — remediation.json schema mismatch: ' + String(remediation.schema))
    process.exit(1)
  }
} else {
  const ingestion = ingestAxeReport(axe)
  if (!ingestion.ok) {
    console.error('a11y:report — invalid axe report: ' + ingestion.problems.join('; '))
    process.exit(1)
  }
  remediation = {
    schema: REMEDIATION_SCHEMA,
    // Every serious/critical sweep violation starts life as an OPEN finding.
    findings: ingestion.seriousFindings,
  }
  fs.mkdirSync(DOCS_A11Y, { recursive: true })
  fs.writeFileSync(remediationFile, JSON.stringify(remediation, null, 2) + '\n')
  console.log('a11y:report — seeded docs/a11y/remediation.json from the sweep')
}

// Fail-closed ingestion: the sweep must be schema-valid, cover every
// registered surface and carry zero serious/critical violations.
const ingestion = ingestAxeReport(axe)
if (!ingestion.ok) {
  console.error('a11y:report — invalid axe report: ' + ingestion.problems.join('; '))
  process.exit(1)
}
if (!ingestion.allClean) {
  console.error('a11y:report — the sweep is NOT clean:')
  for (const finding of ingestion.seriousFindings) {
    console.error(
      '  ' + finding.severity.toUpperCase() + ' ' + finding.id + ' — ' + finding.description
    )
  }
  console.error(
    'Remediate (track in docs/a11y/remediation.json), re-run the sweep, then re-publish.'
  )
  process.exit(1)
}

const srCheck = validateSrResults(sr)
if (!srCheck.ok) {
  console.error('a11y:report — invalid SR results: ' + srCheck.problems.join('; '))
  process.exit(1)
}

const report = buildVpat({ axe, sr, remediation: remediation.findings })
const markdown = renderVpatMarkdown(report)
fs.writeFileSync(path.join(DOCS_A11Y, 'vpat-wcag.md'), markdown)
fs.writeFileSync(path.join(DOCS_A11Y, 'vpat.json'), JSON.stringify(report, null, 2) + '\n')

console.log('a11y:report — published docs/a11y/vpat-wcag.md + docs/a11y/vpat.json')
console.log(
  '  overall: ' +
    report.overall +
    ' (audit sign-off: ' +
    report.auditSignOff +
    '); criteria: ' +
    Object.entries(report.counts)
      .filter(([, n]) => n > 0)
      .map(([k, n]) => k + '=' + String(n))
      .join(', ')
)
console.log(
  '  gates: axeAllSurfacesClean=' +
    String(report.gates.axeAllSurfacesClean) +
    ' noOpenCriticalSerious=' +
    String(report.gates.noOpenCriticalSerious) +
    ' srComplete=' +
    String(report.gates.srComplete) +
    (report.gates.srComplete
      ? ''
      : ' (' +
        String(srCheck.pending.length) +
        ' SR card(s) pending — record runs with pnpm a11y:sr)')
)
