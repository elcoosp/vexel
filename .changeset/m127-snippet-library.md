---
'@vexel/extension': minor
---

M127 — Snippet library: extract and reuse code and prompts. The thread
rail's Snippets button opens the manage panel (the scored search over the
200-entry store, kind filters, the {{variable}} preview with an
all-or-nothing expansion, per-snippet tag/delete, the fail-closed
vexel.snippets/v1 JSON export/import) and saves this thread's code blocks
through the M49 model; the code toolbar gains a Save snippet action (the
exact source bytes ride `snippets.save`) and the palette's skills list
gains /snippet rows with local content — inserted byte-verbatim through
the existing M34 insert path ("Insert preserves exact content."). Saves
dedupe by content hash ("Duplicates flagged." — the duplicate verdict is
surfaced, never a silent second row). The store is ONE sealed envelope at
rest (`vexel:snippets:v1`, inventoried; 200 × 64 kB caps), every write is
an explicit save, the search runs in 0.25 ms p95 against the 30 ms
acceptance, and the kill switch is `features.snippets` (default on).
