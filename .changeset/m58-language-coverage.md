---
'@vexel/extension': minor
'@vexel/bridge': minor
---

M58 — language coverage expansion and the generated capability matrix. The
highlight registry grows from 12 to 42 canonical grammars (the M58 scope
languages — Dockerfile, Makefile, XML, INI, Scala, Elixir, Haskell, OCaml,
R, Julia, PowerShell, Perl, Clojure, Elm, Solidity, GraphQL, protobuf —
plus the languages the formatter chain already covered; scala and kotlin
leave the java alias fold), the formatter chain adds `xmllint`, `ormolu`,
`elm-format`, `cljstyle` and `perltidy` for 31 languages with format
coverage, a dead chain now answers with an install hint instead of an
error, and `docs/languages.md` pins the merged highlight+formatter
capability matrix (docs-match-code).
