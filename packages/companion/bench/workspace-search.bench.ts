/**
 * M72 bench — code search over the index-backed companion path.
 *
 * M72 (milestones/M72.md) budget: "Search results appear < 150 ms for 100k
 * files." Default mode builds a 2,000-file synthetic tree (indexed, then
 * searched through the same candidate order the search.code wire method
 * uses: trigram affinity first, then the stable path list) and asserts the
 * query p95 budget; `--full` builds the full 100,000-file tree and asserts
 * the budget on the real numbers.
 *
 * Run: `pnpm bench` (root) or `node packages/companion/bench/workspace-search.bench.ts [--full]`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runCodeSearch } from '@vexel/core'
import { WorkspaceIndex } from '../src/index/workspace-index.ts'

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

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-search-bench-'))
fs.mkdirSync(path.join(root, 'src'), { recursive: true })
for (let i = 0; i < FILE_COUNT; i++) {
  const a = TOKENS[i % TOKENS.length]
  const b = TOKENS[(i * 7 + 3) % TOKENS.length]
  fs.writeFileSync(
    path.join(root, 'src', 'file-' + i + '.ts'),
    'import { h' +
      (i % 97) +
      ' } from "./m-' +
      (i % 40) +
      '.ts"\nexport function ' +
      a +
      i +
      '(x: string) { return "' +
      b +
      '" + x }\n'
  )
}

const dbPath = path.join(root, '.vexel', 'index.sqlite3')
fs.mkdirSync(path.dirname(dbPath), { recursive: true })
const idx = WorkspaceIndex.open({ dbPath })
const scanned = fs.readdirSync(path.join(root, 'src'))
const entries = (function* () {
  for (const rel of scanned) {
    yield { relPath: 'src/' + rel, content: fs.readFileSync(path.join(root, 'src', rel), 'utf8') }
  }
})()
idx.updateFiles(entries)

console.log(
  'M72 workspace-search bench (' +
    FILE_COUNT.toLocaleString('en-US') +
    ' files' +
    (FULL ? ', FULL' : '') +
    '):'
)
const samples: number[] = []
for (let i = 0; i < 60; i++) {
  const q = TOKENS[i % TOKENS.length]
  const t0 = performance.now()
  const affinity = idx.searchText(q, 512).map((h) => h.relPath)
  const seen = new Set(affinity)
  const candidates = [...affinity, ...idx.listPaths().filter((r) => !seen.has(r))]
  const res = await runCodeSearch(
    { q, limit: 50, maxScans: 2000, symbolLimit: 20, pathLimit: 10 },
    {
      candidates: () => candidates,
      read: async (rel) => {
        try {
          return fs.readFileSync(path.join(root, rel), 'utf8')
        } catch {
          return null
        }
      },
    }
  )
  samples.push(performance.now() - t0)
  if (res.matches.length === 0) throw new Error('search unexpectedly empty for ' + q)
}
const queryP95 = p95(samples)
console.log('  search p95               :', queryP95.toFixed(1), 'ms (budget < 150 ms)')
idx.close()
fs.rmSync(root, { recursive: true, force: true })
if (queryP95 >= 150)
  throw new Error('search p95 exceeded the 150 ms budget: ' + queryP95.toFixed(1))
