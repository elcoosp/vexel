---
'@vexel/core': minor
'@vexel/companion': minor
'@vexel/extension': minor
---

M81 (ROADMAP §P3): checkpoints — shadow-git snapshots and one-click rollback — the pure core decision tables (the include plan that classifies every scanned file with size caps and the built-in `.git`/`.vexel` exclusions, the retention prune with newest-first count/age budgets where pinned entries always survive, and the restore plan that names the exact file set and byte counts — never fabricated), the companion shadow-git store (`git init --bare` + `core.worktree` under the state dir, `--git-dir`/`--work-tree` on every spawn so the user's `.git` is never discovered, `add -A` → plan-filtered reset → `write-tree` → `commit-tree` chained on `refs/vexel/checkpoints`, dryRun previews as the diff, exact-byte restores with newer files reported `leftInPlace`, pin/unpin + `git gc --prune=now` reclaiming exactly the pruned objects), the automatic pre-run/pre-apply checkpoints wrapping `commands.run` and `fs.writeConfirm` best-effort, the `checkpoint.{snapshot,list,restore,prune}` wire surface behind `git` + M70 trust with snapshot/restore/prune audited (M75), and the extension timeline with the two-click confirm, the dryRun diff preview with per-file restore, and Checkpoint now / Prune controls.
