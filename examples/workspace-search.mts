/**
 * M72 — the code-search engine without a browser: one `runCodeSearch` call
 * over an indexed fixture workspace (the same core seam the bridge route
 * POST /v1/search/code and the companion `search.code` wire method call),
 * the three result groups (files, symbols, matches), accurate line ranges,
 * deny-glob exclusion and the snippet-pack render for one-click attach.
 *
 * Run: node examples/workspace-search.mts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runCodeSearch, renderSearchPack } from '../packages/core/src/search.ts'
import { WorkspaceIndex } from '../packages/companion/src/index/workspace-index.ts'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-search-example-'))
fs.mkdirSync(path.join(root, 'src'), { recursive: true })
fs.mkdirSync(path.join(root, 'vendor'), { recursive: true })
fs.writeFileSync(
  path.join(root, 'src', 'app.ts'),
  'const needle = 1\nexport function needleTool() {\n  return needle\n}\n'
)
fs.writeFileSync(path.join(root, 'vendor', 'lib.js'), 'needle vendored\n')

const dbPath = path.join(root, '.vexel', 'index.sqlite3')
fs.mkdirSync(path.dirname(dbPath), { recursive: true })
const idx = WorkspaceIndex.open({ dbPath })
idx.updateFile('src/app.ts', fs.readFileSync(path.join(root, 'src', 'app.ts'), 'utf8'))
idx.updateFile('vendor/lib.js', fs.readFileSync(path.join(root, 'vendor', 'lib.js'), 'utf8'))

const affinity = idx.searchText('needle', 512).map((h) => h.relPath)
const seen = new Set(affinity)
const candidates = [...affinity, ...idx.listPaths().filter((r) => !seen.has(r))]
const res = await runCodeSearch(
  { q: 'needle', denyGlobs: ['vendor/**'], contextLines: 2, pathLimit: 5 },
  {
    candidates: () => candidates,
    read: async (rel) => fs.readFileSync(path.join(root, rel), 'utf8'),
  }
)
console.log(
  '[files]',
  res.files.map((f) => f.relPath)
)
console.log(
  '[matches]',
  res.matches.map((m) => m.relPath + ':' + m.line + '-' + m.endLine)
)
console.log('[pack]\n' + renderSearchPack(res.matches, { query: res.q, truncated: res.truncated }))

idx.close()
fs.rmSync(root, { recursive: true, force: true })
