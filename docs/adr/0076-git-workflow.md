# ADR 0076 — Git workflow: plan the argv, run the hooks, never push

* Status: accepted (M84)
* Date: recorded at implementation

## Context

M84 (milestones/M84.md) closes the loop "from answer to commit without leaving the page": branches, staged hunks, commits and PR text, "with safe defaults and confirmations". The pieces existed — the M19 hardened runner (`runGit`, hooksPath pinned to /dev/null since the M0.1 SEC-07 discipline), the M83 review flow (hunk staging through `git apply --cached`, conventional commit suggestions) and the M16 workspace confinement. What needed deciding was how commits can run the user's own hooks without re-opening the SEC-07 hole, how far the planning goes, and where the workflow stops.

## Decision

1. **The pure half plans, the executor runs — and the plan guarantees the invariant.** `core/git-workflow.ts` owns `planBranchName` (kebab slug from the task/summary, one level, ≤ 50 chars, protected-name refusal — main/master plus a repo-specific extra list — and an `exists` verdict), `planCommitArgs` (EXACTLY `['commit', '-m', message]`: no `--no-verify`, no `-c commit.gpgsign`, no `--no-gpg-sign` — the signing passthrough is the absence of an override), `isDestructiveGitArgs` (the conservative work-discarding/publishing denylist: reset, clean, restore, rebase, pathspec checkout, `branch -D`, `reflog delete/expire`, aggressive gc and EVERY push shape) and `draftPrDescription` (Summary/Changes/Risks/Test plan/Test results, sections only from caller input, results embedded verbatim when available and omitted honestly when not).
2. **Hooks run because consent is explicit, not because hardening was dropped.** `runGitWithHooks` (bridge/git-runner.ts) is the ONE runner with hooks enabled: the M19 `-c` set minus ONLY the hooksPath kill switch (fsmonitor, remote-helper protocol and optional locks stay pinned). `git.commit` requires `confirm: true` on the wire — that flag IS the "no hooks bypass without consent" consent — and hook output (git routes both hook streams to its stderr) surfaces verbatim in the answer, failures included: a failing hook is a RESULT ({ok:false, exitCode, hookOutput}), never a throw, and commits nothing.
3. **The destructive guard runs on the FINAL argv, inside every workflow method.** An adversarial `start` point shaped like a flag (`checkout -b <name> --force`) trips the guard before any git process spawns; the answer refuses with the reason instead of executing.
4. **The workflow methods ride the M16/M70/M74 gates like every write.** Both methods run behind the `git` capability, the trust gate (an untrusted workspace cannot commit), the M74 grant gate (cap `git`, target `branch:<name>` / `commit:<subject>`) and the M75 audit chain (`AUDITED_METHODS` grew `git.branch`/`git.commit` with those targets).
5. **There is no push method — the catalogue is the policy.** "Push never automatic; offer copy of command": `planPushCommand` renders the exact `git push -u <remote> <branch>` string for the UI's copy affordance and the guard flags every push shape; no wire method can reach a push even with a forged grant.
6. **The PR title rides the M83 suggestion.** `draftPrDescription` composes on `suggestCommitMessage` so the PR and its first commit speak the same conventional language; the body is editable text, capped at 25 file rows with an honest overflow line.

## Consequences

- The commit path trusts the user's repo config in exactly one dimension (hooks, and thus commit signing through hooks/config) because the user explicitly confirmed THIS commit — the read paths keep the full M19 hardening.
- A hook that fails blocks the commit by design; the wire answer carries the hook's own words so the user fixes it in their terminal, not through Vexel.
- Staging stays M83's narrow surface (`git apply --cached`, index only); `git.commit` never adds or resolves files — what the user accepted in the review panel is what commits.
- Branch naming is one-level kebab: repo conventions with slashes (`feat/x`) are outside the planner's vocabulary by design; the user creates those in their terminal, or extends the planner through an RFC.
