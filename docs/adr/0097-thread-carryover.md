# ADR 0097 — Thread carry-over: the edited summary IS the payload, budget is an explicit gate, the link rides an additive field (M125)

- Status: accepted (M125, milestones/M125.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q2 (M125 window); recorded in the repo at the M125 milestone PR

## Context

M125 (milestones/M125.md) asks for the thread carry-over: "Generate a compact, editable state summary (goals, decisions, open questions, key code) and start a new thread with it plus selected attachments." The acceptance criteria are user-experience invariants:

- "Summary editable before use."
- "Carry-over fits budget."
- "Link preserved."

The plan names the risk itself: "Risk: lost nuance. Mitigation: user review step and original thread link." M124 already built the manual path — the budget panel's carry-over action composes `buildCarryOverText`, copies it to the clipboard and opens `newAiModeThreadUrl()` — and explicitly deferred the stored hand-off to M125. The new-thread flow crosses a page navigation, which is where the design decisions live.

## Decisions

1. **The edited summary IS the payload — nothing regenerates after the last edit.** The four plan sections (goals, decisions, open questions, key code) render as editable fields; the composed prompt is rebuilt from the CURRENT field values on every keystroke. `parseCarryOverPrompt` parses a (possibly edited) template back into the section shape fail-closed — text that does not carry the section heads answers `null` and the panel keeps its own state instead of guessing. The heuristic engine (bounded extraction over the M61 export turns: goals from the first prompt, decision-verb sentences from the answers, question-shaped and TODO/TBD lines, the freshest code blocks) is the fallback baseline exactly like the M110 auto-label engine; an AI tier would land in the same editable fields.
2. **The budget gate refuses explicitly, and the trim names what it dropped.** `planCarryOverBudget` costs the composed prompt with the M42 calibrated estimator against the fresh thread's assumed window (the same `budget.assumedContextTokens` the meter uses); over budget is an `E_OVER_BUDGET` answer with the numbers, never a silent truncation. The deterministic degrade (`trimCarryOverToBudget`) drops key code first (it dominates the byte count), then the longest list tails, and answers what it dropped. "Carry-over fits budget." is therefore a checked invariant, not a hope.
3. **The hand-off crosses the navigation as a TTL-bounded stored envelope, consumed on composer-ready.** The panel persists `{ prompt, carriedFrom, createdAt, insertedAt? }` into `vexel:carryover:v1` (64 kB budget) and opens the fresh URL; the fresh page's own feature instance polls the adapter's composer seam (≤ 12 s) and inserts via `writeComposerDraft` — the draft survives the composer's own mount timing. The envelope is the ONLY cross-page state: one entry, newest wins, 5-minute TTL (long enough to cross navigation + first capture, short enough that a forgotten hand-off never surprises a later session — a stale envelope is cleared, never inserted).
4. **The prompt never rides a URL parameter.** The navigation target stays `newAiModeThreadUrl()` — the bare fresh-chat URL (the M124 posture: the payload travels through the extension's own storage, never in a query string that could land in logs or referrers).
5. **The library link is an additive, fail-closed field with first-link-wins semantics.** `LibraryThreadV1.carriedFrom` (the M161 `siteId` additive precedent: optional, validated when present, undefined = pre-M125 record) is stamped by the BACKGROUND on the fresh thread's first `library.capture` while the hand-off is live, and the hand-off is consumed on the stamp. The link therefore survives the navigation, the first-capture race, and the user's own editing; a record that already carries a link is returned untouched. A hand-off store failure can never fail the capture — the capture is the user data, the link is additive.
6. **The manual clipboard path survives as degradation, not as the feature.** The panel keeps the M124 "Copy instead" button (clipboard failures, blocked popups, navigation hiccups) and the budget panel's carry-over action now OPENS the panel instead of silently copying — the M124 doc named this milestone as the successor of the manual copy, and the action id vocabulary stays unchanged.

## Measured evidence (Linux, Node 24, packages/extension/bench/thread-carryover.bench.ts)

| Measurement | Result | Shape bound |
|---|---|---|
| Draft derivation p95 (60-turn thread, 30 code blocks) | ~0.6 ms | < 50 ms (panel open) |
| Compose / parse / budget p95 | 0.15 / 0.32 / 1.7 ms | < 10 ms (every keystroke) |
| Deterministic trim p95 (worst-case over-budget draft) | ~4.3 ms | < 50 ms |
| Round trip / fit / trim invariants | all hold on the bench shapes | the acceptance criteria |

## Consequences

- The carry-over payload is plain Markdown with four stable section heads — it pastes cleanly anywhere (the clipboard fallback proves it) and the parser is the only consumer of the shape.
- The library gains a navigable provenance dimension (follow `carriedFrom` back to the old thread); the panel rendering of the link badge can land later without a schema change.
- Multi-attachment carry-over stays name-level by construction: the page origin never sees attachment bytes, so the panel lists the captured attachment NAMES (from the M61 export turns) as a re-attach reminder, and the bytes stay behind the extension's own attachment pipeline.
