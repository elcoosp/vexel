---
'@vexel/extension': minor
---

M179 — Performance III: the shared worker pool. One pool
(features/worker-pool.ts) owns worker lifecycle, lane-ordered scheduling
(the M10 vocabulary: user-visible > idle > lazy), cancellation
propagation (named POOL_CANCELLED / POOL_DISPOSED codes, late replies
dropped) and fail-closed main-thread fallbacks for every executor. Each
executor keeps its typed message protocol (the M42 token protocol flows
through unreshaped); ONE in-flight task per executor preserves ordering
for streaming protocols. Boot registers the shared pool as a module slot
and stages the token executor's warm-up through the M177 idle stager, so
worker startup is amortized page-wide (stats: N tasks on one executor
answer spawned === 1). The M42 token service routes through the pool with
its public API unchanged. Every settled task emits a ledger record
(queued/dispatch/total ms + outcome) evaluated by evaluatePoolRecords —
the "No main-thread task > 16 ms from Vexel during scroll." verdict the
page scenario shares. Bench: pool dispatch round trip 0.007 ms p95,
lane-ordered drain of 10 queued posts 0.009 ms p95 (budget 1 ms).
