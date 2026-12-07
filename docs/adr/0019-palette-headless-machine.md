# ADR 0019 — Palette as a headless state machine (M34)

- Status: accepted (M34, milestones/M34.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2027-03 (M34 window); recorded in the repo at the M34 milestone PR

## Context

`initCommandPalette` was a 1.5k-line closure (PAT-01/PAT-07): ~30 mutable
variables, three drifting insert paths, debounces wired to raw `window`
timers, zero unit tests, and async answers landing through detached
`then()` chains (no cancellation — a stale skills.list answer could repaint
newer state). M34 requires a headless, fully unit-tested state machine with
async sources and cancellation, a view on the M30 primitives, and no
behavior change on golden interaction scripts.

## Decision

1. **Reducer + data effects.** `palette/machine.ts` owns ALL menu state
   (mode `skills|refs|files` × status `loading|ready|error`, query, filter,
   selection, install/remove in-flight sets) and emits *effects* (data, no
   functions). `palette/effects.ts` is the only bridge talker and runs the
   M18 outbound gate (`outbound-guard.ts`) + the M23 review dialog. The
   machine stays string-free: toasts are localized in the runner from the
   effect's origin label, so i18n never leaks into the reducer.
2. **States.** The plan lists `closed|skills|files|commands|loading|error`.
   The shipped surface has no `commands` mode (export/copy/tour are header
   actions); the reducer models `open:false` × mode (`skills|refs|files`) ×
   status instead — `refs` is a real mode the plan list omits. Milestone
   document deviation recorded in the PR body per ROADMAP §4.1 rule 8.
3. **Cancellation by epochs, not AbortControllers.** Each provider call
   (`providers.ts`) tags its answer with an epoch; the runner dispatches only
   if the epoch is still current. Debounces (remote 380 ms, browse 90 ms,
   uninstall confirm 3 s) live INSIDE the reducer behind injectable timers
   (`PaletteTimers`), which makes every script deterministic without fake
   async.
4. **One list assembly.** `selection.ts` (`fileItems`, `selectableCount`) is
   the single source of the selectable order — the machine's selection model
   and `rows.ts` share it, removing the closure's three parallel index
   spaces (visibleFileItems / browseEntries / filteredSkills) that ArrowRight
   and Enter could disagree about.
5. **One Inserter.** `inserter.ts` owns the attach-vs-inline decision table
   (paste threshold, code extensions, clipboard fallback, trigger strip);
   skills, refs, packs, git diffs and files all go through it.
6. **Module budget.** Every palette module < 400 lines, enforced by
   `test/unit/palette-module-budget.test.ts`; palette logic ≥ 90% statement
   coverage enforced per-module in `vitest.config.ts`; reducer/row budgets in
   `bench/palette-machine.bench.ts` (dispatch ≤ 0.05 ms p95, 305-row
   buildRows ≤ 0.5 ms p95).

## Consequences

- The trigger matcher (`palette-trigger.ts`), recents persistence
  (`palette-files.ts`) and the review/secrets dialogs stay exactly where
  they were; the wrapper (`palette.ts`, 357 lines) only translates DOM
  events to machine events.
- `state.ts` owns the recents shape locally (the storage facade stays off
  the machine's import chain, so benches and examples run under plain node).
- Adding a mode or source = new event/effect variants + a provider; the
  property test ("never reaches an invalid state under random event
  streams") pins the invariants, and M35 (preview, multi-select, chips)
  extends the same seams.
