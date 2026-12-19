/**
 * M174 example — the accessibility conformance chain without a browser.
 *
 * Drives the M174 engine the audit program consumes: the surface registry
 * (the audit scope), the screen-reader matrix over the core flows, the
 * fail-closed results validator (pending vs strict), the remediation
 * tracker's open → fixed → verified transitions, the axe-sweep ingestion
 * that turns a serious violation into an open finding, and the VPAT/ACR
 * build whose overall claim stays capped at Partially Supports while the
 * external audit is pending.
 *
 * Run: node examples/a11y-conformance.mts
 */
import {
  A11Y_SURFACES,
  SCREEN_READERS,
  SR_FLOWS,
  buildSrMatrix,
  buildVpat,
  createRemediationTracker,
  ingestAxeReport,
  renderSrMatrixMarkdown,
  summarizeRemediation,
  validateSrResults,
} from '../packages/core/src/a11y-conformance.ts'

// ---------------------------------------------------------------------------
// 1. The audit scope — every registered surface ("scope all surfaces").
// ---------------------------------------------------------------------------

console.log('== the audit scope (M174 surface registry) ==')
for (const surface of A11Y_SURFACES) {
  console.log(
    `  ${surface.id.padEnd(20)} ${surface.role.padEnd(18)} ${surface.title} — ${surface.mountedBy}`
  )
}

// ---------------------------------------------------------------------------
// 2. The SR matrix — screen readers × core flows, concrete run sheets.
// ---------------------------------------------------------------------------

console.log('\n== the screen-reader matrix ==')
console.log(`  readers: ${SCREEN_READERS.map((sr) => sr.name + ' (' + sr.os + ')').join(', ')}`)
console.log(`  flows:   ${SR_FLOWS.map((flow) => flow.id).join(', ')}`)
const cards = buildSrMatrix()
console.log(
  `  cards:   ${String(cards.length)} (${SCREEN_READERS.length} × ${String(SR_FLOWS.length)})`
)
const sample = cards.find((card) => card.cardId === 'nvda/palette-inject')!
console.log(`\n  sample card ${sample.cardId} — ${sample.flow}:`)
for (const step of sample.steps) console.log('    - ' + step)

// The printable run sheets the tester executes on real hosts.
const sheets = renderSrMatrixMarkdown(cards)
console.log(
  '\n  run sheets render: ' +
    String(sheets.length) +
    ' bytes, ' +
    String((sheets.match(/^## /gm) ?? []).length) +
    ' cards'
)

// ---------------------------------------------------------------------------
// 3. The results validator — honest pending vs the strict gate.
// ---------------------------------------------------------------------------

console.log('\n== results validation (fail-closed) ==')
const pending = {
  schema: 'vexel.sr-matrix/v1',
  requireComplete: false,
  results: cards.map((card) => ({ cardId: card.cardId, verdict: 'pending' })),
}
const pendingCheck = validateSrResults(pending)
console.log(
  '  honest state (nothing recorded): ok=' +
    String(pendingCheck.ok) +
    ' pending=' +
    String(pendingCheck.pending.length) +
    ' complete=' +
    String(pendingCheck.complete)
)
const strict = { ...pending, requireComplete: true }
console.log(
  '  strict gate over pending cards:  ok=' +
    String(validateSrResults(strict).ok) +
    ' — "SR scripts pass for core flows" is not claimable yet'
)
const bogus = { ...pending, results: [{ cardId: 'orca/paste-attach', verdict: 'pass' }] }
console.log('  unknown screen reader refused:   ok=' + String(validateSrResults(bogus).ok))

// ---------------------------------------------------------------------------
// 4. The remediation tracker — open → fixed → verified, fail-closed.
// ---------------------------------------------------------------------------

console.log('\n== the remediation tracker ==')
const tracker = createRemediationTracker()
tracker.add({
  id: 'axe-color-contrast-options',
  surface: 'options',
  severity: 'serious',
  source: 'axe',
  criteria: '1.4.3',
  description: 'Contrast (Minimum): the .row .hint gray measured 3.68:1 at 11.5px',
})
console.log('  added:   ' + JSON.stringify(summarizeRemediation(tracker.findings())))
try {
  tracker.verify('axe-color-contrast-options', { verifiedBy: 'axe sweep', evidence: '' })
} catch (err) {
  console.log('  verify without a fix refused: ' + String((err as Error).message))
}
tracker.markFixed('axe-color-contrast-options', {
  fixedIn: 'M174',
  evidence: 'packages/extension/public/options.html (.hint #80868b → #5f6368, 6.05:1)',
})
try {
  tracker.verify('axe-color-contrast-options', { verifiedBy: 'axe sweep', evidence: '' })
} catch (err) {
  console.log('  verify without evidence refused: ' + String((err as Error).message))
}
tracker.verify('axe-color-contrast-options', {
  verifiedBy: 'axe sweep',
  evidence: 'docs/a11y/axe-results.json (options color-contrast: 0)',
})
console.log('  verified: ' + JSON.stringify(summarizeRemediation(tracker.findings())))

// ---------------------------------------------------------------------------
// 5. The axe ingestion — a dirty sweep becomes open findings.
// ---------------------------------------------------------------------------

console.log('\n== the axe regression guard ==')
const dirty = {
  schema: 'vexel.axe-report/v1',
  generatedBy: 'example',
  surfaces: A11Y_SURFACES.map((surface) =>
    surface.id === 'popup'
      ? { surface: surface.id, violations: [{ id: 'button-name', impact: 'critical', nodes: 1 }] }
      : { surface: surface.id, violations: [] }
  ),
}
const ingestion = ingestAxeReport(dirty)
console.log(
  '  dirty sweep: allClean=' +
    String(ingestion.allClean) +
    ' seriousFindings=' +
    String(ingestion.seriousFindings.length) +
    ' → ' +
    ingestion.seriousFindings.map((finding) => finding.id).join(', ')
)
const dirtyTracker = createRemediationTracker(ingestion.seriousFindings)
console.log(
  '  the M174 gate "No open critical/serious findings": ' +
    String(summarizeRemediation(dirtyTracker.findings()).openCriticalSerious === 0)
)

// ---------------------------------------------------------------------------
// 6. The VPAT — honest overall claim, capped while the audit is pending.
// ---------------------------------------------------------------------------

console.log('\n== the VPAT/ACR ==')
const report = buildVpat({ axe: dirty, sr: pending, remediation: tracker.findings() })
console.log('  audit sign-off: ' + report.auditSignOff)
console.log('  overall:        ' + report.overall + ' (capped while the audit is pending)')
console.log(
  '  gates:          axeAllSurfacesClean=' +
    String(report.gates.axeAllSurfacesClean) +
    ' noOpenCriticalSerious=' +
    String(report.gates.noOpenCriticalSerious) +
    ' srComplete=' +
    String(report.gates.srComplete)
)
console.log(
  '  criteria:       ' +
    Object.entries(report.counts)
      .filter(([, n]) => n > 0)
      .map(([status, n]) => status + '=' + String(n))
      .join(', ')
)
const clean = buildVpat({
  axe: {
    schema: 'vexel.axe-report/v1',
    surfaces: A11Y_SURFACES.map((surface) => ({ surface: surface.id, violations: [] })),
  },
  sr: pending,
})
console.log('\n  with a clean sweep the gates hold, and the claim still stays')
console.log('  Partially Supports: ' + clean.overall + ' — internal evidence never self-certifies.')
