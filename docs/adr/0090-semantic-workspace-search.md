# ADR 0090 — Semantic workspace search: one hybrid engine, chunk-level vectors in the workspace index, a bounded in-process bridge cache (M107)

- Status: accepted (M107, milestones/M107.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q1 (M107 window); recorded in the repo at the M107 milestone PR

## Context

M107 asks for "semantic search over the workspace in the companion, fused with trigram/BM25 using reciprocal rank fusion" with an `@semantic:` palette provider and the privacy line "embeddings stored locally; excluded paths respected". Three decisions are expensive to reverse: where the fusion logic lives (it defines the ranking contract every transport and the eval harness pin), where workspace vectors persist (the privacy surface M112 and M128 stand on), and how the palette reaches the engine (the M72 search transport already exists — a second wire method would fork it).

## Decisions

1. **One hybrid engine in `@vexel/core` (`runSemanticSearch`), two IO seams.** The M72 pattern exactly (PAT-09): the companion fuses its M71 trigram ranks with the persisted SQLite cosine ranks (`io.semanticRanks` — no per-query embed scan), the bridge fuses path-fuzzy ranks with a bounded embed scan (`io.embed`). The reciprocal-rank fusion (k = 60), the explanation renderer and the MRR eval harness are pure core, so the transports cannot fork the ranking definition. A third rank list is a one-line change with the same contract.

2. **Vectors live in the per-workspace index database, chunk-grained, int8-quantized.** Schema v2 adds `semantic_files` (one mean-pooled doc vector per indexed file) and `semantic_chunks` (one vector per syntax chunk from `chunkByOutline` over the M44 outline) to the SAME `<ws>/.vexel/index.sqlite3` — the M45 "data stays local to the project" precedent; nothing new leaves the device and nothing new syncs. Chunk-level rows give snippet targeting (the best chunk is the explanation's line range); the doc vector answers the file-level cosine. The engine is the ADR 0036 bundled hashed embedder (shared via `@vexel/core/embeddings.ts` since this milestone); a neural tier registers as a new model version string and the rows re-derive on the file's next update — no schema change.

3. **Incremental updates ride the M71 update path; the workspace cap IS the M71 file cap.** The semantic derive runs inside the same `updateFile` transaction as symbols and trigrams, behind the same content-hash dedupe (a model-version bump counts as a change — the "re-embed" story for workspaces), excluded paths derive no vector rows (defense in depth), and the per-workspace budget is the existing `maxFiles` cap (one doc vector per indexed file; measured 0.925 ms p95 per changed file against the < 1 s acceptance).

4. **The palette rides the existing `search.code` method with `mode: 'semantic'`.** No new wire method: the M72 catalog entry gains the third mode and two optional match fields (`explanation`, `chunk`), both transports answer it, and the palette's third prefix (`semantic:`) reuses the epoch-tagged source, the debounced machine flow and the one-click attach exactly as `@search:` does. The bridge's embedding pipeline is a bounded in-process LRU (2048 entries ≈ 4 MiB, keyed by content hash) that dies with the process — the bridge has no persistent index, and it must not gain one (the M104 deprecation keeps exactly one persistent vector store: the companion's).

## Measured evidence (Linux, Node 24)

| Measurement | Result | Budget |
|---|---|---|
| Index update (semantic derive incl.) | 0.925 ms p95 (2k-file tree) | < 1 s per changed file (AC) |
| `searchSemantic` cosine query | 7.76 ms p95 (2k files) | < 150 ms (M72 neighborhood) |
| Fused hybrid query (companion path) | 18.37 ms p95 | < 150 ms |
| Hybrid vs lexical-only MRR (eval set) | 0.909 vs 0.735 (+23.7 %) | ≥ +20 % MRR (AC) |

The eval set (packages/core/test/semantic.test.ts) is a 62-file corpus of realistic modules plus pair-shadowed helper files whose paths sort before the topical ones — the tree-scale failure mode of containment ranking (ties decided alphabetically) reproduced honestly; the measured per-case ranks print with the test.

## Consequences

- M112 (context optimizer) can reuse `io.semanticRanks`-style ranks and `chunkByOutline` for relevance-ranked compression; M128 (knowledge sources) inherits the "vectors stay in the workspace db" storage rule.
- The bridge cache means a fresh bridge process answers the first semantic query slower (cold scan bounded by maxScans); the companion path — the one the daemon mounts — always answers from the index.
- Model upgrades re-derive lazily per touched file; an eager full re-embed is `index.rebuild` (which now wipes the vector tables too).
