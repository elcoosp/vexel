# ADR 0122 — The shared worker pool: one warm worker per executor, the pool owns lifecycle and audit

- **Status:** Accepted (M179)
- **Date:** 2026-12-15
- **Milestones:** [M179](../../milestones/M179.md) — Performance III: worker offloading and scheduling
- **Deciders:** agent execution per ROADMAP §4.1

## Context

M179 asks for a "Worker pool with typed RPC and transferables" with
"Priority scheduling and cancellation propagation" and "Fallbacks when
Workers are unavailable", so main-thread jank during streaming (the plan's
"most visible quality issue") gets a structural fix. The codebase already
runs five workers (M36 fuzzy, M42 token, M52 highlight, M106 embeddings,
the M105 AI engine), each with its own manager duplicating the same
lifecycle discipline: lazy spawn, keep-warm idle termination, fail-closed
main-thread fallbacks, request-id reply matching.

## Decision

1. **One pool, per-executor protocols.** The pool
   (`features/worker-pool.ts`) owns LIFECYCLE, SCHEDULING and AUDIT; it
   never reshapes messages. Each executor keeps its typed request/reply
   protocol (the M42 `TokenWorkerRequest` flows through unreshaped) and
   routes replies through its own `completes`/`decode` pair — the pool
   never guesses a second schema. ONE in-flight task per executor
   preserves message ordering for streaming protocols (countChunk …
   flush).
2. **The M10 lane language.** Priorities reuse the observer-hub
   vocabulary (`user-visible` > `idle` > `lazy`) so the codebase keeps one
   lane grammar instead of inventing a second.
3. **Cancellation is structural, not a wire protocol.** An aborted signal
   rejects queued tasks before dispatch and marks in-flight tasks so their
   late reply is dropped and the caller's promise rejects with the named
   `POOL_CANCELLED` code — the same late-answer-dropping discipline the
   M42 service already pins. No worker-side cancel message exists (a
   protocol the current worker bodies do not speak); cooperative cancel
   can be added per-executor later without a pool change.
4. **Fail-closed fallbacks everywhere.** A null factory (Workers
   unavailable) or a worker error settles queued and in-flight tasks
   through the caller's main-thread fallback; dispose settles pending
   tasks through the fallback too (the M42 contract: "never hang, never
   guess a second opinion"). Only calls AFTER dispose reject with the
   named `POOL_DISPOSED` code.
5. **The shared pool is a boot-registered module slot** (the M177
   ledger-slot precedent): boot creates ONE pool over the executor
   factory table and stages the token executor's warm-up through the M177
   idle stager ("Worker startup amortized" — the first large count pays
   dispatch, never the Worker cold start). Features route through
   `getSharedWorkerPool()`; an explicit injection or a legacy `spawn`
   dep builds a dedicated pool for tests and standalone use.
6. **The audit ledger is the M177 shape.** Every settled task records
   queued/dispatch/total ms + outcome through an injected sink, and
   `evaluatePoolRecords` turns the records into the AC-named verdict —
   the same evaluator shared between the unit suite and the M27 page
   scenario. The pool's own main-thread dispatch slice is budgeted at
   1 ms p95 (perf-budgets `worker-pool-dispatch`); the long-task line
   (16 ms) is the AC 2 pin.

## Consequences

- The M42 token service routes through the shared pool with its public
  API unchanged (existing injectors keep working); the remaining worker
  managers (fuzzy, highlight, embeddings, AI engine) can migrate one at a
  time — the seam exists, each migration is its own small PR.
- Worker startup is amortized page-wide and visible in `pool.stats()`
  (N tasks on one executor answer `spawned === 1`).
- The M179 measured half (INP p95 in real streaming scenarios) rides the
  existing M27 page-scenario runner; the structural half — a dispatch
  cost that is noise against the INP budget — is pinned here and in
  `perf-budgets.json`.
