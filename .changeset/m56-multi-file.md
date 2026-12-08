---
'@vexel/core': minor
'@vexel/extension': minor
---

M56 — multi-file answers: `@vexel/core` `multi-file.ts` detects and groups
the files of one answer (M54 ranked inference with the heading as nearby
text), warns on duplicate targets (last block wins), case-collisions and
policy-blocked names, builds the dir-first tree skeleton, plans the batch
through the M17 verdict engine with an atomic upfront gate (one denied
entry refuses the whole batch) and an inverse undo plan, executes ordered
writes with reverse-order rollback over a transport `BatchExecutor`, and
builds a deterministic STORE-method zip that shares the M17 path policy
(traversal, hidden segments, executables, duplicates refused). The save
drawer gains the multi-file panel for answers with ≥2 code blocks: tree
view with New/Overwrite badges, per-file diff previews, Apply all with
Undo-all, and Download zip.
