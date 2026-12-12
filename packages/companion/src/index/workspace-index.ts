/**
 * M71 (milestones/M71.md) — the persistent per-workspace index.
 *
 * "Maintain a persistent per-workspace index with file metadata, symbols
 * from tree-sitter and a trigram index for fast substring/regex search."
 *
 *  - storage: node:sqlite (built into Node 22.13+/24 and Bun — zero new
 *    dependencies) at `<ws>/.vexel/index.sqlite3`, WAL mode, versioned
 *    migrations (src/index/schema.ts);
 *  - incremental updates: one `updateFile` per change (the M70 watcher
 *    feeds it), content-hash dedupe over the M44 `fnv1a64Hex` hash — an
 *    unchanged re-index is a no-op, a changed file rebuilds only its own
 *    derived rows, a removal cascades;
 *  - symbols ride the M44 `OutlineExtractor` seam (the bundled
 *    RegexOutlineExtractor is the default; the bridge tree-sitter loader
 *    plugs in unchanged);
 *  - queries: path fuzzy search (SQL LIKE prefilter + the M36
 *    `scoreFuzzyPath` rank), symbol search, trigram text search scored by
 *    query containment (core/trigram) — the API answers paths and scores,
 *    never content bytes;
 *  - privacy: excluded patterns are honored INSIDE the index (defense in
 *    depth beyond the scanner) — a deny-glob or oversized path carries
 *    metadata only and contributes no symbol/trigram rows;
 *  - caps: `maxFiles` stops indexing and reports `capped`, `maxFileBytes`
 *    excludes oversized content from the derived rows;
 *  - corruption recovery: a database that fails to open or fails the
 *    schema probe is quarantined next to the original and rebuilt fresh —
 *    never failing open with partial state.
 */
import fsSync from 'node:fs'
import path from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import {
  fnv1a64Hex,
  RegexOutlineExtractor,
  scoreFuzzyPath,
  trigramSet,
  type ExtractedOutline,
  type OutlineExtractor,
} from '@vexel/core'
import { INDEX_SCHEMA_VERSION, migrate, openIndexDatabase, tableExists } from './schema.ts'
import { scanMatcher } from './scan.ts'

export interface WorkspaceIndexOptions {
  /** The per-workspace database path (usually `<ws>/.vexel/index.sqlite3`). */
  dbPath: string
  /** Hard cap on indexed files (default 100_000 — the M71 budget). */
  maxFiles?: number
  /** Files above this size are metadata-only (default 1 MiB). */
  maxFileBytes?: number
  /** Symbol extractor seam; defaults to the bundled regex extractor. */
  extractor?: OutlineExtractor
  /** Extra deny globs honored inside the index (scanner + query time). */
  denyGlobs?: readonly string[]
}

export interface IndexFileReport {
  relPath: string
  changed: boolean
  excluded: boolean
  capped: boolean
  removed: boolean
}

export interface IndexUpdateReport {
  changed: number
  skipped: number
  removed: number
  excluded: number
}

export interface PathHit {
  relPath: string
  score: number
}

export interface SymbolHit {
  relPath: string
  name: string
  kind: string
  line: number
  signature: string
  extractor: string
  score: number
}

export interface TextHit {
  relPath: string
  score: number
  matched: number
}

export interface IndexHealth {
  schemaVersion: number
  files: { total: number; excluded: number }
  symbols: number
  trigrams: number
  dbBytes: number
  capped: boolean
}

export interface IndexFileInput {
  relPath: string
  content: string | null
}

const DEFAULT_MAX_FILES = 100_000
const DEFAULT_MAX_FILE_BYTES = 1024 * 1024
/** The gram probe count per text query (the bounded candidate pool). */
const TEXT_PROBE_GRAMS = 32
/** Index entries each gram probe may contribute (index order). */
const TEXT_PROBE_PER_GRAM = 512
/** The candidate pool a fuzzy rank works over. */
const CANDIDATE_POOL = 512

interface FileRow {
  path_id: number
  size_bytes: number
  content_hash: string
  excluded: number
}

export class WorkspaceIndex {
  private readonly db: DatabaseSync
  private readonly maxFiles: number
  private readonly maxFileBytes: number
  private readonly dbPath: string
  private readonly extractor: OutlineExtractor
  private readonly matcher: ReturnType<typeof scanMatcher>
  private readonly insertFile: StatementSync
  private readonly deleteDerived: StatementSync
  private readonly deleteSymbols: StatementSync
  private readonly deleteFile: StatementSync
  private readonly insertSymbol: StatementSync
  private readonly insertGram: StatementSync
  private readonly getFile: StatementSync
  private readonly getPathId: StatementSync
  private readonly countFiles: StatementSync
  private readonly listPathsStmt: StatementSync
  private readonly healthFiles: StatementSync
  private readonly healthSymbols: StatementSync
  private readonly healthTrigrams: StatementSync

  private constructor(db: DatabaseSync, opts: WorkspaceIndexOptions) {
    this.db = db
    this.dbPath = opts.dbPath
    this.maxFiles = opts.maxFiles ?? DEFAULT_MAX_FILES
    this.maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
    this.extractor = opts.extractor ?? new RegexOutlineExtractor()
    this.matcher = scanMatcher(opts.denyGlobs)
    this.insertFile = db.prepare(
      `INSERT INTO files (rel_path, size_bytes, content_hash, excluded, exclude_reason, indexed_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(rel_path) DO UPDATE SET
         size_bytes = excluded.size_bytes,
         content_hash = excluded.content_hash,
         excluded = excluded.excluded,
         exclude_reason = excluded.exclude_reason,
         indexed_at = excluded.indexed_at`
    )
    this.deleteDerived = db.prepare('DELETE FROM trigrams WHERE path_id = ?')
    this.deleteSymbols = db.prepare('DELETE FROM symbols WHERE path_id = ?')
    this.deleteFile = db.prepare('DELETE FROM files WHERE rel_path = ?')
    this.insertSymbol = db.prepare(
      `INSERT INTO symbols (path_id, name, kind, line, signature, extractor)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    this.insertGram = db.prepare('INSERT INTO trigrams (path_id, gram) VALUES (?, ?)')
    this.getFile = db.prepare(
      'SELECT path_id, size_bytes, content_hash, excluded FROM files WHERE rel_path = ?'
    )
    this.getPathId = db.prepare('SELECT path_id FROM files WHERE rel_path = ?')
    this.countFiles = db.prepare('SELECT COUNT(*) AS n FROM files')
    this.listPathsStmt = db.prepare(
      'SELECT rel_path FROM files WHERE excluded = 0 ORDER BY rel_path LIMIT ?'
    )
    this.healthFiles = db.prepare(
      'SELECT COUNT(*) AS n, COALESCE(SUM(excluded), 0) AS excluded FROM files'
    )
    this.healthSymbols = db.prepare('SELECT COUNT(*) AS n FROM symbols')
    this.healthTrigrams = db.prepare('SELECT COUNT(*) AS n FROM trigrams')
  }

  /**
   * Open (or create) the index, applying migrations. A database that
   * cannot be opened or probed is quarantined (`*.corrupt-<ts>`) and
   * rebuilt fresh — corruption never fails open with partial state.
   */
  static open(opts: WorkspaceIndexOptions): WorkspaceIndex {
    try {
      const db = openIndexDatabase(opts.dbPath)
      try {
        migrate(db)
        if (
          !tableExists(db, 'files') ||
          !tableExists(db, 'trigrams') ||
          !tableExists(db, 'symbols')
        ) {
          throw new Error('schema probe failed after migration')
        }
        return new WorkspaceIndex(db, opts)
      } catch (err) {
        try {
          db.close()
        } catch {
          // The handle is already unusable; quarantine proceeds regardless.
        }
        throw err
      }
    } catch {
      return WorkspaceIndex.quarantineAndReopen(opts)
    }
  }

  private static quarantineAndReopen(opts: WorkspaceIndexOptions): WorkspaceIndex {
    const dir = path.dirname(opts.dbPath)
    fsSync.mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (fsSync.existsSync(opts.dbPath)) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const quarantined = opts.dbPath + '.corrupt-' + stamp
      try {
        fsSync.renameSync(opts.dbPath, quarantined)
      } catch {
        fsSync.rmSync(opts.dbPath, { force: true })
      }
      // WAL/SHM remnants of the broken database are meaningless now.
      for (const suffix of ['-wal', '-shm']) {
        fsSync.rmSync(opts.dbPath + suffix, { force: true })
      }
    }
    const db = openIndexDatabase(opts.dbPath)
    migrate(db)
    return new WorkspaceIndex(db, opts)
  }

  /**
   * Incremental update for ONE path (the watcher's feed). `content: null`
   * removes the file's rows. Unchanged content is a hash-deduped no-op.
   */
  updateFile(relPath: string, content: string | null): IndexFileReport {
    this.db.exec('BEGIN')
    try {
      const report = this.updateFileInTx(relPath, content)
      this.db.exec('COMMIT')
      return report
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  /** The transaction-free core; callers own the BEGIN/COMMIT pairing. */
  private updateFileInTx(relPath: string, content: string | null): IndexFileReport {
    const report: IndexFileReport = {
      relPath,
      changed: false,
      excluded: false,
      capped: false,
      removed: false,
    }
    const normalized = relPath.replace(/\\/g, '/')
    if (content === null) {
      const info = this.deleteFile.run(normalized)
      if (info.changes > 0) report.removed = true
      return report
    }
    if (this.matcher.matches(normalized, false)) {
      return this.recordExcluded(normalized, content, 'deny-glob', report)
    }
    const sizeBytes = Buffer.byteLength(content, 'utf8')
    if (sizeBytes > this.maxFileBytes) {
      return this.recordExcluded(normalized, content, 'too-large', report)
    }
    const existing = this.getFile.get(normalized) as FileRow | undefined
    const hash = fnv1a64Hex(content)
    if (existing !== undefined && existing.content_hash === hash && existing.excluded === 0) {
      return report // content-hash dedupe: nothing derived changed
    }
    if (existing === undefined) {
      const count = this.countFiles.get() as { n: number }
      if (count.n >= this.maxFiles) {
        report.capped = true
        return report
      }
    }
    if (existing !== undefined) {
      this.deleteDerived.run(existing.path_id)
      this.deleteSymbols.run(existing.path_id)
    }
    this.insertFile.run(normalized, sizeBytes, hash, 0, null, Date.now())
    const inserted = this.getPathId.get(normalized) as { path_id: number }
    this.insertDerivedRows(inserted.path_id, normalized, content)
    report.changed = true
    return report
  }

  /** Metadata-only row for a denied/oversized path (no content-derived rows). */
  private recordExcluded(
    normalized: string,
    content: string,
    reason: string,
    report: IndexFileReport
  ): IndexFileReport {
    const hash = fnv1a64Hex(content)
    const existing = this.getFile.get(normalized) as FileRow | undefined
    if (existing !== undefined) {
      this.deleteDerived.run(existing.path_id)
      this.deleteSymbols.run(existing.path_id)
    }
    this.insertFile.run(normalized, Buffer.byteLength(content, 'utf8'), hash, 1, reason, Date.now())
    report.excluded = true
    report.changed = true
    return report
  }

  /** Symbols (M44 seam) + trigram rows for one file's content. */
  private insertDerivedRows(pathId: number, normalized: string, content: string): void {
    let outline: ExtractedOutline | undefined
    try {
      outline = this.extractor.extract(normalized, content)
    } catch {
      outline = undefined // an extractor fault must not corrupt the index
    }
    if (outline !== undefined) {
      for (const symbol of outline.symbols) {
        this.insertSymbol.run(
          pathId,
          symbol.name,
          symbol.kind,
          symbol.line,
          symbol.signature,
          this.extractor.name
        )
      }
    }
    for (const gram of trigramSet(content)) {
      this.insertGram.run(pathId, gram)
    }
  }

  /**
   * Batch form used by the initial scan and the rebuild. One transaction
   * for the whole batch — the 100k-file initial index lands as a single
   * WAL commit instead of one fsync per file. Accepts any iterable so the
   * caller can stream file contents (the 100k-tree build never holds the
   * whole tree's bytes in memory).
   */
  updateFiles(entries: Iterable<IndexFileInput>): IndexUpdateReport {
    const report: IndexUpdateReport = { changed: 0, skipped: 0, removed: 0, excluded: 0 }
    this.db.exec('BEGIN')
    try {
      for (const entry of entries) {
        const res = this.updateFileInTx(entry.relPath, entry.content)
        if (res.removed) report.removed += 1
        else if (res.excluded) report.excluded += 1
        else if (res.changed) report.changed += 1
        else report.skipped += 1
      }
      this.db.exec('COMMIT')
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
    return report
  }

  /** Escape the LIKE wildcards in a user query fragment. */
  private static likeEscape(q: string): string {
    return q.replace(/[%_\\]/g, (c) => '\\' + c)
  }

  /** Path fuzzy search: SQL LIKE prefilter, M36 fuzzy rank, excluded skipped. */
  searchPaths(query: string, limit = 20): PathHit[] {
    const q = query.trim()
    if (q === '') return []
    const rows = this.db
      .prepare(
        `SELECT rel_path FROM files
         WHERE excluded = 0 AND rel_path LIKE ? ESCAPE '\\'
         LIMIT ${CANDIDATE_POOL}`
      )
      .all('%' + WorkspaceIndex.likeEscape(q) + '%') as Array<{ rel_path: string }>
    const hits: PathHit[] = []
    for (const row of rows) {
      const m = scoreFuzzyPath(q, row.rel_path)
      if (m !== null) hits.push({ relPath: row.rel_path, score: m.score })
    }
    hits.sort((a, b) => b.score - a.score)
    return hits.slice(0, Math.max(1, limit))
  }

  /** Symbol search over the M44 outline rows (name fuzzy-ranked). */
  searchSymbols(query: string, kind?: string, limit = 20): SymbolHit[] {
    const q = query.trim()
    if (q === '') return []
    const like = '%' + WorkspaceIndex.likeEscape(q) + '%'
    const base = `SELECT f.rel_path AS rel_path, s.name, s.kind, s.line, s.signature, s.extractor
       FROM symbols s JOIN files f ON f.path_id = s.path_id
       WHERE f.excluded = 0 AND s.name LIKE ? ESCAPE '\\'`
    const rows = (
      kind
        ? this.db.prepare(base + ' AND s.kind = ? LIMIT ' + CANDIDATE_POOL).all(like, kind)
        : this.db.prepare(base + ' LIMIT ' + CANDIDATE_POOL).all(like)
    ) as Array<{
      rel_path: string
      name: string
      kind: string
      line: number
      signature: string
      extractor: string
    }>
    const hits: SymbolHit[] = []
    for (const row of rows) {
      const m = scoreFuzzyPath(q, row.name)
      hits.push({
        relPath: row.rel_path,
        name: row.name,
        kind: row.kind,
        line: row.line,
        signature: row.signature,
        extractor: row.extractor,
        score: m?.score ?? 0,
      })
    }
    hits.sort((a, b) => b.score - a.score || a.line - b.line)
    return hits.slice(0, Math.max(1, limit))
  }

  /**
   * Trigram text search with containment scoring (core/trigram semantics:
   * matched / |probed grams|). The candidate pool is bounded like the
   * fuzzy search: up to TEXT_PROBE_GRAMS grams, each probing its gram
   * index for at most TEXT_PROBE_PER_GRAM paths (index order). On a
   * 100k-file tree this keeps the text query inside its 100 ms p95 budget
   * even when every gram is common; the score stays a ratio over the
   * probed subset, so ranking quality degrades before the budget does.
   */
  searchText(query: string, limit = 20): TextHit[] {
    const grams = [...trigramSet(query)].slice(0, TEXT_PROBE_GRAMS)
    if (grams.length === 0) return []
    // Each probe wraps its own LIMIT (SQLite forbids a bare LIMIT inside a
    // compound SELECT member).
    const unionSql = grams
      .map(
        () =>
          'SELECT * FROM (SELECT path_id FROM trigrams WHERE gram = ? LIMIT ' +
          String(TEXT_PROBE_PER_GRAM) +
          ')'
      )
      .join(' UNION ALL ')
    const rows = this.db
      .prepare(
        `SELECT g.path_id AS path_id, f.rel_path AS rel_path, COUNT(*) AS matched
         FROM (${unionSql}) g JOIN files f ON f.path_id = g.path_id
         GROUP BY g.path_id
         ORDER BY matched DESC
         LIMIT ${Math.max(1, limit) * 4}`
      )
      .all(...grams) as Array<{ rel_path: string; matched: number }>
    const hits: TextHit[] = []
    for (const row of rows) {
      // matched counts grams of the probed subset present in the file.
      hits.push({
        relPath: row.rel_path,
        score: row.matched / grams.length,
        matched: row.matched,
      })
    }
    hits.sort((a, b) => b.score - a.score || a.relPath.localeCompare(b.relPath))
    return hits.slice(0, Math.max(1, limit))
  }

  /**
   * The indexed (non-excluded) paths in stable path order, bounded by
   * `limit` — M72's candidate feed: the `search.code` wire method reads
   * candidates through the engine's maxScans cap instead of walking the
   * workspace, so a query never touches unindexed content.
   */
  listPaths(limit = 100_000): string[] {
    const rows = this.listPathsStmt.all(Math.max(1, limit)) as Array<{ rel_path: string }>
    return rows.map((r) => r.rel_path)
  }

  /** Logical counts, the on-disk size and the cap state (status surface). */
  health(): IndexHealth {
    const files = this.healthFiles.get() as { n: number; excluded: number }
    const symbols = this.healthSymbols.get() as { n: number }
    const trigrams = this.healthTrigrams.get() as { n: number }
    // Honest size: the main file plus its WAL/SHM sidecars (in WAL mode the
    // bulk of a freshly built index still lives in `-wal` until checkpoint).
    let dbBytes = 0
    for (const part of [this.dbPath, this.dbPath + '-wal', this.dbPath + '-shm']) {
      try {
        dbBytes += fsSync.statSync(part).size
      } catch {
        // A missing sidecar contributes nothing.
      }
    }
    const fileCount = files?.n ?? 0
    return {
      schemaVersion: INDEX_SCHEMA_VERSION,
      files: { total: fileCount, excluded: files?.excluded ?? 0 },
      symbols: symbols?.n ?? 0,
      trigrams: trigrams?.n ?? 0,
      dbBytes,
      capped: fileCount >= this.maxFiles,
    }
  }

  /** Wipe every derived table and reindex from scratch. */
  rebuild(entries: readonly IndexFileInput[]): IndexUpdateReport {
    this.db.exec('DELETE FROM trigrams')
    this.db.exec('DELETE FROM symbols')
    this.db.exec('DELETE FROM files')
    return this.updateFiles(entries)
  }

  /** Flush the WAL into the main database file (status size / shutdown). */
  checkpoint(): void {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } catch {
      // A busy reader blocks the checkpoint; the next one catches up.
    }
  }

  close(): void {
    this.db.close()
  }
}
