# ADR 0105 — Plugin API v1: six contribution points, async providers, major-gated versioning

- **Status:** Accepted (M142)
- **Date:** 2026-12-14
- **Milestone:** [M142](../../milestones/M142.md) — Plugin API v1: commands, context providers, code actions, panels
- **Deciders:** agent execution per ROADMAP §4.1 (no human-only inputs involved)

## Context

M141 delivered the sandbox and the capability broker; M142 defines the
stable surface plugins program against. The constraint set: typed and
semver'd, small enough to keep compatible, large enough for the five
acceptance reference plugins to build using ONLY the public API, and
host-neutral — plugin code runs in a Worker with no DOM access, so the
API cannot leak DOM types (M141 acceptance: "A plugin cannot access page
DOM, storage or network without grant.").

## Decision

1. **One interface, injected once.** Plugins export
   `definePlugin({ activate(api) })` and the host calls `activate`
   exactly once per enable with the `VexelPluginApi` object. No
   globals, no module-level host lookups — the injection seam is also
   the point where the mock host and the real Worker host agree.
2. **Six contribution points, frozen vocabulary**
   (`PLUGIN_API_CONTRIBUTION_SURFACES`): `commands`,
   `contextProviders`, `blockActions`, `panels`, `settings`, `skills`.
   Registration ids must be kebab-case AND declared in the reviewed
   manifest — the host flags declared-vs-registered drift, and the
   contract suite pins it. Panels are a typed data model
   (`sections → rows → optional actionIds`) rendered host-side;
   plugins never touch the DOM.
3. **Providers are async iterables with cancellation.** A provider
   receives `(query, ctx)` and yields items; `ctx.signal` is aborted by
   the host, the host drains one final tick so a cooperating provider
   observes the abort, and iteration stops. The contract suite pins
   both sides (provider sees the abort; host stops pulling).
4. **Capabilities, not booleans.** Every capability-touching call
   (`composer.insertText`, `selection.read`, `code.readBlocks`,
   `storage.*`, `settings.get/set`, `notify`, `fetch`) routes through
   the M141 broker and rejects with the broker's named reason.
   Registration itself never grants anything. The capability map is
   exported (`PLUGIN_API_CAPABILITY_MAP`) so host and mock cannot drift.
5. **Major-gated versioning with a deprecation ledger.**
   `isApiCompatible(hostApi, minApi)`: same MAJOR required, host
   minor.patch ≥ declared — the N / N-1 matrix the contract suite pins.
   Removals enter `PLUGIN_API_DEPRECATIONS` (id, since, removeIn, note)
   at least one minor before removal.
6. **Telemetry-free usage counters.** `vexel.plugin-usage/v1` — strict
   `surface.method` keys, 64-key and 10k-per-key caps, no transport.
   The host mock records through the same ledger the real host uses.

## Consequences

- The five reference plugins (command, provider, block action, panel,
  settings+storage+skill) are the compatibility corpus: every future
  host change runs them through the contract suite first.
- The mock host routes through the REAL M141 runtime, so contract tests
  exercise grants, budgets and audits — the "host mocks" leg of the
  M142 test plan shares its decision code with the real host leg (the
  Worker sandbox binding from M141).
- Adding a seventh contribution point is a minor (additive); changing a
  call's capability is a major.

## Risks / follow-ups

- The settings surface shares the `storage.own` capability and budget
  with plugin KV storage by design (one namespace, one budget); a
  dedicated capability can be added additively if real plugins need the
  split.
- The M143 dev kit (scaffolder, hot reload, test harness) consumes
  `definePlugin` and `createPluginHostMock` directly — no new API.
