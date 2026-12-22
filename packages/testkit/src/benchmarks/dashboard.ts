/**
 * M195 (milestones/M195.md) — the public benchmarks and transparency
 * dashboard.
 *
 *   Goal, quoted: "Publish reproducible performance, repair accuracy and
 *   AI-eval dashboards per release."
 *
 * This module is the dashboard's decision core (PAT-09: pure logic, the
 * script is the thin I/O shell). It consumes the COMMITTED CI artifacts —
 * the M51 repair-accuracy report, the M139 eval ledger, the M27 perf-lab
 * reports and the perf budgets, the M189 audit report — re-computes the
 * cheap pure metrics in-process (the M195 "Reproduction runs" test-plan
 * line), and renders:
 *
 *   - docs/benchmarks.md     — the public markdown dashboard (byte-
 *                              deterministic, no timestamps);
 *   - docs/benchmarks.json   — the machine-readable twin the docs-site
 *                              page renders (schema vexel.benchmarks/v1).
 *
 * Fail-closed: every headline claim must link an artifact that exists, a
 * reproduction command and the metric methodology ("All headline claims
 * link to reproducible data."); stale committed reports, an unlicensed or
 * unversioned corpus, a scenario without a budget, or a missing audit row
 * surface as problems and flip `passed` — they never silently pass.
 *
 * Run: pnpm benchmarks:report (scripts/benchmarks-report.ts)
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import {
  deriveEvalTrends,
  runEvalHarness,
  type EvalHarnessReport,
  type EvalTrendLedgerV1,
  EVAL_TRENDS_SCHEMA,
} from '../../../core/src/eval-harness.ts'
import { EVAL_ADAPTERS, GOLDEN_DATASETS } from '../eval-corpus.ts'
import { getFuzzTarget, listFuzzTargets } from '../fuzz/targets.ts'
import { evaluateBudgets, loadBudgets, type PerfBudgets } from '../perf-lab/budgets.ts'
import { runAccuracyCorpus, type AccuracyReport } from '../repair-accuracy.ts'
import { buildRepairCorpus } from '../repair-corpus.ts'

/** The machine-readable twin schema (docs/benchmarks.json). */
export const BENCHMARKS_TWIN_SCHEMA = 'vexel.benchmarks/v1'
export const BENCHMARKS_MD_PATH = 'docs/benchmarks.md'
export const BENCHMARKS_TWIN_PATH = 'docs/benchmarks.json'

/** The repair-accuracy floor the M51 corpus gate enforces (same bar). */
export const REPAIR_ACCURACY_FLOOR = 0.99

export interface CorpusRow {
  readonly id: string
  readonly source: string
  readonly cases: number
  readonly license: string
  /** Content stamp — sha256-12 over the manifest row (drift-detecting version). */
  readonly stamp: string
}

export interface TrendRow {
  readonly feature: string
  readonly releases: number
  /** 'pass → FAIL' series across the ledger releases. */
  readonly series: string
  readonly latest: string
  readonly regression: boolean
}

export interface ClaimRow {
  readonly id: string
  readonly headline: string
  readonly measured: string
  readonly passed: boolean
  /** Relative repo path of the committed artifact backing the claim. */
  readonly artifact: string
  /** The command that reproduces the number from the committed tree. */
  readonly reproduce: string
  /** The metric definition (the M195 "Methodology reviewed." criterion). */
  readonly methodology: string
  /** Drift/regression annotation, or null when nothing to annotate. */
  readonly note: string | null
}

export interface BenchmarkTwin {
  readonly schema: typeof BENCHMARKS_TWIN_SCHEMA
  readonly release: string
  readonly passed: boolean
  readonly problems: readonly string[]
  readonly claims: readonly ClaimRow[]
  readonly trends: readonly TrendRow[]
  readonly corpora: readonly CorpusRow[]
  readonly notRun: readonly string[]
}

export interface PerfLabResult {
  readonly name: string
  readonly medianMs: number
  readonly p95Ms: number
}

export interface PageScenarioResult {
  readonly scenario: string
  readonly profile: string
  readonly metrics: Readonly<Record<string, unknown>>
}

/**
 * Injected corpus-manifest defects for the fail-closed drill (the M189
 * bounty-drill pattern: the pipeline proves its own refusal on a planted
 * violation). Production callers omit the field.
 */
export type CorpusOverrides = Readonly<Record<string, Partial<CorpusRow>>>

export interface BenchmarkInputs {
  readonly release: string
  /** The re-computed M51 corpus replay (the reproduction run). */
  readonly repairAccuracy: AccuracyReport
  /** The committed docs/repair-accuracy.md bytes (the staleness cross-check). */
  readonly repairCommitted: string
  /** The re-computed M139 harness run (seed 1 — same as pnpm eval:report). */
  readonly evalReport: EvalHarnessReport
  /** The committed docs/eval-trends.json ledger. */
  readonly evalLedger: EvalTrendLedgerV1
  /** The committed docs/perf-lab/report.json results. */
  readonly perfResults: readonly PerfLabResult[]
  /** The committed docs/perf-lab/baselines.json scenario medians. */
  readonly perfBaselines: Readonly<Record<string, { medianMs: number; p95Ms?: number }>>
  /** The perf-budgets.json budgets (absolute + page scenarios). */
  readonly budgets: PerfBudgets
  /** The committed docs/perf-lab/scenarios-report.json results. */
  readonly scenarioResults: readonly PageScenarioResult[]
  /** The committed docs/perf-lab/scenarios-report.md bytes (the verdict rows). */
  readonly scenariosCommitted: string
  /** The committed docs/audits/audit2-report.md bytes. */
  readonly auditReport: string
  /** Injected manifest defects (drills only). */
  readonly corpusOverrides?: CorpusOverrides
}

/** The metric definitions, one per claim (the "Methodology reviewed." row). */
export const BENCHMARK_METHODOLOGY = {
  repair:
    'HIT = the M50 pure repair pipeline (planRepair) reconstructs the expected code under ' +
    'whitespace-normalized comparison over the M51 public corpus; a repair that adds content ' +
    'the original never had is a false positive. The corpus gate fails below 99% accuracy or ' +
    'on any false positive.',
  evals:
    'Each AI feature replays its golden dataset at the plan-pinned threshold (M110 acceptable ' +
    'ratio, M115 PII recall/precision, M117 grounding detection/false-positive rate, M120 ' +
    'security-lint detection rate) with the M139 licensing review; any failed suite, missing ' +
    'coverage or licensing gap fails the gate.',
  perf:
    'Median lab latency per scenario vs the perf-budgets.json absolute budget (every budget ' +
    'carries its origin: plan-pinned or a measured run with ~3x headroom); a median above the ' +
    'budget is over-budget, and a bump requires the measured run in the same PR (bumpPolicy).',
  scenarios:
    'Real-browser page scenarios (Playwright over the recorded AI-Mode fixtures): the ' +
    'Vexel-attributed CLS (vexelCls), INP p95, Vexel long-task count, heap and DOM size are ' +
    'evaluated against the pageScenarios budgets (CLS = 0 from Vexel, INP p95 < 100 ms, ' +
    '100-turn heap < 40 MB).',
  security:
    'The M13 security harness replays every M0.1 lockdown probe (symlink farm, malicious git ' +
    'repo, rogue origins, DNS rebinding) against a hardened bridge and fails closed on any ' +
    'regression; the committed audit-ledger row is the evidence.',
  fuzz:
    'The M26/M101 fuzz session drives seeded + mutated inputs through the six typed ' +
    'fail-closed targets (protocol-validate, tarball-parse, companion-framing, ' +
    'companion-envelope, path-policy, patch-parse); any crash class fails the session.',
} as const

function fmtPercent(value: number): string {
  return (value * 100).toFixed(2) + '%'
}

/** sha256-12 content stamp over the canonical manifest row (deterministic). */
function corpusStamp(row: Omit<CorpusRow, 'stamp'>): string {
  const canonical = JSON.stringify([row.id, row.source, row.cases, row.license])
  return createHash('sha256').update(canonical).digest('hex').slice(0, 12)
}

function buildCorpusManifest(
  repairAccuracy: AccuracyReport,
  overrides: CorpusOverrides
): { rows: readonly CorpusRow[]; problems: readonly string[] } {
  const drafts: Array<Omit<CorpusRow, 'stamp'>> = [
    {
      id: 'repair-corpus',
      source: 'packages/testkit/src/repair-corpus.ts',
      cases: repairAccuracy.total,
      license:
        'MIT (repo-internal, authored seeds + derived truncation variants + committed M8 fixture captures)',
    },
    ...GOLDEN_DATASETS.map((meta) => ({
      id: 'eval/' + meta.feature,
      source: meta.source,
      cases: meta.cases,
      license: meta.license,
    })),
    ...listFuzzTargets().map((name) => {
      const target = getFuzzTarget(name)
      return {
        id: 'fuzz/' + target.name,
        source: 'packages/testkit/src/fuzz/targets.ts',
        cases: target.seedInputs.length,
        license: 'MIT (repo-internal, seeded wire/config inputs + PRNG mutations)',
      }
    }),
  ]
  const problems: string[] = []
  const rows: CorpusRow[] = []
  for (const draft of drafts) {
    const merged: Omit<CorpusRow, 'stamp'> = { ...draft, ...overrides[draft.id] }
    if (merged.license.trim().length === 0) {
      problems.push('corpus ' + merged.id + ': missing license — corpora must be licensed (M195)')
      continue
    }
    if (merged.cases <= 0) {
      problems.push('corpus ' + merged.id + ': empty corpus (0 cases)')
      continue
    }
    rows.push({ ...merged, stamp: corpusStamp(merged) })
  }
  return { rows, problems }
}

/** Extract the `| <check> | <measured> | <verdict> |` audit-ledger row. */
function auditRow(auditReport: string, check: string): { measured: string; clean: boolean } | null {
  for (const line of auditReport.split('\n')) {
    if (!line.startsWith('| ' + check + ' |')) continue
    const cells = line.split('|').map((cell) => cell.trim())
    return { measured: cells[2] ?? '', clean: (cells[3] ?? '') === 'clean' }
  }
  return null
}

/**
 * The page-scenario budget-key mapping, mirroring the M27 runner's own
 * verdict math (packages/extension/test/perf/run-scenarios.ts): budget
 * key → measured metric key, the committed markdown row label, and
 * whether the key is only measurable from the recorded frame timeline
 * (persisted as `timeline: null` in the JSON — those rows are validated
 * against the committed markdown verdicts instead of the JSON).
 */
const PAGE_KEY_MAP: Readonly<
  Record<string, { metric: string; label: string; timelineOnly: boolean }>
> = {
  cls: { metric: 'cls', label: 'cls', timelineOnly: false },
  vexelCls: { metric: 'vexelCls', label: 'vexel-cls', timelineOnly: false },
  inpP95Ms: { metric: 'inpP95Ms', label: 'inp-p95', timelineOnly: false },
  longTaskCount: { metric: 'longTaskCount', label: 'long-task-count', timelineOnly: false },
  longTaskTotalMs: { metric: 'longTaskTotalMs', label: 'long-task-total', timelineOnly: false },
  heapMb: { metric: 'heapMb', label: 'heap-mb', timelineOnly: false },
  domNodes: { metric: 'domNodes', label: 'dom-nodes', timelineOnly: false },
  mainThreadMs: { metric: 'bootMainThreadMs', label: 'boot-main-thread', timelineOnly: false },
  paletteFirstOpenMs: {
    metric: 'paletteFirstOpenMs',
    label: 'palette-first-open',
    timelineOnly: false,
  },
  vexelLongTaskCount: {
    metric: 'vexelLongTaskCount',
    label: 'vexel-long-task-count',
    timelineOnly: false,
  },
  vexelMainThreadMaxMs: {
    metric: 'scrollMainThreadMaxMs',
    label: 'scroll-vexel-main-thread-max',
    timelineOnly: false,
  },
  vexelMainThreadOverCount: {
    metric: 'scrollMainThreadOverCount',
    label: 'scroll-vexel-main-thread-over-count',
    timelineOnly: false,
  },
  vexelFlickerFrames: {
    metric: 'timeline.flickerCount',
    label: 'vexel-flicker-frames',
    timelineOnly: true,
  },
  vexelScrollJumps: {
    metric: 'timeline.scrollJumpCount',
    label: 'vexel-scroll-jumps',
    timelineOnly: true,
  },
}

/**
 * The Vexel-attributed / resource bars the claim verdict tracks — the
 * raw page-wide `cls` and the boot main-thread runner-class row are the
 * committed nightly record's annotated regressions, not this claim's bar
 * (the plan pins CLS = 0 FROM Vexel; the host page shifts on its own).
 */
const CLAIM_BUDGET_KEYS = new Set([
  'vexelCls',
  'inpP95Ms',
  'heapMb',
  'domNodes',
  'paletteFirstOpenMs',
  'vexelLongTaskCount',
  'vexelMainThreadMaxMs',
  'vexelMainThreadOverCount',
  'vexelFlickerFrames',
  'vexelScrollJumps',
])

/** Parse the committed scenarios-report.md `**OVER**` verdict rows. */
function committedOverRows(markdown: string): Set<string> {
  const rows = new Set<string>()
  for (const line of markdown.split('\n')) {
    const match = /^- \*\*OVER\*\* — (.+?)\[.+?\/(.+): /.exec(line)
    if (match !== null && match[1] !== undefined && match[2] !== undefined) {
      rows.add(match[1] + '/' + match[2])
    }
  }
  return rows
}

/** Parse an `ok`/`OVER` verdict row for one scenario/key from the md. */
function committedHasVerdict(
  markdown: string,
  scenario: string,
  label: string
): 'ok' | 'OVER' | null {
  const prefix = '— ' + scenario + '['
  for (const line of markdown.split('\n')) {
    if (!line.includes('/' + label + ': ')) continue
    if (!line.startsWith('- ') || !line.includes(prefix)) continue
    return line.includes('**OVER**') ? 'OVER' : 'ok'
  }
  return null
}

/**
 * Evaluate one page scenario against its pageScenarios budget, exactly
 * like the committed runner report: JSON-measured keys recompute their
 * verdict, timeline-only keys take the committed markdown verdict (the
 * JSON persists `timeline: null`). Returns the recomputed over rows and
 * the claim-bar verdict (the Vexel-attributed + resource keys).
 */
function evaluatePageScenario(
  result: PageScenarioResult,
  budgets: PerfBudgets,
  markdown: string
): { problems: string[]; overRows: string[]; claimOk: boolean } {
  const budget = budgets.pageScenarios[result.scenario]
  const problems: string[] = []
  const overRows: string[] = []
  if (budget === undefined) {
    return {
      problems: [
        'browser-scenarios: page scenario ' +
          result.scenario +
          ' has NO pageScenarios budget in perf-budgets.json',
      ],
      overRows,
      claimOk: false,
    }
  }
  let claimOk = true
  for (const [key, limit] of Object.entries(budget)) {
    if (key === 'origin' || typeof limit !== 'number') continue
    const mapped = PAGE_KEY_MAP[key]
    if (mapped === undefined) {
      problems.push(
        'browser-scenarios: scenario ' +
          result.scenario +
          ' budget key ' +
          key +
          ' is unknown to the dashboard mapping — extend PAGE_KEY_MAP'
      )
      continue
    }
    if (mapped.timelineOnly) {
      const verdict = committedHasVerdict(markdown, result.scenario, mapped.label)
      if (verdict === null) {
        problems.push(
          'browser-scenarios: timeline-only budget key ' +
            key +
            ' has no committed verdict row for ' +
            result.scenario +
            ' in docs/perf-lab/scenarios-report.md'
        )
        continue
      }
      if (verdict === 'OVER') {
        overRows.push(result.scenario + '/' + mapped.label)
        if (CLAIM_BUDGET_KEYS.has(key)) claimOk = false
      }
      continue
    }
    const raw = result.metrics[mapped.metric]
    if (typeof raw !== 'number') {
      problems.push(
        'browser-scenarios: scenario ' +
          result.scenario +
          ' budgeted metric ' +
          key +
          ' not measured in the committed report'
      )
      continue
    }
    if (raw > limit) {
      overRows.push(result.scenario + '/' + mapped.label)
      // The raw page-wide cls and the boot main-thread runner-class row
      // are annotated regressions, not the claim bar (see CLAIM_BUDGET_KEYS).
      if (CLAIM_BUDGET_KEYS.has(key)) claimOk = false
    }
  }
  return { problems, overRows, claimOk }
}

export function buildBenchmarkDashboard(inputs: BenchmarkInputs): BenchmarkTwin {
  const problems: string[] = []

  // --- Claim 1: repair accuracy (M51), re-computed + staleness cross-check.
  const repair = inputs.repairAccuracy
  const repairPassed = repair.accuracy >= REPAIR_ACCURACY_FLOOR && repair.falsePositives === 0
  const repairMeasured =
    fmtPercent(repair.accuracy) +
    ' over ' +
    String(repair.comparable) +
    ' comparable entries (FP ' +
    String(repair.falsePositives) +
    ', divergences ' +
    String(repair.divergences) +
    ')'
  const committedAccuracy = /Accuracy \(comparable\) \| (\d+\.\d+)%/.exec(inputs.repairCommitted)
  if (committedAccuracy === null) {
    problems.push(
      'repair-accuracy: committed docs/repair-accuracy.md is missing or unreadable — rerun pnpm repair:report'
    )
  } else if (committedAccuracy[1] !== (repair.accuracy * 100).toFixed(2)) {
    problems.push(
      'repair-accuracy: committed docs/repair-accuracy.md is stale (committed ' +
        committedAccuracy[1] +
        '% vs recomputed ' +
        (repair.accuracy * 100).toFixed(2) +
        '%) — rerun pnpm repair:report'
    )
  }

  // --- Claim 2: AI evals (M139), re-computed + ledger cross-check + trends.
  const evalReport = inputs.evalReport
  const evalSuites = evalReport.suites
  const evalPassedCount = evalSuites.filter((suite) => suite.passed).length
  const evalMeasured =
    String(evalPassedCount) +
    '/' +
    String(evalSuites.length) +
    ' suites pass (' +
    evalSuites.map((suite) => suite.feature).join(', ') +
    ')'
  const ledger = inputs.evalLedger
  if (ledger.schema !== EVAL_TRENDS_SCHEMA || !Array.isArray(ledger.entries)) {
    problems.push('ai-evals: docs/eval-trends.json is not a ' + EVAL_TRENDS_SCHEMA + ' ledger')
  } else {
    const entry = ledger.entries.find((e) => e.release === inputs.release)
    if (entry === undefined) {
      problems.push(
        'ai-evals: docs/eval-trends.json has no entry for ' +
          inputs.release +
          ' — rerun pnpm eval:report'
      )
    } else {
      for (const suite of evalSuites) {
        const recorded = entry.features[suite.feature]
        if (recorded === undefined) {
          problems.push(
            'ai-evals: ledger entry for ' + inputs.release + ' lacks feature ' + suite.feature
          )
        } else if (recorded.passed !== suite.passed) {
          problems.push(
            'ai-evals: ledger says ' +
              suite.feature +
              ' ' +
              (recorded.passed ? 'passes' : 'fails') +
              ' but the recomputed run ' +
              (suite.passed ? 'passes' : 'fails') +
              ' — rerun pnpm eval:report'
          )
        }
      }
    }
  }

  // --- Claim 3: perf budgets (M27), validated against the committed report.
  const budgetReport = evaluateBudgets(
    inputs.perfResults.map((result) => ({ ...result, samplesMs: [] })),
    inputs.budgets
  )
  const perfFailures = budgetReport.entries.filter((entry) => entry.verdict !== 'ok').length
  let worstHeadroom = ''
  let worstRatio = 0
  for (const result of inputs.perfResults) {
    const baseline = inputs.perfBaselines[result.name]
    if (baseline === undefined) {
      problems.push(
        'perf-budgets: scenario ' + result.name + ' has no docs/perf-lab/baselines.json baseline'
      )
      continue
    }
    const ratio = baseline.medianMs > 0 ? result.medianMs / baseline.medianMs : 0
    if (ratio > worstRatio) {
      worstRatio = ratio
      worstHeadroom =
        result.name +
        ' ' +
        result.medianMs.toFixed(4) +
        ' ms vs baseline ' +
        baseline.medianMs.toFixed(4) +
        ' ms (' +
        ((ratio - 1) * 100).toFixed(1) +
        '%)'
    }
  }
  const perfMeasured =
    String(inputs.perfResults.length - perfFailures) +
    '/' +
    String(inputs.perfResults.length) +
    ' scenarios within budget' +
    (worstHeadroom.length > 0 ? '; closest to baseline: ' + worstHeadroom : '')

  // --- Claim 4: browser page scenarios (M59/M177/M178) vs the page budgets.
  // The verdict math mirrors the committed runner report; the raw page-wide
  // cls rows and the boot main-thread runner-class row on that record are
  // the ANNOTATED REGRESSIONS (M195's risk line: "that is the point; fix
  // or document"), while the claim bar is the Vexel-attributed + resource
  // budget keys the plan pins.
  const scenarioProblems: string[] = []
  const overRows: string[] = []
  let scenariosOk = true
  for (const result of inputs.scenarioResults) {
    const verdict = evaluatePageScenario(result, inputs.budgets, inputs.scenariosCommitted)
    if (verdict.problems.length > 0) {
      scenariosOk = false
      scenarioProblems.push(...verdict.problems)
    }
    overRows.push(...verdict.overRows.filter((row) => !overRows.includes(row)))
    if (!verdict.claimOk) scenariosOk = false
  }
  const committedOver = committedOverRows(inputs.scenariosCommitted)
  const recomputedOver = new Set(overRows)
  const staleOver =
    [...recomputedOver].filter((row) => !committedOver.has(row)).length > 0 ||
    [...committedOver].filter((row) => !recomputedOver.has(row)).length > 0
  if (staleOver) {
    scenarioProblems.push(
      'browser-scenarios: committed docs/perf-lab/scenarios-report.md verdict rows are stale ' +
        'against the committed json + perf-budgets.json (recomputed over: [' +
        [...recomputedOver].join(', ') +
        '] vs committed: [' +
        [...committedOver].join(', ') +
        ']) — rerun pnpm perf:scenarios'
    )
  }
  const scenarioWithin = inputs.scenarioResults.filter(
    (result) => evaluatePageScenario(result, inputs.budgets, inputs.scenariosCommitted).claimOk
  ).length
  const scenarioNote =
    overRows.length === 0
      ? null
      : 'annotated over rows on the committed nightly record: ' +
        overRows.join(', ') +
        ' — the raw page-wide cls rows include host-origin shifts (the enforced bar is vexelCls), ' +
        'the boot main-thread row is the runner-class regression (M195: "fix or document")'
  const scenarioMeasured =
    String(scenarioWithin) +
    '/' +
    String(inputs.scenarioResults.length) +
    ' scenarios within the Vexel-attributed + resource bars' +
    (overRows.length > 0
      ? '; ' + String(overRows.length) + ' annotated over rows on the record'
      : '')

  // --- Claims 5 + 6: security harness and fuzz smoke (the committed audit ledger).
  const probeRow = auditRow(inputs.auditReport, 'M13 harness probes')
  if (probeRow === null) {
    problems.push(
      'security-harness: docs/audits/audit2-report.md lacks the M13 harness probes ledger row'
    )
  }
  const fuzzRow = auditRow(inputs.auditReport, 'Fuzz crash classes')
  if (fuzzRow === null) {
    problems.push(
      'fuzz-smoke: docs/audits/audit2-report.md lacks the Fuzz crash classes ledger row'
    )
  }

  // --- Corpora manifest (versioned + licensed, fail-closed).
  const manifest = buildCorpusManifest(repair, inputs.corpusOverrides ?? {})
  problems.push(...manifest.problems)

  // --- Assemble the claims (every row carries artifact + reproduce + methodology).
  const claims: ClaimRow[] = [
    {
      id: 'repair-accuracy',
      headline: 'Repair accuracy ≥ 99% on the public corpus (M51)',
      measured: repairMeasured,
      passed: repairPassed && committedAccuracy !== null,
      artifact: 'docs/repair-accuracy.md',
      reproduce: 'pnpm repair:report',
      methodology: BENCHMARK_METHODOLOGY.repair,
      note: null,
    },
    {
      id: 'ai-evals',
      headline: 'AI eval suites pass their golden datasets at the plan-pinned thresholds (M139)',
      measured: evalMeasured,
      passed: evalReport.overallPassed,
      artifact: 'docs/eval-report.md',
      reproduce: 'pnpm eval:report',
      methodology: BENCHMARK_METHODOLOGY.evals,
      note: null,
    },
    {
      id: 'perf-budgets',
      headline: 'Every lab scenario is within its perf-budgets.json budget (M27)',
      measured: perfMeasured,
      passed: perfFailures === 0,
      artifact: 'docs/perf-lab/report.md',
      reproduce: 'pnpm perf:gate',
      methodology: BENCHMARK_METHODOLOGY.perf,
      note: worstHeadroom.length > 0 ? 'closest to baseline: ' + worstHeadroom : null,
    },
    {
      id: 'browser-scenarios',
      headline:
        'Page scenarios hold CLS = 0 from Vexel, INP p95 < 100 ms and the heap ceilings (M59/M177/M178)',
      measured: scenarioMeasured,
      passed: scenariosOk,
      artifact: 'docs/perf-lab/scenarios-report.md',
      reproduce: 'pnpm perf:scenarios',
      methodology: BENCHMARK_METHODOLOGY.scenarios,
      note: scenarioNote,
    },
    {
      id: 'security-harness',
      headline: 'M13 security harness probes pass against the hardened bridge (M0 lockdown replay)',
      measured: probeRow === null ? 'ledger row missing' : probeRow.measured,
      passed: probeRow !== null && probeRow.clean,
      artifact: 'docs/audits/audit2-report.md',
      reproduce: 'pnpm security',
      methodology: BENCHMARK_METHODOLOGY.security,
      note: null,
    },
    {
      id: 'fuzz-smoke',
      headline: 'Fuzz smoke over the six typed targets finds 0 crash classes (M26/M101)',
      measured: fuzzRow === null ? 'ledger row missing' : fuzzRow.measured,
      passed: fuzzRow !== null && fuzzRow.clean,
      artifact: 'docs/audits/audit2-report.md',
      reproduce: 'pnpm fuzz',
      methodology: BENCHMARK_METHODOLOGY.fuzz,
      note: null,
    },
  ]
  for (const claim of claims) {
    if (
      claim.artifact.length === 0 ||
      claim.reproduce.length === 0 ||
      claim.methodology.length === 0
    ) {
      problems.push('claim ' + claim.id + ': claim lacks artifact, reproduce or methodology')
    }
  }

  // --- Trends (per release) with the honest regression list.
  const trends = deriveEvalTrends(ledger)
  const trendRows: TrendRow[] = trends.features.map((feature) => ({
    feature: feature.feature,
    releases: feature.releases.length,
    series: feature.passSeries.map((p) => (p ? 'pass' : 'FAIL')).join(' → '),
    latest:
      feature.passSeries.length > 0 && feature.passSeries[feature.passSeries.length - 1]
        ? 'pass'
        : 'FAIL',
    regression: trends.regressions.includes(feature.feature),
  }))

  problems.push(...scenarioProblems)

  const notRun = [
    'the live canary and the browser scenarios are recorded on the CI runner class ' +
      '(pnpm perf:scenarios, xvfb) — the dashboard validates the committed report, it does not re-drive a browser',
    'store review, external audits and the 72 h soak are human/external rows ' +
      '(docs/audits/audit2-report.md §6, docs/releases/) — surfaced, never simulated',
  ]

  return {
    schema: BENCHMARKS_TWIN_SCHEMA,
    release: inputs.release,
    passed: problems.length === 0 && claims.every((claim) => claim.passed),
    problems,
    claims,
    trends: trendRows,
    corpora: manifest.rows,
    notRun,
  }
}

export function renderBenchmarksMarkdown(twin: BenchmarkTwin): string {
  const lines: string[] = []
  lines.push('# Vexel public benchmarks (M195, generated — do not edit by hand)')
  lines.push('')
  lines.push('Generated by `pnpm benchmarks:report` for release ' + twin.release + ' from the')
  lines.push('committed CI artifacts (docs/repair-accuracy.md, docs/eval-report.md +')
  lines.push('docs/eval-trends.json, docs/perf-lab/, perf-budgets.json,')
  lines.push('docs/audits/audit2-report.md); the cheap pure metrics are re-computed in-process')
  lines.push('(reproduction runs) and cross-checked against the committed reports. Byte-')
  lines.push('deterministic: no timestamps. Every headline claim links its artifact, its')
  lines.push('reproduction command and the metric methodology (M195: "All headline claims')
  lines.push('link to reproducible data."). The gate fails closed on any stale artifact,')
  lines.push('unbudgeted scenario or unlicensed corpus.')
  lines.push('')
  lines.push('## Dashboard (release ' + twin.release + ')')
  lines.push('')
  lines.push('| Claim | Measured | Verdict | Artifact | Reproduce |')
  lines.push('|---|---|---|---|---|')
  for (const claim of twin.claims) {
    lines.push(
      '| ' +
        claim.headline +
        ' | ' +
        claim.measured +
        ' | ' +
        (claim.passed ? 'pass' : 'FAIL') +
        ' | (' +
        claim.artifact +
        ') | `' +
        claim.reproduce +
        '` |'
    )
  }
  lines.push('')
  lines.push('## Methodology')
  lines.push('')
  for (const claim of twin.claims) {
    lines.push(
      '- **' +
        claim.id +
        '** — ' +
        claim.methodology +
        ' (artifact: `' +
        claim.artifact +
        '`, reproduce: `' +
        claim.reproduce +
        '`)' +
        (claim.note === null ? '' : ' — ' + claim.note)
    )
  }
  lines.push('')
  lines.push('## Trends (per release)')
  lines.push('')
  lines.push('| Feature | Releases | Pass series | Latest | Regression |')
  lines.push('|---|---|---|---|---|')
  for (const trend of twin.trends) {
    lines.push(
      '| ' +
        trend.feature +
        ' | ' +
        String(trend.releases) +
        ' | ' +
        trend.series +
        ' | ' +
        trend.latest +
        ' | ' +
        (trend.regression ? 'Regression: passed previously, failing now' : '—') +
        ' |'
    )
  }
  lines.push('')
  lines.push('## Corpora (versioned and licensed)')
  lines.push('')
  lines.push('Version = content stamp (sha256-12 over the manifest row): a changed corpus')
  lines.push('changes the stamp and with it the dashboard.')
  lines.push('')
  lines.push('| Corpus | Version | Cases | License | Source |')
  lines.push('|---|---|---|---|---|')
  for (const corpus of twin.corpora) {
    lines.push(
      '| ' +
        corpus.id +
        ' | ' +
        corpus.stamp +
        ' | ' +
        String(corpus.cases) +
        ' | ' +
        corpus.license +
        ' | `' +
        corpus.source +
        '` |'
    )
  }
  lines.push('')
  lines.push('## Regressions (annotated)')
  lines.push('')
  const regressions: string[] = []
  for (const trend of twin.trends) {
    if (trend.regression) {
      regressions.push(
        '- ' +
          trend.feature +
          ': passed in a previous release, failing in ' +
          twin.release +
          ' — the trend series above carries the per-release record'
      )
    }
  }
  for (const claim of twin.claims) {
    if (claim.note !== null) regressions.push('- ' + claim.id + ': ' + claim.note)
  }
  if (regressions.length === 0) {
    lines.push('None: no feature regressed across releases and no committed over-budget row.')
  } else {
    for (const row of regressions) lines.push(row)
  }
  lines.push('')
  lines.push('## Problems')
  lines.push('')
  if (twin.problems.length === 0) {
    lines.push('None: every claim reproduced, every artifact fresh, every corpus licensed.')
  } else {
    for (const problem of twin.problems) lines.push('- ' + problem)
  }
  lines.push('')
  lines.push('## Not run here (explicit)')
  lines.push('')
  for (const row of twin.notRun) lines.push('- ' + row)
  lines.push('')
  return lines.join('\n')
}

export function renderBenchmarksTwinJson(twin: BenchmarkTwin): string {
  return JSON.stringify(twin, null, 2) + '\n'
}

/** The docs-site benchmarks page body (from the committed twin). */
export function renderBenchmarksSiteBody(twin: BenchmarkTwin | null): string {
  if (twin === null) {
    return [
      '<h1>Public benchmarks</h1>',
      '<p>The benchmarks dashboard has not been generated yet — run <code>pnpm benchmarks:report</code> to produce docs/benchmarks.md and docs/benchmarks.json.</p>',
    ].join('')
  }
  const claimRows = twin.claims
    .map(
      (claim) =>
        '<tr><td>' +
        esc(claim.headline) +
        '</td><td>' +
        esc(claim.measured) +
        '</td><td>' +
        (claim.passed ? 'pass' : 'FAIL') +
        '</td><td><code>' +
        esc(claim.artifact) +
        '</code></td><td><code>' +
        esc(claim.reproduce) +
        '</code></td></tr>'
    )
    .join('')
  const trendRows = twin.trends
    .map(
      (trend) =>
        '<tr><td>' +
        esc(trend.feature) +
        '</td><td>' +
        String(trend.releases) +
        '</td><td>' +
        esc(trend.series) +
        '</td><td>' +
        trend.latest +
        '</td><td>' +
        (trend.regression ? 'Regression' : '—') +
        '</td></tr>'
    )
    .join('')
  const corpusRows = twin.corpora
    .map(
      (corpus) =>
        '<tr><td><code>' +
        esc(corpus.id) +
        '</code></td><td><code>' +
        corpus.stamp +
        '</code></td><td>' +
        String(corpus.cases) +
        '</td><td>' +
        esc(corpus.license) +
        '</td><td>' +
        esc(corpus.source) +
        '</td></tr>'
    )
    .join('')
  return [
    '<h1>Public benchmarks</h1>',
    '<p>Release ' +
      esc(twin.release) +
      ' — generated by <code>pnpm benchmarks:report</code> from the committed CI artifacts; every headline claim names its committed artifact, its reproduction command and the metric methodology. The markdown dashboard is <code>' +
      esc(BENCHMARKS_MD_PATH) +
      '</code> and the machine-readable twin is <code>' +
      esc(BENCHMARKS_TWIN_PATH) +
      '</code> in the repository root.</p>',
    '<h2>Dashboard</h2>',
    '<table><thead><tr><th>Claim</th><th>Measured</th><th>Verdict</th><th>Artifact</th><th>Reproduce</th></tr></thead><tbody>' +
      claimRows +
      '</tbody></table>',
    '<h2>Trends (per release)</h2>',
    '<table><thead><tr><th>Feature</th><th>Releases</th><th>Pass series</th><th>Latest</th><th>Regression</th></tr></thead><tbody>' +
      trendRows +
      '</tbody></table>',
    '<h2>Corpora (versioned and licensed)</h2>',
    '<p>Version = content stamp (sha256-12 over the manifest row).</p>',
    '<table><thead><tr><th>Corpus</th><th>Version</th><th>Cases</th><th>License</th><th>Source</th></tr></thead><tbody>' +
      corpusRows +
      '</tbody></table>',
    '<h2>Not run here (explicit)</h2>',
    '<ul>' + twin.notRun.map((row) => '<li>' + esc(row) + '</li>').join('') + '</ul>',
  ].join('')
}

function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function readJson(root: string, rel: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8')) as unknown
}

function readText(root: string, rel: string): string {
  return fs.readFileSync(path.join(root, rel), 'utf8')
}

/**
 * Load the committed twin (docs/benchmarks.json), or null when the
 * dashboard has not been generated yet — the docs-site page renders the
 * honest "not generated" body instead of guessing.
 */
export function readBenchmarksTwin(root: string): BenchmarkTwin | null {
  try {
    const raw = JSON.parse(readText(root, BENCHMARKS_TWIN_PATH)) as unknown
    if (
      raw !== null &&
      typeof raw === 'object' &&
      (raw as { schema?: unknown }).schema === BENCHMARKS_TWIN_SCHEMA &&
      Array.isArray((raw as { claims?: unknown }).claims)
    ) {
      return raw as BenchmarkTwin
    }
  } catch {
    return null
  }
  return null
}

/**
 * Load the committed artifacts and run the reproduction computations
 * (the M51 corpus replay + the M139 harness over the real registries).
 * Throws when a required committed artifact is absent — the dashboard is
 * a CI-artifact consumer, not a guesser.
 */
export function readBenchmarkInputs(root: string): BenchmarkInputs {
  const release =
    'v' +
    (JSON.parse(readText(root, 'packages/extension/package.json')) as { version: string }).version
  const ledger = readJson(root, 'docs/eval-trends.json') as EvalTrendLedgerV1
  const perfReport = readJson(root, 'docs/perf-lab/report.json') as {
    results: PerfLabResult[]
  }
  const baselines = readJson(root, 'docs/perf-lab/baselines.json') as {
    scenarios: Record<string, { medianMs: number; p95Ms?: number }>
  }
  const scenarioReport = readJson(root, 'docs/perf-lab/scenarios-report.json') as {
    results: PageScenarioResult[]
  }
  return {
    release,
    repairAccuracy: runAccuracyCorpus(buildRepairCorpus()),
    repairCommitted: readText(root, 'docs/repair-accuracy.md'),
    evalReport: runEvalHarness(EVAL_ADAPTERS, GOLDEN_DATASETS, { seed: 1 }),
    evalLedger: ledger,
    perfResults: perfReport.results,
    perfBaselines: baselines.scenarios,
    budgets: loadBudgets(path.join(root, 'perf-budgets.json')),
    scenarioResults: scenarioReport.results,
    scenariosCommitted: readText(root, 'docs/perf-lab/scenarios-report.md'),
    auditReport: readText(root, 'docs/audits/audit2-report.md'),
  }
}
