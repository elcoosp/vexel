/**
 * M128 (milestones/M128.md) — the persistent knowledge store.
 *
 *   "Index and attach local documents (PDF, Markdown, HTML, DOCX, EPUB)
 *    using companion-side extractors with chunking and semantic
 *    retrieval."
 *
 * One SQLite database per workspace at `<ws>/.vexel/knowledge.sqlite3`
 * (its own file — the M71 code index owns index.sqlite3 and its schema
 * stays untouched; WAL for the reader-friendly incremental writer, the
 * M45 packs precedent for living inside the workspace). Chunks ride the
 * core chunk planner ("Chunking and embedding; citation back to
 * page/section.") and the M106 hashing embedder, int8-quantized like the
 * M107 semantic layer. Search fuses the semantic leg (cosine over the
 * quantized vectors) with the lexical leg (core trigram overlap) through
 * the deterministic core fusion. Privacy: the database never leaves the
 * workspace; a deny-globbed path can never reach ingest (the route gate
 * runs planKnowledgeIngest first).
 *
 * Durability mirrors the M71 discipline: a database that cannot be opened
 * or probed is quarantined (`*.corrupt-<ts>`) and rebuilt fresh —
 * corruption never fails open with partial state.
 */
import fsSync from 'node:fs'
import path from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import {
  CURRENT_EMBEDDING_MODEL,
  EMBEDDING_DIM,
  cosineBytes,
  embedText,
  fnv1a64Hex,
  planKnowledgeChunks,
  quantizeVectorBytes,
  rankKnowledgeHits,
  trigramOverlapScore,
  trigramSet,
  type EmbeddingModelId,
  type ExtractedDocument,
  type KnowledgeFormat,
} from '@vexel/core'

/** Current store schema version — bump and append a migration on a change. */
export const KNOWLEDGE_SCHEMA_VERSION = 1

const MIGRATIONS: readonly string[][] = [
  [
    `CREATE TABLE IF NOT EXISTS knowledge_docs (
      doc_id INTEGER PRIMARY KEY AUTOINCREMENT,
      rel_path TEXT NOT NULL UNIQUE,
      format TEXT NOT NULL,
      title TEXT,
      size_bytes INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      section_count INTEGER NOT NULL,
      chunk_count INTEGER NOT NULL,
      indexed_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS knowledge_chunks (
      chunk_id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_id INTEGER NOT NULL REFERENCES knowledge_docs(doc_id) ON DELETE CASCADE,
      chunk_index INTEGER NOT NULL,
      heading_path TEXT NOT NULL,
      page INTEGER,
      text TEXT NOT NULL,
      vec BLOB NOT NULL,
      norm REAL NOT NULL,
      scale REAL NOT NULL
    )`,
    'CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_doc ON knowledge_chunks(doc_id)',
  ],
]

export interface KnowledgeIndexOptions {
  dbPath: string
  /** The embedding seam; defaults to the core bundled hashed engine. */
  embed?: (text: string) => Float32Array
  /** Vector dimension (default the core EMBEDDING_DIM). */
  dim?: number
  /** Hard cap on stored documents (default 512 — documents, not files). */
  maxDocs?: number
}

export interface KnowledgeDocRow {
  relPath: string
  format: KnowledgeFormat
  title: string | null
  sizeBytes: number
  sectionCount: number
  chunkCount: number
  indexedAt: number
}

export interface KnowledgeIngestReport {
  relPath: string
  changed: boolean
  chunks: number
  removed: boolean
}

export interface KnowledgeHit {
  chunkId: number
  relPath: string
  chunkIndex: number
  headingPath: readonly string[]
  page: number | null
  text: string
  semantic: number
  lexical: number
  score: number
}

export interface KnowledgeHealth {
  docs: number
  chunks: number
  dbBytes: number
  model: EmbeddingModelId
}

interface ChunkRow {
  chunk_id: number
  doc_id: number
  chunk_index: number
  heading_path: string
  page: number | null
  text: string
  vec: Uint8Array
  norm: number
  scale: number
}

const DEFAULT_MAX_DOCS = 512

export class KnowledgeIndex {
  private readonly db: DatabaseSync
  private readonly dbPath: string
  private readonly maxDocs: number
  private readonly dim: number
  private readonly embed: (text: string) => Float32Array
  /**
   * The lexical leg's precomputed trigram sets (chunk_id → grams): the
   * M71 index keeps its grams in SQL rows; this store keeps them in a
   * bounded in-memory map (≤ the scan cap rows) invalidated on ingest —
   * the same "never re-derive what you have seen" discipline as the
   * M107 bridge embed cache.
   */
  private readonly lexicalCache = new Map<number, Set<string>>()
  private readonly insertDoc: StatementSync
  private readonly insertChunk: StatementSync
  private readonly deleteDoc: StatementSync
  private readonly deleteChunks: StatementSync
  private readonly getDoc: StatementSync
  private readonly listDocsStmt: StatementSync
  private readonly scanChunks: StatementSync
  private readonly countChunks: StatementSync
  private readonly getChunksByIds: StatementSync

  private constructor(db: DatabaseSync, opts: KnowledgeIndexOptions) {
    this.db = db
    this.dbPath = opts.dbPath
    this.maxDocs = opts.maxDocs ?? DEFAULT_MAX_DOCS
    this.dim = opts.dim ?? EMBEDDING_DIM
    this.embed = opts.embed ?? ((text: string) => embedText(text, this.dim))
    this.insertDoc = db.prepare(
      `INSERT INTO knowledge_docs (rel_path, format, title, size_bytes, content_hash, section_count, chunk_count, indexed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(rel_path) DO UPDATE SET
         format = excluded.format,
         title = excluded.title,
         size_bytes = excluded.size_bytes,
         content_hash = excluded.content_hash,
         section_count = excluded.section_count,
         chunk_count = excluded.chunk_count,
         indexed_at = excluded.indexed_at`
    )
    this.insertChunk = db.prepare(
      `INSERT INTO knowledge_chunks (doc_id, chunk_index, heading_path, page, text, vec, norm, scale)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    this.deleteDoc = db.prepare('DELETE FROM knowledge_docs WHERE rel_path = ?')
    this.deleteChunks = db.prepare(
      'DELETE FROM knowledge_chunks WHERE doc_id = (SELECT doc_id FROM knowledge_docs WHERE rel_path = ?)'
    )
    this.getDoc = db.prepare('SELECT content_hash FROM knowledge_docs WHERE rel_path = ?')
    this.listDocsStmt = db.prepare(
      'SELECT rel_path, format, title, size_bytes, section_count, chunk_count, indexed_at FROM knowledge_docs ORDER BY rel_path'
    )
    this.scanChunks = db.prepare(
      `SELECT c.chunk_id AS chunk_id, c.doc_id AS doc_id, c.chunk_index AS chunk_index,
              c.heading_path AS heading_path, c.page AS page, c.text AS text,
              c.vec AS vec, c.norm AS norm, c.scale AS scale, d.rel_path AS rel_path
       FROM knowledge_chunks c JOIN knowledge_docs d ON d.doc_id = c.doc_id
       ORDER BY c.chunk_id LIMIT ?`
    )
    this.countChunks = db.prepare('SELECT COUNT(*) AS n FROM knowledge_chunks')
    this.getChunksByIds = db.prepare(
      `SELECT c.chunk_id AS chunk_id, c.chunk_index AS chunk_index, c.heading_path AS heading_path,
              c.page AS page, c.text AS text, d.rel_path AS rel_path
       FROM knowledge_chunks c JOIN knowledge_docs d ON d.doc_id = c.doc_id
       WHERE c.chunk_id = ?`
    )
  }

  /**
   * Open (or create) the store, applying migrations. A database that
   * cannot be opened or probed is quarantined (`*.corrupt-<ts>`) and
   * rebuilt fresh — corruption never fails open with partial state.
   */
  static open(opts: KnowledgeIndexOptions): KnowledgeIndex {
    try {
      const db = new DatabaseSync(opts.dbPath)
      try {
        db.exec('PRAGMA journal_mode = WAL')
        db.exec('PRAGMA synchronous = NORMAL')
        db.exec('PRAGMA foreign_keys = ON')
        migrate(db)
        return new KnowledgeIndex(db, opts)
      } catch (err) {
        try {
          db.close()
        } catch {
          // The handle is already unusable; quarantine proceeds regardless.
        }
        throw err
      }
    } catch {
      return KnowledgeIndex.quarantineAndReopen(opts)
    }
  }

  private static quarantineAndReopen(opts: KnowledgeIndexOptions): KnowledgeIndex {
    fsSync.mkdirSync(path.dirname(opts.dbPath), { recursive: true, mode: 0o700 })
    if (fsSync.existsSync(opts.dbPath)) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const quarantined = opts.dbPath + '.corrupt-' + stamp
      try {
        fsSync.renameSync(opts.dbPath, quarantined)
      } catch {
        fsSync.rmSync(opts.dbPath, { force: true })
      }
      for (const suffix of ['-wal', '-shm']) {
        fsSync.rmSync(opts.dbPath + suffix, { force: true })
      }
    }
    const db = new DatabaseSync(opts.dbPath)
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec('PRAGMA foreign_keys = ON')
    migrate(db)
    return new KnowledgeIndex(db, opts)
  }

  /**
   * Ingest one extracted document: chunk-plan, embed, upsert. Unchanged
   * content is a hash-deduped no-op; changed content replaces the derived
   * rows inside one transaction.
   */
  ingest(
    relPath: string,
    format: KnowledgeFormat,
    doc: ExtractedDocument,
    sizeBytes: number
  ): KnowledgeIngestReport {
    const report: KnowledgeIngestReport = {
      relPath,
      changed: false,
      chunks: 0,
      removed: false,
    }
    const plan = planKnowledgeChunks(doc)
    const hash = fnv1a64Hex(doc.sections.map((s) => s.text).join('\u0000'))
    const existing = this.getDoc.get(relPath) as { content_hash: string } | undefined
    if (existing !== undefined && existing.content_hash === hash) {
      return report
    }
    if (existing === undefined) {
      const count = this.db.prepare('SELECT COUNT(*) AS n FROM knowledge_docs').get() as {
        n: number
      }
      if (count.n >= this.maxDocs) return report
    }
    this.db.exec('BEGIN')
    try {
      this.deleteChunks.run(relPath)
      const info = this.deleteDoc.run(relPath)
      if (info.changes > 0) report.removed = true
      this.insertDoc.run(
        relPath,
        format,
        doc.title,
        sizeBytes,
        hash,
        doc.sections.length,
        plan.chunks.length,
        Date.now()
      )
      const row = this.db
        .prepare('SELECT doc_id FROM knowledge_docs WHERE rel_path = ?')
        .get(relPath) as { doc_id: number }
      for (const chunk of plan.chunks) {
        const vec = this.embed(chunk.text)
        const q = quantizeVectorBytes(vec, CURRENT_EMBEDDING_MODEL)
        this.insertChunk.run(
          row.doc_id,
          chunk.index,
          JSON.stringify(chunk.headingPath),
          chunk.page,
          chunk.text,
          q.bytes,
          q.normQ,
          q.scale
        )
      }
      this.db.exec('COMMIT')
      report.changed = true
      report.chunks = plan.chunks.length
      // The derived rows moved — the lexical cache is stale.
      this.lexicalCache.clear()
      return report
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  /** Remove one document and its derived chunks. */
  remove(relPath: string): boolean {
    const info = this.deleteDoc.run(relPath)
    if (info.changes > 0) this.lexicalCache.clear()
    return info.changes > 0
  }

  /** All stored documents (the panel's library list). */
  list(): KnowledgeDocRow[] {
    const rows = this.listDocsStmt.all() as Array<{
      rel_path: string
      format: string
      title: string | null
      size_bytes: number
      section_count: number
      chunk_count: number
      indexed_at: number
    }>
    return rows.map((row) => ({
      relPath: row.rel_path,
      format: row.format as KnowledgeFormat,
      title: row.title,
      sizeBytes: row.size_bytes,
      sectionCount: row.section_count,
      chunkCount: row.chunk_count,
      indexedAt: row.indexed_at,
    }))
  }

  /**
   * Fused search: the semantic leg (cosine over the stored int8 vectors)
   * and the lexical leg (core trigram overlap) rank through the
   * deterministic core fusion. `mode` selects a single leg or the fusion.
   */
  search(
    q: string,
    opts?: { limit?: number; mode?: 'auto' | 'semantic' | 'text' }
  ): KnowledgeHit[] {
    const limit = Math.max(1, Math.floor(opts?.limit ?? 8))
    const mode = opts?.mode ?? 'auto'
    const queryQ = quantizeVectorBytes(this.embed(q), CURRENT_EMBEDDING_MODEL)
    const qGrams = trigramSet(q.toLowerCase())
    const rows = this.scanChunks.all(4096) as unknown as Array<ChunkRow & { rel_path: string }>
    const hits = rankKnowledgeHits(
      rows.map((row) => {
        const semantic = cosineBytes(queryQ.bytes, queryQ.normQ, row.vec, row.norm)
        let grams = this.lexicalCache.get(row.chunk_id)
        if (grams === undefined) {
          grams = trigramSet(row.text.toLowerCase())
          if (this.lexicalCache.size < 4096) this.lexicalCache.set(row.chunk_id, grams)
        }
        const lexical = trigramOverlapScore(qGrams, grams)
        const relPath: string = row.rel_path
        return {
          chunkId: row.chunk_id,
          relPath,
          chunkIndex: row.chunk_index,
          headingPath: JSON.parse(row.heading_path) as string[],
          page: row.page,
          text: row.text,
          semantic: mode === 'text' ? 0 : semantic,
          lexical: mode === 'semantic' ? 0 : lexical,
          score: 0,
        }
      }),
      limit
    )
    for (const hit of hits) {
      hit.score = 0.7 * hit.semantic + 0.3 * hit.lexical
    }
    return hits
  }

  /** Fetch the attachable chunks for explicit chunk ids (the attach flow). */
  chunksFor(ids: readonly number[]): Array<{
    chunkId: number
    relPath: string
    chunkIndex: number
    headingPath: readonly string[]
    page: number | null
    text: string
  }> {
    const out: Array<{
      chunkId: number
      relPath: string
      chunkIndex: number
      headingPath: readonly string[]
      page: number | null
      text: string
    }> = []
    for (const id of ids) {
      const row = this.getChunksByIds.get(id) as
        | {
            chunk_id: number
            chunk_index: number
            heading_path: string
            page: number | null
            text: string
            rel_path: string
          }
        | undefined
      if (row === undefined) continue
      out.push({
        chunkId: row.chunk_id,
        relPath: row.rel_path,
        chunkIndex: row.chunk_index,
        headingPath: JSON.parse(row.heading_path) as string[],
        page: row.page,
        text: row.text,
      })
    }
    return out
  }

  /**
   * The document's leading chunks in document order (the default attach
   * selection: "attach this document, trimmed" — capped by the caller).
   */
  chunksForDoc(
    relPath: string,
    limit: number
  ): Array<{
    chunkId: number
    relPath: string
    chunkIndex: number
    headingPath: readonly string[]
    page: number | null
    text: string
  }> {
    const doc = this.db
      .prepare('SELECT doc_id FROM knowledge_docs WHERE rel_path = ?')
      .get(relPath) as { doc_id: number } | undefined
    if (doc === undefined) return []
    const rows = this.db
      .prepare(
        `SELECT c.chunk_id AS chunk_id, c.chunk_index AS chunk_index, c.heading_path AS heading_path,
                c.page AS page, c.text AS text, d.rel_path AS rel_path
         FROM knowledge_chunks c JOIN knowledge_docs d ON d.doc_id = c.doc_id
         WHERE c.doc_id = ? ORDER BY c.chunk_index LIMIT ?`
      )
      .all(doc.doc_id, Math.max(1, Math.floor(limit))) as Array<{
      chunk_id: number
      chunk_index: number
      heading_path: string
      page: number | null
      text: string
      rel_path: string
    }>
    return rows.map((row) => ({
      chunkId: row.chunk_id,
      relPath: row.rel_path,
      chunkIndex: row.chunk_index,
      headingPath: JSON.parse(row.heading_path) as string[],
      page: row.page,
      text: row.text,
    }))
  }

  /** Store health (the doctor page's numbers). */
  health(): KnowledgeHealth {
    const docs = this.db.prepare('SELECT COUNT(*) AS n FROM knowledge_docs').get() as { n: number }
    const chunks = this.countChunks.get() as { n: number }
    let dbBytes = 0
    try {
      dbBytes = fsSync.statSync(this.dbPath).size
    } catch {
      dbBytes = 0
    }
    return { docs: docs.n, chunks: chunks.n, dbBytes, model: CURRENT_EMBEDDING_MODEL }
  }

  close(): void {
    this.db.close()
  }
}

/** Apply pending migrations in order; returns the reached schema version. */
function migrate(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined
  let version = row?.user_version ?? 0
  for (; version < MIGRATIONS.length; version++) {
    for (const statement of MIGRATIONS[version] ?? []) {
      db.exec(statement)
    }
    db.exec('PRAGMA user_version = ' + String(version + 1))
  }
  return version
}
