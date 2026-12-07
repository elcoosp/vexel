# ADR 0020 — Fuzzy search engine with frecency (M36)

- Status: accepted (M36, milestones/M36.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2027-03 (M36 window); recorded in the repo at the M36 milestone PR

## Context

The palette's file search rode the bridge's `searchEntries`: a recursive DFS
walk with lowercase `includes`, capped at 40 results in walk order — poor
for large repositories (M36: "poor for large repos"). M36 requires a fast
fuzzy matcher (fzf-v2 style scoring, path-aware boundaries) over large file
lists, combined with frecency, running in a Worker with cancellable queries,
highlight ranges for rendering, and the budgets "100k paths: index build
< 150 ms, query p95 < 16 ms".

## Decision

1. **The engine is `@vexel/core` (`fuzzy.ts`), pure and zero-dependency** —
   the same module runs in the extension Worker, the bridge and examples.
   The scorer takes the better of two deterministic O(n) alignments
   (earliest-greedy and boundary-preferring); no DP table, because the
   100k-path query budget forbids per-path quadratic work. Scores encode
   the M36 scope pins: consecutive bonus, boundary/camelCase bonus,
   path-segment (basename) weighting and gap penalties.
2. **Typed-array index + character-class mask prefilter.** Paths live in a
   flat `Uint16Array` with an `Int32Array` offset table, a per-path 32-bit
   character mask, and cached basename offsets — every query rejects paths
   that cannot match in O(1) without touching path text. The hot matcher
   allocates nothing (inline case folding, scratch position buffers,
   native `indexOf` scans); highlight ranges materialize only for the
   ranked hits that leave `search`. Stage-1 keeps a bounded shortlist
   (5×limit); stage 2 re-scores it with both alignments. Measured on the
   bench corpus: index build p95 ≈ 80 ms, query p95 ≈ 12 ms on 100k paths.
3. **Worker seam in the extension, manager on the main thread.**
   `fuzzy-worker.ts` owns index + ledger behind a typed message protocol;
   `fuzzy-search.ts` (the service) spawns it lazily on the first query,
   keeps it warm 30 s (M36 risk note), terminates on idle and replays the
   seed snapshot + persisted ledger on respawn. Cancellation is the same
   epoch discipline the palette providers use: a newer search supersedes
   outstanding ones (they resolve empty) and late answers for dead ids are
   dropped — the "Cancellation prevents stale results" acceptance.
4. **Frecency is exponential decay, persisted extension-local.**
   `hits * 2^(-ageDays / 7d)` in a new M3 facade store
   (`vexel:search-frecency:v1`, recents namespace, 256-entry cap, LRU +
   byte-budget eviction) — inventoried in PRIV-01 (no content, relative
   paths and counters only). The ledger blends as a bounded multiplier
   (cap ×5) so usage history promotes but never manufactures matches.
5. **Integration is a decorator, not a rewrite.** `createFuzzyFilesSource`
   wraps the authoritative files source: warm index + enough hits answer
   instantly with highlight ranges; cold/thin indexes fall through to the
   bridge walk, which feeds the index (incremental updates). The palette
   row model carries the ranges into the view, which renders
   `<span class="fuzzy-hl">` segments inside row titles.

## Consequences

- The bridge wire is unchanged; the searchEntries walk remains the
  authoritative fallback and the index's feeder.
- The palette's first query on a cold session still walks the bridge (the
  index is empty); subsequent queries in the same root are answered
  locally at worker speed.
- A new storage key was inventoried (docs/privacy/inventory.yml) and the
  privacy docs regenerated — PRIV-01 stays authoritative.
- The M36 budgets are enforced by `packages/core/bench/fuzzy.bench.ts`
  in the root bench chain; the MRR acceptance criterion is pinned by
  `packages/core/test/fuzzy.test.ts` against a labeled relevance corpus.
