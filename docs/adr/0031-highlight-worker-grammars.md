# ADR 0031 — Highlighting v2: registry grammars in a Worker, virtualized long blocks (M52)

- Status: accepted (M52, milestones/M52.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2028 Q1 (M52 window); recorded in the repo at the M52 milestone PR

## Context

M52 replaces the hand-rolled tokenizer in `code-highlight.ts` with
"lazy, grammar-based highlighting off the main thread, theme-synced to
light/dark, virtualizing blocks over 2,000 lines". The milestone asks
for an explicit evaluation — "Lezer vs TextMate-in-WASM vs tree-sitter
highlight queries by size/accuracy; ADR" — under two hard constraints:

- Budget (milestones/M52.md): "Per grammar ≤ 30 kB gz; tokenization of
  1k lines < 15 ms in Worker."
- Platform: the highlighter runs in the MV3 content-script bundle. The
  audit (M0) and AGENTS.md forbid bundle bloat on the hot path
  (per-feature chunk ≤ 25 kB gz), and remote code is out (store rules);
  WASM grammars would also be injected into a hostile page context
  (ROADMAP principle 4).

Candidates measured against the constraints:

| Candidate | Cost per grammar | Total in content chunk | Accuracy | Verdict |
|---|---|---|---|---|
| Lezer (@lezer/highlight + parsers) | 30–100 kB gz per parser + shared runtime | runtime × 1 + parsers × N — blows the per-grammar budget for 12+ languages | grammar-grade | rejected: size |
| TextMate (ONIG URING WASM) | ~200 kB gz engine + .tmLanguage per language | one engine + per-language JSON | TextMate-grade | rejected: engine alone > 6× budget, WASM in content script |
| tree-sitter highlights (WASM, the M44/M51 bridge loader) | ~300 kB gz core + grammars | already shipped BRIDGE-side only (Node process, `POST /v1/repair/verify`, `/v1/repo/map`) | parse-grade | rejected for the page: same size/CSP reasons; keep as the bridge-side oracle |
| **Registry tokenizer in a Worker** (chosen) | ~1 kB gz per grammar (keyword/comment/string tables), zero deps | ~3 kB gz for 12 grammars + scanner | heuristic, gated by the golden corpus | accepted |

Accuracy numbers for the chosen option are measured, not claimed: the
golden corpus (`packages/testkit/src/highlight-corpus.ts`, 15 cases /
12 languages / 195 tokens) gates ≥ 95% per language in CI
(`highlight-corpus.test.ts`), measured 100% per language at landing
(99.5%→100% after corpus self-check corrections). The heuristic's known
limits are per-line scanning (no multi-line strings/templates across
lines) — the same limit the pre-M52 tokenizer had, now explicit in the
grammar flags and documented for streaming safety.

## Decision

1. **One scanner, two runtimes.** `features/highlight/tokenizer.ts` is
   the single tokenizing function; the Worker body
   (`features/highlight/worker.ts`) and the main-thread fallback
   (`features/highlight/service.ts`) both run it. There is never a
   second opinion (the M42 estimator precedent): a rule refined on the
   main thread lands in the worker verbatim.
2. **Worker for whole blocks, sync for streaming increments.** Full
   blocks (virtual mounts, restructured repair renders) tokenize through
   the service's Worker; per-frame streaming tail paints stay on the
   main thread (a Worker round-trip per observer frame violates the
   AGENTS.md §3C streaming budget), and the worker's `appendTail`
   protocol provides the incremental seam the virtual view's growth
   updates ride. Worker death degrades to the sync path with identical
   tokens; `usingWorker()` reports which runtime answered.
3. **Registry over per-language modules.** Grammars are data
   (`features/highlight/grammar-registry.ts`): 12 languages (bash, c,
   csharp, css, go, java, json, python, rust, sql, typescript, yaml)
   declared with keywords, comment/string syntax and scanner flags.
   This keeps the "lazy grammars" goal honest without a chunk per
   language — each grammar measures ~1 kB gz (30× under the M52
   budget), and the unknown-fence-tag fallback is the typescript
   grammar, exactly the pre-M52 behavior.
4. **Virtualization with an exact-copy contract.** Blocks ≥ 2,000 lines
   (`features/highlight/virtual.ts`) paint one window
   (`planWindow`, viewport + 8-line overscan) from a cached
   tokenization, with spacer heights standing in for unpainted lines.
   The full source registers on the card (`registerVirtualSource` /
   `exactSourceFor` ancestor walk) — every copy path reads the exact
   bytes (M52 acceptance criterion "Copy always yields exact source
   text"), never the windowed DOM.
5. **Wire-up points.** `code-repair.ts` renders finalized blocks at/over
   the threshold through the virtual view (`isFinalized` hoisted above
   the render so the transaction still holds valid DOM at commit);
   `createLightCodeCardElement` mounts the same view for its big cards.
   Token styles move to design-token CSS variables (`--vx-tok-*`,
   light/dark parity through the M29 theme attribute plus the system
   preference), replacing the hard-coded palette literals.
6. **Docs-match-code.** The language coverage matrix
   (`docs/language-coverage.md`) is generated from the registry
   (`pnpm highlight:coverage`) and pinned byte-for-byte by a test.

## Consequences

- The repair hot path keeps its emission contract (plain runs coalesce,
  `data-vexel-tok` kinds) — pinned by the existing unit + DOM suites.
- Per-grammar accuracy is a corpus gate, not an aspiration; grammar
  additions must ship golden cases in the same PR (the corpus builder
  self-check rejects non-tiling sequences).
- A future parser-backed highlighter (tree-sitter) has a clean seam:
  the virtual view consumes `HighlightLineTokens[]`, whichever engine
  produced them; the bridge already runs the grammar loader for M44/M51.
- Streaming tails stay synchronous — measured bench budgets:
  1k-line worker tokenize 8.3 ms p95 (budget 15 ms), 1-line appendTail
  wave 0.014 ms p95, `planWindow` 0.0007 ms p95 (`bench/highlight.bench.ts`).
