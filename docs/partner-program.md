# Partner & contributor program (M176)

The ecosystem-GA kickoff: how partners, plugin authors and first-time
contributors plug into the platform v3.5.0 ships. This page is the
entry point — every surface it cites is real and gate-verified (the
M176-PARTNERS row of `pnpm ecosystem:gate` re-checks the citations on
every push), and the decision rules it summarizes are the community
contract, not this page's invention.

## For contributors — the ladder

Trust is earned in rungs. [`GOVERNANCE.md`](../GOVERNANCE.md) is the
contract; [`docs/governance/contribution-ladder.md`](../docs/governance/contribution-ladder.md)
documents the rungs (`observer` → `contributor` → `regular` →
`maintainer` → `lead`) and the `canPerform` decision table enforces
them, fail-closed. Start here:

1. **Pick a first issue** — [`docs/governance/good-first-issues.md`](../docs/governance/good-first-issues.md)
   lists scoped, reviewed-entry tasks.
2. **Open a PR** — one task checkbox ≈ one PR, conventional commits,
   tests first (the AGENTS.md validation pyramid is the bar).
3. **Grow on the record** — PRs merged as `contributor`, triage and RFC
   authorship as `regular` (the RFC process:
   [`docs/governance/rfc-process.md`](../docs/governance/rfc-process.md)).

Expensive-to-reverse decisions (formats, protocols, dependencies,
schemas) ride the RFC process and land as ADRs under docs/adr — the
record of the first one adopted through the process,
`docs/governance/rfc/rfc-0001-adopt-community-governance.md`, is the
worked example. The RFC is the process, the ADR is the record.

## For plugin and theme authors — the store path

The plugin SDK v1 is stable at PLUGIN_API_VERSION 1.0.0 and the store
machinery (signed registry index, automated review, revocation,
ratings) is in-repo:

- **Build** against [`packages/plugin-api/src/api.ts`](../packages/plugin-api/src/api.ts)
  with the dev kit ([`packages/core/src/plugin-kit.ts`](../packages/core/src/plugin-kit.ts)) —
  scaffold, validate, package.
- **Submit** through the review pipeline
  ([`packages/core/src/plugin-store.ts`](../packages/core/src/plugin-store.ts)):
  the manifest grammar, the integrity hash, the capability declarations
  and the automated checks your bundle must pass are all named there.
- **Learn from the references** — the first-party provider plugins are
  the SDK proofs: the tracker plugins
  ([`packages/plugin-trackers/src/index.ts`](../packages/plugin-trackers/src/index.ts))
  and the docs providers
  ([`packages/plugin-docs/src/index.ts`](../packages/plugin-docs/src/index.ts)),
  each built on the public API and exercised headlessly by the contract
  suite through the real capability broker.
- **Themes** ride the theme SDK (see `docs/theme-sdk.md`) and the same
  review discipline.

The ≥ 25 community-plugins catalog is the GA acceptance bar for the
store listing itself — it fills as submissions land, and the gate
surfaces it loudly (`external-pending`) until it does. Nothing is
silently passed.

## For partners — integrations and enterprise

- **Editor and IDE integrations** build on the editor bridge contract
  (`packages/core/src/editor-bridge.ts`) — the same attach/apply
  surface the VS Code, JetBrains and terminal-editor integrations use.
- **Forge and tracker providers** integrate through the provider-plugin
  pattern the M166–M169 milestones shipped; ask-a-context questions
  start in [`docs/developer-program.md`](../docs/developer-program.md).
- **Enterprise managed policy** (ADMX/plist/JSON templates) is
  documented in `docs/managed-policy.md`; the policy parser fails
  closed on unknown paths.
- **Support and sustainability**: repro bundles and triage tooling in
  [`docs/support.md`](../docs/support.md); the licensing model and
  sponsorship options in [`docs/licensing.md`](../docs/licensing.md).

## What the release adds for the program

M176 closes P5 with the ecosystem measured, not asserted: the health
report (`docs/ecosystem-health.md`) enumerates the live plugin, adapter
and integration catalogs; the staged-rollout drill
(`docs/releases/ecosystem-rollout.md`) walks the real wiring before the
ladder enters; and the release notes
(`docs/releases/v3.5.0-notes.md`) are generated from the changeset
tree. The program kickoff rides those artifacts — every claim on this
page has a gate row behind it.
