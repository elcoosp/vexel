---
'@vexel/core': minor
'@vexel/extension': minor
---

M80 (ROADMAP §P3): log and stream tails with filters and redaction — the pure core engine (level/timestamp parsing over the leading-stamp anchors, level + user-regex + time-window filters with consecutive dedupe counted as runs, the structural redaction pass that runs the M18 secret engine plus the basic PII rules (emails → `<EMAIL>`, IPv4 → `<IP>`) before any caller sees a line, the bounded render window with honest eviction counters, and the rotation cursor decision that re-reads a shrunken file from zero), the companion tail reader (complete-lines-only healing, ≤ 4 MiB per-call backpressure cap, newest-wins windows with a `truncated` flag) with the `logs.tail` / `logs.attach` wire surface behind `fs.read` + the M16 guard over log-shaped files, and the extension panel with pause/clear and the budget-metered snapshot attach (summary header: time range, per-level counts, dedupe/redaction/drop counters; newest-wins shrink with the honest `withinBudget` verdict).
