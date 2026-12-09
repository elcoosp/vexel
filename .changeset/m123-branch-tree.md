---
'@vexel/extension': minor
---

M123 — Conversation branching view. The thread rail's Branches button
opens an ARIA tree of the conversation forks: the background's new
`branches.tree` route derives the tree from the M108 library captures
(prompt trie + the normalized-URL seam, chains compressed, fork points
labeled, bounded previews — 200-thread library builds in 1.03 ms p95) so
it never reads live host state and works with virtualization by
construction. Jump opens the capture's source page; favorites, pruning
(double-press armed) and annotations route through `library.act` — the
library IS the persistence, no new storage key, no inventory change.
Navigation (arrows, into/out, leaf jumps) rides the pure decision table.
Registered feature with the M6 kill switch `features.branches` (default
on), AI-Mode only.
