# ADR 0102 — Personalization: evidence-counted rules applied THROUGH the M111 memory store (M138)

- Status: accepted (M138, milestones/M138.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q4 (M138 window); recorded in the repo at the M138 milestone PR

## Context

M138 ("Learn local preferences (formatting, language, verbosity) from user edits and accepts and apply as visible, removable soft instructions") has four decisions that are expensive to reverse:

1. **How a preference is identified** — free-form rules or a typed vocabulary.
2. **How "evidence thresholds avoid noise"** is counted — per what, over what window.
3. **Where the application lives** — a new preamble path or an existing one.
4. **What happens when the application is removed from the other surface.**

## Decisions

1. **One rule per (kind, value) pair, identified by a content hash.** The kind vocabulary is exactly the plan's three (`formatting`, `language`, `verbosity`); the value is a bounded lowercase-kebab vocabulary (`concise`, `detailed`, `bullets`, `tables`, `code-blocks`, the eleven language names). The rule id is `pref-<fnv1a64(kind \0 value)>` — the same preference phrased ten ways is ONE rule with one tally, and the id is stable across sessions and imports. The rule's display text is the USER'S OWN latest sentence (clipped at 240 chars), so the engine never authors content and no core-side string needs localizing.
2. **Evidence is a temporal tally, not a per-text count.** One offered text contributes at most ONE observation per (kind, value) (near-duplicate collapse inside a paste); the threshold (`PREFERENCE_EVIDENCE_THRESHOLD = 3`) counts across sessions. A single paste can never manufacture a suggestion — "Evidence thresholds avoid noise." Dismissed rules keep counting honestly (the tally is visible) but never re-suggest until the explicit reset; a candidate rule flips to `suggested` on the crossing observation and never earlier.
3. **Application rides the M111 memory store — no second attach path.** The sync (`planPreferenceMemorySync`) derives from BOTH stores: each adopted rule becomes ONE memory note (source `user` — it is the user's fact once adopted), a near-duplicate note (Jaccard ≥ 0.8, the M111 threshold) LINKS instead of duplicating, and the M111 preamble stays the only attachment path. The panel's preview (`previewPreferenceApplication`) renders the exact note text the adopt will attach — preview equals payload. This buys visibility and removability for free: the M111 editor renders every applied preference, and "Every applied preference is visible and removable." holds from both surfaces.
4. **Removal never resurrects.** A note removed in the M111 editor DETACHES its rule: the stamp drops, the status returns to `suggested` (re-adoptable, visible — the evidence justifies the suggestion), and the sync is stable afterwards (nothing re-attaches without a new explicit adopt). Removal in the personalization panel removes the rule AND its note in the same action. The open path runs the reconcile sync so the panel never renders a stale linkage.
5. **Privacy model unchanged from M111/M126:** user content rides ONE sealed envelope at rest (`vexel:personalization:v1`, the privacy-inventory entry + the generated PRIVACY/store-listing sections), extraction runs only over text the user explicitly pastes into the panel (no background scan, no DOM walk), and the kill switch (`features.personalization`, default ON) gates the listener — nothing runs without the user's paste or click ("No hidden behavior.").
6. **Storage:** ≤ 200 rules (RangeError beyond — a refusal is louder than an eviction), ≤ 10 000 evidence per rule, ≤ 8 distinct sources per rule; the sealed envelope is byte-budgeted at 64 kB (the envelope carries the ciphertext).

## Measured evidence (Linux, Node 24, `node packages/core/bench/personalization.bench.ts`)

| Measurement | Result | Budget |
|---|---|---|
| Evidence recording (update path, 200-rule store) | 0.051 ms p95 | ≤ 1 ms |
| Extraction over a 400-sentence offered text | 1.187 ms p95 | ≤ 10 ms |
| Memory sync over 50 adopted rules (50 notes created) | 5.641 ms p95 | ≤ 25 ms |
| Cache key over the capped store | 0.897 ms p95 | ≤ 1 ms |

## Consequences

- Rollback: the kill switch `features.personalization` disables the listener with the stores intact; the reset action empties the rule store and removes the linked notes; reverting the module removes the branch entirely (revert note in the milestone PR).
- The M111 editor gains a de-facto second author (the sync) — its near-duplicate threshold is reused unchanged so the note map cannot silently double.
- A future preference kind rides the same (kind, value) tables: the keyword table is data, the threshold and the sync are kind-agnostic.
- The M139 evaluation harness can replay the extraction determinism as an eval case (the extractor is pure and corpus-friendly).
