# ADR 0038 — Thread auto-labels: heuristic-first engine, provenance in the sealed schema, idle-scheduled batches (M110)

- Status: accepted (M110, milestones/M110.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q1 (M110 window); recorded in the repo at the M110 milestone PR

## Context

M110 asks the repository to "Generate concise titles, summaries and tags for library threads with on-device models, always editable and attributable." Three decisions shape every later labeling surface (M125 thread carry-over, M139 eval harness): which engine generates a label when, where the provenance marker lives, and when the generation runs.

## Decisions

1. **Heuristic-first, AI-when-available.** The M105 `ai.run` seam serves a label when the opt-in (`ai.enabled`) is on and a capability answers (the native `prompt`/`summarizer` surfaces); every degraded answer falls back to the deterministic heuristic engine — the M108 `deriveThreadTitle` title, the first-sentences summary, and the term-frequency tagger with code-language tags. That makes the feature work on every browser with zero network ("Works offline." is an acceptance criterion, not a degrade mode), and the AI tier is a strict quality upgrade on the same seam, exactly like the M105 fallback architecture. The neural engine class stays a maintainer-gated dependency decision (ADR 0034/0036).

2. **Provenance lives in the sealed M108 schema, not a side table.** `LibraryThreadV1` gains OPTIONAL fields (`titleProvenance`, `summary`, `summaryProvenance`, `autoTags`, `tagsProvenance`) with the vocabulary `auto | edited` (absent = the M108 capture-derived state). Additive optional fields keep M108-era payloads valid (the fail-closed `parseLibraryJson` validates any present value and refuses corrupt markers), no migration is needed, and the labels ride the same AES-GCM envelope — no new at-rest key in the privacy inventory. The apply table refuses EVERY label whose provenance is `edited` ("Never overwrites user edits."), user renames mark the title through `planRenameThread`, and machine tags never mix into the user's own `tags` list — they land in a separate `autoTags` set the panel renders dashed.

3. **Idle-scheduled bounded batches with epoch cancellation.** The background schedules one bounded batch (default 8 threads) on `chrome.idle` `idle` edges and the panel's explicit Auto-label button; the pure `decideAutoLabelStart` table folds the opt-ins, pending work, a running-batch guard, the idle signal and the M105 resource governor (battery / data-saver). Each batch captures an epoch; `cancel()` bumps it and every awaited result from a stale epoch is dropped before the seal — a cancelled batch never half-lands. A label task that produces nothing usable records the attempt (`markLabelAttempt`) instead of leaving the thread pending forever, without fabricating content.

## Measured evidence (Linux, Node 24, `pnpm bench` — autolabel.bench.ts)

| Measurement | Result | Budget |
|---|---|---|
| planAutoLabelQueue, 500 threads | 0.046 ms p95 | ≤ 1 ms |
| decideAutoLabelStart | 0.000 ms p95 | ≤ 0.01 ms |
| applyAutoLabels, 500 threads | 0.005 ms p95 | ≤ 1 ms |
| Heuristic label, one thread (title+summary+tags) | 0.020 ms p95 | ≤ 0.5 ms |
| Heuristic batch, 200 threads | 2.2 ms p95 | ≤ 120 ms (idle slice) |
| runAutoLabelEval, 12-case rated sample | 0.084 ms p95 | ≤ 2 ms |

The eval harness (`runAutoLabelEval`) replays the human-rated sample — a generated title counts when it equals a rated title or is a near-duplicate by token overlap (the M51 corpus discipline) — and the unit suite pins the ≥ 85% acceptance bar over the heuristic engine that actually ships offline.

## Consequences

- M125 (thread carry-over) and M139 (evaluation harness) reuse the provenance vocabulary and the eval seam; a stronger labeling engine only changes the `aiRun` port, not the queue/apply tables.
- The library panel renders attribution always (`Auto` chip, dashed machine tags) — a user can retag or rename and the queue respects it immediately (the edited label leaves the queue).
- No new storage key, no new dependency, no egress surface: the labels are generated on-device and sealed inside the existing `vexel:thread-library:v1` envelope.
