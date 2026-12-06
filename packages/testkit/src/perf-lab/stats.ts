/**
 * M27 (milestones/M27.md) — pure verdict math for the performance lab.
 *
 * "Benchmark harness ... with stored baselines and noise-aware thresholds."
 * Everything here is a pure function of the samples so the gate is unit-
 * testable and deterministic: the M27 acceptance "PR that regresses a
 * budget by > 10% fails with a readable report" is decided by exactly this
 * arithmetic — median against a stored baseline with a tolerance widened by
 * the observed jitter (p95/median), floored at the plan's 10% and capped at
 * 25% so noisy scenarios cannot hide a regression and jittery ones cannot
 * false-fail.
 */

/** One measured lab scenario result. */
export interface Sample {
  readonly name: string
  /** Median across runs (ms). */
  readonly medianMs: number
  /** 95th percentile across runs (ms). */
  readonly p95Ms: number
  /** The per-run medians the two aggregates came from (ms). */
  readonly samplesMs: readonly number[]
}

/** Median of the samples (even counts interpolate the middle two). */
export function median(samples: readonly number[]): number {
  if (samples.length === 0) return 0
  const sorted = [...samples].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2
}

/** Linear-interpolation percentile over a SORTED array (`p` in [0,1] or [0,100]). */
export function percentile(sortedSamples: readonly number[], p: number): number {
  if (sortedSamples.length === 0) return 0
  if (sortedSamples.length === 1) return sortedSamples[0] as number
  const frac = p > 1 ? p / 100 : p
  if (frac < 0 || frac > 1) throw new Error('perf-lab/stats: percentile out of range')
  const idx = (sortedSamples.length - 1) * frac
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  if (lo === hi) return sortedSamples[lo] as number
  const t = idx - lo
  return (sortedSamples[lo] as number) * (1 - t) + (sortedSamples[hi] as number) * t
}

/**
 * Noise-aware tolerance (percent): the plan's 10% floor widened by half the
 * observed jitter (p95/median - 1), capped at 25%. A jittery scenario gets
 * a wider band; a stable one stays at 10%.
 */
export function noiseAwareTolerance(sample: Sample): number {
  if (sample.medianMs <= 0) return 10
  const jitterPct = (sample.p95Ms / sample.medianMs - 1) * 100
  return Math.min(25, Math.max(10, 10 + jitterPct / 2))
}

export type BudgetVerdict = 'ok' | 'regression' | 'improved'

export interface BaselineComparison {
  readonly name: string
  /** Percent change of the median vs the baseline (positive = slower). */
  readonly deltaPct: number
  /** The tolerance the verdict was decided against. */
  readonly tolerancePct: number
  readonly verdict: BudgetVerdict
  /** Human-readable one-liner for the gate report. */
  readonly readable: string
}

/** Compare a fresh sample against the stored baseline (M27 acceptance math). */
export function compareAgainstBaseline(
  current: Sample,
  baseline: Sample,
  opts?: { tolerancePct?: number; improvementPct?: number }
): BaselineComparison {
  const tolerancePct = opts?.tolerancePct ?? noiseAwareTolerance(current)
  const improvementPct = opts?.improvementPct ?? 10
  if (baseline.medianMs <= 0) {
    throw new Error('perf-lab/stats: baseline median must be positive')
  }
  const deltaPct = (current.medianMs / baseline.medianMs - 1) * 100
  const verdict: BudgetVerdict =
    deltaPct > tolerancePct ? 'regression' : deltaPct < -improvementPct ? 'improved' : 'ok'
  const readable =
    `${current.name}: median ${current.medianMs.toFixed(4)} ms vs baseline ` +
    `${baseline.medianMs.toFixed(4)} ms (${deltaPct >= 0 ? '+' : ''}${deltaPct.toFixed(1)}%, ` +
    `tolerance ${tolerancePct.toFixed(1)}%) — ${verdict}`
  return { name: current.name, deltaPct, tolerancePct, verdict, readable }
}
