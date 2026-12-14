# ADR 0092 — Context optimizer: one deterministic rank-then-ladder pack, pinned-never-dropped reconciled honestly, a per-change explanation (M112)

- Status: accepted (M112, milestones/M112.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q1 (M112 window); recorded in the repo at the M112 milestone PR

## Context

M112 (milestones/M112.md) asks for the context optimizer: "Automatically fit selected context into a token budget by ranking chunks, collapsing to signatures, removing boilerplate, and explaining exactly what was changed." The M43 engine already plans context, but its fit is coarse: a file that cannot fit the remaining budget is SKIPPED whole (reason `budget`), so a big query-relevant file vanishes while an earlier small file holds the budget — blind truncation loses key parts (the milestone's own "Why this, why now").

Three acceptance criteria have to hold at once:

- "Optimized context retains ≥ 90% of gold-relevant chunks in eval at 50% budget."
- "Explanation lists every change."
- "Pinned items never dropped."

And the plan's test plan adds a property: "budget respected." Two of these can collide: a pinned candidate whose summary rung alone exceeds the budget cannot both stay and keep the budget. The reconciliation is a design decision, not an implementation detail.

## Decisions

1. **One pure engine, one pass, deterministic.** `core/context-optimizer.ts` scores and packs in a single deterministic pass: pinned candidates first, then score descending, then path/id lexicographic tie-breaks. The result is byte-identical for identical input and INDEPENDENT of the candidate input order (pinned by test), which is what "Deterministic output for caching" means here — plus a content-hash cache key (`co-<fnv1a64>` over the canonical pure inputs). Semantic ranks are part of the environment (the M107 `semanticRanks` port shape), not the key; a caller caching across environments folds the io identity into its own key.
2. **The scoring weights are a transparency surface, not a secret.** lexical 0.4, symbols 0.25, semantic 0.25, recency 0.1, exported as `CONTEXT_OPTIMIZER_WEIGHTS`. Recency reuses the shared 14-day half-life (the M36 skill-usage decay convention); an unknown recency answers the neutral 0.25 — freshness is never invented. Symbols come from the M44 outline seam; the eval pins that every gold candidate outranks every distractor.
3. **The ladder is nested, not parallel.** `full → comments → signatures → summary` where signatures keeps the column-0 declaration lines OF the comment-stripped text and summary keeps the head OF the signatures output. Each rung keeps a subset of the previous rung's output, so tokens never grow down the ladder (pinned property), and the marker lines appear only when content was actually left behind. The `#` stripper fires at column 0 only — TS private fields (`  #count`) survive; TS private-field code is never mistaken for a Python comment.
4. **Pinned-never-dropped reconciles with budget-respected HONESTLY, not silently.** Pinned candidates pack first and are compressed through the ladder like everything else (the user pinned the file, not its full text); when even the summary rung cannot fit, the pinned candidate still lands (`withinBudget: false`, one `pinned-overflow` change naming the excess tokens). A silent drop is never an option; a silent exceed never happens either — the property test asserts `totalTokensAfter ≤ budget` whenever `withinBudget` is true.
5. **The pin source is the M43 `selected` reason.** The extension seam maps user selections to pins 1:1 — "User pinning to protect critical files" needs no new UI state; what the user explicitly selected already IS the pin.
6. **The extension engages the optimizer exactly where blind truncation hurts.** `features/context-optimizer.ts` substitutes the optimized document when the M43 plan had to budget-skip files (or exceed the budget); a clean plan rides the M43 document untouched. The optimized attachment renders every kept file as a fenced block with its rung and token delta, the excluded list, and the per-change explanation — the transparency mitigation the plan names ("hidden loss of relevant code. Mitigation: transparency and easy expand"). The kill switch `features.contextOptimizer` restores the old behavior verbatim (the rollback path, exercised by the kill-switch tests).

## Measured evidence (Linux, Node 24, packages/core/bench/context-optimizer.bench.ts)

| Measurement | Result | Shape bound |
|---|---|---|
| Pack p95 at the 512-candidate cap (250k tokens, 50% budget) | ~87 ms | ≤ 250 ms |
| Ladder rungs p95 on a 6,670-line module | ≤ 21 ms per rung | ≤ 50 ms |
| Scoring p95 per candidate | ~18 µs | ≤ 5 ms |
| Labeled eval retention (12 candidates, 4 gold, 50% budget) | 100% | ≥ 90% |

## Consequences

- The optimizer never invents content: every included file's text is a rung of its own full text, and every exclusion is named. There is no summarization model and no network — the summary rung is a bounded head extraction.
- Extension scoring today is lexical + symbols only (no companion transport in the folder-drop path); the core engine's semantic and recency weights stay wired for the companion-backed transports (the M107 vectors plug into the same seam).
- The `changes`/`explanation` arrays are the audit trail for every attach: a reviewer can diff what changed and why without reading the optimizer.
- Cap discipline: > `CONTEXT_OPTIMIZER_MAX_CANDIDATES` (512) candidates or duplicate ids raise (fail-closed) — a planner, not a bulk indexer.
