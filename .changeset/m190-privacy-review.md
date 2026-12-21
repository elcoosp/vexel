---
'@vexel/testkit': minor
---

M190 — Independent privacy review and store compliance recheck:
`@vexel/testkit` gains the privacy-review harness
(`src/privacy-review/`). `reviewPermissions()` re-measures the REAL
shipped manifest (`packages/extension/public/manifest.json`) against a
new justification registry (`docs/privacy/permission-justifications.yml`
— one justified + evidenced row per token, the loopback-only build-time
host minimization rule, the on-demand posture for optional grants, and
a manifest-sha256 stamp that flips the leg when the manifest changes
after the review). `reviewEgress()` scans the comment-stripped sources
for call-shaped egress, keeps the extension bundle's and the local-host
processes' channel ledgers cross-checked against the inventory's
`egress:` section in both drift directions, and re-asserts that content
scripts never fetch. `verifyInventoryDocs()` re-runs the REAL M20
renderer over PRIVACY.md / store-listing.yml (byte-identical regions)
and the public data-flow diagram — which now covers the opt-in channels
and the local-host lane, with the egress section grown from 2 to 8
inventoried rows. `runPrivacyReview()` computes the 7-row store-policy
checklist (Chrome Web Store / Edge Add-ons / Firefox Add-ons) from the
measured legs and renders the deterministic summary committed at
`docs/audits/privacy-review-report.md` (CLI `scripts/privacy-review.ts`,
exit 1 on any finding; bench `privacy-review.bench.ts` ≤ 400 ms p95 for
the full pass).
