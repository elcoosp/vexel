/**
 * M71 bench — the persistent workspace index (SQLite).
 *
 * M71 (milestones/M71.md) budgets: "Initial index of 100k files < 90 s;
 * incremental update < 100 ms/file. Path query p95 < 10 ms; text query
 * p95 < 100 ms. 100k files: index ≤ 400 MB cap, memory < 200 MB during
 * build."
 *
 * Default mode builds a 2,000-file synthetic tree and asserts the
 * incremental/query budgets plus a linear extrapolation sanity check.
 * `--full` builds the full 100,000-file tree and asserts every M71 budget
 * on the real numbers (run in CI nightly / on release branches:
 * `node packages/companion/bench/workspace-index.bench.ts --full`).
 *
 * Run: `pnpm bench` (root) or `node packages/companion/bench/workspace-index.bench.ts`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WorkspaceIndex } from '../src/index/workspace-index.ts'
import { scanWorkspace } from '../src/index/scan.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const FULL = process.argv.includes('--full')
const FILE_COUNT = FULL ? 100_000 : 2_000
const TOKENS = [
  'workspace',
  'index',
  'trigram',
  'companion',
  'search',
  'budget',
  'symbol',
  'watcher',
]

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-index-bench-'))
const srcDir = path.join(root, 'src')
fs.mkdirSync(srcDir, { recursive: true })

function contentFor(i: number): string {
  const a = TOKENS[i % TOKENS.length]
  const b = TOKENS[(i * 7 + 3) % TOKENS.length]
  return [
    'import { helper' + (i % 97) + ' } from "./mod-' + (i % 40) + '.ts"',
    'export function ' + a + 'For' + i + '(input: string): ' + b + 'Result {',
    '  // ' + a + ' over the ' + b + ' budget',
    '  return { kind: "' + b + '", value: input }',
    '}',
  ].join('\n')
}

console.log(
  'M71 workspace-index bench (' +
    FILE_COUNT.toLocaleString('en-US') +
    ' files' +
    (FULL ? ', FULL' : '') +
    '):'
)
const tWrite = performance.now()
for (let i = 0; i < FILE_COUNT; i++) {
  fs.writeFileSync(path.join(srcDir, 'file-' + i + '.ts'), contentFor(i))
}
const writeMs = performance.now() - tWrite

const dbPath = path.join(root, '.vexel', 'index.sqlite3')
fs.mkdirSync(path.dirname(dbPath), { recursive: true })
const idx = WorkspaceIndex.open({ dbPath })

// -- initial index (single batched transaction) ----------------------------
const scanned = scanWorkspace(root)
const tInit = performance.now()
const entries = (function* () {
  for (const e of scanned) {
    yield { relPath: e.relPath, content: fs.readFileSync(path.join(root, e.relPath), 'utf8') }
  }
})()
const initReport = idx.updateFiles(entries)
const initMs = performance.now() - tInit

// -- incremental updates (the 100 ms/file budget) ---------------------------
const incrSamples: number[] = []
for (let i = 0; i < 120; i++) {
  const rel = 'src/file-' + i + '.ts'
  const t0 = performance.now()
  const r = idx.updateFile(rel, contentFor(i + FILE_COUNT)) // new content → rebuild rows
  incrSamples.push(performance.now() - t0)
  if (!r.changed) throw new Error('incremental update unexpectedly deduped: ' + rel)
}
const incrP95 = p95(incrSamples)

// -- path + text queries ---------------------------------------------------
const pathSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const q = i % 3 === 0 ? 'file-' + i : i % 3 === 1 ? 'src/file' : 'file-' + i * 3
  const t0 = performance.now()
  idx.searchPaths(q, 20)
  pathSamples.push(performance.now() - t0)
}
const pathP95 = p95(pathSamples)

const textSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const q = TOKENS[i % TOKENS.length] + ' ' + TOKENS[(i * 3 + 1) % TOKENS.length]
  const t0 = performance.now()
  idx.searchText(q, 20)
  textSamples.push(performance.now() - t0)
}
const textP95 = p95(textSamples)

// The M71 size cap is the steady-state database size: flush the WAL into
// the main file first (health() reports live disk usage, and right after a
// big transaction the bulk still sits in `-wal`).
idx.checkpoint()
const health = idx.health()
const rss = process.memoryUsage().rss / (1024 * 1024)
const initS = initMs / 1000
const extrapolated100kS = FULL ? initS : (initS / FILE_COUNT) * 100_000

console.log(
  '  initial index            :',
  initS.toFixed(2),
  's for',
  FILE_COUNT.toLocaleString('en-US'),
  'files (' + initReport.changed + ' indexed, tree write ' + (writeMs / 1000).toFixed(1) + 's)'
)
if (!FULL)
  console.log('  100k extrapolation       :', extrapolated100kS.toFixed(1), 's (budget < 90 s)')
console.log('  incremental update p95   :', incrP95.toFixed(3), 'ms/file (budget < 100 ms)')
console.log('  path query p95           :', pathP95.toFixed(3), 'ms (budget < 10 ms)')
console.log('  text query p95           :', textP95.toFixed(3), 'ms (budget < 100 ms)')
console.log(
  '  db size                  :',
  (health.dbBytes / (1024 * 1024)).toFixed(1),
  'MB (budget <= 400 MB); rss during build',
  rss.toFixed(0),
  'MB (budget < 200 MB)'
)
console.log('  health                   :', JSON.stringify(health))

idx.close()
fs.rmSync(root, { recursive: true, force: true })

if (FULL) {
  if (initS >= 90)
    throw new Error('100k initial index exceeded the 90 s budget: ' + initS.toFixed(2) + ' s')
  if (health.dbBytes > 400 * 1024 * 1024)
    throw new Error('index exceeded the 400 MB cap: ' + health.dbBytes)
  if (rss >= 200) throw new Error('RSS during build exceeded the 200 MB budget: ' + rss.toFixed(0))
} else if (extrapolated100kS >= 90) {
  throw new Error(
    'linear extrapolation of the 100k initial index exceeds 90 s: ' + extrapolated100kS.toFixed(1)
  )
}
if (incrP95 >= 100)
  throw new Error('incremental update p95 exceeded the 100 ms/file budget: ' + incrP95.toFixed(3))
if (pathP95 >= 10)
  throw new Error('path query p95 exceeded the 10 ms budget: ' + pathP95.toFixed(3))
if (textP95 >= 100)
  throw new Error('text query p95 exceeded the 100 ms budget: ' + textP95.toFixed(3))
