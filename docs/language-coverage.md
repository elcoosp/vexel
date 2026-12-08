# Language coverage matrix

<!-- GENERATED from the grammar registry
(packages/extension/src/features/highlight/grammar-registry.ts) by
scripts/generate-highlight-coverage.ts — edit the registry and run
`pnpm highlight:coverage`, never edit this file by hand (a
docs-match-code test pins the bytes, M52). -->

Vexel highlights code blocks through the M52 zero-dependency grammar
registry (ADR 0031): one scanner, per-language keyword/comment/string
rules, tokenized off the main thread for full blocks. Unknown fence
tags degrade to the `typescript` grammar.

| Language | Aliases | Keywords | Line comments | Block comments |
|---|---|---|---|---|
| bash | sh, shell, zsh | 24 | # | — |
| c | cpp, c++ | 34 | // | yes |
| csharp | cs, c# | 80 | // | yes |
| css | scss, less | 1 | — | yes |
| go | golang | 28 | // | yes |
| java | kt, scala | 54 | // | yes |
| json | jsonc, json5 | 3 | — | — |
| python | py, python3, py3 | 37 | # | — |
| rust | rs | 38 | // | yes |
| sql | postgres, mysql, sqlite | 51 | -- | yes |
| typescript | ts, js, jsx, tsx, javascript, node, mjs, cjs | 57 | // | yes |
| yaml | yml | 3 | # | — |

Per-language accuracy is gated on the golden corpus (
`packages/testkit/src/highlight-corpus.ts`, `pnpm test:unit`): every
language must match the reference on at least 95% of tokens
(milestones/M52.md acceptance criterion).
