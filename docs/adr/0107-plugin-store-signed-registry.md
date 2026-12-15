# ADR 0107 — Plugin store: a git-committed signed index, automated-then-human gates, a fail-safe revocation poll

- **Status:** Accepted (M144)
- **Date:** 2026-12-14
- **Milestone:** [M144](../../milestones/M144.md) — Plugin store: signing, review, ratings, revocation
- **Deciders:** agent execution per ROADMAP §4.1 (no human-only inputs involved)

## Context

M143 shipped the dev kit; M144 turns reviewed bundles into a distribution
channel. The constraint set (ROADMAP §1 principles): local-first with zero
telemetry, least privilege, and "Trust and safety are the difference between
an ecosystem and a malware vector." — while the plan's first scope row
deliberately avoids running servers ("Static registry (git-based, signed
index) to avoid running servers initially."). The M141 reviewed-bundle model
and the M142/M143 manifests, hashes and release signatures are the formats
already in production; the store must consume them, not fork them.

## Decision

1. **The registry is a signed document, not a service.**
   `vexel.plugin-registry/v1` is one fail-closed JSON index (one violation
   per rule, the M23/M88 discipline) — revision, generatedAt, entries
   (id, version, the M141 `bundleHash`, publisher, permissions, license,
   changelog, rating summary, review state). The signature is HMAC-SHA256
   with key-id rotation (the M15 primitives, the M90 publisher-manifest
   discipline) over the exact index bytes; byte drift answers
   `INDEX_MISMATCH` before the HMAC is checked, so the named reason reflects
   what drifted. Ratings ride the entry as a summary (average + count) —
   the store owns the shape, the review workflow owns the numbers.
2. **Automation blocks; humans approve.** `reviewPluginSubmission` runs ten
   named checks in a fixed order and blocks on the first failure: manifest
   parse → host version → bundle integrity (the M141 verifier) → store size
   cap → permission least-privilege (the M143 linter's error class) →
   network.fetch exercised → M18 secret scan over every bundle byte →
   remote-code imports refused (MV3) → license present → publisher
   declared. `planReviewDecision` requires BOTH the automated pass AND an
   explicit human approve; publisher tiers (verified / community / unknown)
   are display facts and never bypass the gate. The hostile corpus in
   `plugin-store.test.ts` pins one blocked check per attack class —
   "Malicious sample plugins are blocked by review checks in tests."
3. **Updates re-prompt on any added permission.**
   `planPluginUpdateReview` refuses identity and integrity mismatches
   (the registry pins the bundle hash the update must match), names
   downgrades, and carries the changelog plus the permission diff; any
   added permission sets `repromptRequired` — the host re-prompts through
   the M141 install prompt before applying.
4. **Revocation is a daily poll with a local fail-safe.**
   `vexel.plugin-revocations/v1` is the second signed document (entries:
   id, inclusive `untilVersion` ceiling, reason, effectiveAt).
   `planRevocationPoll` is due daily (`PLUGIN_REVOCATION_POLL_MS`); a
   failed fetch keeps the last-known list and flags `degraded` —
   revocations never lapse silently. A match disables through the M141
   transition table, so the acceptance "Revocation disables a plugin
   within 24 h." is a poll plan plus one named transition, not a new
   lifecycle.
5. **Abuse reports are fail-closed local records.** The
   `vexel.plugin-abuse-report/v1` record validates the id/version grammar,
   a closed reason-class vocabulary (`malicious | broken | spam | privacy |
   license`) and a bounded note; the queue transport is a caller seam.

## Consequences

- The store adds zero dependencies and zero servers; the registry is a
  git artifact the extension fetches like the M90 skill registries, with
  the same key-rotation semantics.
- The M143 release signature (`verifyPluginRelease`) is the per-publisher
  complement to the registry's index signature; both ride the same M15
  primitives, so review tooling verifies ONE way.
- The install/update/revocation surfaces in the extension bind these
  planners to ports later; the decisions, vocabularies and failure
  semantics are pinned and benched here.
