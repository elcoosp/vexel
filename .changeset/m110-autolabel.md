---
'@vexel/extension': minor
---

M110 — Auto titles, summaries and tags (on-device). A pure auto-label
layer (`thread-autolabel.ts`) over the M108 library: per-task prompt
templates with length limits (title ≤ 80, summary ≤ 280, ≤ 5 kebab-case
tags) and language awareness (the response pins the thread's own
language), sanitizers that clamp any model reply, the heuristic engine as
the offline fallback (the M108 title heuristic, first-sentences summary,
term-frequency tags + code-language tags), the queue planner with the
idle-start decision table folding the M105 resource governor
(battery/data-saver), and the provenance apply table — `auto`/`edited`
markers in the SEALED M108 schema as additive optional fields
(`titleProvenance`, `summary`, `summaryProvenance`, `autoTags`,
`tagsProvenance`; M108 payloads stay valid, no migration, no new at-rest
key). "Never overwrites user edits." is enforced structurally: renames and
summary edits mark the label `edited` and the apply table refuses them;
machine tags never mix into the user's own tag list. The background runs
bounded batches (default 8) on chrome.idle `idle` edges and on the panel's
explicit Auto-label action, AI tier through the M105 `ai.run` seam when
`ai.enabled`, heuristic otherwise — offline by construction; epoch
cancellation drops stale results before the seal. The new
`library.autolabel` route answers the reembed-shaped progress table; the
library panel renders the attribution always (Auto chip, dashed machine
tags, summary line). The quality eval (`runAutoLabelEval`) replays the
human-rated sample — the ≥ 85% acceptable bar is pinned over the heuristic
engine that ships. Bench: queue 0.046 ms p95 (500 threads), apply
0.005 ms p95, 200-thread heuristic batch 2.2 ms p95, eval 0.084 ms p95.
Decision record in ADR 0038; all strings extracted and translated across
the 9 locales.
