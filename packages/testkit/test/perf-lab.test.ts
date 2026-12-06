/**
 * M27 (milestones/M27.md, ROADMAP §5 P1: "Performance lab v1: benchmarks,
 * traces, budgets in CI") — acceptance criteria and test plan, quoted:
 *
 *   Acceptance: "PR that regresses a budget by > 10% fails with a readable
 *    report."
 *   Test plan: "Harness self-test with an injected slowdown."
 *   Test plan: "Determinism check across 10 runs."
 *   Scope: "Budgets file `perf-budgets.json` enforced in CI; changes require
 *    a justified bump."
 *
 * The verdict math (median, noise-aware tolerance, regression verdict) is
 * pure so these tests are deterministic; the injected slowdown uses a real
 * measured scenario, not a mock statistic.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  compareAgainstBaseline,
  median,
  noiseAwareTolerance,
  percentile,
} from '../src/perf-lab/stats.ts'
import { evaluateBudgets, loadBudgets } from '../src/perf-lab/budgets.ts'
import { runMicroLab, listLabScenarios } from '../src/perf-lab/harness.ts'
import { SCENARIOS, m27SelfTestScenarios } from '../src/perf-lab/scenarios.ts'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const BUDGETS_FILE = path.join(ROOT, 'perf-budgets.json')

describe('M27 perf-lab stats — the >10% regression verdict (M27 acceptance)', () => {
  it('harness self-test: an injected slowdown is caught as a regression', async () => {
    // Real measured scenario, then the same scenario with an injected ~60%
    // slowdown — the verdict math must flag it far beyond the noise band.
    const { slow, fast } = m27SelfTestScenarios()
    const fastResult = await runMicroLab({
      scenarioNames: [fast.name],
      additionalScenarios: [fast, slow],
      warmupIterations: 20,
      iterationsPerSample: 200,
      timeMsPerRun: 10,
      samples: 5,
    })
    const slowResult = await runMicroLab({
      scenarioNames: [slow.name],
      additionalScenarios: [fast, slow],
      warmupIterations: 20,
      iterationsPerSample: 200,
      timeMsPerRun: 10,
      samples: 5,
    })
    const baseline = fastResult[0]
    const current = slowResult[0]
    const verdict = compareAgainstBaseline(current, baseline)
    expect(verdict.verdict).toBe('regression')
    expect(verdict.deltaPct).toBeGreaterThan(10)
    // The injected slowdown is busy-work of ~0.05 ms per op — an order of
    // magnitude over the noise floor.
    expect(verdict.deltaPct).toBeGreaterThan(30)
  }, 30_000)

  it('a within-noise difference is not a regression (noise-aware tolerance)', () => {
    const baseline = { name: 'x', medianMs: 1, p95Ms: 1.05, samplesMs: [] }
    // +8% median with jitter (p95 12% over median) — inside the widened band.
    const current = { name: 'x', medianMs: 1.08, p95Ms: 1.21, samplesMs: [] }
    expect(compareAgainstBaseline(current, baseline).verdict).toBe('ok')
  })

  it('noise widens the tolerance; an extreme regression still fails it', () => {
    const jittery = noiseAwareTolerance({ name: 'jitter', medianMs: 1, p95Ms: 1.3, samplesMs: [] })
    const calm = noiseAwareTolerance({ name: 'calm', medianMs: 1, p95Ms: 1.01, samplesMs: [] })
    expect(jittery).toBeGreaterThan(calm)
    expect(jittery).toBeLessThanOrEqual(25)
    expect(calm).toBeGreaterThanOrEqual(10)
    const verdict = compareAgainstBaseline(
      { name: 'x', medianMs: 2, p95Ms: 2.1, samplesMs: [] },
      { name: 'x', medianMs: 1, p95Ms: 1.05, samplesMs: [] }
    )
    expect(verdict.verdict).toBe('regression')
  })

  it('determinism check across 10 runs: identical inputs → identical verdicts', () => {
    const baseline = { name: 'x', medianMs: 1, p95Ms: 1.02, samplesMs: [] }
    // Ten identical runs of the SAME input must produce byte-identical
    // verdicts (the M27 test plan's determinism check, on the pure math).
    const current = { name: 'x', medianMs: 1.02, p95Ms: 1.04, samplesMs: [] }
    let last: string | null = null
    for (let i = 0; i < 10; i++) {
      const serialized = JSON.stringify(compareAgainstBaseline(current, baseline))
      if (last !== null) expect(serialized).toBe(last)
      last = serialized
    }
    // The realistic jitter sweep stays inside the noise band across runs.
    for (const s of [0.98, 1.0, 1.01, 1.02, 1.03, 0.99, 1.01, 1.0, 1.02, 1.01]) {
      const verdict = compareAgainstBaseline(
        { name: 'x', medianMs: s, p95Ms: s * 1.02, samplesMs: [] },
        baseline
      )
      expect(verdict.verdict).toBe('ok')
    }
  })

  it('median and percentile math is order-stable', () => {
    const samples = [5, 1, 9, 3, 7]
    expect(median(samples)).toBe(5)
    expect(
      percentile(
        [...samples].sort((a, b) => a - b),
        95
      )
    ).toBeCloseTo(8.6, 1)
    expect(median([4])).toBe(4)
  })
})

describe('M27 perf-budgets.json — enforced in CI (M27 scope)', () => {
  it('exists at the repo root and covers every registered lab scenario', () => {
    expect(fs.existsSync(BUDGETS_FILE)).toBe(true)
    const budgets = loadBudgets(BUDGETS_FILE)
    for (const name of listLabScenarios()) {
      expect(budgets.scenarios[name], `perf-budgets.json must budget ${name}`).toBeDefined()
      expect(budgets.scenarios[name]?.medianMs).toBeGreaterThan(0)
    }
    // The plan's pinned numbers stay pinned (AGENTS.md / M2 / M11 / M23).
    expect(budgets.scenarios['protocol-validate-request']).toBeDefined()
    expect(budgets.scenarios['loader-url-gate']).toBeDefined()
    expect(budgets.scenarios['skill-trust-warning-scan']).toBeDefined()
  })

  it('evaluates a lab report into a readable per-scenario verdict', () => {
    const budgets = loadBudgets(BUDGETS_FILE)
    const report = evaluateBudgets(
      [{ name: 'protocol-validate-request', medianMs: 500, p95Ms: 520, samplesMs: [500] }],
      budgets
    )
    expect(report.entries[0]?.verdict).toBe('over-budget')
    expect(report.entries[0]?.readable).toContain('protocol-validate-request')
    expect(report.entries[0]?.readable).toMatch(/OVER budget/i)
  })

  it('every lab scenario runs and returns usable samples', async () => {
    const names = listLabScenarios()
    expect(names.length).toBeGreaterThanOrEqual(6)
    const results = await runMicroLab({
      scenarioNames: names,
      warmupIterations: 5,
      iterationsPerSample: 30,
      timeMsPerRun: 10,
      samples: 3,
    })
    expect(results.length).toBe(names.length)
    for (const r of results) {
      expect(r.medianMs).toBeGreaterThan(0)
      expect(r.p95Ms).toBeGreaterThanOrEqual(r.medianMs)
    }
  }, 30_000)

  it('registers the plan-mandated scenario families', () => {
    // The five M27 page scenarios + the hot-function micro lab.
    expect(Object.keys(SCENARIOS)).toEqual(
      expect.arrayContaining([
        'protocol-validate-request',
        'core-secrets-scan-4kb',
        'core-pack-plan-60-files',
        'bridge-router-gate-steps',
        'loader-url-gate',
        'skill-trust-warning-scan',
        'git-diff-parse-200-entries',
      ])
    )
  })
})
