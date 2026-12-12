/**
 * M82 bench — the patch pipeline planner + revert planner gates.
 *
 * M82 (milestones/M82.md) composes apply → format → verify into one run.
 * The pure planner runs on every pipeline request: the step list, the
 * unknown-command check against the workspace config, the per-file
 * patch-write plan (M55 parser + M17 route) and the LIFO revert plan for
 * however many writes landed. Budgets keep the plan invisible next to the
 * actual work (formatter spawns + command runs).
 *
 * Budgets: pipeline planning (default preset + 2 verify commands over the
 * workspace config) <= 0.05 ms p95; the apply plan for a 10-hunk patch
 * over a 400-line file (parse + planPatchWrites against an in-memory
 * disk) <= 2 ms p95; the revert plan over 50 applied writes <= 0.5 ms p95;
 * a 200-entry ledger replay lookup <= 0.05 ms p95.
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/patch-pipeline.bench.ts`.
 */
import {
  planPatchPipeline,
  planPipelineRevert,
  planPatchWrites,
  parsePatch,
  PipelineRunLedger,
} from '../src/index.ts'
import { parseConfigToml } from '../src/workspace-config.ts'

const ITERATIONS = 200

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const CONFIG = parseConfigToml(
  [
    'commands_allow = ["node"]',
    'command_test = ["node", "-e", "process.exit(0)"]',
    'command_lint = ["node", "-e", "process.exit(0)"]',
  ].join('\n')
)

// A 10-hunk patch over a 400-line file (the M55 bench shape) plus one
// created file — the realistic pipeline payload.
function buildFile(lines: number): string[] {
  return Array.from({ length: lines }, (_, i) => 'export const item' + i + ' = ' + i)
}
const file = buildFile(400)
const hunks: string[] = []
for (let h = 0; h < 10; h++) {
  const declared = 10 + h * 20
  hunks.push(
    '@@ -' + declared + ',' + declared + ' +' + declared + ',' + (declared + 1) + ' @@',
    ' export const item' + (declared - 1) + ' = ' + (declared - 1),
    '-export const item' + declared + ' = ' + declared,
    '+export const item' + declared + ' = ' + declared + ' // patched',
    ' export const item' + (declared + 1) + ' = ' + (declared + 1)
  )
}
const bigPatchText = '--- a/big.ts\n+++ b/big.ts\n' + hunks.join('\n') + '\n'
const disk: Record<string, string> = {
  'big.ts': file.join('\n') + '\n',
}

// Warm-up + correctness guards (the bench doubles as a smoke test).
const warmDecision = planPatchPipeline({ verify: ['test', 'lint'] }, CONFIG)
if (!warmDecision.ok || warmDecision.plan.steps.length !== 4) {
  throw new Error('bench pipeline planner regressed (expected 4 steps)')
}
const warmParsed = parsePatch(bigPatchText)
const warmPlan = planPatchWrites(warmParsed, (p) => disk[p] ?? null)
if (warmPlan.plans.length !== 1 || warmPlan.blocked.length !== 0) {
  throw new Error('bench apply plan regressed (expected 1 planned write, 0 blocked)')
}
const warmRevert = planPipelineRevert(
  warmPlan.plans.map((planned) => ({
    relPath: planned.path,
    journalId: 'j-warm',
    bytes: 128,
    created: false,
  }))
)
if (warmRevert.length !== 1 || warmRevert[0].op !== 'restore') {
  throw new Error('bench revert plan regressed (expected one restore op)')
}

// Gate 1 — pipeline planning.
const planSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const decision = planPatchPipeline({ verify: ['test', 'lint'] }, CONFIG)
  planSamples.push(performance.now() - t0)
  if (!decision.ok) throw new Error('bench planner denied mid-run')
}

// Gate 2 — the apply plan (parse + per-file write plan).
const applySamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const parsed = parsePatch(bigPatchText)
  planPatchWrites(parsed, (p) => disk[p] ?? null)
  applySamples.push(performance.now() - t0)
}

// Gate 3 — the revert plan over 50 applied writes (a multi-file pipeline).
const appliedBig = Array.from({ length: 50 }, (_, i) => ({
  relPath: 'src/mod' + i + '.ts',
  journalId: 'j' + i,
  bytes: 256 + i,
  created: i % 5 === 0,
}))
const revertSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const ops = planPipelineRevert(appliedBig)
  revertSamples.push(performance.now() - t0)
  if (ops.length !== 50 || ops[0].relPath !== 'src/mod49.ts') {
    throw new Error('bench revert plan regressed (expected LIFO over 50 writes)')
  }
}

// Gate 4 — the ledger replay lookup (the resume path).
const ledger = new PipelineRunLedger({ maxEntries: 200 })
for (let i = 0; i < 200; i++) {
  ledger.record('run-' + i, {
    id: 'run-' + i,
    ws: 'ws',
    pipeline: 'default',
    status: 'completed',
    ok: true,
    steps: [],
    applied: [],
    reverted: [],
    failure: null,
    unknownCommands: [],
  })
}
const ledgerSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const key = 'run-' + (i % 200)
  const t0 = performance.now()
  const hit = ledger.lookup(key)
  ledgerSamples.push(performance.now() - t0)
  if (hit?.id !== key) throw new Error('bench ledger replay regressed (key not answered)')
}

const planP95 = p95(planSamples)
const applyP95 = p95(applySamples)
const revertP95 = p95(revertSamples)
const ledgerP95 = p95(ledgerSamples)
console.log('M82 patch-pipeline bench:')
console.log(
  '  pipeline planning (default + 2 verify) p95         :',
  planP95.toFixed(4),
  'ms  (budget 0.05 ms)'
)
console.log(
  '  apply plan (10-hunk patch, parse+plan) p95         :',
  applyP95.toFixed(4),
  'ms  (budget 2 ms)'
)
console.log(
  '  revert plan (50 applied writes) p95               :',
  revertP95.toFixed(4),
  'ms  (budget 0.5 ms)'
)
console.log(
  '  ledger replay lookup (200 entries) p95            :',
  ledgerP95.toFixed(4),
  'ms  (budget 0.05 ms)'
)

if (planP95 > 0.05)
  throw new Error('pipeline planning p95 exceeded the 0.05 ms budget: ' + planP95.toFixed(4))
if (applyP95 > 2) throw new Error('apply plan p95 exceeded the 2 ms budget: ' + applyP95.toFixed(4))
if (revertP95 > 0.5)
  throw new Error('revert plan p95 exceeded the 0.5 ms budget: ' + revertP95.toFixed(4))
if (ledgerP95 > 0.05)
  throw new Error('ledger replay p95 exceeded the 0.05 ms budget: ' + ledgerP95.toFixed(4))
