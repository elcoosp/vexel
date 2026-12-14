/**
 * M71 (milestones/M71.md) — the persistent workspace index (SQLite).
 *
 * "Maintain a persistent per-workspace index with file metadata, symbols
 * from tree-sitter and a trigram index for fast substring/regex search."
 *
 * Acceptance criteria pinned here (milestones/M71.md):
 *   - "Index respects deny rules and secret exclusions." — the exclusion
 *     suite below (metadata-only rows, no content-derived rows).
 *   - "Path query p95 < 10 ms; text query p95 < 100 ms" and the per-file
 *     incremental budget ride the bench
 *     (packages/companion/bench/workspace-index.bench.ts).
 *   - "Property: index equals rebuild-from-scratch after random edits" —
 *     the fast-check property at the bottom (health counts + query result
 *     sets must match a fresh rebuild).
 *   - "Corruption recovery test" — a hostile byte stream is quarantined and
 *     the index rebuilds fresh, never failing open with partial state.
 *
 * Storage: `node:sqlite` (built into Node 22.13+/24 and Bun — zero new
 * dependencies), WAL mode, per-workspace database at `<ws>/.vexel/index.sqlite3`
 * (the M45 packs precedent keeps the data local to the project — privacy:
 * the index stays local and never stores file content, only hashes,
 * symbols and trigrams).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import fc from 'fast-check'
import { afterEach, describe, expect, it } from 'vitest'
import { WorkspaceIndex, type WorkspaceIndexOptions } from '../src/index/workspace-index.ts'
import { scanWorkspace } from '../src/index/scan.ts'
import { RegexOutlineExtractor } from '@vexel/core'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

function tempDir(prefix = 'vexel-index-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function openIndex(opts: Partial<WorkspaceIndexOptions> = {}) {
  const wsRoot = tempDir()
  const dbPath = path.join(wsRoot, '.vexel', 'index.sqlite3')
  fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  const idx = WorkspaceIndex.open({ dbPath, ...opts })
  return { idx, wsRoot, dbPath }
}

const SAMPLE = [
  'import { buildRepoMap } from "./repo-map.ts"',
  'export function buildWorkspaceIndex(root: string): void {',
  '  const entries = scanWorkspace(root)',
  '  for (const entry of entries) console.log(entry)',
  '}',
].join('\n')

describe('M71 schema — WAL, migrations, tables', () => {
  it('creates the files/symbols/trigrams tables at schema version 2 in WAL mode', () => {
    const { idx, dbPath } = openIndex()
    expect(fs.existsSync(dbPath)).toBe(true)
    const health = idx.health()
    expect(health.schemaVersion).toBe(2)
    expect(health.files.total).toBe(0)
    expect(health.symbols).toBe(0)
    expect(health.trigrams).toBe(0)
    idx.close()
  })
})

describe('M71 incremental updates with content-hash dedupe', () => {
  it('indexes a file: metadata, symbols and trigrams land', () => {
    const { idx } = openIndex()
    const report = idx.updateFile('src/index.ts', SAMPLE)
    expect(report.changed).toBe(true)
    const health = idx.health()
    expect(health.files.total).toBe(1)
    expect(health.symbols).toBeGreaterThan(0)
    expect(health.trigrams).toBeGreaterThan(0)
    idx.close()
  })

  it('an unchanged re-index is a hash-deduped no-op', () => {
    const { idx } = openIndex()
    idx.updateFile('src/index.ts', SAMPLE)
    const before = idx.health()
    const report = idx.updateFile('src/index.ts', SAMPLE)
    expect(report.changed).toBe(false)
    const after = idx.health()
    expect(after.trigrams).toBe(before.trigrams)
    expect(after.symbols).toBe(before.symbols)
    idx.close()
  })

  it('a content change replaces the derived rows (old grams vanish)', () => {
    const { idx } = openIndex()
    idx.updateFile('src/index.ts', SAMPLE)
    expect(idx.searchText('scanWorkspace').length).toBeGreaterThan(0)
    // The replacement shares no trigrams with the removed token (the
    // buildWorkspaceIndex family is gone too) so the old grams truly vanish.
    const edited = 'const totally = "different"\nexport const zebra = 7\n'
    idx.updateFile('src/index.ts', edited)
    expect(idx.searchText('totally different').length).toBeGreaterThan(0)
    expect(idx.searchText('scanWorkspace')).toEqual([])
    idx.close()
  })

  it('a removal drops every derived row', () => {
    const { idx } = openIndex()
    idx.updateFile('src/index.ts', SAMPLE)
    idx.updateFile('src/index.ts', null)
    const health = idx.health()
    expect(health.files.total).toBe(0)
    expect(health.trigrams).toBe(0)
    expect(idx.searchText('buildWorkspaceIndex')).toEqual([])
    idx.close()
  })
})

describe('M71 query API — path fuzzy, symbol, trigram text with scoring', () => {
  it('searchPaths ranks fuzzy path matches', () => {
    const { idx, wsRoot } = openIndex()
    fs.mkdirSync(path.join(wsRoot, 'src', 'lib'), { recursive: true })
    idx.updateFile('src/index.ts', SAMPLE)
    idx.updateFile('src/lib/indexer.ts', SAMPLE)
    idx.updateFile('README.md', SAMPLE)
    const hits = idx.searchPaths('index')
    expect(hits.length).toBeGreaterThan(0)
    for (const hit of hits) {
      expect(hit.score).toBeGreaterThan(0)
      expect(hit.relPath).not.toContain('\n')
    }
    expect(hits.some((h) => h.relPath === 'src/index.ts')).toBe(true)
    expect(hits.some((h) => h.relPath === 'src/lib/indexer.ts')).toBe(true)
    idx.close()
  })

  it('searchSymbols finds indexed symbols with kind/line/signature provenance', () => {
    const { idx } = openIndex()
    idx.updateFile('src/index.ts', SAMPLE)
    const hits = idx.searchSymbols('buildWorkspaceIndex')
    expect(hits.length).toBe(1)
    const hit = hits[0]
    expect(hit?.kind).toBe('function')
    expect(hit?.line).toBe(2)
    expect(hit?.signature).toContain('buildWorkspaceIndex')
    idx.close()
  })

  it('searchText scores by query-trigram containment and never returns content', () => {
    const { idx } = openIndex()
    idx.updateFile('src/index.ts', SAMPLE)
    const hits = idx.searchText('workspace index scan')
    expect(hits.length).toBe(1)
    const hit = hits[0]
    expect(hit?.relPath).toBe('src/index.ts')
    expect(hit?.score).toBeGreaterThan(0)
    expect(hit?.score).toBeLessThanOrEqual(1)
    // Privacy: the query API answers paths and scores, never content bytes.
    expect(Object.keys(hit ?? {}).sort()).toEqual(['matched', 'relPath', 'score'])
    idx.close()
  })

  it('a query with no trigram overlap answers an empty list', () => {
    const { idx } = openIndex()
    idx.updateFile('src/index.ts', SAMPLE)
    expect(idx.searchText('zzzqqq')).toEqual([])
    idx.close()
  })
})

describe('M71 acceptance: "Index respects deny rules and secret exclusions"', () => {
  it('deny-glob paths are metadata-only: no symbols, no trigrams, not searchable', () => {
    const { idx } = openIndex({ denyGlobs: ['dist/**'] })
    const report = idx.updateFile('dist/bundle.js', 'const secretKeys = ["k1","k2"]')
    expect(report.excluded).toBe(true)
    expect(idx.searchText('secretKeys')).toEqual([])
    expect(idx.searchSymbols('secretKeys')).toEqual([])
    expect(idx.searchPaths('bundle.js')).toEqual([])
    const health = idx.health()
    expect(health.files.excluded).toBe(1)
    idx.close()
  })

  it('the internal .vexel infrastructure directory is always excluded', () => {
    const { idx } = openIndex()
    const report = idx.updateFile('.vexel/index.sqlite3', 'garbage bytes')
    expect(report.excluded).toBe(true)
    expect(idx.searchPaths('index.sqlite3')).toEqual([])
    idx.close()
  })

  it('an oversized file is metadata-only (the maxFileBytes cap)', () => {
    const { idx } = openIndex({ maxFileBytes: 32 })
    const report = idx.updateFile('src/big.ts', 'x'.repeat(64))
    expect(report.excluded).toBe(true)
    expect(idx.searchText('xxxxx')).toEqual([])
    expect(idx.health().files.excluded).toBe(1)
    idx.close()
  })
})

describe('M71 caps and health', () => {
  it('maxFiles caps the index and reports capped', () => {
    const { idx } = openIndex({ maxFiles: 2 })
    idx.updateFile('a.ts', SAMPLE)
    idx.updateFile('b.ts', SAMPLE)
    const report = idx.updateFile('c.ts', SAMPLE)
    expect(report.capped).toBe(true)
    expect(idx.health().files.total).toBe(2)
    expect(idx.health().capped).toBe(true)
    idx.close()
  })

  it('health reports logical counts and the on-disk size', () => {
    const { idx, dbPath } = openIndex()
    idx.updateFile('src/index.ts', SAMPLE)
    const health = idx.health()
    // The honest size is the main file plus its WAL/SHM sidecars.
    expect(health.dbBytes).toBeGreaterThanOrEqual(fs.statSync(dbPath).size)
    expect(health.dbBytes).toBeGreaterThan(0)
    expect(health.files.total).toBe(1)
    idx.close()
  })

  it('rebuild clears every derived table and reindexes from scratch', () => {
    const { idx } = openIndex()
    idx.updateFile('src/index.ts', SAMPLE)
    idx.updateFile('src/old.ts', SAMPLE)
    idx.updateFile('src/old.ts', null)
    idx.rebuild([{ relPath: 'src/index.ts', content: SAMPLE }])
    const health = idx.health()
    expect(health.files.total).toBe(1)
    expect(idx.searchText('buildWorkspaceIndex').length).toBe(1)
    idx.close()
  })

  it('scanWorkspace honors the ignore integration and the file cap', () => {
    const wsRoot = tempDir()
    fs.mkdirSync(path.join(wsRoot, 'src'), { recursive: true })
    fs.mkdirSync(path.join(wsRoot, 'node_modules', 'pkg'), { recursive: true })
    fs.writeFileSync(path.join(wsRoot, 'src', 'a.ts'), SAMPLE)
    fs.writeFileSync(path.join(wsRoot, 'node_modules', 'pkg', 'b.ts'), SAMPLE)
    const scanned = scanWorkspace(wsRoot)
    expect(scanned.map((e) => e.relPath).sort()).toEqual(['src/a.ts'])
    const capped = scanWorkspace(wsRoot, { maxFiles: 0 })
    expect(capped).toEqual([])
  })
})

describe('M71 corruption recovery', () => {
  it('a hostile database file is quarantined and the index rebuilds fresh', () => {
    const wsRoot = tempDir()
    const dbPath = path.join(wsRoot, '.vexel', 'index.sqlite3')
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    // Close the healthy index fully (checkpointing its WAL) BEFORE the
    // corruption — a leaked second connection would keep the old inode
    // alive and race the quarantine.
    let idx = WorkspaceIndex.open({ dbPath })
    idx.updateFile('src/index.ts', SAMPLE)
    idx.close()
    fs.writeFileSync(dbPath, 'definitely not a SQLite database'.repeat(10))
    idx = WorkspaceIndex.open({ dbPath })
    const health = idx.health()
    expect(health.schemaVersion).toBe(2)
    expect(health.files.total).toBe(0)
    // The corrupt bytes are preserved next to the fresh database.
    const quarantined = fs.readdirSync(path.dirname(dbPath)).filter((f) => f.includes('corrupt'))
    expect(quarantined.length).toBe(1)
    // And the fresh index is fully usable.
    idx.updateFile('src/index.ts', SAMPLE)
    expect(idx.searchText('buildWorkspaceIndex').length).toBe(1)
    idx.close()
  })
})

describe('M71 property: index equals rebuild-from-scratch after random edits', () => {
  it('incremental updates converge to the same logical state as a fresh rebuild', () => {
    const contents = [SAMPLE, SAMPLE.replace('scanWorkspace', 'walkTree'), 'const small = 1\n']
    const pathsArb = fc.constantFrom('a.ts', 'src/b.ts', 'src/deep/c.ts')
    const contentArb = fc.constantFrom(...contents)
    fc.assert(
      fc.property(
        fc.array(fc.tuple(pathsArb, contentArb, fc.boolean()), { minLength: 0, maxLength: 30 }),
        (ops) => {
          const dir = tempDir()
          const dbA = path.join(dir, 'incremental.sqlite3')
          const dbB = path.join(dir, 'rebuild.sqlite3')
          const incremental = WorkspaceIndex.open({ dbPath: dbA })
          const present = new Map<string, string>()
          for (const [relPath, content, remove] of ops) {
            if (remove) {
              incremental.updateFile(relPath, null)
              present.delete(relPath)
            } else {
              incremental.updateFile(relPath, content)
              present.set(relPath, content)
            }
          }
          const rebuilt = WorkspaceIndex.open({ dbPath: dbB })
          rebuilt.rebuild(
            [...present.entries()].map(([relPath, content]) => ({ relPath, content }))
          )
          const a = incremental.health()
          const b = rebuilt.health()
          expect(a.files.total).toBe(b.files.total)
          expect(a.files.excluded).toBe(b.files.excluded)
          expect(a.symbols).toBe(b.symbols)
          expect(a.trigrams).toBe(b.trigrams)
          const qa = incremental.searchText('workspace index')
          const qb = rebuilt.searchText('workspace index')
          expect(qa.map((h) => h.relPath).sort()).toEqual(qb.map((h) => h.relPath).sort())
          incremental.close()
          rebuilt.close()
        }
      ),
      { numRuns: 12 }
    )
  })
})

describe('M71 symbols ride the M44 outline seam', () => {
  it('the injected extractor wins; the bundled RegexOutlineExtractor is the default', () => {
    const { idx } = openIndex()
    idx.updateFile('src/index.ts', SAMPLE)
    const health = idx.health()
    expect(health.symbols).toBeGreaterThan(0)
    expect(idx.searchSymbols('buildWorkspaceIndex')[0]?.extractor).toBe('regex')
    idx.close()

    const custom = new RegexOutlineExtractor()
    const { idx: idx2 } = openIndex({ extractor: custom })
    idx2.updateFile('src/index.ts', SAMPLE)
    expect(idx2.searchSymbols('buildWorkspaceIndex')[0]?.extractor).toBe('regex')
    idx2.close()
  })
})

describe('M71 incremental updates driven by the watcher (daemon E2E)', () => {
  it('a watcher-sensed file lands in the index without any explicit index.* write', async () => {
    const net = await import('node:net')
    const { startCompanionDaemon, socketTransport } = await import('../src/daemon.ts')
    const { createCompanionSession } = await import('@vexel/protocol')
    const { makeSkillsDir, tempDir: helperTempDir } = await import('./helpers.ts')
    const wsRoot = helperTempDir('vexel-index-daemon-')
    const skillsDir = makeSkillsDir()
    cleanups.push(() => {
      fs.rmSync(wsRoot, { recursive: true, force: true })
      fs.rmSync(skillsDir, { recursive: true, force: true })
    })
    fs.mkdirSync(path.join(wsRoot, 'src'), { recursive: true })
    const dirs = {
      socketPath: path.join(
        os.tmpdir(),
        'vexel-idx-' + Math.random().toString(36).slice(2) + '.sock'
      ),
      stateDir: fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-idx-state-')),
      logDir: fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-idx-log-')),
      lockPath: '',
    }
    dirs.lockPath = path.join(dirs.stateDir, 'daemon.lock')
    cleanups.push(() => fs.rmSync(dirs.stateDir, { recursive: true, force: true }))
    cleanups.push(() => fs.rmSync(dirs.logDir, { recursive: true, force: true }))
    const daemon = await startCompanionDaemon({
      dirs,
      workspaces: [{ id: 'ws-idx2', name: 'idx2', path: wsRoot }],
      skillsDir,
      watch: true,
      index: true,
      debounceMs: 10,
    })
    cleanups.push(() => daemon.stop())
    const session = createCompanionSession(
      socketTransport(net.createConnection(daemon.socketPath)),
      {
        caps: ['index'],
        handshakeTimeoutMs: 10_000,
      }
    ).session
    const ready = await session.ready
    expect(ready.ok).toBe(true)
    fs.writeFileSync(path.join(wsRoot, 'src', 'fresh.ts'), 'export const freshToken = 42\n')
    // The watcher batch → applyChange → the trigram query finds it.
    const deadline = Date.now() + 4000
    let found = false
    while (Date.now() < deadline && !found) {
      const res = await session.request('index.text', { ws: 'ws-idx2', q: 'freshtoken' })
      if (res.ok && (res.value as { hits: unknown[] }).hits.length > 0) found = true
      else await new Promise((r) => setTimeout(r, 25))
    }
    expect(found).toBe(true)
    session.close()
  })
})

describe('M71 wire methods — index.{files,symbols,text,health,rebuild}', () => {
  it('serve queries over the index capability with a mounted store', async () => {
    const { createServiceHost } = await import('../src/services/index.ts')
    const { makeSkillsDir, tempDir: helperTempDir } = await import('./helpers.ts')
    const wsRoot = helperTempDir('vexel-index-wire-')
    const skillsDir = makeSkillsDir()
    cleanups.push(() => {
      fs.rmSync(wsRoot, { recursive: true, force: true })
      fs.rmSync(skillsDir, { recursive: true, force: true })
    })
    fs.mkdirSync(path.join(wsRoot, 'src'), { recursive: true })
    fs.writeFileSync(path.join(wsRoot, 'src', 'index.ts'), SAMPLE)
    const dbPath = path.join(wsRoot, '.vexel', 'index.sqlite3')
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    const realIndex = WorkspaceIndex.open({ dbPath })
    realIndex.updateFile('src/index.ts', SAMPLE)
    cleanups.push(() => realIndex.close())
    const host = createServiceHost({
      workspaces: [{ id: 'ws-idx', name: 'idx', path: wsRoot }],
      skillsDir,
      indexes: {
        open: async () => realIndex,
        applyChange: async () => {},
      },
    })
    const call = (method: string, params?: unknown): Promise<unknown> =>
      host.dispatch({
        method,
        params: params ?? {},
        caps: ['index', 'fs.read'],
        signal: new AbortController().signal,
      })
    const files = (await call('index.files', { ws: 'ws-idx', q: 'index' })) as {
      hits: Array<{ relPath: string }>
    }
    expect(files.hits.some((h) => h.relPath === 'src/index.ts')).toBe(true)
    const symbols = (await call('index.symbols', { ws: 'ws-idx', q: 'buildWorkspaceIndex' })) as {
      hits: Array<{ name: string }>
    }
    expect(symbols.hits[0]?.name).toBe('buildWorkspaceIndex')
    const text = (await call('index.text', { ws: 'ws-idx', q: 'workspace index' })) as {
      hits: Array<{ relPath: string }>
    }
    expect(text.hits.length).toBe(1)
    const health = (await call('index.health', { ws: 'ws-idx' })) as {
      health: { files: { total: number } }
    }
    expect(health.health.files.total).toBe(1)
  })

  it('an unmounted index store answers E_INVALID instead of failing silently', async () => {
    const { createServiceHost } = await import('../src/services/index.ts')
    const { makeSkillsDir, tempDir: helperTempDir } = await import('./helpers.ts')
    const wsRoot = helperTempDir('vexel-index-wire-')
    const skillsDir = makeSkillsDir()
    cleanups.push(() => {
      fs.rmSync(wsRoot, { recursive: true, force: true })
      fs.rmSync(skillsDir, { recursive: true, force: true })
    })
    const host = createServiceHost({
      workspaces: [{ id: 'ws-x', name: 'x', path: wsRoot }],
      skillsDir,
    })
    await expect(
      host.dispatch({
        method: 'index.text',
        params: { ws: 'ws-x', q: 'anything' },
        caps: ['index'],
        signal: new AbortController().signal,
      })
    ).rejects.toMatchObject({ code: 'E_INVALID' })
  })
})

describe('M117 exact lookups — hasPath / hasSymbol (the answer-grounding port)', () => {
  it('answers definitive existence for indexed and absent paths and symbols', () => {
    const { idx } = openIndex()
    idx.updateFile('src/index.ts', SAMPLE)
    expect(idx.hasPath('src/index.ts')).toBe(true)
    expect(idx.hasPath('src/ghost.ts')).toBe(false)
    expect(idx.hasPath('')).toBe(false)
    expect(idx.hasSymbol('buildWorkspaceIndex')).toBe(true)
    expect(idx.hasSymbol('buildWorkspaceIndez')).toBe(false)
    expect(idx.hasSymbol('')).toBe(false)
    idx.close()
  })

  it('the grounding.check route resolves over the index and the root manifests', async () => {
    const { createServiceHost } = await import('../src/services/index.ts')
    const { makeSkillsDir, tempDir: helperTempDir } = await import('./helpers.ts')
    const wsRoot = helperTempDir('vexel-grounding-ws-')
    const skillsDir = makeSkillsDir()
    cleanups.push(() => {
      fs.rmSync(wsRoot, { recursive: true, force: true })
      fs.rmSync(skillsDir, { recursive: true, force: true })
    })
    fs.mkdirSync(path.join(wsRoot, 'src'), { recursive: true })
    fs.writeFileSync(
      path.join(wsRoot, 'package.json'),
      JSON.stringify({ name: 'ws-fixture', dependencies: { leftpad: '^1.0.0' } })
    )
    fs.writeFileSync(path.join(wsRoot, 'src', 'index.ts'), SAMPLE)
    const dbPath = path.join(wsRoot, '.vexel', 'index.sqlite3')
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    const realIndex = WorkspaceIndex.open({ dbPath })
    realIndex.updateFile('src/index.ts', SAMPLE)
    cleanups.push(() => realIndex.close())
    const host = createServiceHost({
      workspaces: [{ id: 'ws-grounding', name: 'grounding', path: wsRoot }],
      skillsDir,
      indexes: {
        open: async () => realIndex,
        applyChange: async () => {},
      },
    })
    const dispatch = (
      code: string
    ): Promise<{ skipped: boolean; annotations: Array<{ kind: string; text: string }> }> =>
      host.dispatch({
        method: 'grounding.check',
        params: { ws: 'ws-grounding', path: 'src/index.ts', code },
        caps: ['index'],
        signal: new AbortController().signal,
      }) as Promise<{ skipped: boolean; annotations: Array<{ kind: string; text: string }> }>
    // The unknown relative import resolves against the block path and misses.
    const missing = await dispatch("import { ghost } from './ghost-util.ts'")
    expect(missing.skipped).toBe(false)
    expect(
      missing.annotations.some(
        (a) => a.kind === 'unknown-import' && a.text.includes('ghost-util.ts')
      )
    ).toBe(true)
    // The declared package import is honored through the parsed manifest.
    const declared = await dispatch("import { thing } from 'leftpad'")
    expect(declared.annotations).toEqual([])
    // An undeclared package import flags against the parsed manifest.
    const undeclared = await dispatch("import { thing } from 'not-a-dep'")
    expect(
      undeclared.annotations.some((a) => a.kind === 'unknown-import' && a.text === 'not-a-dep')
    ).toBe(true)
  })
})
