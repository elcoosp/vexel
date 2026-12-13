/**
 * automation-guardrails — the M96 extension seam over the core decision
 * table (no DOM, node-safe for the bench).
 *
 * M96 (milestones/M96.md): "Technical enforcement: send actions require
 * recent trusted user gesture; max rate per minute." / "Kill switch to
 * disable automation globally."
 *
 * What lives here (the pure tables stay in @vexel/core):
 *   - THE gesture ledger for the content-script world. `noteGesture`
 *     accepts only trusted events (`isTrusted === true` — a synthetic or
 *     page-world-dispatched event never counts as a human action) and
 *     `noteUserIntent` records the intent of a handler that only our own
 *     overlay UI can invoke (the isolated world is the trust boundary).
 *   - THE two verdict seams: `planComposerSend` (every composer submit
 *     Vexel ever performs must consult it — today no send path exists by
 *     design, the M95 "never auto-sends" posture, and the unit suite
 *     pins that an automated send attempt is BLOCKED without a fresh
 *     human gesture) and `planHostMutation` (the automated host-control
 *     clicks Vexel does make today — the M41 attachment-chip remove —
 *     consult it before the adapter clicks).
 *   - THE global kill switch read: `settings.automation.enabled` (the
 *     M6-style kill switch, default ON — this is a kill switch, not an
 *     opt-in). Flipping it off denies sends AND host mutations whatever
 *     the gesture ledger holds ("Global kill switch works.").
 *
 * The policy prose (human-initiated actions only, no auto-send loops, no
 * scraping at scale, rate limits, the store-policy review) lives in
 * docs/security/automation-policy.md; this module is its enforcement.
 */
import {
  createAutomationGuardrails,
  type AutomationDecision,
  type AutomationLedgerSnapshot,
} from '@vexel/core'
import { getSettingsSnapshot } from '../settings/store'

/** The one ledger per content-script world (module singleton). */
const ledger = createAutomationGuardrails()

/**
 * The kill-switch read (inverted settings boolean). Overridable for
 * tests; the default reads the live M4 settings snapshot — "never
 * throws" (the store answers defaults before init).
 */
let killSwitchProvider: () => boolean = () => getSettingsSnapshot().automation.enabled !== true

/** Replace the kill-switch read (tests and non-extension hosts); null restores. */
export function setAutomationKillSwitchProvider(provider: (() => boolean) | null): void {
  killSwitchProvider = provider ?? (() => getSettingsSnapshot().automation.enabled !== true)
}

/**
 * Record a trusted user gesture. Only `isTrusted === true` events count:
 * a page-world `dispatchEvent` or our own synthetic clicks are never a
 * human action ("trusted user gesture").
 */
export function noteAutomationGesture(ev: { isTrusted?: boolean }, now?: number): void {
  if (ev.isTrusted !== true) return
  ledger.noteGesture(now ?? Date.now())
}

/**
 * Record the intent of one of our own UI handlers. The handler runs only
 * when the user acted on Vexel's isolated-world overlay, so the call is
 * the human-initiated evidence the M96 policy requires.
 */
export function noteAutomationUserIntent(now?: number): void {
  ledger.noteGesture(now ?? Date.now())
}

/** Record one automated send (call only AFTER planComposerSend allowed). */
export function noteAutomationSend(now?: number): void {
  ledger.noteSend(now ?? Date.now())
}

/**
 * The composer-send verdict — the seam ANY submit path must consult.
 * Fail-closed: kill switch, then gesture freshness, then the per-minute
 * rate.
 */
export function planComposerSend(now?: number): AutomationDecision {
  if (killSwitchProvider()) {
    ledger.setKillSwitch(true)
  } else {
    ledger.setKillSwitch(false)
  }
  return ledger.planSend(now ?? Date.now())
}

/**
 * The host-mutation verdict — the seam the automated host-control clicks
 * consult (the M41 chip remove). Kill switch + gesture freshness; the
 * send rate is not spent on mutations.
 */
export function planHostMutation(now?: number): AutomationDecision {
  if (killSwitchProvider()) {
    ledger.setKillSwitch(true)
  } else {
    ledger.setKillSwitch(false)
  }
  return ledger.planMutation(now ?? Date.now())
}

/** The ledger state (diagnostics, tests). */
export function automationGateSnapshot(): AutomationLedgerSnapshot {
  return ledger.snapshot()
}

/** Reset the singleton (tests). */
export function resetAutomationGateForTests(): void {
  setAutomationKillSwitchProvider(null)
  ledger.reset()
}
