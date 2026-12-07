/**
 * M51 bench — the validity oracle + the accuracy corpus runner.
 *
 * The heuristic oracle runs after every repair (the verified-syntax badge)
 * and must stay far under the pill's interaction budget; the corpus runner
 * gates CI, so its full-corpus replay is pinned too (729 entries). The
 * bridge engine's parser round-trip is a network seam — not benched here
 * (the route handler is covered by the bridge suite).
 */
import {
  createHeuristicRepairOracle,
  verifyRepairedCodeSync,
} from '../src/features/repair/verify.ts'
import { buildRepairCorpus } from '../../testkit/src/repair-corpus.ts'
import { runAccuracyCorpus } from '../../testkit/src/repair-accuracy.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_ORACLE_MS = 1
const BUDGET_CORPUS_MS = 1500

let ok = true

// 1. the heuristic oracle over a 5 kB repaired block (the per-repair cost)
const code = [
  'export function verifiedCard(items: string[]) {',
  ...Array.from({ length: 90 }, (_, i) => '  const v' + i + ' = items[' + i + '].trim();'),
  '  if (items.length > 0) {',
  '    push(items)',
  '  }',
  '}',
].join('\n')
const oracleSamples: number[] = []
for (let i = 0; i < 300; i++) {
  const t0 = process.hrtime.bigint()
  const verdict = verifyRepairedCodeSync(code, 'ts')
  if (!verdict.verified) throw new Error('oracle regression')
  oracleSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const oracleP95 = percentile95(oracleSamples)
console.log(
  '  heuristic oracle (5 kB) p95: ' +
    oracleP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_ORACLE_MS) +
    ' ms)'
)
if (oracleP95 > BUDGET_ORACLE_MS) ok = false

// 2. the async oracle seam (the same verdict, awaited)
const oracle = createHeuristicRepairOracle()
const asyncSamples: number[] = []
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  const verdict = await oracle.verify(code, 'ts')
  if (!verdict.verified) throw new Error('oracle regression')
  asyncSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
console.log('  heuristic oracle (awaited) p95: ' + percentile95(asyncSamples).toFixed(4) + ' ms')

// 3. the corpus runner — the CI gate's full replay
const corpus = buildRepairCorpus()
const t0 = process.hrtime.bigint()
const report = runAccuracyCorpus(corpus)
const corpusMs = Number(process.hrtime.bigint() - t0) / 1e6
console.log(
  '  corpus runner (' +
    String(report.total) +
    ' entries) total: ' +
    corpusMs.toFixed(1) +
    ' ms (budget ' +
    String(BUDGET_CORPUS_MS) +
    ' ms)'
)
if (corpusMs > BUDGET_CORPUS_MS) ok = false
if (report.falsePositives !== 0) throw new Error('false-positive regression')

if (!ok) {
  console.error('BUDGET FAIL: M51 verify oracle exceeded its p95 budget')
  process.exitCode = 1
} else {
  console.log('BUDGET OK: M51 verify oracle within budget')
}
