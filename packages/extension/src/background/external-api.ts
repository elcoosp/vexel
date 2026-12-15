/**
 * background/external-api — the M146 externally-connectable messaging
 * surface.
 *
 *   M146 (milestones/M146.md): "Externally connectable messaging
 *   restricted to allowlisted extension IDs with permission prompt." /
 *   "No send command (guardrails M96)." / "Rate limits and auditing."
 *
 * `chrome.runtime.onMessageExternal` fires only for senders the manifest
 * admits (the `externally_connectable.ids` build-time fence); THIS module
 * is the inner fence: every sender rides the core decision tables —
 * planExternalCaller (the extension-ID grammar, the companion-owned
 * allowlist and consent records — "Unknown callers are rejected."),
 * the per-caller sliding-window rate limit, the send guardrail
 * (resolveAutomationMethod — "Scripts cannot trigger sending.") and the
 * fail-closed params parse. An allowlisted but unconsented caller gets
 * the PERMISSION_REQUIRED answer with the consent copy (the operator
 * authorizes via `vexel callers authorize <extension-id>`).
 *
 * The module is chrome-agnostic by injection (the doctor/policy-port
 * discipline): tests drive the handler with fake senders, caller
 * sources and executors; background.ts binds the real ones.
 */
import {
  AUTOMATION_METHODS,
  AutomationRateLimiter,
  automationAuditTarget,
  parseAutomationParams,
  planExternalCaller,
  resolveAutomationMethod,
  type AutomationMethod,
} from '@vexel/core'

/** The message envelope an external caller must send. */
export interface ExternalAutomationMessage {
  vexel: 'automation'
  method: string
  params?: unknown
}

export interface CallerState {
  allowlist: readonly string[]
  consented: readonly string[]
}

export interface ExternalApiDeps {
  /** The caller state (production: the companion `automation.callers`). */
  callers: () => Promise<CallerState>
  /** Execute the action in the page (production: the AI Mode tab). */
  execute(action: { method: AutomationMethod; params: Record<string, unknown> }): Promise<{
    ok: boolean
    detail?: string
  }>
  /** Append one audit entry (production: the companion audit chain). */
  audit?: (entry: {
    action: string
    target: string | null
    outcome: 'ok' | 'denied'
    detail?: string
  }) => void
  limiter?: AutomationRateLimiter
  now?: () => number
}

export type ExternalApiAnswer =
  | { ok: true; detail?: string }
  | {
      ok: false
      code:
        | 'BAD_ENVELOPE'
        | 'UNKNOWN_CALLER'
        | 'PERMISSION_REQUIRED'
        | 'SEND_REFUSED'
        | 'BAD_PARAMS'
        | 'RATE_LIMITED'
        | 'FAILED'
      message: string
      prompt?: { callerId: string; text: string }
      retryAfterMs?: number
    }

function isAutomationEnvelope(value: unknown): value is ExternalAutomationMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>)['vexel'] === 'automation' &&
    typeof (value as Record<string, unknown>)['method'] === 'string'
  )
}

/** Build the handler bound to `chrome.runtime.onMessageExternal`. */
export function createExternalApiHandler(deps: ExternalApiDeps) {
  const limiter = deps.limiter ?? new AutomationRateLimiter()
  const now = deps.now ?? (() => Date.now())

  return async function handleExternalMessage(
    message: unknown,
    sender: { id?: string }
  ): Promise<ExternalApiAnswer> {
    if (!isAutomationEnvelope(message)) {
      return {
        ok: false,
        code: 'BAD_ENVELOPE',
        message: 'the message must be { vexel: "automation", method, params }',
      }
    }
    const callerId = typeof sender.id === 'string' ? sender.id : ''
    // The caller decision runs BEFORE anything else ("Unknown callers
    // are rejected.").
    let state: CallerState
    try {
      state = await deps.callers()
    } catch {
      return {
        ok: false,
        code: 'FAILED',
        message: 'the caller state is unavailable — automation is off',
      }
    }
    const plan = planExternalCaller({
      callerId,
      allowlist: state.allowlist,
      consented: state.consented,
    })
    if (!plan.ok) {
      deps.audit?.({
        action: 'external.automation',
        target: callerId === '' ? null : 'caller:' + callerId,
        outcome: 'denied',
        detail: plan.reason,
      })
      if (plan.reason === 'PERMISSION_REQUIRED' && plan.prompt !== undefined) {
        return {
          ok: false,
          code: 'PERMISSION_REQUIRED',
          message: plan.prompt.text,
          prompt: { callerId: plan.prompt.callerId, text: plan.prompt.text },
        }
      }
      return {
        ok: false,
        code: 'UNKNOWN_CALLER',
        message: 'this extension is not an allowed automation caller',
      }
    }
    // The send guardrail: the vocabulary is the gate ("Scripts cannot
    // trigger sending.").
    const verdict = resolveAutomationMethod(message.method)
    if (!verdict.ok) {
      deps.audit?.({
        action: 'external.automation',
        target: 'caller:' + callerId,
        outcome: 'denied',
        detail: verdict.reason,
      })
      if (verdict.reason === 'send-refused') {
        return {
          ok: false,
          code: 'SEND_REFUSED',
          message:
            'the automation API has no send method (M146/M96) — scripts cannot trigger sending',
        }
      }
      return { ok: false, code: 'BAD_ENVELOPE', message: 'unknown method: ' + message.method }
    }
    const parsed = parseAutomationParams(verdict.method, message.params ?? {})
    if (!parsed.ok) {
      deps.audit?.({
        action: 'external.automation',
        target: 'caller:' + callerId,
        outcome: 'denied',
        detail: parsed.reason,
      })
      return { ok: false, code: 'BAD_PARAMS', message: parsed.reason }
    }
    // The per-caller rate limit ("Rate limits").
    const spend = limiter.trySpend(callerId, now())
    if (!spend.ok) {
      deps.audit?.({
        action: 'external.automation',
        target: 'caller:' + callerId,
        outcome: 'denied',
        detail: 'rate limited',
      })
      return {
        ok: false,
        code: 'RATE_LIMITED',
        message: 'automation rate limit exceeded',
        retryAfterMs: spend.retryAfterMs,
      }
    }
    const outcome = await deps.execute({ method: verdict.method, params: parsed.params })
    deps.audit?.({
      action: verdict.method,
      target: automationAuditTarget(verdict.method, parsed.params),
      outcome: outcome.ok ? 'ok' : 'denied',
      detail: outcome.detail,
    })
    return outcome.ok
      ? { ok: true, ...(outcome.detail !== undefined ? { detail: outcome.detail } : {}) }
      : { ok: false, code: 'FAILED', message: outcome.detail ?? 'the automation action failed' }
  }
}

/** The methods the external surface accepts (pinned for docs/tests). */
export const EXTERNAL_API_METHODS = AUTOMATION_METHODS
