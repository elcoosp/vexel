---
'@vexel/extension': minor
---

M183 — Information architecture: unify surfaces, progressive disclosure.
The options page renders from ONE pure IA registry
(`packages/extension/src/ia/registry.ts`): 8 disclosure groups (× tier
core/advanced/power) cover all 23 schema sections and all 10 tool
sections, and the orphan checks answer both directions against the real
schema + options.html — "No orphaned settings." is a unit test, not a
review promise. The nav rail, the collapsed-behind-aria-expanded advanced
groups and the power-only maintenance group come from the idempotent
`ia/options-ia.ts` mount (safe across every M4 live re-render);
`advanced.powerMode` (default off) rides the M4 schema, flips
`data-power`/`data-density="dense"` and arms the guarded keyboard layer
(`/` search, `[`/`]` groups, Alt+P toggle, Escape clears — editable and
IME-composing targets never fire, the M37 BUG-07 discipline). Deep links
unify through the ONE redirect-aware resolver: `#setting=` (now
redirect-aware — the M10-removed `repair.scanIntervalMs` lands on its
group, reason `removed-in-m10-observer-hub`), new `#group=` and
`#surface=` anchors, unknown anchors are honest no-ops; the popup gains
"Open settings" composed through the same resolver so the entry point
cannot drift from the registry. docs/ia.md is generated from the registry
and docs-match pinned (ADR 0126). The usability sessions (n ≥ 10) stay
the maintainer gate per the milestone protocol. Bench: anchor resolution
over 135 anchors 0.0003 ms p95, the orphan scan 0.0026 ms p95, the
keyboard decision 0.0001 ms p95 (budgets 0.05/0.05/0.01).
