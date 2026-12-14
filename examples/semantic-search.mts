/**
 * M107 — the hybrid semantic search engine without a browser: the chunking
 * (core chunkByOutline over the symbol outline), the reciprocal-rank
 * fusion, and the explanations, over an indexed fixture workspace (the
 * same core seam the `search.code` semantic mode calls on the bridge and
 * the companion — the companion fuses the persisted SQLite cosine ranks;
 * this example runs the bounded embed-scan path so it needs no daemon).
 *
 * Run: node examples/semantic-search.mts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chunkByOutline, runSemanticSearch } from '../packages/core/src/semantic.ts'
import { embedText } from '../packages/core/src/embeddings.ts'
import { RegexOutlineExtractor } from '../packages/core/src/repo-map.ts'
import { trigramOverlapScore, trigramSet } from '../packages/core/src/trigram.ts'
import { WorkspaceIndex } from '../packages/companion/src/index/workspace-index.ts'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-semantic-example-'))
fs.mkdirSync(path.join(root, 'src'), { recursive: true })
fs.writeFileSync(
  path.join(root, 'src', 'fence.ts'),
  [
    'export function renderFence(code, lang) {',
    '  // Collision-safe fencing: the longest backtick run inside',
    '  // the payload decides the fence width.',
    '  const fence = "`".repeat(longestRun(code) + 1)',
    '  return fence + lang + "\\n" + code',
    '}',
    '',
    'export function longestRun(code) {',
    '  let best = 0',
    '  for (const run of code.split("`")) best = Math.max(best, run.length + 1)',
    '  return best',
    '}',
  ].join('\n')
)
fs.writeFileSync(
  path.join(root, 'src', 'debounce.ts'),
  [
    'export function createDebounce(ms) {',
    '  // Coalesces watcher bursts into one batch tick.',
    '  let t = null',
    '  return (fn) => { if (t) clearTimeout(t); t = setTimeout(fn, ms) }',
    '}',
  ].join('\n')
)

// The companion index derives the vectors on the same updateFile path the
// watcher feeds (schema v2: semantic_files + semantic_chunks in the SAME
// SQLite database, content-hash deduped like the M71 rows).
const dbPath = path.join(root, '.vexel', 'index.sqlite3')
fs.mkdirSync(path.dirname(dbPath), { recursive: true })
const idx = WorkspaceIndex.open({ dbPath })
for (const rel of ['src/fence.ts', 'src/debounce.ts']) {
  idx.updateFile(rel, fs.readFileSync(path.join(root, rel), 'utf8'))
}
console.log('[health]', JSON.stringify(idx.health().semantic))

// The chunking the vectors were derived from: symbol start-line boundaries.
const outline = new RegexOutlineExtractor().extract(
  'src/fence.ts',
  fs.readFileSync(path.join(root, 'src/fence.ts'), 'utf8')
)
console.log(
  '[chunks]',
  chunkByOutline(fs.readFileSync(path.join(root, 'src/fence.ts'), 'utf8'), outline.symbols).map(
    (c) => 'L' + c.startLine + '-L' + c.endLine + ' ' + (c.symbol ?? '(preamble)')
  )
)

// The hybrid query: lexical leg = trigram containment (the companion's M71
// rank), semantic leg = the persisted cosine ranks, fused by RRF.
const q = 'backtick fence width'
const grams = trigramSet(q)
const lexical = idx
  .listPaths()
  .map((rel) => ({
    relPath: rel,
    score: trigramOverlapScore(grams, trigramSet(fs.readFileSync(path.join(root, rel), 'utf8'))),
  }))
  .filter((h) => h.score > 0)
  .sort((a, b) => b.score - a.score)
const res = await runSemanticSearch(
  { q, lexicalRanks: lexical, contextLines: 2 },
  {
    candidates: () => idx.listPaths(),
    read: (rel) => fs.readFileSync(path.join(root, rel), 'utf8'),
    outline: (relPath, content) => {
      try {
        return new RegexOutlineExtractor().extract(relPath, content)
      } catch {
        return null
      }
    },
    embed: (text) => embedText(text),
    semanticRanks: (query) =>
      idx.searchSemantic(query, 20).map((h) => ({
        relPath: h.relPath,
        score: h.score,
        chunk: h.chunk,
      })),
  }
)
for (const hit of res.hits) {
  console.log('[hit]', hit.relPath, hit.explanation)
  console.log('      ' + hit.snippet.split('\n')[0])
}
idx.close()
