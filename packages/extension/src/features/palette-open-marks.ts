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

/** Bracket one palette open with the ledger's request→ready span. */
export function markPaletteOpenSpan(run: () => void): void {
  const ledger = getActiveStartupLedger()
  ledger?.markPaletteRequested()
  run()
  ledger?.markPaletteReady()
}
