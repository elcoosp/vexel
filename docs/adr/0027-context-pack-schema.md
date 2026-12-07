# ADR 0027 — Context pack schema v1: rules only, snapshot for freshness (M45)

- Status: accepted (M45, milestones/M45.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2027 Q4 (M45 window); recorded in the repo at the M45 milestone PR

## Context

M43 made context reproducible by planner, not by name: developers
re-attaching the same files re-enter the same globs and selections every
session. M45 asks for "saved, named, refreshable bundles" with three
acceptance criteria — "Re-attaching a pack reproduces the same selection
rules", "Staleness detection accurate", "Export contains no file content" —
plus a security bar: a pack cannot reference outside the workspace.

## Decision

1. **The pack is rules, not content.** `ContextPackV1` carries identity
   (slug id, name), selection rules (workspace-relative paths, include/
   exclude globs), an optional budget override, notes and skill ids —
   never file bodies. The share format (`exportContextPack`) serializes
   exactly the rule fields in a fixed key order (byte-deterministic team
   shares) and strips the attach snapshot; a fresh teammate starts
   unattached. A fast-check property pins the allowed key set and the
   plan-mapping round-trip.
2. **Freshness rides an attach-time snapshot of content hashes, not
   mtimes.** `attachPackSnapshot` stamps `fnv1a64Hex` per selected file
   (the M44 hash); `computePackFreshness` classifies changed/missing
   against that snapshot, reports the changed ratio, and forces confirm
   strictly above 20% (`PACK_CONFIRM_RATIO`, the plan's risk mitigation
   "show diffs and force confirm if > 20% changed"). Mtimes are not
   portable across clones; hashes are.
3. **Path safety is parse-time, structural and total.** Every path the
   schema accepts (selections, globs, snapshot hash keys) passes
   `assertSafePackPath`: absolute forms, drive letters, backslash
   separators and traversal are refused (`PackPathError`) before the
   shared `checkRelativePath` policy runs. Storage filenames are the
   slug id (`^[a-z0-9][a-z0-9-]{0,63}$`), so no client input can traverse
   the storage directory. Unknown schema versions refuse with a migration
   hint; unknown fields strip (forward compatibility).
4. **Storage is workspace-local and content-addressed by id.** The bridge
   keeps packs at `<workspace>/.vexel/packs/<id>.json` (the M45 task's
   stated location), written through the atomic write helper; the route
   constructs the fixed path itself instead of accepting one. Attach and
   freshness hash through a symlink-refusing, capped reader (the BUG-34
   family), so a symlinked selection can never escape the workspace.
5. **The M43 engine stays the only planner.** `packToPlanInput` maps a
   pack onto `ContextPlanInput` (pack budget override wins over the
   caller's settings default); re-attach flows through the same
   `planContext` path the bridge and fs-host already use.

## Consequences

- The bridge exposes `POST /v1/packs` (save), `GET /v1/packs` (list),
  `GET /v1/packs/:id`, `POST /v1/packs/:id/attach` (snapshot stamp),
  `POST /v1/packs/:id/freshness` (staleness + confirm flag) and
  `POST /v1/packs/:id/delete` — all v2-only, signed, workspace-scoped.
- The palette `/pack` command and attachment-panel integration consume
  these routes (or the core seam directly for the local fs-host path);
  that surface wiring is the remaining M45 task and lands with the UI
  work that needs it.
- Schema migrations ride the version field: v1 normalizes; v2+ will get
  a migration step in `validateContextPack` when the schema grows.
- Measured: validate + plan-mapping p95 ≈ 11 ms over a 5k-selection pack
  (budget 25 ms), freshness p95 ≈ 9 ms over 5k attached files (budget
  250 ms) — `packages/core/bench/context-pack.bench.ts`.
