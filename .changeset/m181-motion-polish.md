---
'@vexel/ui': minor
---

M181 — Motion and micro-interaction polish pass. The documented motion
language lands as data + code (`@vexel/ui/motion-spec`): the interactive
duration band (120–320 ms), the compositor-safe channel rule (opacity/
transform — the 60 fps bar), the six-state review vocabulary (hover,
active, focus, disabled, loading, error), the interruptibility and
reduced-motion fallback requirements, and the audit that proves the
shipped interactions meet it — `MOTION_INTERACTIONS` inventories every
preset-form call site (palette dock, onboarding, code-save, boot notice,
14 interactions) and `auditMotionInteractions`/`motionAuditChecklist` is
the checklist audit, shipped clean. The spec-as-arbiter tune: the release
spring retunes 433 ms → 313 ms (damping 28 → 32, one number, tokens
regenerated, no call-site change). Reduced-motion verification rides the
M31 end-state jump — every declaration maps through
`reducedMotionFallback`, `none` is a violation. Before/after in
docs/motion-audit.md (ADR 0124). Bench: the audit over the shipped
registry 0.016–0.043 ms p95, the checklist build 0.030 ms p95,
the fallback table 0.0006 ms p95 (budgets 0.10/0.10/0.02).
