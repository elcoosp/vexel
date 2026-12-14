---
'@vexel/core': minor
'@vexel/plugin-api': minor
---

M142 — Plugin API v1: commands, context providers, code actions, panels.
New package `@vexel/plugin-api`: the typed `VexelPluginApi` surface with
the frozen six-kind contribution vocabulary (`commands`,
`contextProviders`, `blockActions`, `panels`, `settings`, `skills`),
`definePlugin` as the compile-time-checked activation seam, providers as
async iterables whose `ctx.signal` the host aborts (one drain tick so a
cooperating provider observes it), capability-gated calls
(`composer.insertText`, `selection.read`, `code.readBlocks`, `storage.*`,
`settings.*`, `notify`, `fetch`) that reject with the M141 broker's named
reason, panels as a typed data model rendered host-side, the
major-gated versioning policy (`isApiCompatible`, the N / N-1 matrix) with
the `PLUGIN_API_DEPRECATIONS` ledger, and the telemetry-free
`vexel.plugin-usage/v1` usage counters (strict `surface.method` keys,
capped, no transport). `createPluginHostMock` routes every capability call
through the REAL M141 runtime, so the contract suite pins grants, budgets
and audits end to end; the five reference plugins under
`packages/plugin-api/examples/` are the compatibility corpus. Acceptance
criteria pinned by `packages/plugin-api/test/contract.test.ts` (15
tests); shapes pinned by `packages/plugin-api/bench/plugin-api.bench.ts`;
walkthrough in `examples/plugin-api.mts`; API docs in
`packages/plugin-api/README.md`; ADR 0105.
