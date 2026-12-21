---
'@vexel/core': minor
'@vexel/companion': minor
'@vexel/testkit': minor
---

M191 — Legal and compliance: licenses, notices, trademark, per-site ToS.
The testkit gains the compliance harness (`legal/compliance.ts`): the
license inventory over the real `pnpm -r licenses list` output (the M22
`licenseVerdict` allowlist core wrapped with the grouping the notices
render consumes), the generated `THIRD-PARTY-NOTICES.md`
(`vexel-third-party-notices@1`, byte-compared at the root and the
extension public/ copy the store zips assemble from), the artifact-seam
leg (AMO source-archive manifest + companion dist plan notices field,
zip-level inclusion pinned through the store-zips and dist-cli suites),
the three-way ToS review leg (`vexel-tos-reviews@1` ↔ the per-site M96
docs ↔ the REAL `ADAPTER_IDS` vocabulary, both drift directions
fail-closed), the trademark-policy leg (sections, brand assets,
manifest↔listing name consistency), the DCO leg (Signed-off-by/DCO 1.1/
no-CLA, governance-linked) and the export leg with the crypto inventory
measured from the shipped sources and byte-compared against the review
doc's generated region. Core's dist plan carries `notices` beside the
binaries; the companion shim publishes them. The gate runs as
`pnpm legal:gate` in CI; human-gated sign-offs (counsel, trademark
registration) degrade to external-pending, never simulated passes.
