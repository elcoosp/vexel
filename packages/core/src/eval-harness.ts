/**
 * core/eval-harness — the M139 evaluation harness (pure half).
 *
 *   M139 (milestones/M139.md): "Build a privacy-safe evaluation harness
 *   with golden sets and regression thresholds for all AI features, run in
 *   CI on pinned model versions."
 *
 * Scope pinned here (quoted verbatim):
 * - "Golden datasets per feature with licensing review." — the dataset
 *   REGISTRY carries the licensing facts (license line + review stamp +
 *   case count + source module); the harness refuses to gate an eval
 *   whose dataset is unreviewed or unlicensed (fail-closed licensing).
 *   The dataset CASES stay with each feature (the single-source
 *   discipline — the M110/M115/M120 corpora already live beside their
 *   engines); this module never duplicates them.
 * - "Runner with deterministic seeds and metric reports." — every suite
 *   runs under one seed and REPEATS: non-identical repetitions refuse
 *   loudly (the determinism check is a runtime invariant, not a hope).
 * - "Thresholds as CI gates; model pinning and upgrade workflow." — the
 *   catalog carries each feature's gates; the report records the pins it
 *   ran under; an upgrade plan requires an overall pass produced under
 *   the candidate pins ("Model upgrades require passing evals.").
 * - "Human-rating workflow for subjective tasks." — the queue records
 *   pending subjects and verdicts; the subjective (human-rated) evals in
 *   the catalog are pinned to model-bearing features.
 * - "Dashboard of trends." — the append-only release ledger with the
 *   pass-per-feature series and the honest regression list.
 *
 * Acceptance criteria encoded here:
 * - "Every AI feature has an eval and a gate." — the catalog enumerates
 *   the M110/M115/M117/M120 features; a run with a catalog feature
 *   missing its adapter (or its reviewed dataset) answers `missing` /
 *   `datasetGaps` and refuses the overall pass — coverage is fail-closed.
 * - "Model upgrades require passing evals." — planModelUpgrade refuses
 *   on any failed gate, an unknown feature or a pin mismatch.
 * - "Reports published per release." — renderEvalReportMarkdown is
 *   byte-deterministic (no timestamps — the M51 repair-accuracy
 *   precedent), so the committed report changes only when the corpora or
 *   the engines do.
 *
 * Privacy model: everything here is LOCAL evaluation plumbing — no
 * network primitives, no telemetry, no model weights; the harness
 * consumes metric numbers and emits reports.
 *
 * Pure logic only: no `node:` imports, no DOM.
 */

import { fnv1a64Hex } from './repo-map.ts'

/** Result schema version (bump when the report shape changes). */
export const EVAL_HARNESS_VERSION = 'vexel.eval-harness/v1'

/** The trend ledger schema. */
export const EVAL_TRENDS_SCHEMA = 'vexel.eval-trends/v1'

/** The human-rating queue schema. */
export const HUMAN_RATING_SCHEMA = 'vexel.human-rating/v1'

// ---------------------------------------------------------------------------
// The catalog ("Every AI feature has an eval and a gate.")
// ---------------------------------------------------------------------------

/** The AI features the M139 dependencies own (M110, M115, M117, M120). */
export type AiFeatureId = 'autolabel' | 'pii' | 'grounding' | 'security-lint'

/** One gate: a metric, the comparison and the plan's threshold. */
export interface EvalGateSpec {
  metric: string
  op: '>=' | '<='
  threshold: number
}

export interface AiEvalSpec {
  feature: AiFeatureId
  /** The ROADMAP milestone the feature shipped in (traceability). */
  milestone: string
  evalId: string
  gates: readonly EvalGateSpec[]
  /** Whether the eval needs human-rated goldens (the subjective tasks). */
  subjectivity: 'objective' | 'human-rated'
  /** Whether the evaluated engine sits behind a model seam (pinning). */
  modelPinned: boolean
}

/**
 * The eval catalog — the M139 dependencies, each with its eval and its
 * gates (the thresholds are the features' own plan-pinned bars):
 * - autolabel (M110): "Titles rated acceptable ≥ 85% in eval."
 * - pii (M115): "Recall ≥ 90% / precision ≥ 85% on the eval set."
 * - grounding (M117): "Detects ≥ 90% of seeded hallucinations … with
 *   ≤ 10% false positives."
 * - security-lint (M120): the seeded corpus targets (detection ≥ 85%,
 *   false positives ≤ 15%).
 */
export const AI_EVAL_CATALOG: readonly AiEvalSpec[] = [
  {
    feature: 'autolabel',
    milestone: 'M110',
    evalId: 'autolabel/titles',
    gates: [{ metric: 'acceptableRatio', op: '>=', threshold: 0.85 }],
    subjectivity: 'human-rated',
    modelPinned: true,
  },
  {
    feature: 'pii',
    milestone: 'M115',
    evalId: 'pii/recall-precision',
    gates: [
      { metric: 'recall', op: '>=', threshold: 0.9 },
      { metric: 'precision', op: '>=', threshold: 0.85 },
    ],
    subjectivity: 'objective',
    modelPinned: true,
  },
  {
    feature: 'grounding',
    milestone: 'M117',
    evalId: 'grounding/hallucinations',
    gates: [
      { metric: 'detectionRate', op: '>=', threshold: 0.9 },
      { metric: 'falsePositiveRate', op: '<=', threshold: 0.1 },
    ],
    subjectivity: 'objective',
    modelPinned: false,
  },
  {
    feature: 'security-lint',
    milestone: 'M120',
    evalId: 'security-lint/corpus',
    gates: [
      { metric: 'detectionRate', op: '>=', threshold: 0.85 },
      { metric: 'falsePositiveRate', op: '<=', threshold: 0.15 },
    ],
    subjectivity: 'objective',
    modelPinned: false,
  },
]

const SPEC_BY_EVAL_ID: ReadonlyMap<string, AiEvalSpec> = new Map(
  AI_EVAL_CATALOG.map((spec) => [spec.evalId, spec])
)

// ---------------------------------------------------------------------------
// Golden dataset registry (licensing review, fail-closed)
// ---------------------------------------------------------------------------

/** The licensing/review facts for one golden dataset (the registry entry). */
export interface GoldenDatasetMeta {
  evalId: string
  feature: AiFeatureId
  /** SPDX id or an explicit provenance note — an empty line is a refusal. */
  license: string
  /** The licensing review stamp — an unreviewed dataset cannot gate. */
  reviewed: boolean
  cases: number
  /** Where the cases live (module path — the single-source discipline). */
  source: string
}

export type GoldenDatasetCheck =
  | { ok: true }
  | { ok: false; reason: 'license' | 'review' | 'cases' | 'feature' }

/**
 * Fail-closed dataset validation: a non-empty license line, the review
 * stamp, a positive case count and the catalog feature agreement are all
 * mandatory — an unreviewed dataset never gates a release.
 */
export function validateGoldenDatasetMeta(meta: GoldenDatasetMeta): GoldenDatasetCheck {
  if (typeof meta.license !== 'string' || meta.license.trim().length === 0) {
    return { ok: false, reason: 'license' }
  }
  if (meta.reviewed !== true) return { ok: false, reason: 'review' }
  if (!Number.isInteger(meta.cases) || meta.cases <= 0) return { ok: false, reason: 'cases' }
  const spec = SPEC_BY_EVAL_ID.get(meta.evalId)
  if (spec === undefined || spec.feature !== meta.feature) return { ok: false, reason: 'feature' }
  return { ok: true }
}

// ---------------------------------------------------------------------------
// The runner ("Runner with deterministic seeds and metric reports.")
// ---------------------------------------------------------------------------

export type EvalRunMetrics = Readonly<Record<string, number>>

/** One feature's eval binding: the seed enters, the metrics leave. */
export interface EvalAdapter {
  evalId: string
  run(seed: number): EvalRunMetrics
}

export interface EvalGateResult {
  metric: string
  op: '>=' | '<='
  threshold: number
  /** The measured value (NaN = the eval never reported the metric). */
  value: number
  pass: boolean
}

export interface EvalSuiteReport {
  evalId: string
  feature: AiFeatureId
  milestone: string
  seed: number
  repetitions: number
  metrics: EvalRunMetrics
  gates: readonly EvalGateResult[]
  passed: boolean
}

export interface RunEvalSuiteOptions {
  seed?: number
  repetitions?: number
  /** The catalog spec (defaults to the catalog lookup by eval id). */
  spec?: AiEvalSpec
}

const DEFAULT_REPETITIONS = 3

function metricsEqual(a: EvalRunMetrics, b: EvalRunMetrics): boolean {
  const ak = Object.keys(a).sort()
  const bk = Object.keys(b).sort()
  if (ak.length !== bk.length || ak.some((k, i) => k !== bk[i])) return false
  return ak.every((k) => a[k] === b[k])
}

/**
 * Run ONE feature's eval under a seed with repetitions: every repetition
 * must answer identical metrics (the determinism check — a seed-sensitive
 * eval that answers different numbers under the same seed is a broken
 * eval, and a broken eval fails loudly, never silently). Gates evaluate
 * against the metrics; a metric the eval never reported FAILS its gate.
 */
export function runEvalSuite(
  adapter: EvalAdapter,
  opts: RunEvalSuiteOptions = {}
): EvalSuiteReport {
  const spec = opts.spec ?? SPEC_BY_EVAL_ID.get(adapter.evalId)
  if (spec === undefined) {
    throw new RangeError('unknown eval id: ' + adapter.evalId + ' (the catalog is the contract)')
  }
  if (adapter.evalId !== spec.evalId) {
    throw new RangeError('adapter eval id does not match its spec: ' + adapter.evalId)
  }
  const seed = opts.seed ?? 0
  const repetitions = Math.max(1, opts.repetitions ?? DEFAULT_REPETITIONS)
  const runs: EvalRunMetrics[] = []
  for (let i = 0; i < repetitions; i++) {
    const metrics = adapter.run(seed + i)
    if (metrics === null || typeof metrics !== 'object') {
      throw new RangeError('eval ' + adapter.evalId + ' returned a non-object metric set')
    }
    runs.push(metrics)
  }
  if (!runs.every((m) => metricsEqual(m, runs[0] as EvalRunMetrics))) {
    throw new RangeError(
      'eval ' + adapter.evalId + ' is not deterministic under its seed (the repetitions disagree)'
    )
  }
  const metrics = runs[0] as EvalRunMetrics
  const gates: EvalGateResult[] = spec.gates.map((gate) => {
    const raw = metrics[gate.metric]
    const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : Number.NaN
    const pass = gate.op === '>=' ? value >= gate.threshold : value <= gate.threshold
    return { metric: gate.metric, op: gate.op, threshold: gate.threshold, value, pass }
  })
  return {
    evalId: spec.evalId,
    feature: spec.feature,
    milestone: spec.milestone,
    seed,
    repetitions,
    metrics,
    gates,
    passed: gates.every((gate) => gate.pass),
  }
}

// ---------------------------------------------------------------------------
// The harness run (coverage is fail-closed)
// ---------------------------------------------------------------------------

/** The model pins: feature → engine id@version (the pinning vocabulary). */
export type ModelPins = Readonly<Record<string, string>>

/**
 * The default pins — the engines the M139 dependencies run today. The
 * heuristic autolabel and the rules+NER-seam PII detector are pinned
 * (their outputs can drift with a model change); grounding and
 * security-lint are deterministic string engines (modelPinned: false).
 */
export const DEFAULT_MODEL_PINS: ModelPins = {
  autolabel: 'heuristic-title@1',
  pii: 'local-rules+ner-seam@1',
}

export interface EvalHarnessReport {
  schema: typeof EVAL_HARNESS_VERSION
  seed: number
  pins: ModelPins
  suites: readonly EvalSuiteReport[]
  /** Catalog features without an adapter — coverage is fail-closed. */
  missing: readonly AiFeatureId[]
  /** Evals whose dataset failed the licensing review (evalId:reason). */
  datasetGaps: readonly string[]
  overallPassed: boolean
}

export interface RunEvalHarnessOptions {
  seed?: number
  repetitions?: number
  pins?: ModelPins
}

/**
 * Run every bound eval and answer the release report. Coverage is
 * fail-closed: a catalog feature without an adapter or with an
 * unreviewed dataset refuses the overall pass even when every executed
 * suite is green.
 */
export function runEvalHarness(
  adapters: readonly EvalAdapter[],
  datasets: readonly GoldenDatasetMeta[],
  opts: RunEvalHarnessOptions = {}
): EvalHarnessReport {
  const seed = opts.seed ?? 0
  const pins = opts.pins ?? DEFAULT_MODEL_PINS
  const seen = new Set<string>()
  const suites: EvalSuiteReport[] = []
  for (const adapter of adapters) {
    if (seen.has(adapter.evalId)) {
      throw new RangeError('duplicate eval adapter: ' + adapter.evalId)
    }
    seen.add(adapter.evalId)
    suites.push(runEvalSuite(adapter, { seed, repetitions: opts.repetitions }))
  }
  const missing = AI_EVAL_CATALOG.filter((spec) => !seen.has(spec.evalId)).map(
    (spec) => spec.feature
  )
  const datasetByEval = new Map<string, GoldenDatasetMeta>()
  for (const meta of datasets) {
    if (SPEC_BY_EVAL_ID.get(meta.evalId) === undefined) {
      throw new RangeError('unknown eval id in dataset registry: ' + meta.evalId)
    }
    if (datasetByEval.has(meta.evalId)) {
      throw new RangeError('duplicate dataset meta: ' + meta.evalId)
    }
    datasetByEval.set(meta.evalId, meta)
  }
  const datasetGaps: string[] = []
  for (const spec of AI_EVAL_CATALOG) {
    const meta = datasetByEval.get(spec.evalId)
    if (meta === undefined) {
      datasetGaps.push(spec.evalId + ':missing')
      continue
    }
    const check = validateGoldenDatasetMeta(meta)
    if (!check.ok) datasetGaps.push(spec.evalId + ':' + check.reason)
  }
  const overallPassed =
    missing.length === 0 && datasetGaps.length === 0 && suites.every((s) => s.passed)
  return { schema: EVAL_HARNESS_VERSION, seed, pins, suites, missing, datasetGaps, overallPassed }
}

/** The report memo seam (the M112/M126 content-hash convention). */
export function evalHarnessCacheKey(report: EvalHarnessReport): string {
  const canonical = [
    report.schema,
    String(report.seed),
    JSON.stringify(report.pins),
    String(report.overallPassed),
    ...report.suites.map((s) =>
      [
        s.evalId,
        String(s.passed),
        JSON.stringify(s.metrics),
        s.gates.map((g) => g.metric + ':' + String(g.pass)).join(','),
      ].join('\u001f')
    ),
    ...report.missing,
    ...report.datasetGaps,
  ].join('\u001e')
  return 'eh-' + fnv1a64Hex(canonical)
}

// ---------------------------------------------------------------------------
// The upgrade workflow ("Model upgrades require passing evals.")
// ---------------------------------------------------------------------------

export interface ModelUpgradePlan {
  ok: boolean
  /** The named refusals (empty when ok). */
  reasons: string[]
}

/**
 * Plan a model upgrade: allowed only when the report passed overall AND
 * was produced under the candidate pins. An unknown feature in the
 * candidate pins refuses (the catalog is the feature vocabulary).
 */
export function planModelUpgrade(
  current: ModelPins,
  candidate: ModelPins,
  report: EvalHarnessReport
): ModelUpgradePlan {
  void current
  const reasons: string[] = []
  for (const feature of Object.keys(candidate)) {
    if (!AI_EVAL_CATALOG.some((spec) => spec.feature === feature)) {
      reasons.push('unknown feature in candidate pins: ' + feature)
    }
  }
  if (!report.overallPassed) {
    reasons.push('overall eval gate failed — a model upgrade requires passing evals')
  }
  if (JSON.stringify(report.pins) !== JSON.stringify(candidate)) {
    reasons.push('report pins do not match the candidate pins (rerun the eval under the candidate)')
  }
  return { ok: reasons.length === 0, reasons }
}

// ---------------------------------------------------------------------------
// The human-rating workflow ("Human-rating workflow for subjective tasks.")
// ---------------------------------------------------------------------------

/** One subject awaiting a human verdict. */
export interface HumanRatingItem {
  id: string
  feature: AiFeatureId
  /** The display subject (e.g. a generated title to rate). */
  subject: string
  openedAt: number
}

/** One human verdict. */
export interface HumanRatingVerdict {
  id: string
  feature: AiFeatureId
  acceptable: boolean
  ratedAt: number
  rater: 'user'
}

export interface HumanRatingQueueV1 {
  schema: typeof HUMAN_RATING_SCHEMA
  pending: HumanRatingItem[]
  rated: HumanRatingVerdict[]
}

const HUMAN_RATING_PENDING_CAP = 200
const HUMAN_RATING_RATED_CAP = 1000

export function newHumanRatingQueue(): HumanRatingQueueV1 {
  return { schema: HUMAN_RATING_SCHEMA, pending: [], rated: [] }
}

/** Open rating items (deduped by id, capped — a refusal is louder than a loss). */
export function openHumanRating(
  queue: HumanRatingQueueV1,
  items: readonly HumanRatingItem[],
  now: number
): HumanRatingQueueV1 {
  void now
  const pending = [...queue.pending]
  for (const item of items) {
    if (pending.some((p) => p.id === item.id)) continue
    if (pending.length >= HUMAN_RATING_PENDING_CAP) {
      throw new RangeError('human-rating pending cap reached')
    }
    pending.push(item)
  }
  return { ...queue, pending }
}

/** Record verdicts: the item leaves `pending`, the verdict lands `rated`. */
export function submitHumanRating(
  queue: HumanRatingQueueV1,
  verdicts: readonly HumanRatingVerdict[],
  now: number
): HumanRatingQueueV1 {
  void now
  const pendingIds = new Set(queue.pending.map((p) => p.id))
  const knownFeatures = new Set(AI_EVAL_CATALOG.map((spec) => spec.feature))
  for (const verdict of verdicts) {
    if (!pendingIds.has(verdict.id)) {
      throw new RangeError('verdict for an unknown pending item: ' + verdict.id)
    }
    if (!knownFeatures.has(verdict.feature)) {
      throw new RangeError('unknown feature in verdict: ' + verdict.feature)
    }
  }
  const pending = queue.pending.filter((p) => !verdicts.some((v) => v.id === p.id))
  const rated = [...queue.rated, ...verdicts].slice(-HUMAN_RATING_RATED_CAP)
  return { ...queue, pending, rated }
}

export interface HumanRatingCoverage {
  rated: number
  acceptable: number
  ratio: number
}

/**
 * The rated-sample coverage for one feature (the subjective eval's
 * sample size — the autolabel corpus's rated titles ride this).
 */
export function humanRatingCoverage(
  queue: HumanRatingQueueV1,
  evalId: string
): HumanRatingCoverage {
  const spec = SPEC_BY_EVAL_ID.get(evalId)
  if (spec === undefined) throw new RangeError('unknown eval id: ' + evalId)
  const relevant = queue.rated.filter((v) => v.feature === spec.feature)
  const acceptable = relevant.filter((v) => v.acceptable).length
  return {
    rated: relevant.length,
    acceptable,
    ratio: relevant.length === 0 ? 0 : acceptable / relevant.length,
  }
}

// ---------------------------------------------------------------------------
// The trend dashboard ("Dashboard of trends.")
// ---------------------------------------------------------------------------

export interface EvalTrendEntry {
  release: string
  recordedAt: number
  overallPassed: boolean
  /** feature → { passed, metrics } (the series' data points). */
  features: Record<string, { passed: boolean; metrics: EvalRunMetrics }>
}

export interface EvalTrendLedgerV1 {
  schema: typeof EVAL_TRENDS_SCHEMA
  entries: EvalTrendEntry[]
}

const TREND_LEDGER_CAP = 200

export function newEvalTrendLedger(): EvalTrendLedgerV1 {
  return { schema: EVAL_TRENDS_SCHEMA, entries: [] }
}

/**
 * Append one release's report to the ledger (capped, oldest dropped —
 * the trend window stays bounded; the full reports live in the release
 * archives, the ledger keeps the series).
 */
export function recordEvalTrend(
  ledger: EvalTrendLedgerV1,
  report: EvalHarnessReport,
  opts: { release: string; now: number }
): EvalTrendLedgerV1 {
  if (!Number.isFinite(opts.now) || opts.now < 0)
    throw new RangeError('now must be a finite epoch ms')
  if (report.schema !== EVAL_HARNESS_VERSION) {
    throw new RangeError('report does not match ' + EVAL_HARNESS_VERSION)
  }
  const features: EvalTrendEntry['features'] = {}
  for (const suite of report.suites) {
    features[suite.feature] = { passed: suite.passed, metrics: suite.metrics }
  }
  for (const feature of report.missing) {
    features[feature] = { passed: false, metrics: {} }
  }
  const entry: EvalTrendEntry = {
    release: opts.release,
    recordedAt: opts.now,
    overallPassed: report.overallPassed,
    features,
  }
  const entries = [...ledger.entries, entry].slice(-TREND_LEDGER_CAP)
  return { ...ledger, entries }
}

export interface EvalTrends {
  features: ReadonlyArray<{
    feature: AiFeatureId
    releases: string[]
    passSeries: boolean[]
    lastMetrics: EvalRunMetrics
  }>
  /** Features passing in the previous entry and failing in the latest. */
  regressions: string[]
}

/** Derive the per-feature series and the honest regression list. */
export function deriveEvalTrends(ledger: EvalTrendLedgerV1): EvalTrends {
  const features: Array<EvalTrends['features'][number]> = []
  const regressions: string[] = []
  for (const spec of AI_EVAL_CATALOG) {
    const releases: string[] = []
    const passSeries: boolean[] = []
    let lastMetrics: EvalRunMetrics = {}
    for (const entry of ledger.entries) {
      const point = entry.features[spec.feature]
      releases.push(entry.release)
      passSeries.push(point?.passed ?? false)
      if (point !== undefined && Object.keys(point.metrics).length > 0) lastMetrics = point.metrics
    }
    features.push({ feature: spec.feature, releases, passSeries, lastMetrics })
    if (passSeries.length >= 2) {
      const prev = passSeries[passSeries.length - 2] as boolean
      const last = passSeries[passSeries.length - 1] as boolean
      if (prev && !last) regressions.push(spec.feature)
    }
  }
  return { features, regressions }
}

// ---------------------------------------------------------------------------
// The published report ("Reports published per release.")
// ---------------------------------------------------------------------------

function fmtMetricValue(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toFixed(4))) : '—'
}

/**
 * Render the release report: byte-deterministic (no timestamps, sorted
 * metric keys — the M51 repair-accuracy precedent), so the committed
 * `docs/eval-report.md` changes only when the corpora or the engines do.
 */
export function renderEvalReportMarkdown(report: EvalHarnessReport): string {
  const lines: string[] = []
  lines.push('# Evaluation harness report')
  lines.push('')
  lines.push('Generated by `pnpm eval:report` from the M139 harness over the')
  lines.push('golden datasets (M110 titles, M115 PII, M117 grounding, M120')
  lines.push('security lint). Deterministic: no timestamps — the report changes')
  lines.push('only when a corpus or an engine does. The gate fails CI on any')
  lines.push('failed suite, missing coverage or licensing gap.')
  lines.push('')
  lines.push('## Summary')
  lines.push('')
  lines.push('| Field | Value |')
  lines.push('|---|---|')
  lines.push('| Schema | ' + report.schema + ' |')
  lines.push('| Seed | ' + String(report.seed) + ' |')
  lines.push('| Overall | ' + (report.overallPassed ? 'PASS' : 'FAIL') + ' |')
  lines.push(
    '| Missing coverage | ' +
      (report.missing.length === 0 ? 'none' : report.missing.join(', ')) +
      ' |'
  )
  lines.push(
    '| Licensing gaps | ' +
      (report.datasetGaps.length === 0 ? 'none' : report.datasetGaps.join(', ')) +
      ' |'
  )
  lines.push('')
  lines.push('## Suites')
  lines.push('')
  for (const suite of report.suites) {
    lines.push(
      '### ' +
        suite.feature +
        ' — ' +
        suite.evalId +
        ' (' +
        suite.milestone +
        ', seed ' +
        String(suite.seed) +
        ', ' +
        String(suite.repetitions) +
        ' reps)'
    )
    lines.push('')
    lines.push('| Metric | Measured |')
    lines.push('|---|---|')
    for (const key of Object.keys(suite.metrics).sort()) {
      lines.push('| ' + key + ' | ' + fmtMetricValue(suite.metrics[key] as number) + ' |')
    }
    lines.push('')
    lines.push('| Gate | Op | Threshold | Measured | Verdict |')
    lines.push('|---|---|---|---|---|')
    for (const gate of suite.gates) {
      lines.push(
        '| ' +
          gate.metric +
          ' | ' +
          gate.op +
          ' | ' +
          fmtMetricValue(gate.threshold) +
          ' | ' +
          fmtMetricValue(gate.value) +
          ' | ' +
          (gate.pass ? 'PASS' : 'FAIL') +
          ' |'
      )
    }
    lines.push('')
    lines.push('Suite verdict: ' + (suite.passed ? 'PASS' : 'FAIL'))
    lines.push('')
  }
  return lines.join('\n')
}
