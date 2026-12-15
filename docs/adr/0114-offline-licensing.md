# ADR 0114 — Offline licensing: an empty paid vocabulary, device-local seats, no phone-home

- **Status:** Accepted (M150)
- **Date:** 2026-12-15
- **Milestone:** [M150](../../milestones/M150.md) — Sustainability: optional offline-verified licensing and sponsorship
- **Deciders:** agent execution per ROADMAP §4.1 (the open-core boundary follows the milestone's own constraint; trademark/legal review remains the §11.2 human decision)

## Context

M150 introduces an optional paid tier WITHOUT compromising the two
product principles that make Vexel trustworthy: local-first with zero
telemetry, and the privacy promise ("Nothing leaves the device except
what the user sends to their chosen assistant"). Any licensing design
with a phone-home (activation servers, seat servers, telemetry) would
violate the promise; any design that could degrade an existing feature
would break the community contract ("transparent boundaries" — the
milestone's own risk mitigation, with the M192 RFC process).

## Decision

1. **The paid vocabulary is EMPTY — "nothing existing becomes paid."**
   `PAID_FEATURES` in `packages/core/src/licensing.ts` ships with zero
   rows; every existing capability is free forever. The typed seam
   (each row needs id/title/rationale, reviewed through the M192 RFC
   process) is the ONLY place a future paid feature can register, and
   `planFeatureGate` answers `free` for anything outside the vocabulary
   BEFORE the license verdict is consulted — a missing, expired or
   tampered license structurally cannot degrade a free feature.
2. **Licenses are offline-verified Ed25519 files.** The
   `vexel.license/v1` schema signs the canonical (sorted-key) JSON of
   the unsigned envelope (the audit-log/data-export canonical-JSON
   discipline). The engine's ONLY capability is a verify function — the
   M188 drift-patch port shape — so the module cannot reach the network
   by construction (the unit suite pins the no-import/no-fetch seam).
   The companion wires `node:crypto` (the M69 update-manifest
   precedent); the suite pins real Ed25519 verification vectors.
3. **Seats are device-local metadata.** The license bounds a seat
   count; the companion records its own activations in
   `license-seats.json` (0600). This is the honest offline trade-off —
   no cross-device enforcement without a phone-home, documented rather
   than faked. All refusals are named (`SEATS_EXHAUSTED`,
   `SEAT_TAKEN`).
4. **Trusted keys start EMPTY.** `LICENSE_TRUSTED_KEY_IDS` ships
   empty; the maintainer publishes the first license key as the ROADMAP
   §11.3 human decision, and operators opt in explicitly with
   `license activate --trust-key-id` (recorded in the 0600 trust file,
   mirroring the M67 opt-in dev ids). An untrusted key refuses before
   any crypto runs.
5. **Sponsorship is the funding channel, not a feature gate.**
   `.github/FUNDING.yml` + the sponsorship section of
   docs/licensing.md route to the maintainer; GOVERNANCE.md (M192)
   carries the contributor policy. No sponsorship state touches the
   license engine.

## Consequences

- The acceptance criteria hold structurally: no network call is
  required to validate a license (no network seam exists), free
  features are unaffected (the vocabulary is empty and the gate reads
  the verdict only for paid ids), tampered licenses are rejected (the
  signature covers the canonical bytes; every failure is named).
- When (and if) a paid feature is ever proposed, the RFC review sees a
  working degradation seam — not a promise to build one later.
