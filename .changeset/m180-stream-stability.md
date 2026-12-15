---
'@vexel/extension': minor
---

M180 — Streaming UX: zero layout shift and render-ahead. The pure
stream-stability core (features/stream-stability.ts): measurement-driven
surface reservations (a streaming wave's code toolbars reserve the height
recorded from a prior mount and release it in the same layout pass — the
first mount honestly reserves nothing), the frame-coalesced
RenderAheadBuffer (refined virtual-view windows build off the live tree
and swap in ONE replaceChildren; superseded builds drop, never paint),
the repair commit path compensating once over the M59 scroll math, and
the session-window CLS evaluator scoring ONLY the Vexel-attributable,
non-input shifts. Wired at three sites: the M53 toolbar mount (reserve →
insert → record → release), the M50 repair commit
(commitRemovalsWithScrollStability), and the M52 virtual view's
service-refine path (paintAhead with honest counters). The M27 page
runner gains the vexelCls + vexelLongTaskCount enforcement on the
stream-5k-tokens row — completing that row's "enforced from M180" note.
Bench: the evaluator over a 300-entry fixture 0.022 ms p95, the
build+commit round 0.011 ms p95 (budgets 0.1 ms).
