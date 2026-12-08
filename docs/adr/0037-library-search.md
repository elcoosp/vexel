# ADR 0037 — Library search: runtime inverted index, reciprocal-rank fusion, the honest semantic tier (M109)

- Status: accepted (M109, milestones/M109.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q1 (M109 window); recorded in the repo at the M109 milestone PR

## Context

M109 asks the repository to "Search across the library with full-text (FTS in WASM SQLite or custom inverted index) and semantic ranking, with filters and keyboard-first UI." Three decisions shape every later search surface (M112 context optimization, M107 semantic code search): where the index lives, how the two rankings fuse, and what the bundled embedding tier can honestly claim.

## Decisions

1. **A custom pure-TS inverted index, runtime-only.** The spec explicitly allows "FTS in WASM SQLite or custom inverted index"; the custom index (postings as flat `[docIdx, tf, …]` pairs + per-doc term lists) needs no dependency and no at-rest key — the index is derived from the already-sealed library and the rebuild budget makes persistence unnecessary (measured: 73 ms for 5000 threads against the < 30 s acceptance bar). The background keeps it warm with `updateLibraryIndex`, which is content-hash keyed: unchanged docs keep their postings, changed docs re-post surgically from stored terms, removals rebuild from `docTerms` without re-tokenizing.

2. **Reciprocal-rank fusion over BM25 + cosine.** The two rankings have incomparable scales, so the hybrid fuses RANKS: `fused = Σ w / (rrfK + rank)` with weights 0.7 (full-text) / 0.3 (semantic), k = 60. A doc absent from one list simply gets no contribution — which is exactly how the semantic tier surfaces what BM25 cannot see (a word-family paraphrase the light stemmer cannot fold, e.g. optimization/optimizing) without letting weak semantic noise reorder strong lexical hits.

3. **The semantic tier is honest about its reach.** The bundled hashed engine ranks word-family morphology (shared boundary trigrams), not synonym-level paraphrase — the eval pins exactly that division: BM25 retrieves only through exact stems, the embedding cosine surfaces the paraphrased doc BM25 misses entirely, and a doc confirmed by BOTH signals (fts rank + semantic rank) wins the fusion. Synonym-grade paraphrase stays behind the maintainer-gated neural tier (ADR 0036); the eval harness (`runRetrievalEval`, the search fixtures) grades whichever engine class fills the seam.

4. **Snippets are bounded and range-based.** The hit carries a ≤ 200-char window around the first match of the query's raw words/stems, with `{start, end}` ranges the panel renders as `<mark>` — never a full turn body (the M108 summary-shaped wire discipline). Filters (view/tag/collection/code language/has-code/date range) apply BEFORE scoring over the decrypted threads; the language dimension is the code-block language set.

## Measured evidence (Linux, Node 24, `pnpm bench`)

| Measurement | Result | Budget |
|---|---|---|
| Index rebuild, 5000 threads | 73 ms | < 30 s (acceptance 3) |
| BM25 query p95, 5000 threads | 3.31 ms | < 50 ms (acceptance 1) |
| Hybrid (BM25 + cosine over 5k vectors) p95 | 37.7 ms | < 50 ms |
| Incremental update (1 changed + 1 added doc) | 5.15 ms | near-zero (the incremental contract) |

## Consequences

- The M112 context optimizer and M107 semantic code search reuse the same index/fusion seam; a stronger embedding tier only changes the vectors fed to `searchLibrary`, not the ranker.
- The runtime index means a cold service worker rebuilds on the first search call — the 73 ms rebuild keeps that invisible; no index persistence key is added to the privacy inventory.
- The library panel's search box (created in M108 but never appended to the DOM — surfaced by the M109 tests) is rendered and drives `library.search` for typed queries; the empty-query path keeps the M108 list route.
