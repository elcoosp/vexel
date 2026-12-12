---
'@vexel/core': minor
'@vexel/companion': minor
'@vexel/protocol': minor
'@vexel/bridge': minor
---

M84 (ROADMAP §P3): the git workflow integration — branches, staged hunks, commits and PR text from the conversation. `@vexel/core` grows `git-workflow.ts`: `planBranchName` (kebab slug from the task summary, protected-name refusal with the reason, exists verdict), `planCommitArgs` (EXACTLY `commit -m <message>` — no `--no-verify`, no signing override; the passthrough is the absence of an override), `isDestructiveGitArgs` (the conservative denylist: reset/clean/restore/rebase/pathspec checkout/`branch -D`/reflog delete/aggressive gc and every push shape), `draftPrDescription` (Summary/Changes/Risks/Test plan + test results embedded verbatim when available, omitted honestly when not — composed on the M83 commit suggestion) and `planPushCommand` (the copy string — the companion runs no push, ever). `@vexel/bridge` adds `runGitWithHooks`: the M19 hardening minus ONLY the hooksPath kill switch, so "Hooks run as the user configured (visible output)" holds for the confirmed commit (a failing hook is a result, never a throw). `@vexel/protocol` adds `git.branch` and `git.commit` (both on the `git` capability; commit demands `confirm: true` — the consent). `@vexel/companion` wires both through the M70 trust gate, the M74 grant gate (`branch:<name>` / `commit:<subject>` targets) and the M75 audit chain; the final argv passes the destructive guard inside the method, so even an adversarial `start` point refuses before git spawns.
