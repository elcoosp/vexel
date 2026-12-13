#!/usr/bin/env node
/**
 * M178 (milestones/M178.md) — the memory soak CLI.
 *
 * Modes:
 *   node packages/testkit/src/memory-soak/soak-cli.ts
 *     Modelled session: the @vexel/core BoundedLruCache turn cache (the
 *     bounded shape the extension's long-lived caches follow) runs the
 *     8 h / 100-turns-per-hour session and the growth verdicts evaluate.
 *     Deterministic, CI-cheap — this is the gate the unit suite pins.
 *   --live <minutes>
 *     REAL heap: the same session drives process.memoryUsage().heapUsed
 *     sampling over the requested wall-clock window (the nightly job's
 *     mode; the growth math is identical, the sampler is real).
 *   --budgets
 *     Load perf-budgets.json and verify the soak-8h entry matches the
 *     harness constant (docs-match-code for the budget file).
 *
 * Budgets enforced: "8 h soak: heap growth < 5%/h after warm-up" and
 * "500 turns keep Vexel memory < 40 MB" (milestones/M178.md). Exit 1 on
 * any breach.
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { BoundedLruCache } from '../../../core/src/memory.ts'
import { runMemorySoak, SOAK_GROWTH_LIMIT_PCT_PER_HOUR } from './soak.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const BUDGETS = path.join(ROOT, 'perf-budgets.json')

const argv = process.argv.slice(2)
const liveMinutes = argv.includes('--live') ? Number(argv[argv.indexOf('--live') + 1] ?? 0) : 0

if (argv.includes('--budgets')) {
  const raw = JSON.parse(fs.readFileSync(BUDGETS, 'utf8')) as {
    pageScenarios?: Record<string, Record<string, number | string>>
  }
  const soak = raw.pageScenarios?.['soak-8h']
  const ok = soak !== undefined && soak['heapGrowthPctPerHour'] === SOAK_GROWTH_LIMIT_PCT_PER_HOUR
  if (!ok) {
    console.error(
      '[memory-soak] perf-budgets.json soak-8h does not match SOAK_GROWTH_LIMIT_PCT_PER_HOUR (' +
        SOAK_GROWTH_LIMIT_PCT_PER_HOUR +
        '%/h)'
    )
    process.exit(1)
  }
  console.log('[memory-soak] perf-budgets.json soak-8h matches the harness constant')
}

function turnPayload(turn: number): string {
  return 'turn ' + turn + ' ' + 'x'.repeat(48 * 1024)
}

if (liveMinutes > 0) {
  // --live: wall-clock session, real heap sampler. The turn cadence scales
  // the 8 h plan window into the requested minutes (the nightly profile).
  const totalHours = liveMinutes / 60
  const warmupHours = totalHours * 0.25
  const turnsPerHour = 300
  const cache = new BoundedLruCache<number, string>({ capacity: 500, sizeOf: (v) => v.length })
  const result = runMemorySoak({
    totalHours,
    warmupHours,
    turnsPerHour,
    consumerTurn: (turn) => cache.set(turn, turnPayload(turn)),
    retainedBytes: () => cache.stats().retainedBytes,
    heapSampler: () => process.memoryUsage().heapUsed,
    sampleEveryHours: Math.max(totalHours / 32, 1 / 600),
  })
  for (const line of result.verdictLines) console.log('[memory-soak] ' + line)
  if (!result.withinBudget || !result.budgetVerdict) process.exit(1)
  console.log('[memory-soak] live soak passed (' + liveMinutes + ' min window)')
} else {
  // Modelled session: bounded turn cache + the leak twin for contrast.
  const cache = new BoundedLruCache<number, string>({ capacity: 500, sizeOf: (v) => v.length })
  const result = runMemorySoak({
    totalHours: 8,
    warmupHours: 2,
    turnsPerHour: 300,
    consumerTurn: (turn) => cache.set(turn, turnPayload(turn)),
    retainedBytes: () => cache.stats().retainedBytes,
  })
  for (const line of result.verdictLines) console.log('[memory-soak] ' + line)
  if (!result.withinBudget || !result.budgetVerdict) process.exit(1)
  console.log('[memory-soak] modelled soak passed (8 h session, bounded turn cache)')
}
