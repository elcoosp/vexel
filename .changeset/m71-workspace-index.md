---
'@vexel/companion': minor
'@vexel/core': minor
---

M71 — Persistent workspace index: tree, symbols, trigram search
(SQLite). `@vexel/companion/src/index/schema.ts`: the WAL SQLite schema
over the built-in node:sqlite (zero new dependencies) — interned
`path_id` files/symbols/trigrams tables versioned through
`PRAGMA user_version` migrations. `workspace-index.ts`: WorkspaceIndex —
content-hash deduped incremental updates (fnv1a64Hex; one batched
transaction for the initial index so a 100k-file build is a single WAL
commit), symbol rows through the M44 OutlineExtractor seam, and the three
query surfaces: path fuzzy search (SQL LIKE prefilter + the M36 fuzzy
rank), symbol search, and trigram text search scored by query containment
over a bounded candidate pool (32 grams × 512 paths — a 100k-file tree
answers inside the 100 ms p95 budget even for common tokens). Queries
answer paths and scores, never content bytes; deny globs, oversized files
and the internal `.vexel/**` directory are metadata-only; binary files
never enter. Caps: maxFiles (capped flag) and maxFileBytes. Corruption
recovery: a database that fails to open or probe is quarantined
(`*.corrupt-<ts>`) and rebuilt fresh. `scan.ts`: the bounded
ignore-integrated scanner; `store.ts`: the daemon's per-workspace store
whose applyChange feeds from the M70 watcher (watch + index auto-watches
every registered workspace). Wire methods index.{files,symbols,text,
health,rebuild} ride the `index` capability. `@vexel/core/src/trigram.ts`:
the shared pure trigram tokenizer + containment scoring. Measured on the
100k-file full bench: initial index 42.96 s (< 90 s budget), incremental
p95 2.37 ms/file (< 100 ms), path p95 8.62 ms (< 10 ms), text p95
4.48 ms (< 100 ms), database 288.6 MB (≤ 400 MB cap), RSS during build
174 MB (< 200 MB).
