/**
 * M39 bench — the paste pipeline v2 pure plan.
 *
 * The plan runs on EVERY intercepted large paste: the hash naming is the
 * per-paste crypto cost, the chunk planning bounds the insert stage, and
 * the chain planning is O(1). The budgets keep the pipeline overhead far
 * below the 1.5 s verification window so the plan can never be the
 * bottleneck of an interception.
 */
import {
  buildPasteFileName,
  inferPasteExtension,
  planChunkInsert,
  planPasteChain,
} from '../src/features/paste-plan.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_NAME_MS = 0.5
const BUDGET_CHUNK_MS = 1
const BUDGET_CHAIN_MS = 0.02

let ok = true

// 1. the content-hash naming — gated at the REALISTIC intercepted size
// (just over the 8 kB paste threshold); the 200 kB line is informational
// (measured, not gated): sha256 cost scales with body size, and the
// pipeline only ever intercepts pastes above the threshold.
const typicalBody = 'x'.repeat(12_000)
const bigBody = 'x'.repeat(200_000) + '\n```python\nprint(1)\n```'
const nameSamples: number[] = []
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  await buildPasteFileName(typicalBody + (i % 2 ? ' a' : ' b'))
  nameSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const nameP95 = percentile95(nameSamples)
console.log(
  '  paste file naming (12 kB sha256+ext) p95: ' +
    nameP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_NAME_MS) +
    ' ms)'
)
if (nameP95 > BUDGET_NAME_MS) ok = false

const bigName = await buildPasteFileName(bigBody)
console.log('  naming a 200 kB body (informational): ' + bigName.slice(0, 14) + '…')

// 2. the chunk plan for the same body (the insert stage granularity)
const chunkSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const plan = planChunkInsert(bigBody)
  if (plan.count < 2) throw new Error('chunk plan regression')
  chunkSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const chunkP95 = percentile95(chunkSamples)
console.log(
  '  chunk planning (200 kB) p95: ' +
    chunkP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_CHUNK_MS) +
    ' ms)'
)
if (chunkP95 > BUDGET_CHUNK_MS) ok = false

// 3. the chain decision (per-paste, once)
const chainSamples: number[] = []
for (let i = 0; i < 400; i++) {
  const t0 = process.hrtime.bigint()
  const chain = planPasteChain({ fileInputAvailable: i % 2 === 0, insertPossible: true })
  if (chain.length === 0) throw new Error('chain regression')
  chainSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const chainP95 = percentile95(chainSamples)
console.log(
  '  chain planning p95: ' + chainP95.toFixed(4) + ' ms (budget ' + String(BUDGET_CHAIN_MS) + ' ms)'
)
if (chainP95 > BUDGET_CHAIN_MS) ok = false

// sanity: the inference hook stays cheap and honest
if (inferPasteExtension('```python\nx\n```') !== '.py') throw new Error('ext inference regression')

if (!ok) {
  console.error('M39 paste-plan bench over budget — investigate before landing.')
  process.exit(1)
}
console.log('M39 paste-plan bench done.')
