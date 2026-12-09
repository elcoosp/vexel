# ADR 0046 — Context budget: a labeled estimate over the M42 estimator, no storage, one assumed-window knob (M124)

- Status: accepted (M124, milestones/M124.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q2 (M124 window); recorded in the repo at the M124 milestone PR

## Context

M124 asks the repository to "Show an approximate view of how much of the conversation the model likely retains, warn on long threads and propose summarize-and-continue." Three decisions shape it: where the token numbers come from at all (the milestone's own risk — "Risk: misleading precision"), where the meter's thresholds live, and how the three warning actions reach real seams without duplicating write paths that already exist (M105 summarize, M41 attachments, the fresh-thread URL).

## Decisions

1. **Every number rides the M42 calibrated estimator — the module adds NO counting of its own, and the uncertainty band IS the estimator's published error bar.** `docs/tokens-calibration.md` pins the M42 bar ("Median error ≤ 8%, p95 ≤ 20% on the corpus"); the pure model exposes `uncertaintyRange` as a ±20% (p95) band and the panel labels every figure "estimated, never measured" with `range lo–hi` — the milestone's mitigation ("labeled estimate, ranges") rendered literally. The model never claims to know the real model retention curve: the assumed window is a USER SETTING (`budget.assumedContextTokens`, default 128k, floor 8 192 — the smallest window the knob can take), and the meter says "assumed window" on the gauge. Attachment tokens ride verbatim (they were counted by the same M42 engine upstream in the M41 ledger) — "Estimate cumulative tokens per turn including attachments." holds without a second estimator.

2. **The meter stores nothing and owns no write path: warnings are pure decision-table rows, dismissal is a session-local id set, and every action delegates to an existing seam.** The pure table fires at the 50/70/90% crossings with stable ids (`threshold-half/warn/high`); a dismissed id never re-fires this session while the next crossing still does — escalation stays visible, the state stays non-intrusive ("Warnings non-intrusive and dismissible."). The actions route exactly where their owners already live: summarize through the M105 `ai.run` seam (the bundled extractive engine is the on-device fallback — the same offline-by-construction discipline as the M110 labels), carry-over copies the compact prompt (pure `buildCarryOverText`) and opens the fresh `udm=50` thread (the M0.3 URL seam; the prompt travels on the clipboard, never in a URL parameter), and trim opens the M41 attachment manager — the ledger and the removal/undo path stay in the manager that owns them. The M125 carry-over store (M124's `Unlocks` row) will replace the clipboard hop; the payload is deliberately the same compact-summary shape that seam will persist.

3. **The rail gets relative bars, the panel gets absolute numbers — both from one pure model, recomputed through a memoized estimator on the observer-driven refresh.** "Per-turn cost bars in the rail." renders each turn's share of the COSTLIEST turn (a relative bar answers "how big is this turn next to the others"; the absolute fraction would push every bar to zero until the thread is nearly full). The absolute numbers (cumulative, fraction, range, warnings) live in the panel where the uncertainty explainer fits. The rail refresh runs on every M10 delivery, so the estimator memoizes per ordinal keyed on input length — a warm refresh re-costs only new or grown turns (measured below), keeping the M60 no-timers discipline at O(new turns) per delivery.

## Measured evidence (Linux, Node 24, `node packages/extension/bench/context-budget.bench.ts`)

| Measurement | Result | Budget |
|---|---|---|
| buildBudgetModel, cold 500-turn soak thread (~2 kB/turn) | 13.66 ms p95 | ≤ 25 ms |
| warm rail refresh (500-turn memo + one new turn) | 0.08 ms p95 | ≤ 1 ms |
| planBudgetWarnings over the built model | 0.02 ms p95 | ≤ 0.25 ms |
| per-turn bars (rail rows) | 0.02 ms p95 | ≤ 0.25 ms |

## Consequences

- NO storage key, NO protocol route and NO inventory change: the meter is a pure projection of the page plus two injected seams (pending-attachment read, manager opener). Rollback is the M6 kill switch `features.budget` (default on), which disposes the feature live like every M121–M123 sibling.
- The estimate's honesty depends on the M42 calibration numbers staying pinned; if `docs/tokens-calibration.md` re-fits (M42's own re-calibration script), `BUDGET_CALIBRATION_P95` must move with it — the unit suite pins the constant to the documented p95 so the two cannot drift apart silently.
- M125 (thread carry-over) can adopt `buildCarryOverText`'s payload as its stored hand-off shape without a breaking change; the panel's clipboard hop becomes the degraded path when the carry-over store lands.
