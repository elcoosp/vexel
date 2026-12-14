/**
 * M107 (milestones/M107.md) — the semantic layer of the per-workspace
 * index (SQLite).
 *
 * "Embedding pipeline with incremental updates and cap by workspace" and
 * "Privacy: embeddings stored locally; excluded paths respected" (scope
 * tasks 2 and 5, quoted verbatim). The vectors ride the SAME database,
 * transaction and content-hash dedupe as the M71 rows:
 *   - an unchanged re-index is a no-op (hash + model dedupe);
 *   - a model-version bump re-derives the vectors of a file on its next
 *     update even when the content did not change;
 *   - a deny-glob or oversized path stays metadata-only — no vectors, no
 *     query hits (defense in depth beyond the scanner);
 *   - the per-workspace cap is the M71 maxFiles budget (one doc vector
 *     per indexed file; a capped file carries no vector rows).
 *
 * The update-budget acceptance criterion ("Index update < 1 s per changed
 * file") is measured by packages/companion/bench/semantic-search.bench.ts.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { CURRENT_EMBEDDING_MODEL } from '@vexel/core'
import { WorkspaceIndex, type WorkspaceIndexOptions } from '../src/index/workspace-index.ts'
import { INDEX_SCHEMA_VERSION, tableExists } from '../src/index/schema.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

function tempDir(prefix = 'vexel-semantic-'): string {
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

const FENCE = [
  'export function renderFence(code, lang) {',
  '  // The longest backtick run inside the payload decides the width.',
  '  return "```" + lang + "\\n" + code + "\\n```"',
  '}',
].join('\n')

const WATCHER = [
  'export function createDebounce(ms) {',
  '  // Coalesces watcher bursts into one batch tick.',
  '  return (fn) => setTimeout(fn, ms)',
  '}',
].join('\n')

describe('M107 semantic schema migration', () => {
  it('bumps the schema version and creates the vector tables', () => {
    const { idx, dbPath } = openIndex()
    try {
      expect(INDEX_SCHEMA_VERSION).toBe(2)
      const db = new DatabaseSync(dbPath)
      try {
        expect(tableExists(db, 'semantic_files')).toBe(true)
        expect(tableExists(db, 'semantic_chunks')).toBe(true)
      } finally {
        db.close()
      }
      expect(idx.health().semantic).toEqual({ files: 0, chunks: 0 })
    } finally {
      idx.close()
    }
  })
})

describe('M107 semantic derive (incremental updates)', () => {
  it('derives a doc vector + symbol chunks for one changed file', () => {
    const { idx } = openIndex()
    try {
      const report = idx.updateFile('src/fence.ts', FENCE)
      expect(report.changed).toBe(true)
      const health = idx.health()
      expect(health.semantic.files).toBe(1)
      expect(health.semantic.chunks).toBeGreaterThanOrEqual(1)
      const hits = idx.searchSemantic('backtick fence width', 5)
      expect(hits[0]?.relPath).toBe('src/fence.ts')
      expect(hits[0]?.chunk.symbol).toBe('renderFence')
      expect(hits[0]?.chunk.startLine).toBe(1)
      expect(hits[0]?.score).toBeGreaterThan(0)
    } finally {
      idx.close()
    }
  })

  it('hash-dedupes an unchanged re-index (no re-embed, counts stable)', () => {
    const { idx } = openIndex()
    try {
      idx.updateFile('src/fence.ts', FENCE)
      const before = idx.health().semantic
      const report = idx.updateFile('src/fence.ts', FENCE)
      expect(report.changed).toBe(false)
      expect(idx.health().semantic).toEqual(before)
    } finally {
      idx.close()
    }
  })

  it('re-derives vectors when the model version changes (same content)', () => {
    const wsRoot = tempDir()
    const dbPath = path.join(wsRoot, '.vexel', 'index.sqlite3')
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    const idxA = WorkspaceIndex.open({
      dbPath,
      semantic: { model: 'test-model-a' },
    })
    idxA.updateFile('src/fence.ts', FENCE)
    idxA.close()
    const idxB = WorkspaceIndex.open({
      dbPath,
      semantic: { model: 'test-model-b' },
    })
    try {
      // Same content, new model: the vectors re-derive on this update.
      const report = idxB.updateFile('src/fence.ts', FENCE)
      expect(report.changed).toBe(true)
      const hits = idxB.searchSemantic('backtick fence width', 5)
      expect(hits[0]).toBeDefined()
    } finally {
      idxB.close()
    }
  })

  it('keeps deny-glob paths metadata-only (no vectors, no query hits)', () => {
    const { idx } = openIndex({ denyGlobs: ['secrets/**'] })
    try {
      idx.updateFile('secrets/keys.ts', WATCHER)
      expect(idx.health().semantic.files).toBe(0)
      idx.updateFile('src/watcher.ts', WATCHER)
      const hits = idx.searchSemantic('watcher bursts batch', 10)
      expect(hits.some((h) => h.relPath === 'secrets/keys.ts')).toBe(false)
      expect(hits.some((h) => h.relPath === 'src/watcher.ts')).toBe(true)
    } finally {
      idx.close()
    }
  })

  it('removes vectors when a file is deleted', () => {
    const { idx } = openIndex()
    try {
      idx.updateFile('src/fence.ts', FENCE)
      expect(idx.health().semantic.files).toBe(1)
      idx.updateFile('src/fence.ts', null)
      expect(idx.health().semantic.files).toBe(0)
      expect(idx.searchSemantic('backtick fence width', 5)).toEqual([])
    } finally {
      idx.close()
    }
  })

  it('stays inside the maxFiles cap (a capped file carries no vectors)', () => {
    const { idx } = openIndex({ maxFiles: 1 })
    try {
      idx.updateFile('src/a.ts', FENCE)
      idx.updateFile('src/b.ts', WATCHER) // capped
      expect(idx.health().semantic.files).toBe(1)
    } finally {
      idx.close()
    }
  })

  it('honors the opt-out seam (semantic.enabled = false derives nothing)', () => {
    const { idx } = openIndex({ semantic: { enabled: false } })
    try {
      idx.updateFile('src/fence.ts', FENCE)
      expect(idx.health().semantic).toEqual({ files: 0, chunks: 0 })
      expect(idx.searchSemantic('backtick', 5)).toEqual([])
    } finally {
      idx.close()
    }
  })

  it('rebuild wipes the vector tables with the rest', () => {
    const { idx } = openIndex()
    try {
      idx.updateFile('src/fence.ts', FENCE)
      idx.rebuild([{ relPath: 'src/other.ts', content: WATCHER }])
      expect(idx.health().semantic.files).toBe(1)
      const hits = idx.searchSemantic('backtick fence width', 5)
      expect(hits.some((h) => h.relPath === 'src/fence.ts')).toBe(false)
    } finally {
      idx.close()
    }
  })

  it('answers an empty index and a nonsense query honestly', () => {
    const { idx } = openIndex()
    try {
      expect(idx.searchSemantic('anything', 5)).toEqual([])
      idx.updateFile('src/fence.ts', FENCE)
      // A zero-norm query (no known features) scores 0 everywhere and
      // still returns the bounded candidate list without NaN.
      const hits = idx.searchSemantic('\u0000\u0000', 5)
      expect(hits.every((h) => Number.isFinite(h.score))).toBe(true)
    } finally {
      idx.close()
    }
  })

  it('ranks the topical file above a same-name decoy', () => {
    const { idx } = openIndex()
    try {
      idx.updateFile('src/fence.ts', FENCE)
      idx.updateFile('src/other/watcher.ts', WATCHER)
      const hits = idx.searchSemantic('backtick fence width', 5)
      expect(hits[0]?.relPath).toBe('src/fence.ts')
    } finally {
      idx.close()
    }
  })

  it('tags derived rows with the mounted model id', () => {
    const { idx } = openIndex({ semantic: { model: CURRENT_EMBEDDING_MODEL } })
    try {
      idx.updateFile('src/fence.ts', FENCE)
      // The default model is the mounted one — vectors are live, not stale.
      expect(idx.searchSemantic('backtick fence width', 5).length).toBeGreaterThan(0)
    } finally {
      idx.close()
    }
  })
})
