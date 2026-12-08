---
'@vexel/extension': minor
---

M52 — Code highlighting v2: the grammar registry seam (`features/highlight/`)
replaces the hand-rolled tokenizer — one pure scanner (`tokenizer.ts`) over
12 declared grammars (bash, c, csharp, css, go, java, json, python, rust, sql,
typescript, yaml; unknown fence tags degrade to `typescript`), tokenized off
the main thread by a Worker (`worker.ts`, LRU line cache + the `appendTail`
incremental streaming seam) behind a fuzzy-service-style manager
(`service.ts`, injectable spawn, epoch-dropped stale answers, documented
synchronous fallback). Finalized blocks ≥ 2,000 lines virtualize
(`virtual.ts`: viewport + 8-line overscan windows from a cached
tokenization, spacers for unpainted lines, the full source registered on the
card so every copy path yields exact bytes — the M52 acceptance criterion).
Token styles move to design-token CSS variables (`--vx-tok-*`, light/dark
parity through the M29 theme engine). Indentation reconstruction is now the
pure `repair/indentation.ts` module (behavior unchanged, re-exported for
API compatibility). New gates: the golden-token corpus
(`packages/testkit/src/highlight-corpus.ts`, 15 cases / 12 languages /
195 tokens, ≥ 95% per language — measured 100%), the generated language
coverage matrix (`pnpm highlight:coverage` → `docs/language-coverage.md`,
docs-match-code) and `bench/highlight.bench.ts` (1k-line worker tokenize
8.3 ms p95 vs the 15 ms budget). Decision record: ADR 0031.
