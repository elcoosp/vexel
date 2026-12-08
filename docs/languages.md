# Language capability matrix

<!-- GENERATED from both registries — the highlight grammar registry
(packages/extension/src/features/highlight/grammar-registry.ts) and the
formatter chain (packages/bridge/src/formatter.ts) — by
scripts/generate-highlight-coverage.ts. Edit the registries and run
`pnpm highlight:coverage`, never edit this file by hand (a
docs-match-code test pins the bytes, M58). -->

Vexel highlights code blocks through the M52 zero-dependency grammar
registry (ADR 0031) and formats them through the M57 native formatter
chain. M58 added the scope languages (Dockerfile, Makefile, XML, INI,
Scala, Elixir, Haskell, OCaml, R, Julia, PowerShell, Perl, Clojure,
Elm, Solidity, GraphQL, protobuf) and documents the fallback tiers:
an unknown fence tag degrades to the `typescript` grammar and a missing
formatter yields an install hint instead of an error.

| Language | Aliases | Highlight | Fallback tier | Formatter | Install hint (first engine) |
|---|---|---|---|---|---|
| bash | sh, shell, zsh | yes | exact | shfmt | Install shfmt: go install mvdan.cc/sh/v3/cmd/shfmt@latest |
| c | cpp, c++ | yes | exact | clang-format | Install clang-format: apt install clang-format (or brew install clang-format) |
| clojure | clj, cljs | yes | exact | cljstyle | Install cljstyle: download a pinned release from github.com/greglook/cljstyle/releases |
| csharp | cs, c# | yes | exact | clang-format | Install clang-format: apt install clang-format (or brew install clang-format) |
| css | scss, less | yes | exact | oxfmt, biome | Install oxfmt: npm install -g oxfmt |
| dart | — | yes | exact | dart | Install dart: https://dart.dev/get-dart |
| dockerfile | docker | yes | exact | — | — |
| elixir | ex, exs | yes | exact | — | — |
| elm | — | yes | exact | — | — |
| go | golang | yes | exact | gofmt | Install gofmt: install Go from https://golang.org/dl |
| graphql | gql | yes | exact | oxfmt, biome | Install oxfmt: npm install -g oxfmt |
| haskell | hs | yes | exact | ormolu | Install ormolu: download a pinned release from github.com/tweag/ormolu/releases |
| html | — | yes | exact | oxfmt, biome | Install oxfmt: npm install -g oxfmt |
| ini | cfg, conf, properties | yes | exact | — | — |
| java | — | yes | exact | google-java-format, clang-format | Install google-java-format: npm install -g google-java-format |
| json | jsonc, json5 | yes | exact | oxfmt, biome | Install oxfmt: npm install -g oxfmt |
| julia | jl | yes | exact | — | — |
| kotlin | kt, kts | yes | exact | ktfmt | Install ktfmt: https://github.com/facebookincubator/ktfmt |
| lua | — | yes | exact | stylua | Install stylua: download a pinned release from github.com/JohnnyMorganz/StyLua/releases |
| makefile | make, mf | yes | exact | — | — |
| markdown | md, mkd | yes | exact | oxfmt, biome | Install oxfmt: npm install -g oxfmt |
| nix | — | yes | exact | alejandra, nixfmt | Install alejandra: download a pinned release from github.com/kamadorueda/alejandra/releases |
| objc | objective-c, objectivec, obj-c | yes | exact | clang-format | Install clang-format: apt install clang-format (or brew install clang-format) |
| ocaml | ml, mli | yes | exact | — | — |
| perl | pl, pm | yes | exact | perltidy | Install perltidy: apt install perltidy (or brew install perltidy) |
| php | — | yes | exact | mago, pretty-php, php-cs-fixer | Install mago: download a pinned release from github.com/carbon-php/mago/releases |
| powershell | ps, ps1, pwsh | yes | exact | — | — |
| protobuf | proto | yes | exact | clang-format | Install clang-format: apt install clang-format (or brew install clang-format) |
| python | py, python3, py3 | yes | exact | ruff | Install ruff: pip install ruff |
| r | — | yes | exact | — | — |
| ruby | rb | yes | exact | rubyfmt, standardrb, rubocop | Install rubyfmt: download a pinned release from github.com/fables-tales/rubyfmt/releases |
| rust | rs | yes | exact | rustfmt | Install rustfmt: rustup component add rustfmt |
| scala | sc | yes | exact | — | — |
| solidity | sol | yes | exact | — | — |
| sql | postgres, mysql, sqlite | yes | exact | sleek, sqruff, pg_format | Install sleek: go install github.com/karriere-at/sleek@latest |
| swift | — | yes | exact | swift-format, swiftformat | Install swift-format: https://github.com/swiftlang/swift-format |
| terraform | tf, hcl | yes | exact | tofu, terraform | Install tofu: https://opentofu.org/docs/intro/install/ |
| toml | — | yes | exact | taplo | Install taplo: npm install -g @taplo/cli |
| typescript | ts, js, jsx, tsx, javascript, node, mjs, cjs | yes | exact | oxfmt, biome | Install oxfmt: npm install -g oxfmt |
| xml | xhtml, xsd | yes | exact | xmllint | Install xmllint: apt install libxml2-utils (or brew install libxml2) |
| yaml | yml | yes | exact | oxfmt, biome | Install oxfmt: npm install -g oxfmt |
| zig | — | yes | exact | zig | Install zig: download a pinned release from ziglang.org/download |

**Coverage:** 42 languages with at least highlight; 31 with a formatter — the M58 acceptance criterion "≥ 40 languages with at least highlight; ≥ 25 with formatter".

Per-language highlight accuracy is gated on the golden corpus (
`packages/testkit/src/highlight-corpus.ts`, `pnpm test:unit`): every
language must match the reference on at least 95% of tokens.
Formatter engines without an install on this machine degrade through
the chain and end with the install hint above (`status: unavailable`,
never an error).
