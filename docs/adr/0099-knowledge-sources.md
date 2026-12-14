# ADR 0099 — Knowledge sources: one store file, bridge-side extractors, provenance-fenced attach (M128)

- Status: accepted (M128, milestones/M128.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q3 (M128 window); recorded in the repo at the M128 milestone PR

## Context

M128 ("Index and attach local documents (PDF, Markdown, HTML, DOCX, EPUB) using companion-side extractors with chunking and semantic retrieval") sits on two implemented dependencies — the M71 per-workspace index (SQLite at `<ws>/.vexel/index.sqlite3`) and the M106 embedding engine (core, zero-dep hashing embedder with int8 quantization) — and has four decisions that are expensive to reverse:

1. **Where the store lives.** The M71 index owns `index.sqlite3` and its migration chain (`user_version` semantics); sharing one file would couple the two schemas and quarantine behaviors forever.
2. **Where the extractors live.** The plan says "companion-side", but the extension's only transports are the bridge HTTP wire and the daemon service host; the M19/M44 precedent puts node-side engines on the bridge (the daemon imports bridge seams like `command-engine`), and PAT-09 ("duplicated logic bridge↔extension") forbids two implementations.
3. **How deep the format support goes.** Zero new dependencies is a standing repo rule (the M71 `node:sqlite` choice); PDF/DOCX/EPUB parsing libraries are heavy and unauditable.
4. **What "attach" means on the wire.** Chunks need provenance that survives the composer and a renderer that cannot be broken out of by chunk content.

## Decisions

1. **Own database file.** The knowledge store lives at `<ws>/.vexel/knowledge.sqlite3` with its own `user_version` chain (v1: `knowledge_docs` + `knowledge_chunks`, int8 vector BLOBs like the M107 tables). The M71 file is untouched; a corrupt knowledge store quarantines itself (`*.corrupt-<ts>`) without touching the code index.
2. **Extractors on the bridge, one engine, two transports.** `packages/bridge/src/knowledge/extract.ts` + `service.ts` host the format extractors and the ingest/attach engine; the `/v1/knowledge/*` HTTP routes and the daemon's `knowledge.*` service methods (cap `index`) are thin adapters that resolve the M16 guard and run the SAME `runKnowledgeAction`. Extraction is pure byte work — no fs, no processes, no network — so the sandboxing acceptance is structural, not procedural.
3. **Real parsers, no new dependencies.** ZIP containers (EPUB, DOCX) are read through the central directory with `node:zlib.inflateSync` (store + deflate methods only), with per-entry (16 MiB) and total (24 MiB) inflate caps — a zip bomb refuses `over-internal-cap`. PDFs use a text-layer parser (object scan → FlateDecode inflate → BT/ET Tj/TJ/' operators → per-page sections); encrypted PDFs refuse `encrypted-unsupported`, scanned PDFs answer `empty`. DOCX walks `word/document.xml` (Heading1–6 pStyles + explicit page breaks as provenance); EPUB walks `container.xml → OPF spine → xhtml`. Scanned/OCR and DRM tiers stay out of scope (documented in the module header).
4. **Ingest gate before bytes.** `planKnowledgeIngest` (core) refuses unsafe paths (`..`), `.vexel/**` internals, workspace deny globs, over-cap documents (20 MiB), non-document extensions and binary-in-disguise heads (magic mismatch, NUL scan) BEFORE the route reads the document — the refusal travels to the panel as data.
5. **Provenance in rows, fence at the edge.** Chunks carry `(headingPath, page, sectionOrder)` from the extractor sections (a chunk never crosses a section); the citation renderer is the one string every surface prints. The attach answer renders each block through the M47 collision-safe `fence()` AFTER the M18 outbound secret scan on the raw text — the composer payload inserts verbatim and cannot be broken out of.
6. **Fusion is deterministic.** The semantic leg (M106 cosine over quantized vectors) and the lexical leg (core trigram overlap, per-store precomputed gram sets, bounded by the scan cap) rank through the core `rankKnowledgeHits` (0.7/0.3, ties by `(relPath, chunkIndex)`).

## Measured evidence (Linux, Node 24, `node packages/bridge/bench/knowledge.bench.ts`)

| Measurement | Result | Budget |
|---|---|---|
| Markdown extraction (701 KB, 120 sections) | 2.82 ms p95 | ≤ 30 ms |
| Chunk planning (120 sections → 240 chunks) | 0.09 ms p95 | ≤ 10 ms |
| Fused search (240-chunk store, scan cap 4096) | 1.70 ms p95 | ≤ 16 ms (ROADMAP §9 search bar, M36) |

## Consequences

- Rollback: the `features.knowledge` kill switch (default on) gates every `knowledge.*` route handler; flipping it degrades the palette to zero knowledge rows, the store file stays.
- The M169 docs-providers milestone (the "Unlocks" of M128) plugs its extractors into the same `KnowledgeExtractor`-shaped entry (`extractKnowledgeDocument(format, bytes)`), and its sources ride the same store rows.
- The daemon and the bridge may hold the same store open concurrently (WAL); the bounded per-process store cache (8 workspaces) keeps the p95 flat, and the lexical gram cache invalidates on ingest/remove.
- Adding a format family = one extractor function + a `FORMAT_BY_EXT` row + corpus tests; nothing else changes.
