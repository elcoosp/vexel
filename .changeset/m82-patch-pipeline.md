---
'@vexel/core': minor
'@vexel/companion': minor
'@vexel/protocol': minor
'@vexel/extension': minor
---

M82 (ROADMAP §P3): the patch pipeline v2 — compose apply → format → verify into one audited run with an automatic revert that restores bytes exactly. `@vexel/core` grows `patch-pipeline.ts`: the per-workspace pipeline planner (presets `default` = apply → format → verify, `apply-only`; verify names validated against the workspace's `.vexel/config.toml` registry with unknown commands reported), the LIFO revert planner over the M17 journal writes (idempotent by fast-check property), the bounded failure context rendering the one-click composer attach text, and the run ledger that answers a replayed idempotency key ("Pipeline resumable after browser restart"). `@vexel/protocol` adds `patch.pipeline.run` (patch text + preset + verify names + failure gate, exec-gated) and `patch.pipeline.status`; `@vexel/companion` executes the plan — every write lands through the M17 pipeline (guard → policy → journal), the format step rides the M57 formatter service (unavailable = skip with the install hint, syntax error = failed gate), verify steps run through the M76 planner/engine with the M18 outbound scan on captured output, a failed gate undoes every applied write LIFO (byte-exact, created files removed), step events stream over the M70 broker as `patch.pipeline.step`, and the run is audited (`pipeline:<preset>`) with the ledger answering replays. The extension ships the step-timing model and panel surface for the run report.
