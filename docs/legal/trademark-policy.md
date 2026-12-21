# Vexel trademark and branding policy

> M191 (milestones/M191.md): "Trademark and branding policy." The policy is
> pinned docs-match-code by `packages/testkit/src/legal/compliance.ts`
> (`verifyTrademarkPolicy`): the required sections, the canonical name
> against BOTH brand surfaces the stores render (the shipped manifest name
> and `store-listing.yml`), the brand assets on disk, and the registration
> status. Final registration and any legal-text change are the ROADMAP
> §11.2 maintainer decision — recorded here as
> `pending-maintainer-signoff`, reported external-pending by the gate,
> never simulated.

Canonical name: Vexel
Registration status: pending-maintainer-signoff

## 1. What the mark covers

The name **Vexel**, the Vexel logo (`docs/logo.png`, resized store assets
under `packages/extension/public/icons/`), and the derived brand surfaces
the stores render — the Chrome Web Store / Edge Add-ons / Firefox Add-ons
listing names (`store-listing.yml`, `name: Vexel`) and the shipped
manifest name — identify the Vexel browser extension, the local companion
daemon and the automation tooling published from this repository. The
project's own code license is MIT (`LICENSE`); the trademark policy is a
separate grant (code licenses never convey the mark).

## Allowed use

You MAY, without asking:

- use "Vexel" factually to refer to the software, to forks, and in
  compatibility statements ("works with Vexel", "a Vexel skill pack"),
  provided the statement is accurate and does not imply endorsement;
- use the logo in unmodified form to link to the official project pages
  (`https://github.com/elcoosp/vexel`);
- write about Vexel in articles, courses and reviews using the name and
  screenshots of the product;
- build plugins, themes, adapters and skills that interoperate with Vexel
  and name their compatibility, under the naming rules below.

Naming rules for ecosystem works (plugins, themes, packs, integrations):
the work's PRIMARY name must not start with "Vexel" unless it is
published from this repository. Compatibly-descriptive placement is fine
("Acme Sync for Vexel", "a Vexel theme"); brand-forward placement
("Vexel Sync" for a third-party product) is not.

## Prohibited use

You may NOT, without prior written permission from the maintainer:

- distribute modified builds that keep the Vexel name or logo (forks MUST
  rename — see the attribution section for the rename requirement);
- use the mark in a way that implies official status, endorsement or
  certification ("Vexel certified", "official Vexel cloud");
- register domains, social handles, store listings, package names or
  companies whose name or logo is confusingly similar to Vexel;
- apply the mark to malware, to tooling that violates the product's
  terms-of-service posture (M96: human-initiated actions only, no
  scraping at scale), or to data-harvesting services;
- alter the logo's proportions/colors and present the result as the
  project's brand.

## Attribution and notices

- Derivative distributions (forks, repackagings) MUST rename the product
  and MUST NOT reuse the store identifiers (the Firefox GECKO id, the
  Chromium extension id, the npm `@vexel-companion` scope).
- Third-party package notices are the generated
  `THIRD-PARTY-NOTICES.md` (repo root; shipped inside the extension
  store zips, the AMO source archive and the companion release tree —
  the M191 artifacts leg). Every artifact carries them; the attribution
  section of that file governs upstream credits.
- The dependency allowlist and the per-dependency note policy live in
  `docs/dependency-policy.md`; the licensing model decision is
  [ADR 0114](../adr/0114-offline-licensing.md) with the open-core
  boundary in `docs/licensing.md` (nothing existing becomes paid).

## Registration status

The mark is UNREGISTERED. Registration (or a formal common-law
declaration) is the ROADMAP §11.2 maintainer decision and is recorded as
`pending-maintainer-signoff` — the compliance gate reports it
external-pending until the maintainer flips this line to `registered`.
Counsel review of this policy text belongs to the same decision (the
M191 risk note: counsel review for high-risk items).

## Contact

Trademark questions and permission requests: open a GitHub issue at
`https://github.com/elcoosp/vexel/issues` or use the support channels in
`docs/support.md`. The response SLA follows the governance ladder
(`docs/governance/contribution-ladder.md`); a denial is recorded on the
issue for the audit trail (M75 posture).
