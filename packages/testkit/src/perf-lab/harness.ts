/**
 * M27 (milestones/M27.md) — the tinybench measurement harness.
 *
 * "Benchmark harness (tinybench) for hot functions with stored baselines
 * and noise-aware thresholds." tinybench is the engine; the lab runs each
 * scenario R times (the plan's risk mitigation: "median of 5") and reduces
 * the per-run p50s into the Sample that the verdict math consumes. This is
 * what makes the noise-aware threshold meaningful: the p95/median jitter of
 * whole runs, not of individual ops.
 */
import { Bench } from 'tinybench'

import { median, percentile, type Sample } from './stats.ts'
import { SCENARIOS, listLabScenarios, type LabScenario } from './scenarios.ts'

export { listLabScenarios, SCENARIOS, type LabScenario } from './scenarios.ts'

export interface LabRunOptions {
  /** Scenario names to run (default: all registered). */
  scenarioNames?: readonly string[]
  /** Extra scenarios outside the registry (self-tests, ad-hoc measurement). */
  additionalScenarios?: readonly LabScenario[]
  /** Warm-up iterations inside tinybench before sampling. */
  warmupIterations?: number
  /** Minimum timed iterations per tinybench run (tinybench runs at least this many). */
  iterationsPerSample?: number
  /** Time budget per tinybench run in ms (tinybench runs until this elapses; default 30). */
  timeMsPerRun?: number
  /** Whole-run samples (the plan's median-of-5; default 5). */
  samples?: number
}

/** Run the micro lab and return one Sample per scenario (given order). */
export async function runMicroLab(options: LabRunOptions = {}): Promise<Sample[]> {
  const names = options.scenarioNames ?? listLabScenarios()
  const warmupIterations = options.warmupIterations ?? 50
  const iterationsPerSample = options.iterationsPerSample ?? 300
  // tinybench treats time: 0 as its 500 ms default and `iterations` as a
  // floor — so the per-run budget is an explicit small cap, keeping a full
  // 7-scenario × 5-sample lab in the low seconds.
  const timeMsPerRun = options.timeMsPerRun ?? 30
  const samples = options.samples ?? 5
  const extra = new Map<string, LabScenario>()
  for (const s of options.additionalScenarios ?? []) extra.set(s.name, s)
  const out: Sample[] = []
  for (const name of names) {
    const scenario = extra.get(name) ?? SCENARIOS[name]
    if (scenario === undefined) {
      throw new Error('perf-lab/harness: unknown scenario ' + name)
    }
    const runMedians: number[] = []
    for (let r = 0; r < samples; r++) {
      const bench = new Bench({
        iterations: iterationsPerSample,
        time: timeMsPerRun,
        warmupIterations,
      })
      bench.add(name, () => scenario.fn())
      await bench.run()
      const task = bench.tasks[0]
      const result = task?.result
      const state = result?.state
      if (state !== 'completed') {
        throw new Error(
          'perf-lab/harness: scenario ' + name + ' did not complete — ' + (state ?? 'no result')
        )
      }
      runMedians.push(result.latency.p50)
    }
    const sorted = [...runMedians].sort((a, b) => a - b)
    out.push({
      name,
      medianMs: median(runMedians),
      p95Ms: percentile(sorted, 0.95),
      samplesMs: runMedians,
    })
  }
  return out
}
