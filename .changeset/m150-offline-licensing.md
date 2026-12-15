---
'@vexel/companion': minor
'@vexel/core': minor
---

M150 — Sustainability: optional offline-verified licensing and
sponsorship. Core gains the licensing engine (`licensing.ts`): the
`vexel.license/v1` schema (licensee/tier/seats/issuance window/features)
with the Ed25519 signature over the canonical sorted-key bytes of the
unsigned envelope, the fail-closed parse, the offline verification chain
(trusted key → signature → window → expiry → feature bounds, every
refusal named), the verify-only port (the M188 shape — no network seam
exists, pinned structurally), `planFeatureGate` with the EMPTY
`PAID_FEATURES` vocabulary (ADR 0114: nothing existing becomes paid —
free features never consult the verdict), the device-local seat ledger
(`planSeatActivation`, honest SEATS_EXHAUSTED/SEAT_TAKEN) and the
license-status rows. The companion gains `license status | activate
<file> [--trust-key-id ID] | deactivate` (real node:crypto Ed25519
vectors in the suite, license.json + license-keys.json + license-seats.json
at 0600, verify-first atomic writes), docs/licensing.md records the
open-core boundary and the sponsorship route (.github/FUNDING.yml).
