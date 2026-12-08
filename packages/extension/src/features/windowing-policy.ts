/**
 * M59 (milestones/M59.md) — the windowing policy decision table.
 *
 * Scope task pinned here (quoted verbatim): "Prefer `content-visibility:
 * auto` with accurate `contain-intrinsic-size` from measured heights;
 * only detach DOM as a last resort for ≥ 300 turns." Scope task 5: "opt-
 * out list of selectors for fixed descendants" ("Visual regression for
 * popovers/menus inside turns; `contain: paint` can clip popovers").
 *
 * The pre-M59 pruner (dom-booster) detached children on any thread past
 * keepRecentTurns + 4 — BUG-09/PERF-04 territory: pruned text vanishes
 * from native find-in-page and extraction needed the restore/re-prune
 * dance. The policy makes containment the default and detach the last
 * resort, with the settings-driven aggressiveness the scope asks for
 * ("Settings: aggressiveness and keep-N turns").
 */

/** The aggressiveness setting; values are the detach thresholds. */
export type VirtualizationAggressiveness = 'conservative' | 'balanced' | 'aggressive'

/**
 * Detach thresholds per aggressiveness. 'balanced' pins the plan number:
 * detach only from 300 turns. 'conservative' doubles it (containment only,
 * effectively); 'aggressive' helps low-memory devices.
 */
const DETACH_THRESHOLDS: Record<VirtualizationAggressiveness, number> = {
  conservative: 600,
  balanced: 300,
  aggressive: 120,
}

export function resolveDetachThreshold(aggressiveness: VirtualizationAggressiveness): number {
  return DETACH_THRESHOLDS[aggressiveness]
}

/**
 * The fixed-descendant opt-out list (scope task 5): a turn that hosts one
 * of these surfaces must stay fully visible because `contain` clips
 * paint, so popovers/menus/tooltips anchored inside the turn would be
 * cut off. Stamps come from the @vexel/ui primitives and the M53 toolbar.
 */
export const OPT_OUT_SELECTORS: readonly string[] = [
  '[data-vexel-ui="true"] vx-popover:not([hidden])',
  '[data-vexel-ui="true"] vx-menu:not([hidden])',
  '[data-vexel-ui="true"] vx-dialog[open]',
  '[data-vexel-ui="true"] [data-vx-floating="true"]',
  '.vexel-notify-layer:not([hidden])',
]

/**
 * A turn containing fixed UI stays fully visible; content-visibility for
 * the rest; detach only offscreen turns past the threshold.
 */
export type WindowingAction = 'visible' | 'contain' | 'detach'

export interface WindowingVerdict {
  action: WindowingAction
  /** Why the action won — the diagnostics surface prints this verbatim. */
  reason: string
}

export interface WindowingInput {
  /** Whether the virtualization master switch is on. */
  enabled?: boolean
  turnCount: number
  keepRecentTurns: number
  aggressiveness: VirtualizationAggressiveness
  /** The turn is fully above the viewport (the prune-pass position test). */
  offscreen: boolean
  /** The turn is inside the keep-N recent line (always visible). */
  isRecent?: boolean
  /** The turn hosts a fixed-descendant surface from OPT_OUT_SELECTORS. */
  containsFixedUI?: boolean
}

export function decideWindowing(input: WindowingInput): WindowingVerdict {
  if (input.enabled === false) {
    return { action: 'visible', reason: 'virtualization disabled — every turn stays visible' }
  }
  if (input.isRecent) {
    return { action: 'visible', reason: 'inside the keep-N recent line' }
  }
  if (input.containsFixedUI) {
    return {
      action: 'visible',
      reason: 'fixed descendant (popover opt-out) — containment would clip it',
    }
  }
  const threshold = resolveDetachThreshold(input.aggressiveness)
  if (input.turnCount < threshold) {
    return {
      action: 'contain',
      reason:
        'below detach threshold (' +
        String(input.turnCount) +
        ' < ' +
        String(threshold) +
        ') — content-visibility only; detach is a last resort for 300+ turns',
    }
  }
  if (!input.offscreen) {
    return { action: 'contain', reason: 'on screen — content-visibility only' }
  }
  return {
    action: 'detach',
    reason:
      'last resort: thread of ' +
      String(threshold) +
      '+ turns (' +
      String(input.turnCount) +
      ') and the turn is offscreen past keep-N',
  }
}
