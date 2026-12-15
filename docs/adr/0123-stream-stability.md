# ADR 0123 — Streaming stability: measured reservations, frame-coalesced render-ahead, one compensation write

- **Status:** Accepted (M180)
- **Date:** 2026-12-15
- **Milestones:** [M180](../../milestones/M180.md) — Streaming UX: zero layout shift and render-ahead
- **Deciders:** agent execution per ROADMAP §4.1

## Context

M180 asks for repair and enhancements that "land without layout shift or
flicker during streaming, via reserved space and render-ahead", with the
acceptance bar "CLS = 0 attributable to Vexel across fixtures", "no
visible flicker" and "scroll position stable". The dependencies are in
place: the M50 transactional renderer (capture anchors → render →
commit/rollback), the M59 scroll-anchoring math (compensateScroll) and
the M27 page-scenario runner that already measures CLS/INP per scenario
(the stream-5k-tokens budget row carries the float-sum tolerance).

## Decision

1. **Reservations are measurement-driven, never guessed.** A surface
   height enters the module-level cache (`stream-stability.ts`) only from
   a real prior mount: a streaming wave renders many near-identical code
   toolbars, so every mount after the first reserves exactly and releases
   in the same synchronous pass as the insertion (two writes, one layout
   pass). The FIRST mount reserves nothing — an unknown height stays an
   honest no-op instead of a wrong guess, and a zero/negative measurement
   never poisons the cache.
2. **Render-ahead is frame-coalesced double-buffering.** The refined
   virtual-view windows (the streaming tail's worker results) build OFF
   the live tree through the `RenderAheadBuffer` and swap in ONE
   `replaceChildren` on the next frame; a superseded refine drops instead
   of painting twice, `invalidate()` never paints a stale window, and the
   counters (built/committed/dropped/coalesced) are honest. The
   scroll-frame paint stays synchronous — the first-paint contract the
   M52 view already pins.
3. **One compensation write over the M59 math.** The repair commit path
   measures the scroll container before and after the sibling removals
   and compensates ONCE via `compensateScroll` (the reader-below-anchor
   rule inherited unchanged); an unknown anchor or a degenerate
   environment degrades to the plain transaction — never a guessed
   scroll write.
4. **CLS attribution is structural, not measured by hand.** A shift is
   Vexel's when a shifted source sits inside a `data-vexel-ui` wrapper
   (the M0 isolation rule); the pure `evaluateStreamCls` implements the
   standard session-window scoring (1 s gap break, 5 s span, largest
   window wins) over the attributable, non-input entries only. The M27
   runner gained the `vexelCls` and `vexelLongTaskCount` enforcement on
   the stream-5k-tokens row — completing that row's own "enforced from
   M180" note.
5. **The pure core is shared math.** The evaluator and the commit path
   live in one module over injected ports, so the unit suite, the linkedom
   DOM suite and the page scenario evaluate the same code (the M177/M179
   evaluator pattern).

## Consequences

- The M179 pool's audit ledger and the M180 evaluator give the perf lab a
  complete structural story: every shift is attributable, every pool task
  carries its main-thread cost, and the budgets are named per AC.
- The measured halves (frame analysis of recorded timelines, real-browser
  CLS across profiles) stay with the M27 runner and the nightly perf job;
  the structural halves are unit-pinned here.
- Migration surface stays small: three call sites (toolbar mount, repair
  commit, virtual-view refine) — any future Vexel surface (pills, panels)
  reuses the same reservation cache without new machinery.
