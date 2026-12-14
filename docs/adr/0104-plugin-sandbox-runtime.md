# ADR 0104 — Plugin sandbox runtime: module Worker over a typed capability channel

- **Status:** Accepted (M141)
- **Date:** 2026-12-14
- **Milestone:** [M141](../../milestones/M141.md) — Plugin SDK architecture: sandboxed runtime and capability model
- **Deciders:** agent execution per ROADMAP §4.1 (no human-only inputs involved)

## Context

M141 requires that plugins run in isolation, communicate over a typed
message channel and receive only capabilities granted by the user. The
audience is a tool with local file access: a plugin system is only
acceptable if isolation is structural, not advisory. MV3 forbids remote
code, so plugins ship as reviewed bundles. The host already owns a
capability vocabulary for the companion (M74 `capability-grants`), a
hash-chained audit log (M75 `audit-log`), and an M15 sha256/timing-safe
primitive set in `@vexel/core`.

## Decision

1. **Sandbox unit: one MV3 module Worker per enabled plugin.** The
   extension binds the pure `PluginSandboxPort`
   (`packages/extension/src/plugins/worker-sandbox.ts`) to
   `new Worker(new URL('./plugin-worker-entry.ts', import.meta.url),
   { type: 'module', name: <entry blob url> })` — the same binding
   pattern as the M36 fuzzy worker. Sandboxed iframes with a CSP remain
   the upgrade path for DOM-adjacent contributions; the Worker covers
   the v1 contribution kinds (commands, context providers, block
   actions, panels, settings, skills) because none of them touch the
   host page DOM.
2. **The typed channel is the only surface.** Plugin → host: `ready`,
   `call` (capability request), `invoke-result`, bounded `log`, `error`.
   Host → plugin: `init`, `call-result`, `invoke` (declared
   contributions only), capability-gated `event`, `halt`. Inbound
   messages pass a fail-closed guard (`isPluginToHostMessage`) — unknown
   kinds and oversized text never enter the host.
3. **The capability broker is one pure decision table** in
   `packages/core/src/plugin-runtime.ts`
   (`decidePluginCapability`): unknown capability → undeclared (the
   reviewed manifest is the ceiling, a user grant cannot widen it) →
   ungranted → session-expired. Every verdict (allowed and denied)
   emits an M75 audit input. `network.fetch` exists in the vocabulary
   but is never granted by install.
4. **Reviewed bundles are verified before they execute.** The manifest
   (`vexel.plugin-manifest/v1`) carries a sha256 integrity hash over a
   canonical byte material (paths sorted, length-prefixed entries);
   verification compares timing-safely over the M15 primitive and
   refuses path escapes, missing/oversized entries. The extension store
   (M3 storage facade namespace) holds the verified record; the worker
   bootstrap additionally strips its own network/storage globals
   (defense in depth, not the control).
5. **Resource limits live in the runtime, not the OS.** Per plugin: ≤
   240 inbound messages/minute (fixed window), ≤ 8 concurrent calls,
   8 s invocation timeout swept by the host, ≤ 3 restarts (a
   sandbox-initiated crash respawns inside the budget, then
   auto-disables; host-initiated terminations for flooding or timing
   out never respawn), 256 KiB plugin-scoped storage.

## Consequences

- The whole decision surface is pure `@vexel/core` code with injected
  ports — headless-testable, fuzzable (M26 discipline) and shareable
  with the future companion-side plugin host.
- Plugin code has no DOM access by construction; contributions that
  need rendering declare intent in the manifest and the host renders
  them (M142 panel model).
- The capability port is the only host code a plugin can reach; adding
  a capability means extending the frozen vocabulary, the summaries and
  the port together.
- Killing a plugin is one `terminate()` — the host never depends on
  plugin cooperation to stop.

## Risks / follow-ups

- Worker CSP and Blob-URL review lands with the security harness run of
  M189 ("external review before opening the store"); the hostile-plugin
  corpus rides the M142 contract suite.
- If a contribution kind eventually needs DOM adjacency, the sandboxed
  iframe variant implements the same `PluginSandboxPort` — the port, not
  the Worker, is the architectural seam.
