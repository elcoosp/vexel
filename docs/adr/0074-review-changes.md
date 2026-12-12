# ADR 0074 — Review changes: the companion owns the diff, only confidence-1 reverts

* Status: accepted (M83)
* Date: recorded at implementation

## Context

M83 (milestones/M83.md) wants AI-applied changes presented "as a reviewable change set with per-hunk accept/reject, side-by-side diff and generated commit message suggestions", with the acceptance bar "Reverting a hunk produces the exact expected file" and a 100-file review that stays responsive. The pieces existed: the M81 checkpoint store (a committed tree per snapshot), the M55 patch engine (parse, reverse, per-hunk accepted sets, confidence-scored matches) and the M17 write pipeline. What needed deciding was who computes the diff, how exact an exact revert is, and where staging stops.

## Decision

1. **The companion computes the diff; the wire never carries patch bytes to apply.** `checkpoint.diff` runs `git diff <tree>` inside the shadow repo (`--git-dir` + `core.worktree` are fixed config; ext-diff/textconv disabled — no diff driver can execute) and the M18 outbound scan applies to the body before it leaves. `review.revertHunk` re-plans from THAT diff (`ws` + checkpoint id + path + hunk index on the wire), so a malicious client cannot drive arbitrary content into a file under the revert label.
2. **Exact means confidence 1.** The revert re-applies the REVERSED hunk through the M55 engine's acceptedHunks machinery (the corpus-tested splice) and refuses any match below confidence 1 — a drifted workspace gets an honest refusal instead of a fuzzy corruption. Reverting a created file is refused too (the M17 journal has no delete-shaped record; ADR 0073 §4) — the M81 checkpoint restore covers that path.
3. **Every revert lands through the M17 pipeline** (guard → policy → journal → undoable), `confirm: true` on the wire is the confirmation, the method is policy-enforced (fs.write grant on the touched directory) and audited with the file path as target.
4. **Partial staging writes the user's INDEX only.** The accepted hunk subset renders through the core planner (update + create ops; delete/rename denied — index rename handling is out of scope) and `git apply --cached --whitespace=nowarn` runs through the M19 hardened runner (fsmonitor/hooks/protocol disabled); the temp patch file is 0600 and removed in a finally. No refs, no commits, no worktree writes — `git status` after staging shows the accepted hunks and nothing else moved.
5. **Commit suggestions are templates, not models.** The type is inferred from the changed paths (docs/test/ci/build families, `feat` when code files are created, `fix` otherwise), the scope from the common top-level directory, and an explicit conversation summary wins when the caller has one — always within the 72-character conventional bound.
6. **Responsiveness comes from one parse pass and render caps.** `buildReviewChangeSet` is a single parse over the diff (bench: 100-file build ≈ 1 ms p95, budget 10 ms); the panel renders rows from the carried diff text with the same hunk-row shapes, so a 100-file review never blocks the composer.

## Consequences

- The review surface is exactly as fresh as the checkpoint diff — a second edit after the diff was fetched drifts the workspace and the next revert honestly refuses (the panel re-fetches via `checkpoint.diff` after every action).
- Staging assumes the user's index matches the diff pre-image (the normal case after a checkpoint); a diverged index fails `git apply --cached` and the refusal surfaces verbatim.
- The keyboard flow (j/k/a/r) is the interaction contract of the panel; pointer paths exist for every action, so the flow is keyboard-only friendly from day one.
