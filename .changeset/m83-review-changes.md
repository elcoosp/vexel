---
'@vexel/core': minor
'@vexel/companion': minor
'@vexel/protocol': minor
'@vexel/extension': minor
---

M83 (ROADMAP §P3): the review changes panel — AI-applied changes as a reviewable change set with per-hunk accept/reject, exact hunk revert, partial staging and conventional commit-message suggestions. `@vexel/core` grows `review-changes.ts`: the change-set model built from a checkpoint diff (per-file hunk rows with added/removed counts and op), `planHunkRevert` (the reversed hunk re-applies through the M55 acceptedHunks machinery, confidence-1 matches only — a drifted workspace refuses instead of fuzzy-corrupting), `planPartialStage` (the hunk-limited git-style patch for `git apply --cached`; update/create stage, delete/rename refuse) and `suggestCommitMessage` (type from the changed paths, scope from the common top dir, conversation summary wins, ≤ 72 chars). `@vexel/protocol` adds `checkpoint.diff` (the shadow-tree vs worktree git diff), `review.revertHunk` (planned from the companion's own diff — the wire never carries patch bytes; lands through the M17 pipeline, audited + grant-gated on the touched directory) and `review.stage` (the accepted subset through the M19 hardened runner as index-only `git apply --cached`). `@vexel/companion` wires all three; the extension ships the review panel (per-file hunk rows, Accept/Reject/Revert per hunk, Stage selected, copy the suggestion, the j/k/a/r keyboard-first flow).
