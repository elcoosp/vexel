/**
 * M8 bench — the sanitizer + contract-check cost over the corpus.
 *
 * The canary runs the sanitizer and the adapter contract check per fixture;
 * the budget pins the per-30-turn-fixture cost so a corpus sweep stays
 * cheap (<= 15 ms p95 for the full sanitize + adapter contract pipeline on
 * the largest fixture; the sweep itself is I/O bound).
 */
import fs from 'node:fs'
import path from 'node:path'
import { sanitizeHtml } from '../src/sanitize.ts'
import { checkFixture } from '../src/canary.ts'

const FIXTURES_DIR = path.resolve(import.meta.dirname, '..', 'fixtures')
const TARGET = 'long-30-turn.html'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

const raw = fs.readFileSync(path.join(FIXTURES_DIR, TARGET), 'utf8')
const BUDGET_SANITIZE_MS = 15
const BUDGET_CONTRACT_MS = 15
let ok = true

// sanitize over the largest fixture (30 turns)
const samples: number[] = []
for (let i = 0; i < 120; i++) {
  const t0 = process.hrtime.bigint()
  sanitizeHtml(raw)
  samples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const sanitizeP95 = percentile95(samples)
console.log('  sanitizeHtml (30-turn fixture) p95: ' + sanitizeP95.toFixed(4) + ' ms')
if (sanitizeP95 > BUDGET_SANITIZE_MS) ok = false

// full contract check (adapter over DOM + sidecar diff)
const cSamples: number[] = []
for (let i = 0; i < 120; i++) {
  const t0 = process.hrtime.bigint()
  checkFixture(TARGET, raw, FIXTURES_DIR)
  cSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const contractP95 = percentile95(cSamples)
console.log('  canary checkFixture (30-turn fixture) p95: ' + contractP95.toFixed(4) + ' ms')
if (contractP95 > BUDGET_CONTRACT_MS) ok = false

if (ok) {
  console.log('BUDGET OK: M8 sanitize/contract pipeline within budget')
} else {
  console.error('BUDGET FAIL: M8 pipeline exceeded its p95 budget')
  process.exit(1)
}
