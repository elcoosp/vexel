# ADR 0073 — Patch pipeline v2: journaled exact-byte revert, not reverse-patching

* Status: accepted (M82)
* Date: recorded at implementation

## Context

M82 (milestones/M82.md) wants "Compose apply → format → lint/test → report as one pipeline with optional automatic revert when verification fails", with the acceptance bar "Failed verification reverts when configured, restoring bytes exactly", a failure context that attaches in one click, and "Pipeline resumable after browser restart". The building blocks already existed: the M55 patch engine (per-hunk apply, `planPatchWrites` routing through the M17 verdicts), the M17 write pipeline (guard → policy → journal, undo restores bytes exactly), the M57 formatter service and the M76 command runner. What was missing is the composition and the revert semantics.

## Decision

1. **The revert rides the M17 journal, not reverse-patching.** Every write the pipeline lands (apply creates/overwrites and format rewrites alike) goes through `WritePipeline.plan`/`confirm` and records a journal entry; reverting is the LIFO undo of those journal ids — restores bring back the exact prior bytes, deletes remove the pipeline's own creates. `planPipelineRevert` (core, pure) plans the ops for the UI preview and asserts the LIFO order; the property "planning twice yields the identical plan" is pinned by fast-check. Reverse-patching (re-applying a reversed diff) would re-introduce fuzzy-matching into the rollback path — exactly what a safety net must not have.
2. **The run request IS the confirmation.** `patch.pipeline.run` refuses without `confirm: true`; overwrites that the M17 verdict marks needs-confirm are confirmed by the pipeline call itself. Previews come from the M55 dry-run shape (the review surface renders `planPatchWrites` results before sending `confirm`), so the M17 discipline — policy + preview + undo — holds without a second round trip per file.
3. **Gates are fail-closed and honest.** `format.code`-style formatter `unavailable` (no tool installed) SKIPS the step with the install hint as detail; a formatter `syntax_error`/`timeout` FAILS the gate (the applied bytes are broken as written). A verify command that cannot run (unknown name → `E_INVALID` before anything spawns; allowlist denial → failed step) fails the pipeline — a gate that did not run cannot be green. Skipped verify steps (time budget exhaustion in future presets) are likewise not successes.
4. **Delete/rename patch ops stay blocked, now at the pipeline too.** The M17 journal records only content writes (`after` is non-nullable), so a delete-shaped record would be a stored-data format change; the pipeline reports `delete`/`rename` ops as failed-apply with the actionable reason instead of executing them partially. Lifting that needs a journal format decision of its own, not a pipeline hack.
5. **Resume = the run ledger in the daemon.** Finished runs are keyed by idempotency key (client-supplied or generated); `begin(key)` answers whether to run, `patch.pipeline.status` replays the recorded result. The ledger lives in the daemon process — it outlives the browser restart (the acceptance criterion) and honestly dies with the daemon, where re-running is safe because the workspace is checkpointed (M81) either way. Bounded at 50 entries (the M17 pending-plan discipline).
6. **Step events ride the existing broker.** The handler emits one `patch.pipeline.step` event per completed step through the M70 event broker (plumbed into `ServiceHostDeps.events`); delivery stays session-gated (minor ≥ 1 + `workspace` capability) exactly like `workspace.changed`. The final envelope always carries the full timing table — the events are a live view, not the source of truth.
7. **One wire method family, exec-gated and audited.** `patch.pipeline.run` rides the `exec` capability (it composes writes + formatter spawns + command runs), is policy-enforced (`POLICY_ENFORCED_METHODS`, grant target `pipeline:<preset>`) and audited with target `pipeline:<preset>` — the audit timeline never duplicates the patch bytes.

## Consequences

- The revert is byte-exact by construction (journal bytes), so the M82 property "revert idempotence" holds for any pipeline shape; the companion suite proves the round trip on a real workspace (created file removed, modified file restored).
- A pipeline that fails mid-apply reverts the files that DID land — a partial apply never survives a configured revert; with the `keep` gate the partial state stays and the failure context names exactly what landed.
- The wire timeout (620 s, mirroring `commands.run`) bounds the whole pipeline; verify commands keep their own config timeouts and the run honors the session cancellation signal between steps and inside command spawns.
- The shared formatter service caches by content key, so re-running a pipeline after a keep decision pays warm formatter costs — no new cache surface was added for M82.
