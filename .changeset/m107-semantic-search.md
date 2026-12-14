---
'@vexel/core': minor
'@vexel/companion': minor
'@vexel/bridge': minor
'@vexel/extension': minor
---

M107 — semantic code search with hybrid ranking. The workspace search gains
the plan's semantic leg: core/semantic.ts adds the syntax chunker
(chunkByOutline over the M44 symbol outline — symbol start-line boundaries,
a content-bearing preamble chunk, the line-grid fallback), reciprocal-rank
fusion (k=60) over the transport's lexical ranks and the embedding cosine,
the per-hit explanation renderer ("lex #1 · sem #1 — best chunk
`runCodeSearch` L214–L268") and the MRR eval harness. The M106 embedding
engine primitives moved to core/embeddings.ts (one engine for the extension
and the companion — PAT-09; the extension module re-exports, API unchanged).
The companion index (schema v2) derives chunk + doc vectors in the SAME
SQLite database, transaction and content-hash dedupe as the M71 rows — a
model bump re-derives on the file's next update, excluded paths never carry
vectors, and the cap is the M71 maxFiles budget — and `searchSemantic`
answers cosine over the persisted doc vectors with best-chunk targeting.
The `search.code` wire method gains mode `semantic` on BOTH transports (the
companion fuses trigram + persisted cosine; the bridge fuses path-fuzzy +
a bounded in-process embedding cache), the palette gains the `semantic:`
provider prefix with explanation rows and the usual one-click attach, and
deny rules hold in both legs (the engine filters AND the index never
derived vectors for excluded paths). Privacy: vectors stay in the
per-workspace database (companion) or process memory (bridge) — nothing
leaves the device. ADR 0090 records the decisions. Bench (2k-file tree):
update 0.925 ms p95 against the < 1 s acceptance, cosine query 7.8 ms p95,
hybrid query 18.4 ms p95; eval set: hybrid MRR 0.909 vs lexical-only 0.735
(+23.7 % ≥ the 20 % acceptance bar).
