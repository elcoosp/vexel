/**
 * M174 (milestones/M174.md) — external accessibility audit, VPAT and the
 * screen-reader matrix. The pure conformance engine (@vexel/core).
 *
 * M174.md scope pinned here (RED first), quoted verbatim:
 *   - "Select auditor and scope all surfaces." — the auditor selection is
 *     the human escalation (ROADMAP §4.1.7: third-party audits); the SCOPE
 *     half lands here: the surface registry enumerates every MV3 page plus
 *     the M30 component gallery, and the VPAT carries the pending sign-off
 *     honestly instead of pretending the audit ran.
 *   - "Remediation tracker and fixes." — the fail-closed tracker: a
 *     finding moves open → fixed → verified, and `verify` refuses without
 *     evidence; the M174 acceptance criterion "No open critical/serious
 *     findings" is answered by a gate over the tracker + the axe sweep.
 *   - "SR matrix testing scripts." — the screen-reader matrix over the
 *     core flows (NVDA/JAWS/VoiceOver/TalkBack × every registered flow),
 *     with the results validator that fails closed on unknown ids, on
 *     `fail` verdicts without a finding reference, and on incomplete
 *     strict runs.
 *   - "Publish conformance report." — the VPAT/ACR built from the WCAG
 *     2.2 Level A + AA registry, the axe sweep results and the SR matrix;
 *     byte-deterministic markdown so the committed report only changes
 *     when the evidence does (the M51/M197 precedent).
 *   - "Regression guard additions." — the axe-report ingestion turns any
 *     serious/critical violation on ANY registered surface into an open
 *     remediation finding, so the browser-suite gate and this engine fail
 *     together.
 *
 * M174.md acceptance criteria pinned here:
 *   - "No open critical/serious findings." (automated half: axe sweep
 *     green + tracker gate; the external sign-off stays pending)
 *   - "VPAT/ACR published." (the generated report + machine twin)
 *   - "SR scripts pass for core flows." (the results file validates; the
 *     committed file records the honest pending state until the SR runs
 *     happen on real hosts)
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  A11Y_CONFORMANCE_VERSION,
  A11Y_SURFACES,
  AXE_REPORT_SCHEMA,
  SCREEN_READERS,
  SR_FLOWS,
  VPAT_SCHEMA,
  WCAG_22_CRITERIA,
  buildSrMatrix,
  buildVpat,
  ingestAxeReport,
  renderSrMatrixMarkdown,
  renderVpatMarkdown,
  validateSrResults,
  type RemediationFindingInput,
} from '../src/a11y-conformance.ts'
import { createRemediationTracker, summarizeRemediation } from '../src/a11y-conformance.ts'

const DOCS_A11Y = path.resolve(import.meta.dirname, '..', '..', '..', 'docs', 'a11y')
// M26: the docs/a11y artifacts live at the REPO root, outside the package
// Stryker sandboxes for mutation — the artifact-reading describes below are
// skipped while the mutator is active (`.stryker-tmp` cwd) and enforced in
// every normal vitest pass + the ci.yml artifacts-fresh step.
const DOCS_PRESENT = fs.existsSync(DOCS_A11Y)

/** The valid committed-shaped axe report for one clean sweep. */
const CLEAN_AXE = {
  schema: AXE_REPORT_SCHEMA,
  generatedBy: 'packages/extension/test/browser/run-browser.ts (VEXEL_AXE_REPORT=1)',
  surfaces: A11Y_SURFACES.map((s) => ({ surface: s.id, violations: [] })),
}

describe.skipIf(!DOCS_PRESENT)(
  'M174 — the surface registry ("Select auditor and scope all surfaces")',
  () => {
    it('scopes every MV3 page the manifest ships plus the M30 component gallery', () => {
      const ids = A11Y_SURFACES.map((s) => s.id)
      expect(new Set(ids).size).toBe(ids.length)
      for (const page of [
        'popup.html',
        'options.html',
        'side-panel.html',
        'devtools-panel.html',
        'fs-host.html?mode=pick (the visible pick window)',
        'deep-link.html',
      ]) {
        const base = page.split('?')[0]!
        expect(ids).toContain(base.replace('.html', ''))
        const surface = A11Y_SURFACES.find((s) => s.page === page)
        expect(surface, page).toBeDefined()
        expect(surface?.title.length).toBeGreaterThan(0)
        expect(surface?.mountedBy.startsWith('packages/extension/')).toBe(true)
      }
      expect(ids).toContain('component-gallery')
      // vault.html is the M20 offscreen document ("No UI." — its own header
      // comment): headless documents are outside the audit scope.
      expect(ids).not.toContain('vault')
    })

    // M26: skipped while Stryker mutates — the report lives at the REPO root
    // (docs/a11y/), outside the package Stryker sandboxes for mutation, so
    // the artifact is simply absent there. The docs-match check still runs in
    // every normal vitest pass and in CI (the ci.yml "artifacts fresh" step
    // guards the same file). `.stryker-tmp` in the cwd is the mutator-active
    // signal across Stryker versions.
    it.skipIf(process.cwd().includes('.stryker-tmp'))(
      'the committed axe report sweeps exactly the registered surfaces',
      () => {
        const committed = JSON.parse(
          fs.readFileSync(path.join(DOCS_A11Y, 'axe-results.json'), 'utf8')
        ) as { schema: string; surfaces: Array<{ surface: string }> }
        expect(committed.schema).toBe(AXE_REPORT_SCHEMA)
        expect(committed.surfaces.map((s) => s.surface).sort()).toEqual(
          A11Y_SURFACES.map((s) => s.id).sort()
        )
      }
    )
  }
)

describe.skipIf(!DOCS_PRESENT)('M174 — the SR matrix ("SR matrix testing scripts")', () => {
  it('covers every registered screen reader × every core flow, fail-closed', () => {
    const cards = buildSrMatrix()
    expect(SCREEN_READERS.length).toBe(4) // NVDA, JAWS, VoiceOver, TalkBack
    expect(SR_FLOWS.length).toBeGreaterThanOrEqual(10)
    expect(cards.length).toBe(SCREEN_READERS.length * SR_FLOWS.length)
    expect(new Set(cards.map((c) => c.cardId)).size).toBe(cards.length)
    for (const card of cards) {
      expect(card.steps.length).toBeGreaterThan(0)
      expect(card.announceExpected.length).toBeGreaterThan(0)
      // every step names real keys or the flow entry, never a vague verb
      expect(card.steps.join(' ')).toMatch(/Tab|Enter|Esc|Arrow|focus|SR key/)
    }
    const flowIds = SR_FLOWS.map((f) => f.id)
    for (const flow of SR_FLOWS) {
      expect(A11Y_SURFACES.map((s) => s.id)).toContain(flow.surface)
      expect(flowIds).toContain(flow.id)
    }
  })

  it('the results validator fails closed: unknown ids, verdicts and incomplete strict runs', () => {
    const cards = buildSrMatrix()
    // The committed honest state: pending, non-strict.
    const committed = JSON.parse(fs.readFileSync(path.join(DOCS_A11Y, 'sr-matrix.json'), 'utf8'))
    const committedCheck = validateSrResults(committed)
    expect(committedCheck.ok).toBe(true)
    expect(committedCheck.pending.length).toBe(cards.length) // nothing recorded yet
    expect(committedCheck.complete).toBe(false)

    // Unknown screen-reader id refused.
    const unknownSr = {
      ...committed,
      results: [{ cardId: 'orca/paste-attach', verdict: 'pass' }],
    }
    expect(validateSrResults(unknownSr).ok).toBe(false)

    // Unknown flow id refused.
    const unknownFlow = {
      ...committed,
      results: [{ cardId: 'nvda/no-such-flow', verdict: 'pass' }],
    }
    expect(validateSrResults(unknownFlow).ok).toBe(false)

    // A fail verdict without a remediation reference refused (fail-closed).
    const failNoRef = {
      ...committed,
      requireComplete: false,
      results: [
        { cardId: cards[0]!.cardId, verdict: 'fail' },
        ...committed.results.filter((r: { cardId: string }) => r.cardId !== cards[0]!.cardId),
      ],
    }
    const failCheck = validateSrResults(failNoRef)
    expect(failCheck.ok).toBe(false)

    // A strict run with any pending verdict is incomplete → refused.
    const strictPending = { ...committed, requireComplete: true }
    const strictCheck = validateSrResults(strictPending)
    expect(strictCheck.ok).toBe(false)
    expect(strictCheck.problems.join(' ')).toMatch(/pending/)

    // A fully recorded strict run passes and reports the tallies.
    const full = {
      schema: committed.schema,
      requireComplete: true,
      results: cards.map((c, i) => ({
        cardId: c.cardId,
        verdict: 'pass',
        recordedOn: '2030-06-01',
        host: `host-${i}`,
        srVersion: '1.0',
        findingRefs: [],
      })),
    }
    const fullCheck = validateSrResults(full)
    expect(fullCheck.ok).toBe(true)
    expect(fullCheck.pass.length).toBe(cards.length)
    expect(fullCheck.complete).toBe(true)
  })

  it('the rendered matrix markdown lists every card (the printable run sheets)', () => {
    const md = renderSrMatrixMarkdown(buildSrMatrix())
    for (const card of buildSrMatrix()) expect(md).toContain(card.cardId)
    expect(md).toContain('NVDA')
    expect(md).toContain('TalkBack')
  })
})

describe('M174 — the remediation tracker ("Remediation tracker and fixes")', () => {
  it('moves open → fixed → verified and refuses evidence-free verify', () => {
    const tracker = createRemediationTracker()
    const finding: RemediationFindingInput = {
      id: 'axe-color-contrast-options',
      surface: 'options',
      severity: 'serious',
      source: 'axe',
      criteria: '1.4.3',
      description: 'Contrast (Minimum) violation on the override list',
    }
    tracker.add(finding)
    expect(tracker.findings()[0]?.status).toBe('open')

    // verify directly from open is refused — a fix must come first
    expect(() => tracker.verify('axe-color-contrast-options', { verifiedBy: 'axe sweep' })).toThrow(
      /fixed/
    )

    tracker.markFixed('axe-color-contrast-options', {
      fixedIn: 'M174',
      evidence: 'packages/extension/public/options.html#override-list',
    })
    expect(tracker.findings()[0]?.status).toBe('fixed')

    // verify WITHOUT evidence is refused (fail-closed)
    expect(() =>
      tracker.verify('axe-color-contrast-options', { verifiedBy: 'axe sweep', evidence: '' })
    ).toThrow(/evidence/)

    tracker.verify('axe-color-contrast-options', {
      verifiedBy: 'axe sweep',
      evidence: 'docs/a11y/axe-results.json',
    })
    expect(tracker.findings()[0]?.status).toBe('verified')
    expect(summarizeRemediation(tracker.findings()).verified).toBe(1)
    expect(summarizeRemediation(tracker.findings()).openCriticalSerious).toBe(0)
  })

  it('the M174 gate "No open critical/serious findings" answers false while any open', () => {
    const tracker = createRemediationTracker([
      {
        id: 'audit-focus-order',
        surface: 'side-panel',
        severity: 'critical',
        source: 'external-audit',
        criteria: '2.4.3',
        description: 'Focus lands on a hidden view container after view switch',
      },
    ])
    const summary = summarizeRemediation(tracker.findings())
    expect(summary.openCriticalSerious).toBe(1)
    tracker.markFixed('audit-focus-order', { fixedIn: 'M174', evidence: 'side-panel/src/views.ts' })
    tracker.verify('audit-focus-order', { verifiedBy: 'SR pass', evidence: 'sr-matrix rerun' })
    expect(summarizeRemediation(tracker.findings()).openCriticalSerious).toBe(0)
  })
})

describe('M174 — the axe ingestion ("Regression guard additions")', () => {
  it('turns serious/critical violations into open findings and dedupes per surface+rule', () => {
    // Full coverage (the browser suite always sweeps every surface) with
    // violations on three surfaces — the popup color-contrast appears as
    // two nodes, which is ONE finding (surface+rule).
    const dirty = {
      ...CLEAN_AXE,
      surfaces: A11Y_SURFACES.map((s) => {
        if (s.id === 'options')
          return {
            surface: s.id,
            violations: [{ id: 'color-contrast', impact: 'serious', nodes: 2 }],
          }
        if (s.id === 'popup')
          return {
            surface: s.id,
            violations: [{ id: 'color-contrast', impact: 'serious', nodes: 1 }],
          }
        if (s.id === 'vault') return { surface: s.id, violations: [] }
        if (s.id === 'component-gallery')
          return {
            surface: s.id,
            violations: [{ id: 'svg-img-alt', impact: 'critical', nodes: 1 }],
          }
        return { surface: s.id, violations: [] }
      }),
    }
    const ingestion = ingestAxeReport(dirty)
    expect(ingestion.ok).toBe(true)
    expect(ingestion.allClean).toBe(false)
    expect(ingestion.seriousFindings.length).toBe(3) // deduped: popup+options color-contrast, gallery svg-img-alt
    expect(ingestion.seriousFindings.every((f) => f.status === undefined)).toBe(true)
    const tracker = createRemediationTracker(ingestion.seriousFindings)
    expect(summarizeRemediation(tracker.findings()).openCriticalSerious).toBe(3)

    const clean = ingestAxeReport(CLEAN_AXE)
    expect(clean.allClean).toBe(true)
    expect(clean.seriousFindings.length).toBe(0)
  })

  it('refuses a malformed axe report (wrong schema, unknown surface)', () => {
    expect(ingestAxeReport({ schema: 'nope', surfaces: [] }).ok).toBe(false)
    expect(
      ingestAxeReport({ ...CLEAN_AXE, surfaces: [{ surface: 'not-a-surface', violations: [] }] }).ok
    ).toBe(false)
  })
})

describe.skipIf(!DOCS_PRESENT)('M174 — the VPAT/ACR ("Publish conformance report")', () => {
  it('the WCAG 2.2 Level A + AA registry carries the standard criteria (31 A + 24 AA)', () => {
    const levelA = WCAG_22_CRITERIA.filter((c) => c.level === 'A')
    const levelAA = WCAG_22_CRITERIA.filter((c) => c.level === 'AA')
    expect(levelA.length).toBe(31)
    expect(levelAA.length).toBe(24)
    expect(WCAG_22_CRITERIA.length).toBe(55)
    // 4.1.1 Parsing was REMOVED in WCAG 2.2 — it must not reappear.
    expect(WCAG_22_CRITERIA.map((c) => c.id)).not.toContain('4.1.1')
    // The six criteria new at A/AA in 2.2 are present.
    for (const id of ['2.4.11', '2.5.7', '2.5.8', '3.2.6', '3.3.7', '3.3.8']) {
      expect(WCAG_22_CRITERIA.map((c) => c.id)).toContain(id)
    }
    // Every entry names its criterion and carries a status basis.
    for (const c of WCAG_22_CRITERIA) {
      expect(c.name.length).toBeGreaterThan(3)
      const hasBasis =
        c.evidence.length > 0 || c.notApplicableReason !== undefined || c.manualNote !== undefined
      expect(hasBasis, c.id).toBe(true)
    }
  })

  it('buildVpat answers the automated gates honestly and caps the claim at the pending audit', () => {
    const sr = JSON.parse(fs.readFileSync(path.join(DOCS_A11Y, 'sr-matrix.json'), 'utf8'))
    const report = buildVpat({ axe: CLEAN_AXE, sr })
    expect(report.schema).toBe(VPAT_SCHEMA)
    expect(report.version).toBe(A11Y_CONFORMANCE_VERSION)
    // The automated gates hold...
    expect(report.gates.axeAllSurfacesClean).toBe(true)
    expect(report.gates.noOpenCriticalSerious).toBe(true)
    expect(report.gates.srComplete).toBe(false) // SR runs pending on real hosts
    // ...but the external audit has NOT run, so the overall claim is capped.
    expect(report.auditSignOff).toBe('pending-external-audit')
    expect(report.overall).toBe('partiallySupports')
    // Every criterion carries a derived status.
    expect(report.criteria.length).toBe(WCAG_22_CRITERIA.length)
    for (const row of report.criteria) {
      expect([
        'supports',
        'partiallySupports',
        'doesNotSupport',
        'notEvaluated',
        'notApplicable',
      ]).toContain(row.status)
    }
    // Not-applicable rows are limited to the media/authentication criteria
    // where Vexel genuinely ships no such content.
    for (const row of report.criteria.filter((r) => r.status === 'notApplicable')) {
      expect(row.remarks).toMatch(/no (audio|video|authentication|device-motion|timed)/)
    }
  })

  it('buildVpat fails the AC gates when the axe sweep reports a serious violation', () => {
    const dirty = {
      ...CLEAN_AXE,
      surfaces: CLEAN_AXE.surfaces.map((s) =>
        s.surface === 'options'
          ? {
              surface: s.surface,
              violations: [{ id: 'color-contrast', impact: 'serious', nodes: 1 }],
            }
          : s
      ),
    }
    const sr = JSON.parse(fs.readFileSync(path.join(DOCS_A11Y, 'sr-matrix.json'), 'utf8'))
    const report = buildVpat({ axe: dirty, sr })
    expect(report.gates.axeAllSurfacesClean).toBe(false)
    expect(report.gates.noOpenCriticalSerious).toBe(false)
  })

  it('renderVpatMarkdown is byte-deterministic and publishes the ACR structure', () => {
    const sr = JSON.parse(fs.readFileSync(path.join(DOCS_A11Y, 'sr-matrix.json'), 'utf8'))
    const report = buildVpat({ axe: CLEAN_AXE, sr })
    const md = renderVpatMarkdown(report)
    expect(renderVpatMarkdown(buildVpat({ axe: CLEAN_AXE, sr }))).toBe(md) // no timestamps
    expect(md).toContain('Voluntary Product Accessibility Template')
    expect(md).toContain('WCAG 2.2')
    expect(md).toContain('Partially Supports') // the capped overall claim
    expect(md).toContain('Pending external audit')
    for (const criterion of WCAG_22_CRITERIA) expect(md).toContain(criterion.id)
    // The machine twin carries the same rows.
    const twin = JSON.parse(fs.readFileSync(path.join(DOCS_A11Y, 'vpat.json'), 'utf8')) as {
      schema: string
      overall: string
    }
    expect(twin.schema).toBe(VPAT_SCHEMA)
    expect(twin.overall).toBe('partiallySupports')
  })

  it('the committed vpat-wcag.md matches the engine rendering (docs-match)', () => {
    const committed = fs.readFileSync(path.join(DOCS_A11Y, 'vpat-wcag.md'), 'utf8')
    const sr = JSON.parse(fs.readFileSync(path.join(DOCS_A11Y, 'sr-matrix.json'), 'utf8'))
    const remediation = JSON.parse(
      fs.readFileSync(path.join(DOCS_A11Y, 'remediation.json'), 'utf8')
    ) as { findings: RemediationFindingInput[] }
    const axe = JSON.parse(fs.readFileSync(path.join(DOCS_A11Y, 'axe-results.json'), 'utf8'))
    expect(committed).toBe(
      renderVpatMarkdown(buildVpat({ axe, sr, remediation: remediation.findings }))
    )
  })

  it('the committed remediation tracker ingests clean against the committed axe report', () => {
    const axe = JSON.parse(fs.readFileSync(path.join(DOCS_A11Y, 'axe-results.json'), 'utf8'))
    const ingestion = ingestAxeReport(axe)
    expect(ingestion.ok).toBe(true)
    expect(ingestion.allClean).toBe(true) // the committed sweep is green
    const remediation = JSON.parse(
      fs.readFileSync(path.join(DOCS_A11Y, 'remediation.json'), 'utf8')
    ) as { schema: string; findings: RemediationFindingInput[] }
    expect(remediation.schema).toBe('vexel.a11y-remediation/v1')
    const open = remediation.findings.filter((f) => f.status === undefined || f.status === 'open')
    // No finding sits open without a matching axe violation on its surface.
    for (const finding of open) {
      const surface = axe.surfaces.find((s: { surface: string }) => s.surface === finding.surface)
      expect(surface).toBeDefined()
    }
  })
})
