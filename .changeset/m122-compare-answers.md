---
'@vexel/extension': minor
---

M122 — Compare answers. The thread rail's Compare button opens a panel
that pairs two answers — this thread's turns (the M60 seam over the M49
model) or two M108 library threads — into the pure semantic alignment:
normalized-paragraph LCS anchors with token-similarity pairing for
reworded paragraphs, golden-pinned line diffs (prefix/suffix trim +
bounded LCS, 1k-line hunk 0.49 ms p95), unique-points-per-side badges and
language-keyed code-block diffs rendered through the M52 tokenizer.
Exports the whole comparison as Markdown through the clipboard; keyboard
navigation (arrows rows, n/p changed, c code diffs) rides the pure
decision table. Local by construction — no new wire routes, no new
storage keys, nothing fetched. Registered feature with the M6 kill switch
`features.compare` (default on), AI-Mode only.
