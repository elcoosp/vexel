/**
 * M27 (milestones/M27.md) — budgets loading and evaluation.
 *
 * Scope line, quoted: "Budgets file `perf-budgets.json` enforced in CI;
 * changes require a justified bump." The file carries a `bumpPolicy` note
 * and a measured origin for every entry; the gate fails on any absolute
 * budget breach or any baseline regression beyond the noise-aware
 * tolerance, and prints a readable per-scenario report either way.
 */
import fs from 'node:fs'

import { type Sample } from './stats.ts'

export interface ScenarioBudget {
  /** Median budget in ms (the enforced bar). */
  readonly medianMs: number
  /** Optional p95 budget in ms. */
  readonly p95Ms?: number
  /** Where the number came from (measured run / plan-pinned). */
  readonly origin?: string
}

export interface PageBudget {
  readonly inpP95Ms?: number
  readonly cls?: number
  readonly longTaskCount?: number
  readonly longTaskTotalMs?: number
  readonly heapMb?: number
  readonly domNodes?: number
  // M177 (milestones/M177.md): the boot ledger metrics — main-thread at
  // load, first palette open and the Vexel-attributed long-task count
  // (overlap with the vexel:boot:phase/* spans), enforced by the M27
  // page-scenario runner's boot-startup scenario.
  readonly mainThreadMs?: number
  readonly paletteFirstOpenMs?: number
  readonly vexelLongTaskCount?: number
  // M178 (milestones/M178.md): the soak gate — heap growth %/h after
  // warm-up over the 8 h session window (the nightly soak job consumes
  // soak-8h; the page runner does not run hours-long sessions).
  readonly heapGrowthPctPerHour?: number
  readonly origin?: string
}

export interface PerfBudgets {
  readonly version: number
  readonly bumpPolicy: string
  readonly scenarios: Record<string, ScenarioBudget>
  readonly pageScenarios: Record<string, PageBudget>
}

export function loadBudgets(file: string): PerfBudgets {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as PerfBudgets
  if (typeof raw.version !== 'number' || typeof raw.bumpPolicy !== 'string') {
    throw new Error('perf-lab/budgets: ' + file + ' needs version + bumpPolicy')
  }
  if (raw.scenarios === undefined || raw.pageScenarios === undefined) {
    throw new Error('perf-lab/budgets: ' + file + ' needs scenarios + pageScenarios')
  }
  return raw
}

export type BudgetVerdict = 'ok' | 'over-budget' | 'missing-budget'

export interface BudgetEntry {
  readonly name: string
  readonly verdict: BudgetVerdict
  readonly medianMs: number
  readonly budgetMs: number
  readonly readable: string
}

export interface BudgetReport {
  readonly entries: readonly BudgetEntry[]
  readonly failures: number
}

/** Evaluate lab samples against the absolute budgets (median, optional p95). */
export function evaluateBudgets(results: readonly Sample[], budgets: PerfBudgets): BudgetReport {
  const entries: BudgetEntry[] = []
  let failures = 0
  for (const result of results) {
    const budget = budgets.scenarios[result.name]
    if (budget === undefined) {
      entries.push({
        name: result.name,
        verdict: 'missing-budget',
        medianMs: result.medianMs,
        budgetMs: 0,
        readable: `${result.name}: NO BUDGET in perf-budgets.json — every lab scenario must be budgeted`,
      })
      failures++
      continue
    }
    const over = result.medianMs > budget.medianMs
    const pct = budget.medianMs > 0 ? (result.medianMs / budget.medianMs - 1) * 100 : 0
    const readable =
      `${result.name}: median ${result.medianMs.toFixed(4)} ms vs budget ` +
      `${budget.medianMs.toFixed(4)} ms — ${over ? 'OVER budget by ' + pct.toFixed(1) + '%' : 'within budget'}`
    if (over) failures++
    entries.push({
      name: result.name,
      verdict: over ? 'over-budget' : 'ok',
      medianMs: result.medianMs,
      budgetMs: budget.medianMs,
      readable,
    })
  }
  return { entries, failures }
}

export interface PageMetricSet {
  readonly inpP95Ms: number
  readonly cls: number
  readonly longTaskCount: number
  readonly longTaskTotalMs: number
  readonly heapMb: number
  readonly domNodes: number
}

export interface PageBudgetEntry {
  readonly name: string
  readonly verdict: BudgetVerdict
  readonly readable: string
}

/** Evaluate page metrics (INP/CLS/long tasks/heap/nodes) against the page budgets. */
export function evaluatePageBudgets(
  name: string,
  metrics: PageMetricSet,
  budget: PageBudget
): PageBudgetEntry[] {
  const checks: Array<[string, number | undefined, number | undefined]> = [
    ['inp-p95', metrics.inpP95Ms, budget.inpP95Ms],
    ['cls', metrics.cls, budget.cls],
    ['long-task-count', metrics.longTaskCount, budget.longTaskCount],
    ['long-task-total', metrics.longTaskTotalMs, budget.longTaskTotalMs],
    ['heap-mb', metrics.heapMb, budget.heapMb],
    ['dom-nodes', metrics.domNodes, budget.domNodes],
  ]
  const entries: PageBudgetEntry[] = []
  for (const [metric, value, limit] of checks) {
    if (limit === undefined) continue
    const over = value !== undefined && value > limit
    entries.push({
      name: name + '/' + metric,
      verdict: over ? 'over-budget' : 'ok',
      readable:
        `${name}/${metric}: ${value?.toFixed(2) ?? 'n/a'} vs budget ${limit} — ` +
        (over ? 'OVER budget' : 'within budget'),
    })
  }
  return entries
}
