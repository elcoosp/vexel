# ADR 0106 — Plugin dev kit: scaffold → dev session → reload as one pure pipeline

- **Status:** Accepted (M143)
- **Date:** 2026-12-14
- **Milestone:** [M143](../../milestones/M143.md) — Plugin dev kit: scaffolder, hot reload, test harness
- **Deciders:** agent execution per ROADMAP §4.1 (no human-only inputs involved)

## Context

M141 delivered the sandboxed runtime and M142 the stable v1 API with the
contract-test host. The remaining developer-experience gap (M143: "Developer
experience drives plugin supply.") is the author workflow: starting a plugin,
iterating on it, testing it and packaging it. The constraint set: the core
stays boring and pure (no bundler, no dev server process, no new dependency),
MV3 forbids remote code so dev mode cannot become a loophole around the
reviewed-bundle model, and the plan's risk row is explicit — "dev-mode
permission relaxations abused. Mitigation: explicit dev-mode banner and
per-session enabling."

## Decision

1. **One pure pipeline, no processes.** The kit is a set of pure planners in
   `@vexel/core` (`plugin-kit.ts`): `scaffoldPluginProject` emits the whole
   unpacked project as data (TypeScript entry template, the initial reviewed
   `plugin/entry.js`, a manifest that parses through the M141 fail-closed
   parser, README, CI config, `.gitignore`); `planPluginDevSession` /
   `applyPluginDevReload` are the dev-mode decision tables; `packagePluginBundle`
   recomputes integrity; `signPluginRelease` / `verifyPluginRelease` ride the
   M15 HMAC primitives. No bundler, no watcher process and no new dependency
   enter the repo — the extension host (or a future CLI) executes the plans.
2. **Dev mode relaxes integrity, nothing else.** The dev session skips the
   reviewed-bundle hash check (the unpacked tree is hashed for CHANGE
   DETECTION instead) but still parses the manifest through the M141 parser,
   still enforces the host-version gate and the resource limits, auto-grants
   NOTHING (`autoGrantedCapabilities` is frozen empty), requires the explicit
   per-session `devModeEnabled` flag and carries the exported
   `PLUGIN_DEV_BANNER` verbatim. A reload whose next manifest does not parse
   keeps the previous session — a failed reload never half-applies, and a
   reload cannot switch plugin identity.
3. **Packaging verifies by construction.** `packagePluginBundle` rewrites the
   manifest integrity over the built files and immediately re-verifies through
   the M141 verifier, so "Packaging produces verifiable bundles" is a property
   of the function, not a convention. The release signature pins BOTH the
   exact manifest bytes (SHA-256) and the canonical bundle hash; hash drift is
   reported as `MANIFEST_MISMATCH` before the HMAC is checked, so the named
   reason reflects what drifted. Key ids rotate (the M90 discipline).
4. **The harness extends the contract-test host, never replaces it.** The M143
   test utilities live in `@vexel/plugin-api` (`src/harness.ts`) because they
   simulate the host state the capability port serves: composer, threads
   (code blocks), workspace (context files), plugin-scoped storage budgeted
   through the M141 write plan, notifications and a canned network response.
   Every capability call still routes through the REAL runtime — grants,
   budgets and audits stay production code. Grant helpers are explicit
   (`grantAll` never grants `network.fetch`; the M141 rule stands), the
   default fixture is the scaffold planner's output, and the harness activates
   a plugin module exactly once per construction (the host's contract).

## Consequences

- The scaffold's default manifest declares zero permissions — the linter
  agrees, and every capability a plugin adds is a deliberate act.
- The dev-server experience ("hot reload inside the browser") binds these
  planners to a Worker/WebSocket shell in the extension later; the decision
  table, budget (`PLUGIN_HOT_RELOAD_BUDGET_MS`, the plan's 1 s) and failure
  semantics are already pinned and benched here.
- The M144 store consumes `packagePluginBundle` output and
  `verifyPluginRelease` signatures directly; no format drift is possible.
