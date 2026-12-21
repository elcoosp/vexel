# Independent privacy review — summary report (M190)

> Milestone [M190](../../milestones/M190.md), scope task **"Publish
> summary"** and acceptance criteria **"No unjustified permission
> remains." / "Review summary published." / "Store listings
> compliant."** This report is RENDERED by
> `packages/testkit/src/privacy-review/review.ts` (`runPrivacyReview`),
> committed by `scripts/privacy-review.ts --write-docs`, and pinned
> byte-identical by `packages/testkit/test/privacy-review.test.ts` —
> the measured ledger below is the evidence, not an assertion.

## 1. Methodology

| Leg | What it proves | Entry point |
|---|---|---|
| Permissions | every manifest token carries a justified, evidenced, minimization-checked entry; the recorded review hash still matches the shipped manifest bytes | `reviewPermissions()` over `packages/extension/public/manifest.json` + `docs/privacy/permission-justifications.yml` |
| Egress | content scripts perform zero network calls; every fetching module (extension bundle and local-host processes) maps to a named channel whose target the inventory lists | `reviewEgress()` over `packages/*/src` + `docs/privacy/inventory.yml` |
| Inventory | PRIVACY.md and store-listing.yml generated regions are byte-identical to the M20 renderer output; the public data-flow diagram is present | `verifyInventoryDocs()` over the REAL `scripts/generate-privacy-docs.mjs` seams |
| Checklist | each store-policy row computed from the measured legs and real listing↔manifest cross-checks | `runPrivacyReview()` |

## 2. Measured ledger — review recorded 2026-12-21, manifest v0.3.0 (sha256 69790c4f24edb09e…)

| Check | Measured | Verdict |
|---|---|---|
| Manifest permission tokens justified | 12 of 12 (7 api + 2 loopback host + 2 optional host + 1 externally-connectable id) | clean |
| Fetching modules mapped to channels | 12 channels (extension bundle + local-host processes) | clean |
| Inventory keys ↔ runtime | 55 storage entries enforced by the M20 suite | clean |
| Inventory egress rows | 8 (extension loopback + AI-Mode page + the opt-in/on-demand channels + the local-host registries) | clean |
| Data-flow diagram | present in the generated privacy region, covers the bridge loopback | clean |

## 3. Findings

**None.** The fail-closed legs ran against the real tree; an empty ledger is the result.

## 4. Store compliance checklist — Chrome Web Store / Edge Add-ons / Firefox Add-ons (AMO)

| Row | Area | Verdict | Basis |
|---|---|---|---|
| permissions-justified | Permission justifications (manifest permissions field) | pass | 12 permission tokens covered, 0 findings |
| host-permissions-minimal | Host permissions minimization (build-time grants loopback-only) | pass | manifest host_permissions are the two loopback bridge endpoints only |
| data-use-disclosure-generated | Data-use disclosures generated from the machine-readable inventory | pass | generated regions byte-identical, 55 inventoried keys, egress rows: 8 |
| egress-posture | No un-disclosed network egress (content scripts offline; channels inventoried) | pass | 8 extension + 4 local-host fetching modules, all mapped to inventoried channels |
| single-purpose-description | Single purpose: listing copy matches the manifest description | pass | manifestSync.shortDescription === manifest.description |
| version-consistency | Version consistency across manifest, listing and workspace | pass | manifest 0.3.0, listing 0.3.0, package 0.3.0 |
| encrypted-cache-disclosed | At-rest encryption disclosed in the listing privacy block | pass | the AES-GCM encrypted-at-rest rows are disclosed in the generated listing privacy block |

## 5. Not run (human-gated)

- The external reviewer engagement itself: commissioning an independent
  reviewer is a human contract (the same gate as the M189 audit) — the
  harness prepares the engagement, it does not replace it.

- Live vendor policy pages: the store-policy rows were reviewed against
  the policy snapshots pinned in this repo; a re-diff against the live
  vendor pages at submission time stays with the human cutting the
  release.

- Store review turnaround and listing-form behavior inside each
  developer console (the `extship` dry-run covers the archive and the
  metadata; the consoles themselves are vendor UI).

**Verdict: PASS — the measured legs are green end to end.**
