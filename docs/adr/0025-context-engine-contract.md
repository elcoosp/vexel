# ADR 0025 — Context engine v1 contract (M42/M43)

- Status: accepted (M43, milestones/M43.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2027 Q4 (M43 window); recorded in the repo at the M42/M43 milestone PR

## Context

Two estimators and a packer drifted apart: the bridge packed folders with
`planFolderPack` (60-file cap, relevance classes from M0's BUG-34 fix), the
extension estimated tokens with the M1 `len/4` stub, and BUG-34's residual
shape (first-N-alphabetical packing) still defined what context the model
saw. M42 requires calibrated token estimates; M43 requires "the single
context engine used by bridge and extension" with ordering, budgets,
truncation and explainability.

## Decision

1. **One engine, two consumers.** `@vexel/core/context-engine.ts` owns
   `ContextPlan → ContextBundle`; the bridge's `POST /v1/context/plan` and
   the extension's fs-host folder pack both call it. `planFolderPack` keeps
   serving the legacy `/pack-folder` wire for the deprecation window.
2. **The estimator is data, not code paths.** M42's `tokens.ts` replaces the
   `estimateTokens` seam in place; calibrated tables live as constants fit
   against the committed gpt2-referenced corpus (docs/tokens-calibration.md).
   No new dependency enters `@vexel/core` (zero-dep rule holds).
3. **The bundle contract is the expensive-to-reverse part** — hence this ADR:
   `ContextBundle` exposes machine-readable reasons (`included[].reason`,
   `skipped[].reason` + detail) and a rendered document whose Skipped /
   Truncated sections are user-visible through the existing pack preview.
   The document keeps the pack's fence conventions (BT4 blocks) so
   downstream surfaces render it unchanged.
4. **Cap discipline is structural.** `ContextIo.read(rel, capBytes)` makes
   the cap the reader's problem too; the planner never requests more than
   `maxFileBytes` and refuses symlinks from `stat` alone (BUG-34 class).
5. **Meter thresholds are settings, not constants.** `context.warnPercent`
   and `context.calibrationPercent` (integers, validator-compatible) feed
   the M41 ledger; the M42 worker seam counts > 200 kB inputs off-thread.

## Consequences

- Bridge and extension plans agree byte-for-byte on the same fixture tree.
- M44 (repo map), M45 (context packs) and M112 (optimizer) consume
  `ContextPlanInput` without new wire shapes; `reason` values are a closed
  union, new values are additive.
- The legacy `/pack-folder` document is unchanged this release; migration to
  the engine's document format happens with the M54/M55 apply pipeline.
