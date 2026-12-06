# ADR 0009: Explicit workspaces, the FsGuard and per-workspace policy

| Field          | Value                                        |
| -------------- | -------------------------------------------- |
| Status         | Accepted                                     |
| Date           | 2026-12-05                                   |
| Milestone      | [M16](../../milestones/M16.md)               |
| Audit findings | SEC-05, SEC-06, BUG-28                       |

## Context

M0.1 removed the `$HOME` default root and made a single workspace root
mandatory (`--root` / `VEXEL_ROOT_DIR`, realpath'd once at boot), with the
lexical + symlink confinement living in `engine.resolveWorkspacePath`. That
fixed the immediate escapes (SEC-05/06) but left three M16 gaps: exactly
one root per bridge process, no per-workspace policy (readonly, size cap,
deny globs), and no registry a user can manage (`add` / `list` / `remove`).
M17 (safe write), M19 (git diffs), M43 (context engine) and M70
(workspace manager) all build on "a workspace" as the unit of trust, so
the shape of the registry and the guard is the expensive-to-reverse
decision.

## Decision

1. **Registry as a versioned 0600 JSON file.**
   `~/.config/vexel/workspaces.json` (`{version: 1, workspaces: [...]}`),
   written with mode 0600 into a 0700 directory, managed by
   `WorkspaceRegistry` (`vexel-bridge add <dir> [name]`, `list`,
   `remove`). Records store the **realpath** of the root — the registry
   holds the boundary the guard will enforce, never a symlink alias. The
   pure validation lives in `@vexel/core` (`parseWorkspaceConfig`) so a
   corrupted file fails closed (wrong version, duplicate id/path,
   malformed record → error, not a partial load).
2. **One guard, layered rules.** `FsGuard.resolve(workspace, rel, mode)`
   composes, in order: workspace selection (exact id → exact name →
   unique id prefix; unknown → `E_UNKNOWN_WORKSPACE`), platform segment
   rules (Windows reserved device names, alternate data streams), the
   lexical policy (`checkWritePath` / `checkRelativePath` from
   `@vexel/core`), the realpath of the deepest existing ancestor with
   containment re-verified (symlink escapes → `E_SYMLINK`), and — on
   writes — the symlink-leaf refusal plus the per-workspace policy
   (`readonly`, `max_file_size`, extra `deny_globs`). Selection is
   case-folded on darwin/win32 (the M16 case-insensitivity criterion);
   `path.relative` semantics come from the M1 `isInside`.
3. **Policy file: a strict, fail-closed TOML subset.**
   `.vexel/policy.toml` supports exactly `readonly`, `max_file_size` and
   `deny_globs` (single-line arrays). Unknown keys, sections, duplicate
   keys and malformed values throw at parse time; a file that fails to
   parse falls back to the safe defaults rather than widening access. The
   merge is deny-wins: deny globs union, size caps take the minimum,
   `readonly` is sticky. No TOML dependency is added — the subset is
   ~80 lines, fully tested, and the parser is pure `@vexel/core` code
   shared by future consumers.
4. **Wire: `ws` selector, default preserved.** The `/v1` filesystem routes
   accept `?ws=` (GET) / a `ws` body field (POST). Empty selects the first
   registered workspace, and a `--root` boot becomes the implicit
   `default` workspace, so single-root servers answer byte-identically to
   the M14/M15 era and the legacy adapters keep using the engine resolve
   untouched. Unknown workspaces, escapes and policy denials all answer
   `403 E_DENIED` with the guard's detail as the message.
5. **Single-root remains a valid mode.** `startBridge` prefers the
   registry when it has entries and no `--root` is given; a `--root` boot
   prints the migration hint (`vexel-bridge add …`). This keeps the M0.1
   security posture for users who never opt into the registry while
   making registered workspaces the recommended path.

## Consequences

- Every `/v1` fs route pays one guard resolve (measured: ≤ 2 ms budget,
  ≈ 0.05 ms p95 warm with the mtime-keyed policy cache) — cheap relative
  to the fs work each route then does.
- The journal location for M17 (`.vexel/`) is already inside a
  policy-covered directory; user-facing writes can never target it
  (hidden-segment rule).
- The extension workspace picker and the legacy-root migration prompt are
  the remaining M16 UI surface (tracked in the milestone file, not
  silently dropped).

## References

- `milestones/M16.md` (scope, acceptance criteria, test plan)
- `docs/adr/0008-bridge-v2-router-and-pairing.md` (route table, taxonomy)
- `packages/core/src/path-policy.ts` (M0.1 write matrix, M1 segment rules)
