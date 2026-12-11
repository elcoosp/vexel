/**
 * M71 example — the persistent workspace index: SQLite schema, incremental
 * updates, and the three query surfaces.
 *
 * Builds a small workspace, indexes it through the same batched scanner
 * the daemon's initial index uses, then walks the M71 surface
 * (milestones/M71.md):
 *
 *   incremental update  -> content-hash dedupe (unchanged = no-op, changed
 *                          = only that file's derived rows rebuild)
 *   index.files         -> path fuzzy search over the SQLite index
 *   index.symbols       -> symbol search riding the M44 outline seam
 *   index.text          -> trigram text search scored by query containment
 *                          (paths and scores only — never content bytes)
 *   index.health        -> logical counts, the on-disk size, cap state
 *   corruption recovery -> a hostile database file is quarantined and the
 *                          index rebuilds fresh
 *
 * Run: node examples/workspace-index.mts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WorkspaceIndex } from '../packages/companion/src/index/workspace-index.ts'
import { scanWorkspace } from '../packages/companion/src/index/scan.ts'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m71-demo-'))
const dbPath = path.join(root, '.vexel', 'index.sqlite3')
fs.mkdirSync(path.join(root, 'src', 'lib'), { recursive: true })
fs.writeFileSync(
  path.join(root, 'src', 'index.ts'),
  [
    'import { scanWorkspace } from "./lib/scan.ts"',
    'export function buildWorkspaceIndex(root: string): string[] {',
    '  return scanWorkspace(root).map((f) => f.relPath)',
    '}',
  ].join('\n')
)
fs.writeFileSync(
  path.join(root, 'src', 'lib', 'scan.ts'),
  'export function scanWorkspace(root: string): Array<{ relPath: string }> {\n  return []\n}\n'
)

// 1) The initial index: bounded scan + one batched transaction.
const idx = WorkspaceIndex.open({ dbPath })
const scanned = scanWorkspace(root)
const report = idx.updateFiles(
  (function* () {
    for (const e of scanned) {
      yield { relPath: e.relPath, content: fs.readFileSync(path.join(root, e.relPath), 'utf8') }
    }
  })()
)
console.log('[initial]', JSON.stringify(report), 'scanned', scanned.length)

// 2) Incremental updates are content-hash deduped.
const same = idx.updateFile(
  'src/index.ts',
  fs.readFileSync(path.join(root, 'src', 'index.ts'), 'utf8')
)
console.log('[re-index unchanged]', JSON.stringify(same))
const changed = idx.updateFile(
  'src/index.ts',
  'export function buildWorkspaceIndex(root: string): string[] {\n  return scanWorkspace(root).map((f) => f.relPath)\n}\nexport const v2 = true\n'
)
console.log('[re-index changed]', JSON.stringify(changed))

// 3) The three query surfaces.
console.log('[index.files]', JSON.stringify(idx.searchPaths('index')))
console.log('[index.symbols]', JSON.stringify(idx.searchSymbols('buildWorkspaceIndex')))
console.log('[index.text]', JSON.stringify(idx.searchText('workspace index scan')))

// 4) Health: logical counts, the on-disk size (main + WAL), cap state.
idx.checkpoint()
console.log('[index.health]', JSON.stringify(idx.health()))

// 5) Corruption recovery: hostile bytes are quarantined, the index rebuilds.
idx.close()
fs.writeFileSync(dbPath, 'definitely not a SQLite database'.repeat(10))
const revived = WorkspaceIndex.open({ dbPath })
console.log('[after corruption]', JSON.stringify(revived.health()))
console.log(
  '[quarantined]',
  fs.readdirSync(path.dirname(dbPath)).filter((f) => f.includes('corrupt'))
)
revived.close()
fs.rmSync(root, { recursive: true, force: true })
