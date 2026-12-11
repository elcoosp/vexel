---
'@vexel/core': minor
---

M153: Chromium family QA — the shipped-artifact install-channel seam (ADR
0065). The five family browsers (Edge, Brave, Arc, Opera, Vivaldi) are all
Chromium and run the MV3 package verbatim, so the derivation vocabulary does
NOT widen per family: `packages/core/src/browser-family.ts` owns
`CHROMIUM_FAMILY_STORE_TARGETS`, `SHIPPED_PACKAGES` (the two artifacts
`pnpm zip:store` emits) and `FAMILY_INSTALL_CHANNELS` (browser → store →
shipped package — Edge Add-ons and Opera Add-ons have their own submission
flows; Brave/Arc/Vivaldi install from the Chrome Web Store).
`buildFamilyInstallChannels` is fail-closed in the `buildParityMatrix`
pattern: a family browser missing from the table, duplicated, unknown to the
vocabulary, or routed to an artifact the build does not emit throws, so a new
Chromium fork must join explicitly and the install docs can never name a zip
the build does not produce. `renderFamilyInstallChannels` is pinned line-wise
against docs/chromium-family.md (docs-match-code), which also carries the
maintainer-executed QA matrix (managed configurations, side panel/shortcut/
permission spot checks), the documented exceptions (Brave shields interplay,
Opera mobile, Arc release posture) and the Edge/Opera submission checklist —
the store submissions stay human actions per ROADMAP §4.1.7.
