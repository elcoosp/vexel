# ADR 0094 — Verify action: plan in the core, spawn in the temp root, the workspace stays the spawn's blind spot (M118)

- Status: accepted (M118, milestones/M118.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q2 (M118 window); recorded in the repo at the M118 milestone PR

## Context

M118 (milestones/M118.md) asks for the code answer verification: "Offer a Verify action that typechecks/compiles/lints a snippet in an isolated temp workspace and reports results next to the block." The acceptance criteria pull in three directions at once:

- "Verification never modifies the real workspace."
- "Results correct on the corpus for TS/Python/Rust/Go."
- "Timeouts handled."

Verification is the first Vexel surface that deliberately spawns toolchains over AI-suggested code, so the M76 rule ("AI text can never produce an executed command string") and the M77 resource discipline both apply; and the M76 inverse is what makes the isolation cheap: `commands.run` spawns with the WORKSPACE as the spawn root, which is exactly what Verify must never do.

## Decisions

1. **The planner decides, the engine spawns — and the planner sees the snippet only as an overlay plan.** `core/verify-block.ts` is pure (no `node:`, no DOM): `planVerifyRun` answers the recipe (scaffold files, overlay target, exact argv, env allowlist), the clamped time budget and the content-hash cache key. The companion materializes a fresh `mkdtemp` root, writes the scaffold + overlay there, and calls `runCommandEngine` (the ONE M76 spawn: shell-less argv, output caps, env allowlist, tree kill) with the TEMP ROOT as the workspace root. The real workspace is never the spawn cwd and never written — a toolchain cannot see files the snippet did not bring, which is the inverse-confinement story: `commands.run` trusts the workspace and gates the caller; Verify gates everything and trusts nothing.
2. **The overlay path grammar is the planner's security boundary.** Relative only, bounded length/depth, no `..` segment, no absolute / tilde / drive / UNC shapes, printable bytes only — a denied escape never produces bytes anywhere (the denial answers before the temp root exists). The companion's materializer additionally re-checks the resolved prefix (belt and braces, not the boundary). The "sandbox escape attempts" test corpus pins the grammar in `core/test/verify-block.test.ts` and again through the wire route in `companion/test/verify.unit.test.ts`.
3. **Recipes are table-driven per first-wave language; toolchain resolution is workspace-local first, then PATH.** ts/js verify with a generated strict tsconfig (`tsc --noEmit`), python with `py_compile`, rust with a standalone crate (`cargo check --offline --message-format short` — the `[workspace]` table keeps a parent manifest from leaking in and `--offline` keeps the run network-free), go with a standalone module (`go vet ./...`, stdlib-only snippets verify offline). "Using workspace tooling versions where possible" resolves `node_modules/.bin/tsc` from the workspace before PATH; when nothing resolves, the run answers the honest `unavailable` badge with the plan's "clear unavailable messaging" (the risk register's mitigation), never a fake pass.
4. **Resource and time limits ride the plan, not the recipe.** The wall-clock budget clamps to 1–120 s (default 30 s), the output capture caps per stream, the env allowlist stays minimal (PATH/HOME/LANG plus the toolchain's cache variables), and the M77 decision runs with the `off` profile — rlimits always apply, and the fs isolation is the temp root itself. A stronger fs/net sandbox (bwrap/landlock) stays available to the engine's existing consent ceremony; the default answer keeps Verify usable offline without prompts while the snippet's blast radius stays inside a directory that is deleted on every exit path.
5. **Caching is content-hash keyed, TTL-bounded, toolchain-qualified.** The cache key is a stable pure hash (two independent FNV-1a rounds — the core stays dependency-free, and the cache only saves re-runs, it never guards a boundary) over language + path + code, qualified by the resolved toolchain identity so a result cached for one tsc never answers for another. The companion keeps a 64-entry, 10-minute FIFO cache; a hit answers `cached: true` on the wire so the badge can show the provenance.
6. **The badge vocabulary is honest by construction.** Engine outcomes map to `pass` / `fail` (with the bounded diagnostics — first 40 lines, 400 chars each) / `timeout` (the budget that killed it, named) / `unavailable` (spawn failure = toolchain missing, the clear messaging) / `error` (cancelled). The extension adds a USER-initiated Verify trigger on supported code cards ("Result badge and expandable output; link to apply"): the apply link forwards to the card's existing save-to-file flow — Verify never writes the real workspace, so it reuses the apply power the user already has instead of growing a second write path. The kill switch is `features.verifyBlock` (default on — the spawn is deliberate), and the grant gate rides the M74 table as `verify:<language>` exec power.

## Measured evidence (Linux, Node 24, packages/core/bench/verify-block.bench.ts)

| Measurement | Result | Shape bound |
|---|---|---|
| Planner p95 (2000-line TS module) | ~3.1 ms | < 10 ms (ADR bound — every Verify click waits for it) |
| Cache-key p95 (same module) | ~0.6 ms | < 1 ms |
| Summarizer p95 (400-line failure output) | ~0.3 ms | < 1 ms (findings cap honored) |
| Real tsc corpus (pass + type-error snippets, extension-local toolchain) | pass / fail as seeded | the corpus criterion |
| Real python3 corpus (clean + syntax-error snippets) | pass / fail as seeded | the corpus criterion |
| Sleeping-toolchain timeout (fake tsc, 1 s budget) | `timeout` badge, tree killed | "Timeouts handled." |
| Workspace fingerprint across every route test | byte-identical | "never modifies the real workspace" |

## Consequences

- The `verify.block` wire method joins the catalog (spawn-shaped: `idempotent: false`, 150 s route timeout over the 120 s plan cap) and the M74 enforcement table (`verify:<language>` exec grant).
- Future languages ride the recipe table + language packs without new wire shapes; a toolchain that needs network (go get, cargo add) stays out of the first wave by construction (`--offline`, stdlib-only scaffolds) and must arrive as its own recipe with an explicit egress review.
- The cache is per-companion, in-memory, and dies with the process — persistence is deliberately deferred until a real workload shows the re-run cost matters.
