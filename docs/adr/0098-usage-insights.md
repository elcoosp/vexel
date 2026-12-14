# ADR 0098 — Usage insights: opt-in vocabulary counters, the dashboard derives, nothing transmits (M126)

- Status: accepted (M126, milestones/M126.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q3 (M126 window); recorded in the repo at the M126 milestone PR

## Context

M126 (milestones/M126.md) asks for "a local-only dashboard of feature usage and suggest improvements (unused skills, large attachments, repeated manual steps)". The plan names the risk itself: "Risk: perceived surveillance. Mitigation: transparent, local, opt-in." The acceptance criteria are privacy and usability invariants:

- "No data leaves the device (egress test)."
- "Counters can be wiped."
- "Insights actionable."

The existing surfaces already hold usage-shaped data: the M91 suggester keeps a usage ledger (`{ skillId, count, lastUsedAt }`, ids only), the M41 manager reads the composer's pending attachments live, and the M89 skill editor is the place a repeated manual step should end up. What was missing is the counter feed itself and the derivation that turns counters into cards.

## Decisions

1. **Opt-in, default OFF — the toggle IS the privacy model.** `features.usageInsights` defaults to false (the plan's "Opt-in toggle." as the FIRST-class mitigation, not a footnote): while off, no counter write happens at all — not "recorded but hidden". The dashboard's open event answers nothing and the recording seam is a no-op, so a default install carries an empty store and an empty inventory footprint.
2. **The counters are vocabulary, never content.** The at-rest document is the core's `UsageCountersV1`: device-local day buckets → strict `feature.action` keys → bounded counts. The key grammar (`^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$`) is enforced on write AND at the store boundary (the M3 store def rides the core's `isUsageCounters` validator), so a prompt, a path or an answer can never ride a counter key. Retention sweeps to 90 days on every use; caps (64 keys/day, 10k/day/key, 400 buckets hard) refuse with RangeError instead of silently truncating.
3. **The engine is pure and I/O-free — the egress test proves the negative.** core/usage-insights.ts imports only the shared fnv1a64 helper: no fetch, no `node:`, no environment primitive. The core tests pin BOTH halves of "No data leaves the device": a runtime egress pass (record/sweep/derive/export under a recording fetch, zero calls) and a static source scan (no network primitives in the module). The extension half stores in chrome.storage.local only; the export lands on the clipboard as user-initiated JSON, never a transmission.
4. **The dashboard derives; it never invents.** Exactly the plan's three card kinds: a repeated manual step (an action key past the 5-use window threshold → "record it as a skill" via the skill editor event), an unused skill (the M91 suggester ledger's freshness, never fabricated — a skill with no usage row answers `lastUsedAt: null`), a large attachment (the composer's pending attachments read live, ≥ 4 MB, largest first). An empty document with no rows answers zero cards. Every card carries a non-empty action id (the type makes the impossible state unrepresentable) and the panel routes each to an existing surface — the skill editor, the M41 manager — never a dead link.
5. **Recording rides the real seams, fail-silent.** The two manual steps the plan names ride their actual code paths: a successful apply (`code-save`'s markSaved) and a completed export (`export-panel`'s download action), plus the dashboard's own opens. The write is gated by the live opt-in flag and swallows its own failures — a counter must never break the apply or export it measures. The skills/attachments feeds are read at panel-open time from the stores/seams that already own them; the dashboard owns no duplicate data path.
6. **The wipe is total and honest; the export is a versioned self-document.** "Counters can be wiped." is one button: the core full wipe (schema preserved, updatedAt reset), with a notification. "Export own stats." copies the core's `UsageStatsExportV1` (schema id, exportedAt, swept totals, raw day buckets, derived cards) as JSON — JSON-round-trippable by construction, pinned by test.

## Measured evidence (Linux, Node 24, packages/core/bench/usage-insights.bench.ts)

| Measurement | Result | Shape bound |
|---|---|---|
| One record on the hard-capped document (400×64) p95 | ~0.65 ms | ≤ 1.5 ms per action |
| Sweep over the capped document p95 | ~8.5 ms | ≤ 50 ms |
| Full derive (capped counters + 200 skills + 100 attachments) p95 | ~23 ms | ≤ 50 ms |
| Export of the capped document p95 | ~6.5 ms | ≤ 100 ms |
| Cache key over the capped document p95 | ~19.7 ms | ≤ 50 ms |
| Derived cards on the capped document | 250 | the derivation never dead-ends |

## Consequences

- The insights feature is invisible until the user opts in — the rail button is an honest no-op by default, and the settings description explains exactly what turns on.
- The counter vocabulary is extensible by convention: a new seam records a new `feature.action` key and the dashboard picks it up without schema change (the validator accepts any grammar-conforming key).
- The unused-skill feed rides the M91 suggester ledger; if a future skill surface gains richer usage data, only `skillUsageRows` changes — the engine and the panel stay untouched.
- The panel's attachment rows are live-composer reads (name + bytes), never persisted: the dashboard can answer "your current pending attachments" without the extension storing attachment metadata anywhere new.
