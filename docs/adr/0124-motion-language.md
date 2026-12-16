# ADR 0124 — The motion language: the spec as data, the audit as code

- **Status:** Accepted (M181)
- **Date:** 2026-12-15
- **Milestones:** [M181](../../milestones/M181.md) — Motion and micro-interaction polish pass
- **Deciders:** agent execution per ROADMAP §4.1

## Context

M181 asks for "a systematic polish pass for timing, easing, hover/focus
states, empty states and transitions with a documented motion language",
with the acceptance bar "all interactions meet spec in a checklist audit",
"60 fps on reference hardware" and "reduced-motion verified". The
milestone's own risk line names the failure mode: subjective debates.
The M32 preset token layer (`@vexel/ui/motion`) already owns the six
presets' numbers and the waapi helper already enforces the compositor-only
preset form (layout keyframes throw) and the M31 reduced-motion end-state
jump — what the codebase lacked is the SPEC those numbers answer to and
the audit that proves the shipped interactions meet it.

## Decision

1. **The motion language is data, not prose.** `packages/ui/src/
   motion-spec.ts` pins the interactive duration band (120–320 ms —
   shorter reads as flicker, longer stacks into dead time during
   streaming), the compositor-safe channel rule (opacity/transform only —
   the 60 fps bar, matching the waapi invariant), the six-state review
   vocabulary (hover, active, focus, disabled, loading, error),
   interruptibility and the reduced-motion fallback requirement.
2. **The audit is pure code over a shipped inventory.** `MOTION_INTERACTIONS`
   inventories every preset-form call site (grep `preset: '` over
   `packages/extension/src`: palette/dock.ts, onboarding.ts, code-save.ts,
   boot.ts — 14 interactions); `auditMotionInteractions` returns honest
   violations (duration, channel, interruptibility, state-coverage,
   reduced-motion, duplicate, unknown-preset) and `motionAuditChecklist`
   renders the before/after rows docs/motion-audit.md restates. The
   shipped registry audits clean; the unit suite pins it.
3. **The spec tunes the presets, not the call sites.** The release spring
   settled in 433 ms — outside the band. One number changes (damping
   28 → 32, settle 313 ms, same stiffness/mass, same visual character);
   the tokens regenerate (`--vx-motion-release-duration: 313ms`) and no
   feature code moves. Before/after live in docs/motion-audit.md.
4. **Reduced-motion verification rides the M31 mechanism.** Every
   interaction declares a fallback compatible with the end-state jump
   (`reducedMotionFallback`: `instant` per preset); a `none` declaration
   is a violation. The auditor verifies the declarations; waapi keeps
   being the single enforcement point at runtime — no second motion
   system.
5. **State coverage records the review, not an animation.** Listing a
   state means the pass examined that surface against it; motion for a
   state may be a deliberate no-op (a disabled surface does not move).
   This keeps the checklist honest instead of forcing six animations onto
   every surface.

## Consequences

- New interactions join by declaring a `MotionInteraction` — the audit
  fails CI on an out-of-band duration, a layout channel, a missing
  fallback or an unreviewed state, so the polish pass cannot rot.
- The bench (`packages/ui/bench/motion-spec.bench.ts`) budgets the audit
  path (≤ 0.10 ms p95 over the shipped registry) so the spec can be
  consulted freely; the numbers ride `perf-budgets.json` like every
  milestone-gated path.
- Subjective debates end at the spec: changing a feel means changing the
  spec (a reviewed ADR), not relitigating call sites.
