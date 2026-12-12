# ADR 0072 — Checkpoints: a real shadow git, never the user's

* Status: accepted (M81)
* Date: recorded at implementation

## Context

M81 (milestones/M81.md) wants "Before any multi-file apply or command run, snapshot the workspace state into a private shadow repository" with a timeline, restore (full or per-file), retention pruning, and the hard interop rule "never touch the user's `.git`". The M17 journal already undoes single Vexel writes; a checkpoint must capture the WHOLE workspace state — including the changes other tools made.

## Decision

1. **A real git object store, not a hand-rolled format**: one bare repo per workspace at `<stateDir>/checkpoints/<wsId>` with `core.worktree` pointing at the workspace. Snapshots are `add -A` → reset the include plan's refusals → `write-tree` → `commit-tree` chained on `refs/vexel/checkpoints`; restores are `read-tree` + `checkout-index -f` (blob bytes verbatim). Delta storage, integrity and 50k-file incremental speed come from git itself (bench: 561 ms p95 incremental, budget 2000 ms).
2. **Core owns the decisions, the companion owns git**: `planCheckpointInclude` (size caps, built-in `.git`/`.vexel` exclusions, caller globs), `planCheckpointRetention` (count + age, pinned survive) and `planCheckpointRestore` (the exact file set + byte counts — the restore plan is never fabricated) are pure and unit-tested; the plumbing executes them verbatim.
3. **Discovery is disabled by construction**: every spawn passes `--git-dir` + `--work-tree` explicitly, so git never walks into the user's own `.git`; the acceptance test hashes the user's `.git` byte-for-byte across a snapshot+restore round trip.
4. **Restore is additive, not destructive**: blobs are written over current files; files created after the snapshot are reported `leftInPlace`, never silently deleted (a rollback must not be a data-loss path).
5. **One moving ref + pinned refs, gc reclaims exactly the pruned set**: retention rewrites the manifest, moves `refs/vexel/checkpoints` to the newest kept commit, pins survive as `refs/vexel/keep/<id>`, then `git gc --prune=now` drops precisely the unreachable objects.
6. **Automatic checkpoints are best-effort**: the pre-run (commands.run) and pre-apply (fs.writeConfirm) hooks snapshot before the action and swallow checkpoint failures — the safety net must never become a new failure mode; manual checkpoints surface real errors.
7. **The wire rides the `git` capability**: checkpoint.{snapshot,list,restore,prune}; snapshot/restore/prune are audited (M75), list stays a cheap read like fs.browse.

## Consequences

- The scanner's dot-dir rule means nested dot-directories (`.github/`, hidden config dirs) are not checkpoint content — the same discipline the M71 indexer ships; a restore cannot resurrect what a snapshot never held, and the plan says so honestly.
- Same-size silent rewrites within one poll window are invisible to git's stat cache — mitigated by the pre-action hook timing (the checkpoint runs immediately before the mutation it guards).
