/**
 * M128 (milestones/M128.md) — the persistent knowledge store over the
 * per-workspace SQLite database ("<ws>/.vexel/knowledge.sqlite3", its own
 * file so the M71 code index schema stays untouched).
 *
 * Pins the store half of "Index and attach local documents … with
 * chunking and semantic retrieval":
 *   - ingest rides the M106 embedding engine (int8 BLOB vectors) and the
 *     core chunk planner, deduped by content hash;
 *   - search fuses the semantic leg (cosine over quantized vectors) with
 *     the lexical leg (core trigram overlap) deterministically;
 *   - removal cascades; corruption quarantines and rebuilds (the M71
 *     discipline).
 *
 * Acceptance criteria served: "Extraction fidelity ≥ target on the
 * corpus." (the corpus itself lives in knowledge-extract.test.ts),
 * "Provenance accurate." (headingPath/page round-trip through the rows),
 * "Extractors sandboxed." (the store clamps the chunk planner's caps).
 */
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { formatKnowledgeCitation, type ExtractedDocument, type KnowledgeSection } from '@vexel/core'
import { KnowledgeIndex } from '../src/knowledge/knowledge-index'

// ---- Fixtures -------------------------------------------------------------

function section(
  text: string,
  headingPath: string[],
  page: number | null,
  order: number
): KnowledgeSection {
  return { headingPath, page, order, text }
}

function doc(): ExtractedDocument {
  return {
    title: 'API Spec',
    sections: [
      section('Install the tool before configuring keys.', ['Setup'], null, 0),
      section(
        'Bearer tokens authenticate every request to the daemon.',
        ['Setup', 'Auth'],
        null,
        1
      ),
    ],
  }
}

let dir = ''

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'vexel-knowledge-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function open(): KnowledgeIndex {
  return KnowledgeIndex.open({ dbPath: path.join(dir, 'knowledge.sqlite3') })
}

// ---- Ingest ----------------------------------------------------------------

describe('M128 knowledge store — ingest (chunking + embedding)', () => {
  it('ingests a document into chunk rows with exact provenance', () => {
    const index = open()
    const report = index.ingest('docs/spec.md', 'markdown', doc(), 1024)
    expect(report.changed).toBe(true)
    expect(report.chunks).toBe(2)
    expect(report.removed).toBe(false)
    const docs = index.list()
    expect(docs).toHaveLength(1)
    expect(docs[0]).toMatchObject({
      relPath: 'docs/spec.md',
      format: 'markdown',
      title: 'API Spec',
      sectionCount: 2,
      chunkCount: 2,
    })
    const hits = index.search('bearer tokens authenticate', { limit: 5 })
    expect(hits.length).toBeGreaterThan(0)
    const top = hits[0]!
    expect(top.relPath).toBe('docs/spec.md')
    expect(top.headingPath).toEqual(['Setup', 'Auth'])
    expect(top.page).toBe(null)
    expect(top.text).toContain('Bearer tokens')
    // The citation string the panel prints rides the same rows.
    expect(formatKnowledgeCitation(top.relPath, top.headingPath, top.page)).toBe(
      'docs/spec.md › Setup › Auth'
    )
  })

  it('dedupes an identical re-ingest by content hash', () => {
    const index = open()
    index.ingest('docs/spec.md', 'markdown', doc(), 1024)
    const second = index.ingest('docs/spec.md', 'markdown', doc(), 1024)
    expect(second.changed).toBe(false)
    expect(index.list()).toHaveLength(1)
  })

  it('replaces derived rows when the content changes', () => {
    const index = open()
    index.ingest('docs/spec.md', 'markdown', doc(), 1024)
    const changed: ExtractedDocument = {
      title: 'API Spec',
      sections: [section('Completely rewritten content.', ['Setup'], null, 0)],
    }
    const report = index.ingest('docs/spec.md', 'markdown', changed, 512)
    expect(report.changed).toBe(true)
    expect(report.chunks).toBe(1)
    const hits = index.search('rewritten content', { limit: 5 })
    expect(hits).toHaveLength(1)
    expect(hits[0]!.text).toContain('rewritten')
  })
})

// ---- Search ----------------------------------------------------------------

describe('M128 knowledge store — search (semantic ⊕ lexical)', () => {
  it('finds a chunk by the semantic leg alone (paraphrase)', () => {
    const index = open()
    index.ingest('docs/spec.md', 'markdown', doc(), 1024)
    const hits = index.search('authenticate requests to the local daemon', {
      limit: 5,
      mode: 'semantic',
    })
    // Both chunks carry some cosine mass (a hashing embedder never
    // answers exact zero) — the AUTH chunk must rank first, and the
    // semantic mode must leave the lexical leg at zero.
    expect(hits[0]!.chunkIndex).toBe(1)
    expect(hits[0]!.semantic).toBeGreaterThan(0)
    expect(hits.every((h) => h.lexical === 0)).toBe(true)
  })

  it('respects the limit and answers deterministically', () => {
    const index = open()
    const many: ExtractedDocument = {
      title: 'Big',
      sections: Array.from({ length: 12 }, (_, i) =>
        section(`Section ${i} about caching policies in the daemon.`, ['C' + String(i)], null, i)
      ),
    }
    index.ingest('docs/big.md', 'markdown', many, 4096)
    const first = index.search('caching policies in the daemon', { limit: 3 })
    const second = index.search('caching policies in the daemon', { limit: 3 })
    expect(first).toHaveLength(3)
    expect(first.map((h) => h.relPath + '#' + String(h.chunkIndex))).toEqual(
      second.map((h) => h.relPath + '#' + String(h.chunkIndex))
    )
  })

  it('drops vectors when a document is removed (cascade)', () => {
    const index = open()
    index.ingest('docs/spec.md', 'markdown', doc(), 1024)
    expect(index.remove('docs/spec.md')).toBe(true)
    expect(index.remove('docs/spec.md')).toBe(false)
    expect(index.list()).toHaveLength(0)
    expect(index.search('bearer tokens', { limit: 5 })).toHaveLength(0)
    expect(index.health()).toMatchObject({ docs: 0, chunks: 0 })
  })
})

// ---- Durability ------------------------------------------------------------

describe('M128 knowledge store — durability', () => {
  it('quarantines a corrupt database and rebuilds fresh', () => {
    const dbPath = path.join(dir, 'knowledge.sqlite3')
    writeFileSync(dbPath, 'definitely not sqlite')
    const index = KnowledgeIndex.open({ dbPath })
    const report = index.ingest('docs/spec.md', 'markdown', doc(), 1024)
    expect(report.changed).toBe(true)
    expect(index.health().docs).toBe(1)
    // The corrupt file was quarantined beside the fresh database, not
    // deleted (the M71 discipline — nothing silently disappears).
    const leftovers = readdirSync(dir).filter((f) => f.startsWith('knowledge.sqlite3.corrupt-'))
    expect(leftovers.length).toBeGreaterThan(0)
  })
})
