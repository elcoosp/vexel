# ADR 0006: per-turn turn-state machine (`adapter.turnState`) with an adaptive quiescence window

| Field          | Value                                        |
| -------------- | -------------------------------------------- |
| Status         | Accepted                                     |
| Date           | 2026-12-05                                   |
| Milestone      | [M9](../../milestones/M9.md)                 |
| Audit findings | BUG-08 (completion of the M0.3 fix)          |

## Context

M0.3 shipped the locale-independent streaming detector (BUG-08): a
MutationObserver-quiescence tracker with a fixed 1500 ms window, consumed by
`code-repair` through `isAnswerStreaming()`. It fixed the premature
finalization but kept three debts the M9 plan calls out:

- There is no per-turn vocabulary: features ask "is the PAGE streaming?",
  not "is THIS turn streaming?" — the seam `adapter.turnState(turn)` and the
  `turn:complete` event (M10's hub, M49's response model and M12 all
  consume) did not exist.
- The window is fixed (1500 ms): streamed chunks arrive every ~100–400 ms,
  so a single window is simultaneously too slow for tight cadences (cards
  finalize late) and too optimistic for stalls (idle flips mid-stream).
- The composer's stop/send affordance — the one structural streaming signal
  the M9 plan names — was unused; the only other signal left in the repo was
  a localized `aria-label` text match in `bindNativeCopyOverride`
  (`copy`/`copier`), silent no-ops in every non-EN/FR locale.

## Decision

1. **`TurnState = 'idle' | 'streaming' | 'complete'`** on the adapter
   contract, with `adapter.turnState(turn)` re-deriving completion from the
   turn root's anchors (never trusting a cached flag) and
   `adapter.onTurnComplete(cb)` delivering the `turn:complete` event once
   per transition into `complete` (a re-stamped turn fires again).
2. **Priority order — completion anchors are authoritative.**
   `data-complete="true"` or the following-response marker decides
   `complete` regardless of mutation activity; the adaptive quiescence
   window is the temporal signal; the composer affordance is structural
   corroboration. A false `streaming` only delays finalization — safe by
   construction (the M0.3 principle).
3. **Adaptive window (250–600 ms)** in `features/stream-state.ts`:
   `window = clamp(2 × median inter-mutation gap of the last 8 batches,
   250, 600)`, ceiling until cadence is learned. An explicit `quiesceMs`
   (tests, callers with their own budget) pins the window and disables
   adaptation — the M0.3 contract stays available unchanged.
4. **Affordance by role and position, never text**: the plate's action
   buttons (`button, [role="button"]`, generic semantics in the selector
   table). The idle shape hosts exactly one (send); the streaming shape
   hosts the transient stop control too (count > 1). Modeled from the M9
   corpus states and verified every 6 h by the M8 canary via the new
   optional `turnStates` sidecar field (`streaming-affordance`,
   `stopped-by-user-*` fixtures); drift degrades to quiescence-only
   classification instead of mis-detecting.
5. **Decision log at debug level** (scope `adapter.turn-state`): every
   evaluation records `{state, reason, affordance, windowMs}` through the
   M5 logger, so false positives are diagnosable from the diagnostics
   bundle.
6. **The last text match goes**: `bindNativeCopyOverride` now listens on
   the card's `copy` event — a collapsed selection (the card's copy
   control, Ctrl+C) is replaced with the repaired code, a real text
   selection passes through. Locale-neutral by construction; pinned by the
   `no-text-label-match` guard (the M9 lint test).

## Consequences

- `isStreaming()` becomes a derived page-level convenience (quiescence OR
  stop affordance); `code-repair` finalizes on
  `turnState(turn) !== 'streaming'` plus its explicit completion rule.
- Benchmarked: single decision 0.02 ms p95, full 30-turn sweep 0.20 ms p95
  (budgets 0.5 / 4 ms) on the M9 bench.
- Network idle as a fourth signal arrives with the M10 observer hub (M9
  depends only on M7; the hub does not exist yet) — the state machine takes
  it as an input then, without a contract change.
