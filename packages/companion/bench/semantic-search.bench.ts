/**
 * M107 bench — semantic hybrid search over the index-backed companion path.
 *
 * M107 (milestones/M107.md) acceptance criteria and budget:
 *   - "Index update < 1 s per changed file." — the incremental semantic
 *     derive (chunks + vectors + doc vector) rides the same updateFile
 *     path; the bench asserts the per-update p95 budget on the synthetic
 *     tree and `--full` runs the 100,000-file build for the honest number.
 *   - "Hybrid ranking beats lexical-only by ≥ 20% MRR on the eval set." —
 *     pinned by packages/core/test/semantic.test.ts (the corpus harness);
 *     the bench measures the query cost, not the quality.
 *   - Query cost: searchSemantic (cosine over the persisted doc vectors)
 *     plus the fused hybrid query through core/runSemanticSearch answer
 *     inside the M72 search budget neighborhood (< 150 ms for the default
 *     2,000-file tree).
 *
 * Run: `pnpm bench` (root) or `node packages/companion/bench/semantic-search.bench.ts [--full]`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  embedText,
  RegexOutlineExtractor,
  runSemanticSearch,
  trigramOverlapScore,
  trigramSet,
} from '@vexel/core'
import { WorkspaceIndex } from '../src/index/workspace-index.ts'

/** Chunk boundaries only need symbol start lines (the bundled extractor). */
const SEMANTIC_OUTLINE = new RegexOutlineExtractor()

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

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-semantic-bench-'))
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
      'Fn' +
      i +
      '(x: string) {\n  // ' +
      a +
      ' ' +
      b +
      ' helper\n  return "' +
      b +
      '" + x\n}\n'
  )
}

const dbPath = path.join(root, '.vexel', 'index.sqlite3')
fs.mkdirSync(path.dirname(dbPath), { recursive: true })
const idx = WorkspaceIndex.open({ dbPath })

// The initial build: every file rides ONE updateFile (the watcher feed).
const buildStart = process.hrtime.bigint()
const files = fs.readdirSync(path.join(root, 'src'))
for (const rel of files) {
  idx.updateFile('src/' + rel, fs.readFileSync(path.join(root, 'src', rel), 'utf8'))
}
const buildMs = Number(process.hrtime.bigint() - buildStart) / 1e6

// AC: "Index update < 1 s per changed file." — one changed file per sample.
const updateSamples: number[] = []
for (let i = 0; i < 40; i++) {
  const rel = 'src/file-' + i + '.ts'
  const before = fs.readFileSync(path.join(root, rel), 'utf8')
  fs.writeFileSync(path.join(root, rel), before + '\n// touch ' + i + '\n')
  const t0 = process.hrtime.bigint()
  idx.updateFile(rel, fs.readFileSync(path.join(root, rel), 'utf8'))
  updateSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

// Query cost: the persisted cosine leg alone, then the fused hybrid query.
const query = 'watcher budget helper'
const semanticSamples: number[] = []
for (let i = 0; i < 30; i++) {
  const t0 = process.hrtime.bigint()
  idx.searchSemantic(query + ' ' + String(i % 5), 20)
  semanticSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const candidates = idx.listPaths()
const candidatesFiltered = candidates.filter((rel) => rel.startsWith('src/'))
const lexical = query.split(' ').flatMap((token) => {
  const grams = trigramSet(token)
  return candidatesFiltered
    .map((rel) => ({
      relPath: rel,
      score: trigramOverlapScore(grams, trigramSet(rel)),
    }))
    .filter((h) => h.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 512)
})
const hybridSamples: number[] = []
for (let i = 0; i < 10; i++) {
  const t0 = process.hrtime.bigint()
  await runSemanticSearch(
    {
      q: query + ' ' + String(i % 5),
      lexicalRanks: lexical,
      maxScans: 512,
    },
    {
      candidates: () => candidatesFiltered,
      read: (rel) => fs.readFileSync(path.join(root, rel), 'utf8'),
      outline: (relPath, content) => SEMANTIC_OUTLINE.extract(relPath, content),
      embed: (text) => embedText(text),
      semanticRanks: (q) =>
        idx.searchSemantic(q, 512).map((h) => ({
          relPath: h.relPath,
          score: h.score,
          chunk: h.chunk,
        })),
    }
  )
  hybridSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const health = idx.health()
idx.close()

const updateP95 = p95(updateSamples)
const semanticP95 = p95(semanticSamples)
const hybridP95 = p95(hybridSamples)
console.log(
  JSON.stringify(
    {
      files: FILE_COUNT,
      buildMs: Number(buildMs.toFixed(1)),
      semanticFiles: health.semantic.files,
      semanticChunks: health.semantic.chunks,
      updateP95Ms: Number(updateP95.toFixed(3)),
      semanticQueryP95Ms: Number(semanticP95.toFixed(3)),
      hybridQueryP95Ms: Number(hybridP95.toFixed(3)),
    },
    null,
    2
  )
)

const BUDGET_UPDATE_MS = 1000 // "Index update < 1 s per changed file."
const BUDGET_QUERY_MS = FULL ? 150 : 150 // the M72 search budget neighborhood
if (updateP95 > BUDGET_UPDATE_MS) {
  console.error(
    'FAIL: update p95 ' + updateP95.toFixed(3) + ' ms exceeds ' + BUDGET_UPDATE_MS + ' ms'
  )
  process.exit(1)
}
if (semanticP95 > BUDGET_QUERY_MS) {
  console.error(
    'FAIL: semantic query p95 ' + semanticP95.toFixed(3) + ' ms exceeds ' + BUDGET_QUERY_MS + ' ms'
  )
  process.exit(1)
}
if (hybridP95 > BUDGET_QUERY_MS) {
  console.error(
    'FAIL: hybrid query p95 ' + hybridP95.toFixed(3) + ' ms exceeds ' + BUDGET_QUERY_MS + ' ms'
  )
  process.exit(1)
}
console.log('PASS update<1s, semantic+hybrid query p95 <= ' + BUDGET_QUERY_MS + ' ms')
