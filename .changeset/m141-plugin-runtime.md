---
'@vexel/core': minor
'@vexel/extension': minor
---

M141 — Plugin SDK architecture: sandboxed runtime and capability model.
Core gains `plugin-runtime.ts`: the fail-closed `vexel.plugin-manifest/v1`
parser (id/version/permissions/contributions/min-host/integrity, one named
violation per rule), canonical reviewed-bundle hashing with timing-safe
verification (hash mismatch, path escape, missing/oversized entry all
refuse), the ONE capability decision table (`decidePluginCapability` —
unknown → undeclared → ungranted → session-expired, the reviewed manifest
is the ceiling, `network.fetch` never granted by install) with an M75
audit input per verdict, the plugin lifecycle transition table with
version-downgrade refusal, per-plugin resource budgets (240 messages/min
window, 8 concurrent calls, 8 s invocation timeout sweep, 3-restart
budget, 256 KiB scoped storage) and the typed message channel in both
directions over injected ports. The extension gains the real sandbox
binding (`plugins/worker-sandbox.ts`: one MV3 module Worker per enabled
plugin, the reviewed entry source compiled to a Blob URL passed via the
Worker name, unreviewed spawns fail closed) and the sandbox-side
bootstrap (`plugins/plugin-worker-entry.ts`: network/storage globals
stripped before the bundle loads, `activate(channel)` over the raw
channel). Acceptance criteria pinned by
`packages/core/test/plugin-runtime.test.ts` (34 tests) and
`packages/extension/test/unit/plugin-worker-sandbox.test.ts` (5 tests);
shapes pinned by `packages/core/bench/plugin-runtime.bench.ts`;
walkthrough in `examples/plugin-runtime.mts`; ADR 0104.
