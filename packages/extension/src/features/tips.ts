/**
 * M38 (milestones/M38.md) — the contextual-tips controller.
 *
 * M38.md scope line pinned here (quoted verbatim):
 *   "Contextual tips (max 1 per session, dismissible, never in streaming)."
 *
 * Design (mirrors the M33 queue split): PURE core here — no DOM, no i18n,
 * injectable streaming probe — with the pill surface mounted by the
 * onboarding feature chunk (`features/onboarding.ts`). The three M38
 * constraints are decisions of THIS module, not of the surface:
 * - max 1 per session: the first `shown` tip spends the whole session;
 *   every later call is `suppressed-shown` until the page reloads,
 * - never in streaming: `isStreaming` is sampled at call time and a
 *   streaming sample does NOT spend the cap (the tip is deferred, not
 *   lost),
 * - dismissible: `dismiss()` hides the active pill; the session cap
 *   still stands afterwards.
 * Unknown ids are refused (`suppressed-shown`, nothing shown): the tip
 * catalog is the only source of tip content, so a typo can never pop a
 * broken pill.
 */

export type TipId = 'save-code' | 'palette-open' | 'export-thread'

export const TIP_IDS: readonly TipId[] = ['save-code', 'palette-open', 'export-thread']

export type TipDecision = 'shown' | 'suppressed-streaming' | 'suppressed-shown'

export interface TipControllerOptions {
  /** Live streaming probe (the adapter's `isStreaming()`); default never. */
  isStreaming?: () => boolean
}

export interface TipController {
  /**
   * Decide on a tip. `'shown'` makes it the active pill and spends the
   * session; every other outcome leaves the session untouched.
   */
  maybeTip(id: string): TipDecision
  /** Hide the active pill. True when a pill was actually visible. */
  dismiss(): boolean
  /** The active tip id, or null. */
  readonly active: TipId | null
  /** The user dismissed the pill at least once. */
  readonly dismissed: boolean
  /** The session cap is spent (one tip shown on this page load). */
  readonly shownThisSession: boolean
}

export function createTipController(opts?: TipControllerOptions): TipController {
  const KNOWN: ReadonlySet<string> = new Set(TIP_IDS)
  const isStreaming = opts?.isStreaming ?? (() => false)
  let active: TipId | null = null
  let dismissed = false
  let spent = false

  const controller: TipController = {
    maybeTip(id: string): TipDecision {
      if (!KNOWN.has(id) || spent) return 'suppressed-shown'
      if (isStreaming()) return 'suppressed-streaming'
      spent = true
      active = id as TipId
      return 'shown'
    },
    dismiss(): boolean {
      if (active === null) return false
      active = null
      dismissed = true
      return true
    },
    get active(): TipId | null {
      return active
    },
    get dismissed(): boolean {
      return dismissed
    },
    get shownThisSession(): boolean {
      return spent
    },
  }
  return controller
}
