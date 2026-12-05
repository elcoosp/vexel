# ADR 0002: `@vexel/core` — one pure-TypeScript home for shared logic

| Field          | Value                                  |
| -------------- | -------------------------------------- |
| Status         | Accepted                               |
| Date           | 2026-12-05                             |
| Milestone      | [M1](../../milestones/M1.md)           |
| Audit findings | PAT-03, BUG-12, BUG-13, BUG-15, BUG-28 |

## Context

M0's audit found the same logic implemented twice and drifting: browse/pack/ignore tables in
`packages/bridge/src/server.ts` vs `packages/extension/src/features/local-fs.ts` (PAT-03 — the two
pack documents had already diverged, including one variant that lost its tree fence), two
front-matter parsers for SKILL.md (BUG-15), and diverging ignore sets (the bridge ignored `pycache`
while Python emits `__pycache__`). Every later milestone (context engine M43, secrets M18, tokens
M42, diff M55) needs one tested home for this logic, or each fix gets made twice.

## Decision

1. Create `packages/core` (`@vexel/core`): ESM only, `sideEffects: false`, **zero runtime
   dependencies**, and no `node:` or DOM imports — enforced by a test that scans every import
   (`packages/core/test/env.test.ts`).
2. Module layout follows the milestone's design notes: `ignore`, `fence`, `frontmatter`,
   `path-policy`, `pack`, `tokens-stub`.
3. `core/pack` is a **pure planner**: candidates in, `PackIo` (optional `stat` + `read`) injected,
   canonical pack document out. Discovery stays with the caller (git ls-files in the bridge,
   `FileSystemDirectoryHandle` iteration in the extension), which is what makes the Node-FS vs
   fake-FS-Access **byte-identical parity test** possible.
4. Consumers import via the workspace dependency (`workspace:*`); duplicated tables and document
   assembly are deleted. The canonical pack format is the bridge's historical layout with the
   tree properly fenced (the extension's variant), per-file blocks fenced with a 4-backtick
   minimum run so markdown fences inside files cannot break the block.
5. The gitignore-style matcher implements the documented subset (glob → regex, negation with
   git's parent-exclusion rule, anchoring, directory-only rules) and is validated against
   gitignore(5) semantics by an 80-case table.

## Consequences

- One fix lands once; the parity test is the safety net for future format changes.
- Bridge `/pack-folder` output changes cosmetically (tree is fenced as ` ```text ` again; the
  truncation marker names the configured char budget), verified against the existing bridge
  integration tests.
- The `.env.example` carve-out is now uniform: `checkRelativePath` accepts that one dotted file
  name everywhere (browse previously rejected it at the root-policy layer while the pack walk
  allowed it).
- `tokens-stub` stays the len/4 heuristic until M42 replaces it.

## Rollback

Both consumers keep their discovery and transport code; reverting the planner swap is a
single-file change per consumer guarded by the existing bridge integration tests.
