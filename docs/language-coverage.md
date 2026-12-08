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
| clojure | clj, cljs | 38 | ;; ; | — |
| csharp | cs, c# | 80 | // | yes |
| css | scss, less | 1 | — | yes |
| dart | — | 62 | // | yes |
| dockerfile | docker | 19 | # | — |
| elixir | ex, exs | 43 | # | — |
| elm | — | 23 | -- | — |
| go | golang | 28 | // | yes |
| graphql | gql | 19 | # | — |
| haskell | hs | 31 | -- | yes |
| html | — | 12 | — | yes |
| ini | cfg, conf, properties | 7 | ; # | — |
| java | — | 54 | // | yes |
| json | jsonc, json5 | 3 | — | — |
| julia | jl | 38 | # | — |
| kotlin | kt, kts | 60 | // | yes |
| lua | — | 30 | -- | — |
| makefile | make, mf | 30 | # | — |
| markdown | md, mkd | 5 | — | yes |
| nix | — | 15 | # | — |
| objc | objective-c, objectivec, obj-c | 49 | // | yes |
| ocaml | ml, mli | 33 | — | yes |
| perl | pl, pm | 40 | # | — |
| php | — | 57 | // # | yes |
| powershell | ps, ps1, pwsh | 27 | # | yes |
| protobuf | proto | 22 | // | yes |
| python | py, python3, py3 | 37 | # | — |
| r | — | 21 | # | — |
| ruby | rb | 47 | # | — |
| rust | rs | 38 | // | yes |
| scala | sc | 46 | // | yes |
| solidity | sol | 53 | // | yes |
| sql | postgres, mysql, sqlite | 51 | -- | yes |
| swift | — | 59 | // | yes |
| terraform | tf, hcl | 20 | # // | yes |
| toml | — | 3 | # | — |
| typescript | ts, js, jsx, tsx, javascript, node, mjs, cjs | 57 | // | yes |
| xml | xhtml, xsd | 6 | — | yes |
| yaml | yml | 3 | # | — |
| zig | — | 42 | // | — |

Per-language accuracy is gated on the golden corpus (
`packages/testkit/src/highlight-corpus.ts`, `pnpm test:unit`): every
language must match the reference on at least 95% of tokens
(milestones/M52.md acceptance criterion).
