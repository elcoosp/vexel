# ADR 0065 — Chromium family: shipped-artifact install channels, not derivation targets (M153)

- Status: accepted (M153, milestones/M153.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: M153 window; recorded in the repo at the M153 milestone PR

## Context

M153 asks for chromium-family QA (Edge, Brave, Arc, Opera, Vivaldi):
a test matrix per browser's latest and managed configurations, side
panel/shortcut/permission differences, Edge Add-ons and Opera store
submissions, Brave shields interplay documented, and parity checks
automated where possible. The family browsers are all Chromium — they run
the MV3 package verbatim (same service worker, same manifest), so widening
`BROWSER_TARGETS` per family would add four verbatim-clone targets and
force the parity matrix (docs/parity.md) to carry four identical columns.
Meanwhile the only real per-browser deltas are store-level: where the
package is submitted and who moderates it.

## Decision

1. **Family browsers map to shipped artifacts, not derivation targets.**
   `packages/core/src/browser-family.ts` owns the vocabulary:
   `CHROMIUM_FAMILY_STORE_TARGETS` (edge, opera, brave, arc, vivaldi),
   `SHIPPED_PACKAGES` (the two artifacts `pnpm zip:store` emits) and
   `FAMILY_INSTALL_CHANNELS` (every family browser → one store → one
   shipped package). Edge stays the one family browser that is also a
   store package target (its derivation is verbatim, ADR 0063); opera,
   brave, arc and vivaldi consume `vexel-extension-store.zip` and get NO
   derivation target — `deriveBrowserManifest` still refuses them
   fail-closed.
2. **Coverage is a checked property.** `buildFamilyInstallChannels`
   throws when a family browser is missing from the table, duplicated,
   unknown to the vocabulary, or routed to an artifact the build does not
   emit — a new Chromium fork must join the vocabulary explicitly, and
   the install docs can never name a zip `pnpm zip:store` does not
   produce. The rendered table is pinned line-wise against
   docs/chromium-family.md (docs-match-code), the same discipline the
   parity matrix uses.
3. **The manual matrix stays manual, visibly.** The per-browser QA rows
   (load, side panel, shortcuts, per-origin grants, Doctor verdicts,
   managed configurations) and the Edge/Opera submissions are
   maintainer-executed items listed as unchecked checklist cells in
   docs/chromium-family.md — automated CI cannot load real Edge/Opera/
   Brave/Arc/Vivaldi builds any more than it can load Safari (ADR 0064),
   so the repo does not claim a green family matrix it cannot run.
   The documented exceptions (Brave shields interplay, Opera mobile,
   Arc release posture) live in the same doc next to the checklist.

## Consequences

- The derivation vocabulary stays the four store packages (M151 three +
  M152 safari); the family grows through `FAMILY_INSTALL_CHANNELS` rows,
  not through `BROWSER_TARGETS`.
- `docs/chromium-family.md` is the canonical install doc per browser and
  the exception log; store-listing claims stay pinned through
  `store-listing.yml` + `docs/adapters.md` (docs-match-code, unchanged).
- Edge/Opera approvals are external store actions recorded in the
  checklist once granted (ROADMAP §4.1.7).
