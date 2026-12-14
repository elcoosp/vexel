---
'@vexel/core': minor
'@vexel/extension': minor
---

M112 — context optimizer: relevance ranking, compression, explanation.
core/context-optimizer.ts adds the deterministic optimizer
(`vexel.context-opt/v1`): the relevance score (0.4 lexical + 0.25 symbols

- 0.25 semantic + 0.1 recency — the shared 14-day half-life, unknown
  recency answers the neutral 0.25, semantic rides the M107
  `semanticRanks` port shape), the nested compression ladder (full →
  comments stripped → signatures → summary — each rung keeps a subset of
  the previous rung's output, so tokens never grow down the ladder), the
  greedy pack (pinned first, then score desc, path/id tie-break — input
  order never matters), the honest reconciliation of the two acceptance
  criteria (pinned items NEVER drop; when even the summary rung cannot fit
  the result answers `withinBudget: false` and names the overflow — never
  a silent drop, never a silent exceed), the per-change explanation
  (every demotion, exclusion and pinned overflow answers exactly one
  line), the before/after preview (totalTokensBefore/After, per-item rung
  and token counts) and the content-hash cache key (`co-<fnv1a64>` over
  the canonical pure inputs — byte-identical output for identical input,
  input-order independent). The extension attach pipeline rides it: a
  folder drop whose M43 plan had to budget-skip files is repacked by the
  optimizer (user selections pinned through the M43 `selected` reason),
  the optimized attachment names every change and every excluded path, and
  the notify line carries the before/after token counts. The kill switch
  is `features.contextOptimizer` (default on — it engages ONLY when the
  plan exceeds the budget; off restores the M43 document verbatim).
  ADR 0092 records the decisions. Bench: the full pack at the
  512-candidate cap stays in double-digit ms p95, the ladder rungs on a
  6.7k-line module stay ≤ 21 ms, and the labeled eval retains 100% of the
  gold set at 50% budget.
