---
'@vexel/core': minor
---

M144 — Plugin store: signed registry, automated-then-human review, updates,
revocation, abuse reports. New pure module
`packages/core/src/plugin-store.ts`: the `vexel.plugin-registry/v1` static
index (fail-closed parse, one violation per rule; entries pin the M141
`bundleHash`, permissions, license, changelog and rating summary) with
HMAC-SHA256 key-rotated signatures over the exact index bytes — byte drift
answers `INDEX_MISMATCH` before the HMAC (the M15 primitives, the M90
discipline); `reviewPluginSubmission` runs ten named checks in a fixed
order (manifest parse → host version → bundle integrity → store size cap →
M143 permission least-privilege → network.fetch exercised → M18 secret scan
per bundle byte → MV3 remote-code refusal → license → publisher) and
blocks on the first failure — "Malicious sample plugins are blocked by
review checks in tests." is pinned by the hostile corpus (exfiltration,
secret-laden bundle, remote-code import, tampered integrity, oversized
entry, missing license, anonymous publisher); `planReviewDecision` requires
the automated pass AND an explicit human approve (publisher tiers never
bypass); `planPluginUpdateReview` carries changelog + permission diff,
refuses identity/integrity mismatches and downgrades, and sets
`repromptRequired` on any added permission ("Updates requiring new
permissions re-prompt."); the `vexel.plugin-revocations/v1` signed list
with the daily poll (`PLUGIN_REVOCATION_POLL_MS`), the local fail-safe
(a failed fetch keeps the last-known list, flagged degraded) and the
disable plan routed through the M141 transition table ("Revocation
disables a plugin within 24 h."); the `vexel.plugin-abuse-report/v1`
fail-closed record over the closed reason-class vocabulary. Acceptance
criteria pinned by `packages/core/test/plugin-store.test.ts` (19 tests);
shapes pinned by `packages/core/bench/plugin-store.bench.ts` (review p95
1.474 ms over a 10-file bundle, signed-index verify 0.515 ms at 200
entries); walkthrough in `examples/plugin-store.mts`; ADR 0107.
