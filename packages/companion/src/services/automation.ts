/**
 * M146 (milestones/M146.md) — the automation service host seam.
 *
 * "CLI commands: `vexel attach`, `vexel insert`, `vexel open`,
 * `vexel pack`." / "Rate limits and auditing."
 *
 * The companion owns the automation pending queue: the CLI (or an
 * external allowlisted caller through the extension) submits an
 * automation request, the extension's executor claims it
 * (`automation.pending` / `automation.claim` — the client→host request
 * direction the M65 protocol already provides; the host never pushes
 * requests) and answers through `automation.result`, which settles the
 * submitter's deferred. A request nobody claims within
 * AUTOMATION_API_LIMITS.pendingTimeoutMs answers the honest TIMEOUT
 * instead of pretending success. Every call rides the core decision
 * tables (public-api.ts) and the M75 audit chain (the methods sit in
 * AUDITED_METHODS).
 *
 * Rate limits: the per-caller sliding window (core AutomationRateLimiter)
 * keyed by the session actor (cli / extension / an external caller id).
 * Consent: the caller allowlist + consent records live in the companion
 * state (automation-caller-store.ts, 0600 — the M74 policy.json
 * discipline) and the extension reads them through `automation.callers`.
 */
import { BridgeError } from '@vexel/bridge/src/v2/errors.ts'
import {
  AUTOMATION_API_LIMITS,
  AutomationRateLimiter,
  automationAuditTarget,
  parseAutomationParams,
  resolveAutomationMethod,
  type AutomationMethod,
} from '@vexel/core'

/** One pending automation request (the executor claims these). */
export interface AutomationPendingRequest {
  id: string
  method: AutomationMethod
  params: Record<string, unknown>
  actor: string
  requestedAt: number
  expiresAt: number
}

export type AutomationOutcome =
  | { ok: true; detail?: string }
  | { ok: false; code: string; detail: string }

export interface AutomationService {
  /** Submit one automation request; resolves when the session answers. */
  submit(input: {
    method: string
    params: unknown
    actor: string
    now: number
  }): Promise<AutomationOutcome>
  /** The pending list (the executor's poll). */
  pending(now: number): AutomationPendingRequest[]
  /** Claim one pending request (id or the oldest); it leaves the queue. */
  claim(input: { id?: string; now: number }): AutomationPendingRequest | null
  /** Settle a claimed request ("automation.result"). */
  resolve(input: { id: string; outcome: AutomationOutcome; now: number }): boolean
  /** Drop expired requests (lazy sweep on every submit/pending). */
  expire(now: number): number
  /** The rate verdict for a caller without spending (diagnostics). */
  pendingCount(): number
}

export interface AutomationServiceOptions {
  limiter?: AutomationRateLimiter
  maxPending?: number
  pendingTimeoutMs?: number
}

let requestSeq = 0

export function createAutomationService(opts: AutomationServiceOptions = {}): AutomationService {
  const limiter = opts.limiter ?? new AutomationRateLimiter()
  const maxPending = opts.maxPending ?? AUTOMATION_API_LIMITS.maxPending
  const timeoutMs = opts.pendingTimeoutMs ?? AUTOMATION_API_LIMITS.pendingTimeoutMs
  const queue: AutomationPendingRequest[] = []
  const waiters = new Map<
    string,
    { resolve: (outcome: AutomationOutcome) => void; timer: ReturnType<typeof setTimeout> }
  >()

  const expire = (now: number): number => {
    let dropped = 0
    for (let i = queue.length - 1; i >= 0; i--) {
      const req = queue[i]!
      if (req.expiresAt <= now) {
        queue.splice(i, 1)
        const waiter = waiters.get(req.id)
        if (waiter) {
          clearTimeout(waiter.timer)
          waiters.delete(req.id)
          waiter.resolve({
            ok: false,
            code: 'E_TIMEOUT',
            detail:
              'no Vexel session claimed the automation request within ' + String(timeoutMs) + ' ms',
          })
        }
        dropped++
      }
    }
    return dropped
  }

  return {
    async submit({ method, params, actor, now }) {
      expire(now)
      // The send guardrail runs before ANY other check ("Scripts cannot
      // trigger sending.").
      const verdict = resolveAutomationMethod(method)
      if (!verdict.ok) {
        throw new BridgeError(
          'E_DENIED',
          verdict.reason === 'send-refused' ? 403 : 400,
          verdict.reason === 'send-refused'
            ? 'the automation API has no send method (M146/M96) — scripts cannot trigger sending'
            : 'unknown automation method: ' + method
        )
      }
      const parsed = parseAutomationParams(verdict.method, params)
      if (!parsed.ok) throw new BridgeError('E_INVALID', 400, parsed.reason)
      // Rate limit per caller (the sliding window; "Rate limits").
      const spend = limiter.trySpend(actor, now)
      if (!spend.ok) {
        // The rate limit is a denial with the retry hint in the detail;
        // the E_* wire vocabulary has no dedicated 429 code.
        throw new BridgeError(
          'E_DENIED',
          429,
          'automation rate limit exceeded — retry in ' + String(spend.retryAfterMs) + ' ms'
        )
      }
      if (queue.length >= maxPending) {
        throw new BridgeError('E_TOO_LARGE', 503, 'automation queue full — retry shortly')
      }
      requestSeq += 1
      const id = 'auto-' + String(requestSeq)
      const request: AutomationPendingRequest = {
        id,
        method: verdict.method,
        params: parsed.params,
        actor,
        requestedAt: now,
        expiresAt: now + timeoutMs,
      }
      queue.push(request)
      const outcome = await new Promise<AutomationOutcome>((resolve) => {
        const timer = setTimeout(() => {
          waiters.delete(id)
          const index = queue.findIndex((r) => r.id === id)
          if (index !== -1) queue.splice(index, 1)
          resolve({
            ok: false,
            code: 'E_TIMEOUT',
            detail:
              'no Vexel session claimed the automation request within ' + String(timeoutMs) + ' ms',
          })
        }, timeoutMs)
        waiters.set(id, { resolve, timer })
      })
      return outcome
    },
    pending(now) {
      expire(now)
      return [...queue]
    },
    claim({ id, now }) {
      expire(now)
      const index =
        id !== undefined
          ? queue.findIndex((r) => r.id === id)
          : queue.findIndex((r) => r.expiresAt > now)
      if (index === -1) return null
      const [claimed] = queue.splice(index, 1)
      return claimed ?? null
    },
    resolve({ id, outcome }) {
      const waiter = waiters.get(id)
      if (!waiter) return false
      clearTimeout(waiter.timer)
      waiters.delete(id)
      waiter.resolve(outcome)
      return true
    },
    expire(now) {
      return expire(now)
    },
    pendingCount() {
      return queue.length
    },
  }
}

/** The audit target for an automation request (the M75 table rides core). */
export function automationRequestTarget(
  method: string,
  params: Record<string, unknown>
): string | null {
  return automationAuditTarget(method, params)
}
