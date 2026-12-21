/**
 * M177 (milestones/M177.md) — the palette first-open marks.
 *
 * AC 2, quoted: "Time to first palette open ≤ 50 ms." The request→ready
 * span rides the boot ledger's module slot (boot/startup-plan.ts): the
 * request fires when the trigger dispatches the open, the ready fires
 * after the machine dispatch + render + focus — the real open interaction
 * cost. The FIRST open is the budgeted one; later opens are no-ops inside
 * the ledger. A satellite module so palette.ts stays under the M34 module
 * budget (< 400 lines); no-ops when the ledger is absent (tests, Node).
 */
import { getActiveStartupLedger } from '../boot/startup-plan'
import { withScrollSpan } from './scroll-main-thread.ts'

/** Bracket one palette open with the ledger's request→ready span. */
export function markPaletteOpenSpan(run: () => void): void {
  const ledger = getActiveStartupLedger()
  ledger?.markPaletteRequested()
  run()
  ledger?.markPaletteReady()
}

/**
 * M179 (milestones/M179.md) — the scroll-path re-render span. AC 2,
 * quoted: "No main-thread task > 16 ms from Vexel during scroll." While
 * the palette is open, the document scroll listener re-renders the dock
 * on the next animation frame; that sync render is one of the scroll-path
 * main-thread seams the M27 runner's scroll-60s gate attributes through
 * the `vexel-scroll:*` measures (features/scroll-main-thread.ts,
 * perf-budgets.json `vexelMainThreadMaxMs`). Satellite-wrapped here too,
 * for the same M34 module-budget reason as the open span.
 */

/** Bracket one open-palette scroll re-render with the scroll span. */
export function markPaletteScrollRenderSpan(run: () => void): void {
  withScrollSpan('palette-scroll-render', run)
}
