/**
 * M71 (milestones/M71.md) — the SQLite schema and migrations for the
 * per-workspace index.
 *
 * "SQLite (WAL) schema: files, symbols, trigrams, hashes; migrations." The
 * schema is versioned through `PRAGMA user_version`; every migration is an
 * idempotent DDL step applied in order. The database lives at
 * `<workspace>/.vexel/index.sqlite3` (the M45 packs precedent — the data
 * stays local to the project), WAL for a reader-friendly incremental
 * writer, and the derived tables reference the file by an interned
 * INTEGER key (`path_id`) so the trigram table stays inside the M71 size
 * budget (a 100k-file tree carries millions of gram rows; repeating the
 * path string per row would blow the 400 MB cap).
 *
 * M107 (milestones/M107.md) adds the semantic layer in the same database:
 * `semantic_files` (one mean-pooled doc vector per indexed file) and
 * `semantic_chunks` (one int8 vector per syntax chunk) — the "Embedding
 * pipeline with incremental updates" rides the files table's content-hash
 * dedupe and the same transactions, and the vectors stay local to the
 * workspace (privacy: "embeddings stored locally; excluded paths
 * respected" — a deny-glob path never derives vector rows).
 */
import { DatabaseSync } from 'node:sqlite'

/** Current schema version — bump and append a migration on a change. */
export const INDEX_SCHEMA_VERSION = 2

/**
 * One migration per version step. migrations[0] upgrades user_version 0 → 1.
 * Fail-closed discipline: every statement runs inside the migrate loop — a
 * failed migration leaves user_version untouched and the open is rejected
 * (the caller quarantines the database).
 */
export const MIGRATIONS: readonly string[][] = [
  [
    `CREATE TABLE IF NOT EXISTS files (
      path_id INTEGER PRIMARY KEY AUTOINCREMENT,
      rel_path TEXT NOT NULL UNIQUE,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      content_hash TEXT NOT NULL,
      excluded INTEGER NOT NULL DEFAULT 0,
      exclude_reason TEXT,
      indexed_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS symbols (
      symbol_id INTEGER PRIMARY KEY AUTOINCREMENT,
      path_id INTEGER NOT NULL REFERENCES files(path_id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      line INTEGER NOT NULL,
      signature TEXT NOT NULL,
      extractor TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS trigrams (
      path_id INTEGER NOT NULL REFERENCES files(path_id) ON DELETE CASCADE,
      gram TEXT NOT NULL
    )`,
    'CREATE INDEX IF NOT EXISTS idx_symbols_name ON symbols(name)',
    'CREATE INDEX IF NOT EXISTS idx_symbols_path ON symbols(path_id)',
    'CREATE INDEX IF NOT EXISTS idx_trigrams_gram ON trigrams(gram)',
    'CREATE INDEX IF NOT EXISTS idx_trigrams_path ON trigrams(path_id)',
  ],
  [
    // M107: the semantic layer. Vectors are int8-quantized 512-byte BLOBs
    // (the core quantizeVectorBytes shape: bytes, ‖q‖₂ and the
    // dequantization scale ride the row) keyed by the interned path_id.
    // `model` is the embedding model version the row was derived with — a
    // version bump re-derives on the file's next update even when the
    // content hash did not change.
    `CREATE TABLE IF NOT EXISTS semantic_files (
      path_id INTEGER PRIMARY KEY REFERENCES files(path_id) ON DELETE CASCADE,
      model TEXT NOT NULL,
      chunk_count INTEGER NOT NULL,
      doc_vec BLOB NOT NULL,
      doc_norm REAL NOT NULL,
      doc_scale REAL NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS semantic_chunks (
      path_id INTEGER NOT NULL REFERENCES files(path_id) ON DELETE CASCADE,
      chunk_index INTEGER NOT NULL,
      start_line INTEGER NOT NULL,
      end_line INTEGER NOT NULL,
      symbol TEXT,
      kind TEXT,
      vec BLOB NOT NULL,
      norm REAL NOT NULL,
      scale REAL NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (path_id, chunk_index)
    )`,
    'CREATE INDEX IF NOT EXISTS idx_semantic_chunks_path ON semantic_chunks(path_id)',
  ],
]

/** Open the database with the index pragmas (WAL + NORMAL sync). */
export function openIndexDatabase(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA synchronous = NORMAL')
  db.exec('PRAGMA foreign_keys = ON')
  return db
}

/** Apply pending migrations in order; returns the reached schema version. */
export function migrate(db: DatabaseSync): number {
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

/** True when the named table exists (health checks / corruption probes). */
export function tableExists(db: DatabaseSync, name: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) as { name?: string } | undefined
  return row?.name === name
}
