---
'@vexel/extension': minor
---

M46 — git context modes: `@vexel/core` `git-context.ts` validates and
builds the five selector modes (staged, worktree, branch vs base, commit
range, single commit) behind one pure builder, with the optional pathspec
filter, opt-in commit messages and branch name, per-file caps, the
stat-only degradation for huge files ("Large diffs degrade to summaries
with explicit markers"), untracked/conflict notes, a submodule note, and
deny filtering that keeps denied path names off the payload ("Denied
paths excluded"). Refs are alnum-led, bounded and dot-free (`unsafe-ref`)
and the request is validated before any git spawns. The bridge exposes
`POST /v1/git/context` (signed, v2-only, workspace-scoped) running the
M0.1/M19 hardened runner per mode; `/v1/git/diff` stays byte-identical
for the deprecation window. Fixture-repo tests pin each mode (rename,
binary, merge, range) and the route contract; builder p95 is ~2 ms for a
60-file diff (budget 6 ms). Fixing the binary summary exposed and fixed
a latent M19 bug: `--numstat -z` records are tab-columned inside one
NUL-terminated record, so the old NUL-triple scan never matched a binary
`-` column — "Binary files changed" now actually renders. ADR 0028
records the contract.
