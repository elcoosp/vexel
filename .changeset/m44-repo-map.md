---
'@vexel/extension': minor
---

M44 — repo map: `@vexel/core` `buildRepoMap` turns a file listing into a
token-budgeted map of language-aware outlines (signatures with docs and
visibility, bodies never rendered — property-tested) ranked by a
PageRank-like reference graph, with outlines cached by an FNV-1a content
hash so incremental rebuilds re-extract only changed files. The bridge
ships the tree-sitter half: a lazy, per-language-cached `web-tree-sitter`
loader over the pinned `tree-sitter-wasms` grammars (16 prebuilt WASMs /
15 languages, ABI-verified; unavailable grammars degrade to the golden
regex fallback tables and surface in `grammarFailures`), exposed as
`POST /v1/repo/map` (signed, workspace-scoped, M18-scanned, docs
regenerated). Measured on the pinned 100k-LOC corpus: cold p95 ~50 ms
(budget 5 s), incremental ~0.3 ms per changed file (budget 100 ms), map
7,994 tokens (budget 8,000), top-module public-symbol coverage 100%
(bar 90%). ADR 0026 records the seam/package decisions.
