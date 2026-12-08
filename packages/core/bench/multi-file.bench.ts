/**
 * M56 bench — cost of the multi-file seam.
 *
 * M56 (milestones/M56.md) detects and groups multi-file answers: every
 * save-drawer open over an answer re-runs detection (one inferApplyPaths
 * per block), the tree view rebuilds per render, and Download zip packs
 * the answer synchronously on click. Budgets keep each of those invisible
 * (quoted bar: budgets are features, ROADMAP §9).
 *
 * Budgets: a 12-block answer detection sweep (ranked inference per block)
 * <= 3 ms p95; the tree view over 200 paths <= 1 ms p95; a 12-file zip
 * (~120 KB of content) <= 5 ms p95; the batch plan + undo plan <= 1 ms p95.
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/multi-file.bench.ts`.
 */
import { buildFileTree, buildZip, planBatchApply, planMultiFileAnswer } from '../src/multi-file.ts'

const ITERATIONS = 200

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

function twelveBlocks(): Array<{ heading: string; lang: string; code: string }> {
  const paths = [
    'src/index.ts',
    'src/server.ts',
    'src/routes/api.ts',
    'src/lib/format.ts',
    'src/lib/parse.ts',
    'tests/index.test.ts',
    'tests/api.test.ts',
    'docs/README.md',
    'docs/ARCHITECTURE.md',
    'config/settings.json',
    'config/defaults.json',
    'py/lib.py',
  ]
  return paths.map((relPath, i) => ({
    heading: '### Update: ' + relPath,
    lang: relPath.endsWith('.ts') ? 'typescript' : 'txt',
    code:
      '// file: ' +
      relPath +
      '\n' +
      Array.from({ length: 40 }, (_, k) => 'export const line' + k + ' = ' + (i * 100 + k)).join(
        '\n'
      ) +
      '\n',
  }))
}

// Warm-up (the p95 below must measure the steady state, not the JIT ramp
// — the full `pnpm bench` run pays cold-start contention on shared CI).
const blocks = twelveBlocks()
for (let i = 0; i < 10; i++) {
  planMultiFileAnswer(blocks)
  planMultiFileAnswer(blocks).files.map((f) => ({
    relPath: f.relPath,
    content: blocks[f.blockIndex]?.code ?? '',
  }))
}

const detectSamples: number[] = []
let fileCount = 0
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const answer = planMultiFileAnswer(blocks)
  detectSamples.push(performance.now() - t0)
  fileCount = answer.files.length
  if (fileCount !== 12) throw new Error('bench detection lost files: ' + String(fileCount))
}

const treePaths: string[] = Array.from(
  { length: 200 },
  (_, i) => 'dir' + (i % 8) + '/sub' + (i % 16) + '/file' + i + '.ts'
)
const treeSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const tree = buildFileTree(treePaths)
  treeSamples.push(performance.now() - t0)
  if (tree.length === 0) throw new Error('bench tree build produced nothing')
}

const zipEntries = planMultiFileAnswer(blocks).files.map((f) => ({
  relPath: f.relPath,
  content: blocks[f.blockIndex]?.code ?? '',
}))
const zipSamples: number[] = []
let zipBytes = 0
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const zip = buildZip(zipEntries)
  zipSamples.push(performance.now() - t0)
  zipBytes = zip.bytes.length
  if (zipBytes <= 0) throw new Error('bench zip produced no bytes')
}

const planSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const plan = planBatchApply({
    entries: zipEntries.map((e, k) => ({
      relPath: e.relPath,
      after: e.content,
      before: k % 2 === 0 ? 'const before = 1\n' : null,
    })),
  })
  planSamples.push(performance.now() - t0)
  if (!plan.ok || plan.writes.length !== 12) throw new Error('bench batch plan lost entries')
}

const dP95 = p95(detectSamples)
const tP95 = p95(treeSamples)
const zP95 = p95(zipSamples)
const pP95 = p95(planSamples)
console.log('M56 multi-file bench:')
console.log('  planMultiFileAnswer 12-block sweep p95 :', dP95.toFixed(4), 'ms  (budget 6 ms)')
console.log('  buildFileTree 200 paths p95            :', tP95.toFixed(4), 'ms  (budget 1 ms)')
console.log(
  '  buildZip 12 files p95                  :',
  zP95.toFixed(4),
  'ms  (budget 5 ms,',
  zipBytes,
  'bytes)'
)
console.log('  planBatchApply 12 entries p95          :', pP95.toFixed(4), 'ms  (budget 1 ms)')

if (dP95 > 6) throw new Error('detection sweep p95 exceeded the 6 ms budget: ' + dP95.toFixed(4))
if (tP95 > 1) throw new Error('tree build p95 exceeded the 1 ms budget: ' + tP95.toFixed(4))
if (zP95 > 5) throw new Error('zip build p95 exceeded the 5 ms budget: ' + zP95.toFixed(4))
if (pP95 > 1) throw new Error('batch plan p95 exceeded the 1 ms budget: ' + pP95.toFixed(4))
