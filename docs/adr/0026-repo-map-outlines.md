# ADR 0026 — Repo map: tree-sitter outlines behind a pure extraction seam (M44)

- Status: accepted (M44, milestones/M44.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2027 Q4 (M44 window); recorded in the repo at the M44 milestone PR

## Context

M43 ships the single context engine, but dumping whole files still wastes
tokens on large codebases: M44 asks for "language-aware outlines
(signatures, types, exports, call graph hints) with tree-sitter WASM, so
large codebases fit as a map plus selected files" — "Map of a 100k-LOC repo
≤ 8k tokens with ≥ 90% of public symbols of the top modules", "Cold build
< 5 s, incremental < 100 ms/file", "Grammar load is lazy and cached". Two
constraints shape the design: `@vexel/core` is zero-dependency by contract
(ADR 0002, enforced by test), and tree-sitter grammars are heavyweight
runtime artifacts (the M44 risk register flags WASM size).

## Decision

1. **The engine is pure; the loader is a package citizen.**
   `@vexel/core/repo-map.ts` owns outlines, the FNV-1a 64 content-hash
   cache, the PageRank-like reference-graph ranking, the token-budgeted
   renderer and the regex fallback extractor — no `node:`/DOM imports, so
   the same engine runs in the bridge, the extension and the companion.
   `OutlineExtractor` is the seam; the tree-sitter loader lives in the
   bridge (`packages/bridge/src/repo-map/tree-sitter-outline.ts`) where a
   Node runtime and npm-packaged grammars are legitimate.
2. **Grammars ship as data from the pinned `tree-sitter-wasms` package —
   never committed binaries, never network fetches.** `web-tree-sitter`
   (0.24.7, MIT) + `tree-sitter-wasms` (0.1.13, Unlicense) are pinned
   bridge dependencies; the loader resolves the 16 prebuilt WASMs
   (15 languages; TS+TSX one family) from the installed package at
   runtime. The bundle is the ABI-14-compatible, parse-verified subset:
   `dart` (ABI 15) and `elm` (ABI 12) refuse the pinned runtime and are
   excluded, and the upstream `lua` grammar fails core `local function`
   syntax — all three degrade to the regex fallback and surface in
   `failures()` (tested).
3. **Laziness and caching are observable contracts, not implementation
   details.** Nothing loads at import; `ensureLanguages(wanted)` performs
   one `Language.load` per language (cached per process); extraction for
   an un-ensured language rides the regex fallback and `extractorFor()`
   reports which path a file took. The route ensures exactly the
   languages present in the workspace candidates.
4. **Queries for the flagship languages; a generic cursor walk for the
   rest.** Dedicated capture queries (declarations + docs + visibility)
   for TypeScript, TSX, JavaScript, Python, Rust, Go, Java, C, C++ and
   C#; Ruby, PHP, Kotlin, Swift, Scala and Bash ride a declarative
   node-type walk. Every bundled language parses a fixture in the test
   suite (golden symbols), and node identity is keyed by `node.id`
   (web-tree-sitter hands out fresh wrapper objects per access).
5. **Ranking is PageRank-like over resolved identifier references; the
   budget elides, never truncates mid-symbol.** Files rank by a damped
   PageRank over edges built from identifier references resolved against
   other files' declared symbols; rendering walks rank order, emits
   public symbols first, and marks elided counts explicitly — the
   signature-only property (no bodies, no inline braces content) is
   enforced by `cleanSignatureLine` and pinned by a fast-check property.

## Consequences

- The bridge exposes `POST /v1/repo/map` (workspace-scoped, M18-scanned);
  the extension's local fs-host and the future companion (M66+) reuse the
  same core engine by implementing the same `OutlineExtractor` seam.
- The WASM heap grows with every loaded grammar; per-language caching and
  on-demand `ensureLanguages` bound it to what a session actually maps.
- Grammar ABI drift (a `tree-sitter-wasms` refresh) degrades per language
  instead of failing the route — `failures()` is part of the response.
- Measured on the pinned synthetic 100k-LOC corpus: cold p95 ≈ 50 ms
  (budget 5 s), incremental ≈ 0.3 ms per changed file (budget 100 ms),
  map 7,994 tokens (budget 8,000), top-module public-symbol coverage 100%
  (bar 90%) — see `packages/core/bench/repo-map.bench.ts`.
