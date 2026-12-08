/**
 * M59 bench — the virtualization v2 seams.
 *
 * Budgets (milestones/M59.md): "500-turn thread: scroll p95 frame < 16
 * ms; DOM nodes reduced ≥ 70%" is the browser scenario (M27 perf lab);
 * the pure seams this bench pins are the ones that make it possible —
 * indexing every turn's text (scope task 2), the index search the
 * detached-turn find path rides (acceptance: "Ctrl+F finds text in any
 * turn"), and the windowing decision table every prune-pass turn walks
 * (scope task 1). A 500-turn thread must index in ≤ 5 ms p95, a search
 * over the full 500-turn index in ≤ 2 ms p95, and 500 policy verdicts in
 * ≤ 0.5 ms p95 — all far under one frame.
 */
import {
  buildTurnIndex,
  searchTurnIndex,
  turnIndexStats,
  type TurnIndex,
} from '../src/features/turn-index.ts'
import { decideWindowing } from '../src/features/windowing-policy.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_INDEX_MS = 5
const BUDGET_SEARCH_MS = 2
const BUDGET_POLICY_MS = 0.5

let ok = true

function turnBody(i: number): string {
  return (
    'turn ' +
    String(i) +
    ' user asks about the vite config again and the assistant explains the plugin array, the build ' +
    'target and the chunk strategy with a code block and a short summary paragraph. '.repeat(3)
  )
}

const texts = Array.from({ length: 500 }, (_, i) => turnBody(i))
let index: TurnIndex = buildTurnIndex([])

// 1. index build over a 500-turn thread (one warmup build so the JIT
//    compiled paths are what p95 measures — the regression signal, not
//    cold-start).
buildTurnIndex(texts)
const buildSamples: number[] = []
for (let i = 0; i < 40; i++) {
  const t0 = process.hrtime.bigint()
  index = buildTurnIndex(texts)
  buildSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const buildP95 = percentile95(buildSamples)
console.log('M59 virtualization bench: 500-turn thread')
console.log(
  '  index build p95: ' +
    buildP95.toFixed(3) +
    ' ms (budget ' +
    String(BUDGET_INDEX_MS) +
    ' ms, ' +
    JSON.stringify(turnIndexStats(index)) +
    ')'
)
if (buildP95 > BUDGET_INDEX_MS) ok = false
if (turnIndexStats(index).turns !== 500) throw new Error('index regression')

// 2. index search over the full thread (the detached-turn find path).
const searchSamples: number[] = []
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  const hits = searchTurnIndex(index, 'chunk strategy')
  // The body repeats the phrase 3× per turn — 1500 hits over 500 turns.
  if (hits.length !== 1500 || new Set(hits.map((h) => h.ordinal)).size !== 500) {
    throw new Error('search regression')
  }
  searchSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const searchP95 = percentile95(searchSamples)
console.log(
  '  index search p95: ' + searchP95.toFixed(3) + ' ms (budget ' + String(BUDGET_SEARCH_MS) + ' ms)'
)
if (searchP95 > BUDGET_SEARCH_MS) ok = false

// 3. the windowing decision table: one verdict per turn in a prune pass.
const policySamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  for (let turn = 0; turn < 500; turn++) {
    const verdict = decideWindowing({
      turnCount: 500,
      keepRecentTurns: 8,
      aggressiveness: 'balanced',
      offscreen: turn < 492,
      isRecent: turn >= 492,
      containsFixedUI: turn % 97 === 0,
    })
    if (
      verdict.action !== 'contain' &&
      verdict.action !== 'detach' &&
      verdict.action !== 'visible'
    ) {
      throw new Error('policy regression')
    }
  }
  policySamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const policyP95 = percentile95(policySamples)
console.log(
  '  500 policy verdicts p95: ' +
    policyP95.toFixed(3) +
    ' ms (budget ' +
    String(BUDGET_POLICY_MS) +
    ' ms)'
)
if (policyP95 > BUDGET_POLICY_MS) ok = false

if (!ok) {
  console.error('virtualization bench: BUDGET FAILURE')
  process.exit(1)
}
console.log('virtualization bench: ok')
