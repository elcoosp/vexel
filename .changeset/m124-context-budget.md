---
'@vexel/extension': minor
---

M124 — Context budget visualizer and long-thread decay warnings. The
thread rail's Budget button opens the budget panel: the cumulative
per-turn cost (prompt + answer + attachment tokens through the M42
calibrated estimator) against the configurable assumed window
(`budget.assumedContextTokens`), rendered with the ±20% p95 calibration
band and the 50/70/90% threshold markers — a labeled estimate with
ranges, never a promise. Threshold warnings are non-intrusive and
dismissible (stable ids, session-local set) and their actions work
end-to-end through existing seams: summarize via `ai.run` with the
bundled extractive fallback, carry-over via the clipboard plus the fresh
`udm=50` thread URL, large attachments via the M41 manager. The rail rows
render per-turn relative cost bars from the same pure model through a
memoized estimator (warm 500-turn refresh 0.08 ms p95, cold build
13.66 ms p95 against the 25 ms budget). Nothing is stored, no new wire
route; the kill switch is `features.budget` (default on).
