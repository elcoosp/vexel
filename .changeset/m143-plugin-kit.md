---
'@vexel/core': minor
'@vexel/plugin-api': minor
---

M143 — Plugin dev kit: scaffolder, dev mode, test harness, lint, packaging.
New pure module `packages/core/src/plugin-kit.ts`: `scaffoldPluginProject`
emits the whole unpacked project (TypeScript entry template over
`definePlugin`, the initial reviewed `plugin/entry.js`, a manifest that
parses through the M141 fail-closed parser, README, CI config,
`.gitignore`) and the sample installs/enables/invokes through the REAL
runtime with no other tool (the headless proxy for "New plugin running in
< 5 minutes in usability test."); `planPluginDevSession` /
`applyPluginDevReload` are the dev-mode decision tables — explicit
per-session enabling, the exported `PLUGIN_DEV_BANNER`, frozen-empty
auto-grants, source-map detection, live reload that keeps the previous
session when the next manifest does not parse, and
`PLUGIN_HOT_RELOAD_BUDGET_MS` pinning the plan's "Hot reload < 1 s.";
`lintPluginPermissions` flags unused-permission, undeclared-usage and
network-fetch-unjustified; `packagePluginBundle` rewrites integrity and
re-verifies through the M141 verifier ("Packaging produces verifiable
bundles."); `signPluginRelease` / `verifyPluginRelease` are HMAC-SHA256
over the canonical manifest+bundle string with key-id rotation (the M15
primitives, the M90 discipline). `@vexel/plugin-api` gains the M143 test
harness (`src/harness.ts`: `createSimulatedPage` serving composer, threads
and workspace state through the capability port; `createPluginTestHarness`
over the M142 mock host with explicit grant helpers that never grant
`network.fetch`). Acceptance criteria pinned by
`packages/core/test/plugin-kit.test.ts` (17 tests) and
`packages/plugin-api/test/harness.test.ts` (9 tests); shapes pinned by
`packages/core/bench/plugin-kit.bench.ts` (hot reload p95 0.036 ms under
the 1 s budget); walkthrough in `examples/plugin-kit.mts`; ADR 0106.
