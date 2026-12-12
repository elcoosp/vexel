---
'@vexel/core': minor
'@vexel/protocol': minor
'@vexel/bridge': minor
'@vexel/companion': minor
'@vexel/extension': minor
---

M72 — Code search from the composer: the `@search:`/`@symbol:` palette providers over the one core engine (runCodeSearch) with the bridge POST /v1/search/code route, the companion `search.code` wire method riding the new `search` capability, index-backed candidate ordering (M71 trigram affinity), result groups (files/symbols/matches) with accurate line ranges, glob + secret-scan + deny respect, caps with refinement hints, and the snippet-pack attach.
