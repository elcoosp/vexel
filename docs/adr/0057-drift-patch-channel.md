# ADR 0057 — DOM drift defense: Ed25519-signed, data-only selector hot-patches

- **Status:** Accepted (M188)
- **Deciders:** Vexel engineering
- **Date:** 2026-12
- **Milestone:** [M188](../../milestones/M188.md) — DOM drift defense: signed declarative selector hot-patches

## Context

Store review latency makes drift fixes slow: when the canary (M8) catches
a Google deploy that moved an anchor, shipping a corrected selector table
through a store release takes days — the plan's top risk ("Google changes
AI Mode DOM, breaking features", ROADMAP §10 risk 1) and M188's reason to
exist. MV3 forbids remote code, so the fix must arrive as DATA and be
verifiable offline. The extension already ships a trusted-data precedent
(selector updates are data-only per ROADMAP §3) but had no signature
scheme, no channel and no rollback for it.

Constraints that shaped the decision:

- The patch format must be strictly declarative: selector STRINGS bound
  to named adapter slots, with per-slot provenance and a mandatory
  expiry — no expressions, no executable payloads, so store compliance
  ("data only, no execution") is checkable by the format itself.
- The channel must be strictly opt-in (the M18/M131/M155 opt-in
  discipline): off by default, the opt-in IS the kill switch.
- Verification must survive a compromised feed: asymmetric signatures
  (the feed is untrusted distribution, unlike the M15 HMAC pairing which
  authenticates a paired peer), with ONE public key pinned in the
  extension at build time.
- Every rejection must leave the adapter resolving through the bundled
  table — a failed patch never yields a half state ("Bundled fallback
  always works").

## Decision

1. **Format — `DriftPatchV1` (packages/core/src/drift-patch.ts):** a
   versioned envelope `{ patch, signature, keyId }` where `patch` binds
   selector strings to slot ids with provenance and expiry. Canonical
   bytes (stable field order, anchors sorted by slot) define exactly what
   the signature covers, so re-serialization never breaks a signature.
2. **Signature — Ed25519 over the canonical bytes.** The public key is
   pinned in `adapters/drift-patch-config.ts` (the committed key's
   private half is held by the maintainer; rotation =
   `scripts/sign-drift-patch.ts --generate`, then re-pin and re-publish).
   WebCrypto rides an injected verify port — `@vexel/core` stays
   zero-dependency.
3. **One decision table.** `planDriftPatchApply` orders every rule: the
   opt-in gate, fail-closed envelope validation, signature, revision
   monotonicity (downgrades/replays rejected), expiry, the adapter's slot
   vocabulary, a declarative selector grammar (bounded length, no
   markup/code characters). Every rejection answers `overrides: null`.
4. **Channel — opt-in, bounded poll.** The background is the ONLY
   fetcher (content scripts never see the feed; the fetch happens only
   when enabled AND a feed URL is configured — no feed, no request, the
   M20 egress discipline). `planDriftPatchPoll` clamps the cadence so a
   client never goes longer than 6 h between checks — the mechanical
   half of the "within 6 h of a canary alert" acceptance; the other half
   is that a data-only patch needs no store review. Feeds must serve
   CORS for the extension origin; an unreachable feed degrades into the
   typed `fetch-failed` verdict with bundled selectors active.
5. **Application — one seam.** The Google AI Mode adapter resolves its
   anchor table per creation (`resolveAiModeAnchors`): bundled table +
   the installed overrides, restricted to the table's own slots. The
   background installs the overrides after a verified apply; the content
   side hydrates the same overrides at boot over `driftPatch.status`.
   Rollback clears the record and the seam; the kill switch (settings
   `driftPatch.enabled`, default off) forces the bundled table
   everywhere.
6. **Store-compliance posture (the policy deliverable):** the format is
   data-only by grammar check, signed by a pinned key, opt-in, and
   rollbackable — recorded here as the plan's "Policy/ADR confirming
   store compliance" task.

## Consequences

- Drift fixes ship as signed JSON on a static host — no store review on
  the update path (the extension bundle itself is unchanged).
- A compromised signing key can change selectors only (no code), only
  for opted-in users, only until expiry, and is reversible via rollback
  and key rotation.
- The canary pipeline (M8) stays the drift detector; the dashboard in
  the options page surfaces the channel state, last verdict and active
  revision, and the nightly chaos harness (M187) covers the drift-side
  failure modes.
- The M8 fixture derivation keeps reading the BUNDLED table — a hot-patch
  changes runtime resolution only; corpus regeneration follows a landed
  release, not a hot-patch.
