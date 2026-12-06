#!/usr/bin/env node
/**
 * M27 (milestones/M27.md) — the performance lab CLI.
 *
 * Modes:
 *   node scripts/perf-lab.mjs lab            run the micro lab, write docs/perf-lab/report.json
 *   node scripts/perf-lab.mjs lab --record   also update docs/perf-lab/baselines.json
 *   node scripts/perf-lab.mjs gate           run + evaluate budgets + baselines, write
 *                                            docs/perf-lab/report.md, exit 1 on any breach
 *                                            (>10% noise-aware regression or absolute budget)
 *   node scripts/perf-lab.mjs dashboard      regenerate docs/perf-lab/index.html from history
 *
 * CI runs `gate` on every PR (pnpm perf:gate); the nightly workflow runs
 * `lab --record --history` and the scenario runner, uploads traces and the
 * dashboard. "Changes [to perf-budgets.json] require a justified bump" —
 * every entry carries its measured/plan-pinned origin.
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { runMicroLab } from '../packages/testkit/src/perf-lab/harness.ts'
import { loadBudgets, evaluateBudgets } from '../packages/testkit/src/perf-lab/budgets.ts'
import { compareAgainstBaseline } from '../packages/testkit/src/perf-lab/stats.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const LAB_DIR = path.join(ROOT, 'docs', 'perf-lab')
const REPORT_JSON = path.join(LAB_DIR, 'report.json')
const REPORT_MD = path.join(LAB_DIR, 'report.md')
const BASELINES = path.join(LAB_DIR, 'baselines.json')
const HISTORY_DIR = path.join(LAB_DIR, 'history')
const BUDGETS = path.join(ROOT, 'perf-budgets.json')

const argv = process.argv.slice(2)
const mode = argv[0] ?? 'gate'
const flags = new Set(argv.slice(1))

function loadBaselines() {
  try {
    return JSON.parse(fs.readFileSync(BASELINES, 'utf8'))
  } catch {
    return { version: 1, scenarios: {} }
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
}

async function runLab() {
  const results = await runMicroLab({
    scenarioNames: undefined,
    warmupIterations: 100,
    iterationsPerSample: 300,
    timeMsPerRun: 30,
    samples: 5,
  })
  return results
}

function markdownReport(results, budgetReport, baselineComparisons, failures) {
  const lines = []
  lines.push('# Performance lab report (M27, generated — do not edit by hand)')
  lines.push('')
  lines.push('Generated: ' + new Date().toISOString())
  lines.push('')
  lines.push('| Scenario | Median (ms) | p95 (ms) | Budget (ms) | vs baseline | Verdict |')
  lines.push('|---|---|---|---|---|---|')
  const byName = new Map(baselineComparisons.map((c) => [c.name, c]))
  for (const entry of budgetReport.entries) {
    const result = results.find((r) => r.name === entry.name)
    const cmp = byName.get(entry.name)
    lines.push(
      '| ' +
        entry.name +
        ' | ' +
        result.medianMs.toFixed(4) +
        ' | ' +
        result.p95Ms.toFixed(4) +
        ' | ' +
        entry.budgetMs.toFixed(4) +
        ' | ' +
        (cmp ? (cmp.deltaPct >= 0 ? '+' : '') + cmp.deltaPct.toFixed(1) + '%' : 'n/a') +
        ' | ' +
        (cmp && cmp.verdict === 'regression' ? 'REGRESSION' : entry.verdict) +
        ' |'
    )
  }
  lines.push('')
  if (failures > 0) {
    lines.push('## FAILURES (' + failures + ')')
    lines.push('')
    for (const cmp of baselineComparisons) {
      if (cmp.verdict === 'regression') lines.push('- REGRESSION: ' + cmp.readable)
    }
    for (const entry of budgetReport.entries) {
      if (entry.verdict === 'over-budget' || entry.verdict === 'missing-budget') {
        lines.push('- ' + entry.readable)
      }
    }
    lines.push('')
    lines.push(
      'A budget bump requires a justified measured run in the same PR (perf-budgets.json bumpPolicy).'
    )
  } else {
    lines.push(
      'All budgets within limits; no baseline regression beyond the noise-aware tolerance.'
    )
  }
  return lines.join('\n') + '\n'
}

function renderDashboard(historyFiles, latest) {
  const rows = []
  for (const file of historyFiles.slice().sort()) {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'))
      const when = data.recordedAt ?? path.basename(file)
      for (const r of data.results ?? []) {
        rows.push({ when, name: r.name, medianMs: r.medianMs })
      }
    } catch {
      // Skip unreadable history entries; the dashboard stays generated-safe.
    }
  }
  const byScenario = new Map()
  for (const row of rows) {
    const list = byScenario.get(row.name) ?? []
    list.push(row)
    byScenario.set(row.name, list)
  }
  const sparkline = (values) => {
    const max = Math.max(...values)
    const min = Math.min(...values)
    const span = max - min || 1
    return (
      '<svg width="120" height="24" viewBox="0 0 120 24" role="img" aria-label="trend">' +
      values
        .map((v, i) => {
          const x = (i / Math.max(1, values.length - 1)) * 118 + 1
          const y = 22 - ((v - min) / span) * 18
          return '<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="1.6"/>'
        })
        .join('') +
      '</svg>'
    )
  }
  const html = [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>Vexel performance lab (M27)</title>',
    '<style>',
    'body{font-family:system-ui,sans-serif;margin:0 auto;max-width:60rem;padding:1rem;color:#17222e;background:#f4f7fb}',
    'table{border-collapse:collapse;width:100%;max-width:100%;overflow-x:auto;display:block}',
    'th,td{text-align:left;padding:.4rem .6rem;border-bottom:1px solid #d8e1ec;white-space:nowrap}',
    'h1{font-size:clamp(1.3rem,4vw,2rem)}',
    '</style>',
    '</head>',
    '<body>',
    '<h1>Vexel performance lab — micro scenario trends</h1>',
    '<p>Generated from <code>docs/perf-lab/history/*.json</code>. Budgets: <code>perf-budgets.json</code>. Gate: <code>pnpm perf:gate</code>.</p>',
    '<table><thead><tr><th>Scenario</th><th>Latest median (ms)</th><th>Trend</th><th>Samples</th></tr></thead><tbody>',
    [...byScenario.keys()]
      .map((name) => {
        const list = byScenario.get(name)
        const values = list.map((r) => r.medianMs)
        const latestForName = latest.results.find((r) => r.name === name)
        return (
          '<tr><td>' +
          name +
          '</td><td>' +
          (latestForName
            ? latestForName.medianMs.toFixed(4)
            : values[values.length - 1].toFixed(4)) +
          '</td><td>' +
          sparkline(values) +
          '</td><td>' +
          values.length +
          '</td></tr>'
        )
      })
      .join(''),
    '</tbody></table>',
    '<p>Latest recorded run: ' + (latest.recordedAt ?? 'n/a') + '</p>',
    '</body>',
    '</html>',
  ].join('\n')
  fs.mkdirSync(LAB_DIR, { recursive: true })
  fs.writeFileSync(path.join(LAB_DIR, 'index.html'), html + '\n')
}

if (mode === 'lab') {
  const results = await runLab()
  const payload = { recordedAt: new Date().toISOString(), results }
  writeJson(REPORT_JSON, payload)
  if (flags.has('--record')) {
    const baselines = loadBaselines()
    baselines.recordedAt = payload.recordedAt
    baselines.scenarios = Object.fromEntries(
      results.map((r) => [r.name, { medianMs: r.medianMs, p95Ms: r.p95Ms }])
    )
    writeJson(BASELINES, baselines)
    console.log('[perf-lab] baselines re-recorded in ' + path.relative(ROOT, BASELINES))
  }
  if (flags.has('--history')) {
    fs.mkdirSync(HISTORY_DIR, { recursive: true })
    const stamp = payload.recordedAt.replaceAll(/[:.]/g, '-')
    writeJson(path.join(HISTORY_DIR, 'lab-' + stamp + '.json'), payload)
    renderDashboard(
      fs.readdirSync(HISTORY_DIR).map((f) => path.join(HISTORY_DIR, f)),
      payload
    )
    console.log('[perf-lab] history + dashboard updated')
  }
  console.log('[perf-lab] lab run recorded in ' + path.relative(ROOT, REPORT_JSON))
} else if (mode === 'gate') {
  const results = await runLab()
  const payload = { recordedAt: new Date().toISOString(), results }
  writeJson(REPORT_JSON, payload)
  const budgets = loadBudgets(BUDGETS)
  const budgetReport = evaluateBudgets(results, budgets)
  const baselines = loadBaselines()
  const comparisons = []
  for (const r of results) {
    const baseline = baselines.scenarios?.[r.name]
    if (baseline === undefined) {
      comparisons.push({
        name: r.name,
        deltaPct: 0,
        tolerancePct: 10,
        verdict: 'ok',
        readable:
          r.name +
          ': no stored baseline — record one with `node scripts/perf-lab.mjs lab --record`',
      })
      continue
    }
    comparisons.push(compareAgainstBaseline(r, baseline))
  }
  const regressions = comparisons.filter((c) => c.verdict === 'regression').length
  const failures = budgetReport.failures + regressions
  for (const c of comparisons) console.log('[perf-lab] ' + c.readable)
  const md = markdownReport(results, budgetReport, comparisons, failures)
  fs.mkdirSync(LAB_DIR, { recursive: true })
  fs.writeFileSync(REPORT_MD, md)
  console.log('[perf-lab] readable report: ' + path.relative(ROOT, REPORT_MD))
  if (flags.has('--history')) {
    fs.mkdirSync(HISTORY_DIR, { recursive: true })
    const stamp = payload.recordedAt.replaceAll(/[:.]/g, '-')
    writeJson(path.join(HISTORY_DIR, 'gate-' + stamp + '.json'), payload)
    renderDashboard(
      fs.readdirSync(HISTORY_DIR).map((f) => path.join(HISTORY_DIR, f)),
      payload
    )
  }
  if (failures > 0) {
    console.error(
      '[perf-lab] GATE FAILED with ' +
        failures +
        ' breach(es) — see ' +
        path.relative(ROOT, REPORT_MD)
    )
    process.exitCode = 1
  } else {
    console.log('[perf-lab] gate passed — all budgets within limits')
  }
} else if (mode === 'dashboard') {
  let latest = { recordedAt: null, results: [] }
  try {
    latest = JSON.parse(fs.readFileSync(REPORT_JSON, 'utf8'))
  } catch {
    // No report yet — the dashboard renders from history alone.
  }
  const historyFiles = fs.existsSync(HISTORY_DIR)
    ? fs.readdirSync(HISTORY_DIR).map((f) => path.join(HISTORY_DIR, f))
    : []
  renderDashboard(historyFiles, latest)
  console.log(
    '[perf-lab] dashboard written to ' + path.relative(ROOT, path.join(LAB_DIR, 'index.html'))
  )
} else {
  console.error('Unknown mode: ' + mode + ' (use lab | gate | dashboard)')
  process.exitCode = 2
}
