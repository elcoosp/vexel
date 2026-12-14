/**
 * core/eval-harness — the M139 evaluation harness (pure half).
 *
 *   M139 (milestones/M139.md): "Build a privacy-safe evaluation harness
 *   with golden sets and regression thresholds for all AI features, run in
 *   CI on pinned model versions."
 *
 * Acceptance criteria pinned by test (quoted verbatim from the plan):
 * - "Every AI feature has an eval and a gate." — the catalog enumerates
 *   the M110/M115/M117/M120 features; a harness run with an adapter
 *   missing for a catalog feature answers `missing` and refuses the
 *   overall pass (fail-closed coverage), and a dataset whose licensing
 *   review is missing cannot gate either.
 * - "Model upgrades require passing evals." — planModelUpgrade refuses
 *   unless the report passed overall AND was produced under the candidate
 *   pins (the gate-failure drill pins the refusal).
 * - "Reports published per release." — renderEvalReportMarkdown is
 *   byte-deterministic (no timestamps) — the committed report only
 *   changes when the corpora or the engines do (the M51 precedent).
 *
 * Test plan (quoted verbatim):
 * - "Harness self-tests." — fail-closed validation (unknown eval ids,
 *   empty datasets, licensing gaps).
 * - "Determinism checks." — the suite repeats each eval under the seed
 *   and refuses non-identical repetitions; same seed answers byte-equal
 *   reports.
 * - "Gate failure drill." — a metric below its threshold fails the suite,
 *   the overall verdict and the model upgrade.
 */
import { describe, expect, it } from 'vitest'
import {
  AI_EVAL_CATALOG,
  DEFAULT_MODEL_PINS,
  EVAL_HARNESS_VERSION,
  deriveEvalTrends,
  evalHarnessCacheKey,
  newHumanRatingQueue,
  newEvalTrendLedger,
  openHumanRating,
  planModelUpgrade,
  recordEvalTrend,
  renderEvalReportMarkdown,
  runEvalHarness,
  runEvalSuite,
  humanRatingCoverage,
  submitHumanRating,
  validateGoldenDatasetMeta,
  type EvalAdapter,
  type GoldenDatasetMeta,
} from '../src/eval-harness.ts'

const DATASETS: readonly GoldenDatasetMeta[] = [
  {
    evalId: 'autolabel/titles',
    feature: 'autolabel',
    license: 'MIT (repo-internal, human-rated sample)',
    reviewed: true,
    cases: 12,
    source: 'packages/testkit/src/eval-corpus.ts',
  },
  {
    evalId: 'pii/recall-precision',
    feature: 'pii',
    license: 'MIT (repo-internal, synthetic labeled samples)',
    reviewed: true,
    cases: 24,
    source: 'packages/extension/test/unit/pii-eval-corpus.ts',
  },
  {
    evalId: 'grounding/hallucinations',
    feature: 'grounding',
    license: 'MIT (repo-internal, seeded hallucination blocks)',
    reviewed: true,
    cases: 14,
    source: 'packages/testkit/src/eval-corpus.ts',
  },
  {
    evalId: 'security-lint/corpus',
    feature: 'security-lint',
    license: 'MIT (repo-internal, vulnerable/safe code samples)',
    reviewed: true,
    cases: 30,
    source: 'packages/core/src/security-lint.ts',
  },
]

/** Deterministic stub adapters keyed by eval id with fixed metrics. */
function adaptersWith(
  metrics: Record<string, Record<string, number>>,
  opts: { flip?: (seed: number) => boolean; omit?: string[] } = {}
): EvalAdapter[] {
  return AI_EVAL_CATALOG.filter((spec) => !opts.omit?.includes(spec.evalId)).map((spec) => ({
    evalId: spec.evalId,
    run(seed: number) {
      if (opts.flip?.(seed)) return {}
      return metrics[spec.evalId] ?? {}
    },
  }))
}

const ALL_PASS = {
  'autolabel/titles': { acceptableRatio: 0.9 },
  'pii/recall-precision': { recall: 0.95, precision: 0.9 },
  'grounding/hallucinations': { detectionRate: 0.95, falsePositiveRate: 0.05 },
  'security-lint/corpus': { detectionRate: 0.9, falsePositiveRate: 0.1 },
}

describe('M139 AC: "Every AI feature has an eval and a gate."', () => {
  it('the catalog covers every M139 dependency feature with at least one gate', () => {
    const features = AI_EVAL_CATALOG.map((spec) => spec.feature).sort()
    expect(features).toEqual(['autolabel', 'grounding', 'pii', 'security-lint'])
    for (const spec of AI_EVAL_CATALOG) {
      expect(spec.milestone, spec.feature).toMatch(/^M1[12][057]$/)
      expect(spec.gates.length, spec.feature).toBeGreaterThanOrEqual(1)
      expect(spec.evalId.startsWith(spec.feature + '/'), spec.feature).toBe(true)
    }
  })

  it('a missing adapter for a catalog feature refuses the overall pass (fail-closed coverage)', () => {
    const report = runEvalHarness(
      adaptersWith(ALL_PASS, { omit: ['grounding/hallucinations'] }),
      DATASETS,
      { seed: 7 }
    )
    expect(report.missing).toEqual(['grounding'])
    expect(report.overallPassed).toBe(false)
  })

  it('a dataset without its licensing review cannot gate (fail-closed licensing)', () => {
    const unreviewed: GoldenDatasetMeta[] = DATASETS.map((meta) =>
      meta.evalId === 'pii/recall-precision' ? { ...meta, reviewed: false } : meta
    )
    expect(validateGoldenDatasetMeta(unreviewed[1] as never)).toMatchObject({
      ok: false,
      reason: 'review',
    })
    const report = runEvalHarness(adaptersWith(ALL_PASS), unreviewed, { seed: 7 })
    expect(report.datasetGaps).toContain('pii/recall-precision:review')
    expect(report.overallPassed).toBe(false)
  })

  it('a dataset without a license line is refused (licensing review is not optional)', () => {
    const noLicense: GoldenDatasetMeta[] = DATASETS.map((meta) =>
      meta.evalId === 'security-lint/corpus' ? { ...meta, license: '' } : meta
    )
    expect(validateGoldenDatasetMeta(noLicense[3] as never)).toMatchObject({
      ok: false,
      reason: 'license',
    })
  })

  it('a full run over reviewed datasets with passing metrics passes overall', () => {
    const report = runEvalHarness(adaptersWith(ALL_PASS), DATASETS, { seed: 7 })
    expect(report.missing).toEqual([])
    expect(report.datasetGaps).toEqual([])
    expect(report.overallPassed).toBe(true)
    expect(report.schema).toBe(EVAL_HARNESS_VERSION)
  })
})

describe('M139 scope: "Runner with deterministic seeds and metric reports."', () => {
  it('the same seed answers byte-equal reports (determinism check)', () => {
    const first = runEvalHarness(adaptersWith(ALL_PASS), DATASETS, { seed: 11 })
    const second = runEvalHarness(adaptersWith(ALL_PASS), DATASETS, { seed: 11 })
    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
    expect(evalHarnessCacheKey(first)).toBe(evalHarnessCacheKey(second))
  })

  it('each suite repeats under the seed and refuses non-identical repetitions', () => {
    const adapter: EvalAdapter = {
      evalId: 'autolabel/titles',
      run(seed: number) {
        return seed % 2 === 0 ? { acceptableRatio: 0.9 } : { acceptableRatio: 0.5 }
      },
    }
    expect(() => runEvalSuite(adapter, { seed: 7 })).toThrow(/deterministic/)
  })

  it('the suite report carries the gate verdicts with the measured values', () => {
    const spec = AI_EVAL_CATALOG.find((s) => s.evalId === 'pii/recall-precision') as never
    const report = runEvalSuite(
      { evalId: 'pii/recall-precision', run: () => ({ recall: 0.93, precision: 0.88 }) },
      { seed: 3, spec: spec as never }
    )
    expect(report.passed).toBe(true)
    expect(report.gates).toHaveLength(2)
    for (const gate of report.gates) expect(gate.pass).toBe(true)
    const recall = report.gates.find((g) => g.metric === 'recall')
    expect(recall?.value).toBe(0.93)
    expect(recall?.threshold).toBe(0.9)
  })

  it('an unknown eval id is refused (harness self-test)', () => {
    expect(() => runEvalSuite({ evalId: 'nope/nope', run: () => ({}) }, { seed: 1 })).toThrow(
      /unknown eval id/
    )
  })
})

describe('M139 scope: "Thresholds as CI gates; model pinning and upgrade workflow."', () => {
  it('the gate failure drill: a metric below its threshold fails the suite and the overall', () => {
    const failing = {
      ...ALL_PASS,
      'security-lint/corpus': { detectionRate: 0.6, falsePositiveRate: 0.1 },
    }
    const report = runEvalHarness(adaptersWith(failing), DATASETS, { seed: 5 })
    const suite = report.suites.find((s) => s.evalId === 'security-lint/corpus')
    expect(suite?.passed).toBe(false)
    const detection = suite?.gates.find((g) => g.metric === 'detectionRate')
    expect(detection?.pass).toBe(false)
    expect(report.overallPassed).toBe(false)
  })

  it('a too-high false-positive rate fails its <= gate', () => {
    const failing = {
      ...ALL_PASS,
      'grounding/hallucinations': { detectionRate: 0.95, falsePositiveRate: 0.4 },
    }
    const report = runEvalHarness(adaptersWith(failing), DATASETS, { seed: 5 })
    const suite = report.suites.find((s) => s.evalId === 'grounding/hallucinations')
    expect(suite?.gates.find((g) => g.metric === 'falsePositiveRate')?.pass).toBe(false)
    expect(suite?.passed).toBe(false)
  })

  it('"Model upgrades require passing evals." — a failing report refuses the upgrade', () => {
    const failing = {
      ...ALL_PASS,
      'security-lint/corpus': { detectionRate: 0.6, falsePositiveRate: 0.1 },
    }
    const report = runEvalHarness(adaptersWith(failing), DATASETS, { seed: 5 })
    const plan = planModelUpgrade(
      DEFAULT_MODEL_PINS,
      { ...DEFAULT_MODEL_PINS, pii: 'local-rules@2' },
      report
    )
    expect(plan.ok).toBe(false)
    expect(plan.reasons.join(' ')).toMatch(/overall eval gate/)
  })

  it('a passing report under the candidate pins allows the upgrade; a pin mismatch refuses', () => {
    const candidate = { ...DEFAULT_MODEL_PINS, pii: 'local-rules-ner@2' }
    const report = runEvalHarness(adaptersWith(ALL_PASS), DATASETS, { seed: 5, pins: candidate })
    expect(planModelUpgrade(DEFAULT_MODEL_PINS, candidate, report).ok).toBe(true)
    const mismatch = planModelUpgrade(DEFAULT_MODEL_PINS, candidate, {
      ...report,
      pins: { ...DEFAULT_MODEL_PINS },
    })
    expect(mismatch.ok).toBe(false)
    expect(mismatch.reasons.join(' ')).toMatch(/pins/)
  })

  it('an upgrade introducing an unknown feature is refused (harness self-test)', () => {
    const report = runEvalHarness(adaptersWith(ALL_PASS), DATASETS, { seed: 5 })
    const plan = planModelUpgrade(
      DEFAULT_MODEL_PINS,
      { ...DEFAULT_MODEL_PINS, astro: 'x@1' },
      report
    )
    expect(plan.ok).toBe(false)
    expect(plan.reasons.join(' ')).toMatch(/unknown feature/)
  })
})

describe('M139 scope: "Human-rating workflow for subjective tasks."', () => {
  it('the queue opens items and records verdicts; coverage answers the ratio', () => {
    let queue = newHumanRatingQueue()
    queue = openHumanRating(
      queue,
      [
        {
          id: 'r1',
          feature: 'autolabel',
          subject: 'Postgres planner tuning for jsonb queries',
          openedAt: 1,
        },
      ],
      1
    )
    expect(queue.pending).toHaveLength(1)
    queue = submitHumanRating(
      queue,
      [{ id: 'r1', feature: 'autolabel', acceptable: true, ratedAt: 2, rater: 'user' }],
      2
    )
    expect(queue.pending).toEqual([])
    expect(queue.rated).toHaveLength(1)
    const coverage = humanRatingCoverage(queue, 'autolabel/titles')
    expect(coverage).toMatchObject({ rated: 1, acceptable: 1, ratio: 1 })
  })

  it('the subjective evals in the catalog are the human-rated ones', () => {
    const subjective = AI_EVAL_CATALOG.filter((spec) => spec.subjectivity === 'human-rated')
    expect(subjective.map((s) => s.feature)).toEqual(['autolabel'])
    for (const spec of subjective) expect(spec.modelPinned).toBe(true)
  })
})

describe('M139 scope: "Dashboard of trends." + "Reports published per release."', () => {
  it('the trend ledger records releases, detects regressions and caps its entries', () => {
    let ledger = newEvalTrendLedger()
    const passing = runEvalHarness(adaptersWith(ALL_PASS), DATASETS, { seed: 5 })
    ledger = recordEvalTrend(ledger, passing, { release: 'v2.5.0', now: 1000 })
    const failing = runEvalHarness(
      adaptersWith({ ...ALL_PASS, 'pii/recall-precision': { recall: 0.5, precision: 0.9 } }),
      DATASETS,
      { seed: 5 }
    )
    ledger = recordEvalTrend(ledger, failing, { release: 'v2.5.1', now: 2000 })
    const trends = deriveEvalTrends(ledger)
    const pii = trends.features.find((f) => f.feature === 'pii')
    expect(pii?.passSeries).toEqual([true, false])
    expect(trends.regressions).toContain('pii')
    // The cap: a tampered ledger never grows without bound.
    for (let i = 0; i < 300; i++) {
      ledger = recordEvalTrend(ledger, passing, { release: 'r' + String(i), now: 3000 + i })
    }
    expect(ledger.entries.length).toBeLessThanOrEqual(200)
  })

  it('the markdown report is byte-deterministic and carries no timestamps', () => {
    const report = runEvalHarness(adaptersWith(ALL_PASS), DATASETS, { seed: 5 })
    const first = renderEvalReportMarkdown(report)
    const second = renderEvalReportMarkdown(
      runEvalHarness(adaptersWith(ALL_PASS), DATASETS, { seed: 5 })
    )
    expect(first).toBe(second)
    expect(first).not.toMatch(/\d{4}-\d{2}-\d{2}/)
    expect(first).toContain('security-lint')
    expect(first).toContain('falsePositiveRate')
  })
})
