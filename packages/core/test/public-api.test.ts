/**
 * M146 (milestones/M146.md) — "Public API and CLI automation".
 *
 * Acceptance criteria pinned (quoted verbatim from the milestone):
 *   - "Scripts cannot trigger sending." — the automation vocabulary has
 *     NO send method (structurally), every send-like method name is
 *     refused by name, and the M96 guardrails stay the ONLY send gate.
 *   - "Unknown callers are rejected." — the caller allowlist grammar and
 *     the permission plan refuse unknown/malformed extension IDs before
 *     any action plan runs.
 *   - "CLI covers documented flows E2E." — pinned by the companion
 *     integration test over a live daemon socket
 *     (packages/companion/test/automation.unit.test.ts).
 *
 * Test plan pinned: "Security: caller spoofing." (grammar + allowlist
 * + consent) / "Rate-limit tests." (the per-caller sliding window).
 */
import { describe, expect, it } from 'vitest'
import {
  AUTOMATION_API_LIMITS,
  AUTOMATION_METHODS,
  AutomationRateLimiter,
  automationAuditTarget,
  parseAutomationAllowlist,
  parseAutomationParams,
  planAutomationCli,
  planCallerConsent,
  planExternalCaller,
  resolveAutomationMethod,
  type AutomationMethod,
} from '../src/public-api.ts'

const CALLER = 'abcdefghijklmnopabcdefghijklmnop'
const OTHER = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

describe('M146 — the automation method vocabulary', () => {
  it('exposes exactly open, attach, insert — no send anywhere', () => {
    expect(AUTOMATION_METHODS).toEqual([
      'automation.open',
      'automation.attach',
      'automation.insert',
    ])
    expect(AUTOMATION_METHODS.some((m) => m.toLowerCase().includes('send'))).toBe(false)
  })

  it('ACCEPTANCE: scripts cannot trigger sending — every send-like name is refused', () => {
    for (const hostile of [
      'automation.send',
      'send',
      'composer.send',
      'automation.submit',
      'automation.press-enter',
      'automation.SEND',
    ]) {
      const verdict = resolveAutomationMethod(hostile)
      expect(verdict.ok).toBe(false)
      if (!verdict.ok) expect(verdict.reason).toBe('send-refused')
    }
  })

  it('unknown methods are refused with the named reason', () => {
    const verdict = resolveAutomationMethod('automation.inject')
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.reason).toBe('unknown-method')
    expect(resolveAutomationMethod('').ok).toBe(false)
  })

  it('the three documented verbs resolve', () => {
    for (const method of AUTOMATION_METHODS) {
      expect(resolveAutomationMethod(method)).toEqual({
        ok: true,
        method: method as AutomationMethod,
      })
    }
  })
})

describe('M146 — the per-method params parse fail-closed', () => {
  it('open takes an optional thread id or url, never both malformed', () => {
    expect(parseAutomationParams('automation.open', {})).toEqual({ ok: true, params: {} })
    expect(parseAutomationParams('automation.open', { threadId: 't-1' }).ok).toBe(true)
    expect(parseAutomationParams('automation.open', { url: 'https://x/y' }).ok).toBe(true)
    expect(parseAutomationParams('automation.open', { threadId: 4 }).ok).toBe(false)
    expect(parseAutomationParams('automation.open', { url: 'javascript:alert(1)' }).ok).toBe(false)
    expect(parseAutomationParams('automation.open', { extra: true }).ok).toBe(false)
  })

  it('attach takes 1..16 workspace-relative paths with an optional note', () => {
    const ok = parseAutomationParams('automation.attach', { paths: ['logs/run.txt'] })
    expect(ok.ok).toBe(true)
    expect(parseAutomationParams('automation.attach', { paths: [] }).ok).toBe(false)
    expect(parseAutomationParams('automation.attach', { paths: ['/abs/path'] }).ok).toBe(false)
    expect(parseAutomationParams('automation.attach', { paths: ['../escape'] }).ok).toBe(false)
    expect(parseAutomationParams('automation.attach', { paths: Array(17).fill('a.txt') }).ok).toBe(
      false
    )
  })

  it('insert takes bounded text (or a file ref) and never a send flag', () => {
    expect(parseAutomationParams('automation.insert', { text: 'hello' }).ok).toBe(true)
    expect(parseAutomationParams('automation.insert', { text: '' }).ok).toBe(false)
    expect(
      parseAutomationParams('automation.insert', {
        text: 'x'.repeat(AUTOMATION_API_LIMITS.maxInsertChars + 1),
      }).ok
    ).toBe(false)
    expect(parseAutomationParams('automation.insert', { fileRef: 'notes.md' }).ok).toBe(true)
    expect(parseAutomationParams('automation.insert', { send: true }).ok).toBe(false)
    expect(parseAutomationParams('automation.insert', {}).ok).toBe(false)
  })
})

describe('M146 — caller allowlist and the permission plan', () => {
  it('the allowlist parses only Chrome extension IDs (a-p, 32 chars)', () => {
    const parsed = parseAutomationAllowlist([CALLER])
    expect(parsed.ok).toBe(true)
    expect(parseAutomationAllowlist(['nope']).ok).toBe(false)
    expect(parseAutomationAllowlist([CALLER + 'q']).ok).toBe(false)
    expect(parseAutomationAllowlist(Array(65).fill(CALLER)).ok).toBe(false)
  })

  it('ACCEPTANCE: unknown callers are rejected — spoofed/malformed/unlisted IDs never act', () => {
    for (const caller of ['', 'short', 'qrstuvwxyzabcdefghijklmnop', CALLER]) {
      const plan = planExternalCaller({ callerId: caller, allowlist: [], consented: [] })
      expect(plan.ok).toBe(false)
      if (!plan.ok) {
        expect(plan.reason).toBe('UNKNOWN_CALLER')
        expect(plan.prompt).toBeUndefined()
      }
    }
  })

  it('an allowlisted but unconsented caller gets the permission prompt plan', () => {
    const plan = planExternalCaller({
      callerId: CALLER,
      allowlist: [CALLER],
      consented: [],
    })
    expect(plan.ok).toBe(false)
    if (!plan.ok) {
      expect(plan.reason).toBe('PERMISSION_REQUIRED')
      expect(plan.prompt?.callerId).toBe(CALLER)
      expect(plan.prompt?.text).toContain(CALLER)
      expect(plan.prompt?.text.toLowerCase()).toContain('never send')
    }
  })

  it('an allowlisted, consented caller plans actions', () => {
    const plan = planExternalCaller({ callerId: CALLER, allowlist: [CALLER], consented: [CALLER] })
    expect(plan.ok).toBe(true)
  })

  it('ACCEPTANCE (consent ceremony): authorize records the caller; revoke removes it', () => {
    const grant = planCallerConsent({
      action: 'authorize',
      callerId: CALLER,
      consented: [],
    })
    expect(grant.ok).toBe(true)
    const revoke = planCallerConsent({
      action: 'revoke',
      callerId: CALLER,
      consented: [CALLER],
    })
    expect(revoke.ok).toBe(true)
    const authorizeUnknown = planCallerConsent({
      action: 'authorize',
      callerId: 'nope',
      consented: [],
    })
    expect(authorizeUnknown.ok).toBe(false)
    const revokeUnconsented = planCallerConsent({
      action: 'revoke',
      callerId: OTHER,
      consented: [],
    })
    expect(revokeUnconsented.ok).toBe(false)
  })
})

describe('M146 — the per-caller rate limit (sliding window)', () => {
  it('allows the cap then refuses with the retry hint', () => {
    const limiter = new AutomationRateLimiter()
    const caller = CALLER
    let refused: { retryAfterMs: number } | null = null
    for (let i = 0; i < AUTOMATION_API_LIMITS.maxCallsPerMinute; i++) {
      const verdict = limiter.trySpend(caller, 1_000 + i)
      expect(verdict.ok).toBe(true)
    }
    const over = limiter.trySpend(caller, 1_000 + AUTOMATION_API_LIMITS.maxCallsPerMinute)
    if (!over.ok) refused = { retryAfterMs: over.retryAfterMs }
    expect(refused).not.toBeNull()
    expect(refused?.retryAfterMs).toBeGreaterThan(0)
  })

  it('the window slides — old calls expire and budget returns', () => {
    const limiter = new AutomationRateLimiter()
    const caller = CALLER
    for (let i = 0; i < AUTOMATION_API_LIMITS.maxCallsPerMinute; i++) {
      limiter.trySpend(caller, 1_000 + i)
    }
    expect(limiter.trySpend(caller, 1_100).ok).toBe(false)
    // After a full window the oldest timestamps age out.
    expect(limiter.trySpend(caller, 1_000 + AUTOMATION_API_LIMITS.windowMs + 1).ok).toBe(true)
  })

  it('limits are per caller — one caller never consumes another’s budget', () => {
    const limiter = new AutomationRateLimiter()
    for (let i = 0; i < AUTOMATION_API_LIMITS.maxCallsPerMinute; i++) {
      limiter.trySpend('a'.repeat(32), 1_000)
    }
    expect(limiter.trySpend('a'.repeat(32), 1_001).ok).toBe(false)
    expect(limiter.trySpend(CALLER, 1_001).ok).toBe(true)
  })
})

describe('M146 — the CLI plan (vexel attach|insert|open|pack)', () => {
  it('attach: workspace-relative file paths ride automation.attach', () => {
    const plan = planAutomationCli(['attach', 'logs/run.txt', 'notes.md'])
    expect(plan.ok).toBe(true)
    if (plan.ok) {
      expect(plan.call).toEqual({
        method: 'automation.attach',
        params: { paths: ['logs/run.txt', 'notes.md'] },
      })
    }
  })

  it('insert: --text and --file map to the insert params; neither is a send', () => {
    const byText = planAutomationCli(['insert', '--text', 'please review'])
    expect(byText.ok).toBe(true)
    if (byText.ok)
      expect(byText.call).toEqual({
        method: 'automation.insert',
        params: { text: 'please review' },
      })
    const byFile = planAutomationCli(['insert', '--file', 'prompt.md'])
    expect(byFile.ok).toBe(true)
    if (byFile.ok)
      expect(byFile.call).toEqual({ method: 'automation.insert', params: { fileRef: 'prompt.md' } })
    expect(planAutomationCli(['insert']).ok).toBe(false)
    expect(planAutomationCli(['insert', '--send']).ok).toBe(false)
  })

  it('open: --thread or --url', () => {
    const byThread = planAutomationCli(['open', '--thread', 't-9'])
    expect(byThread.ok).toBe(true)
    if (byThread.ok)
      expect(byThread.call).toEqual({ method: 'automation.open', params: { threadId: 't-9' } })
    expect(planAutomationCli(['open']).ok).toBe(false)
  })

  it('pack: packs a workspace dir then attaches the archive (a two-step plan)', () => {
    const plan = planAutomationCli(['pack', 'reports'])
    expect(plan.ok).toBe(true)
    if (plan.ok) {
      expect(plan.call).toEqual({ method: 'fs.pack', params: { path: 'reports' } })
      expect(plan.followUp).toEqual({
        method: 'automation.attach',
        params: { paths: ['reports'], note: 'packed archive' },
      })
    }
  })

  it('unknown verbs and missing args answer named usage errors', () => {
    const bad = planAutomationCli(['send', 'everything'])
    expect(bad.ok).toBe(false)
    if (!bad.ok) {
      expect(bad.error).toContain('unknown verb')
      expect(bad.usage.toLowerCase()).toContain('no send')
    }
    expect(planAutomationCli([]).ok).toBe(false)
  })
})

describe('M146 — audit targets for the automation methods', () => {
  it('every automation method names its audit target', () => {
    expect(automationAuditTarget('automation.open', {})).toBe('session')
    expect(automationAuditTarget('automation.attach', { paths: ['a', 'b'] })).toBe('attachment:2')
    expect(automationAuditTarget('automation.insert', {})).toBe('composer')
    expect(automationAuditTarget('automation.authorize', { callerId: CALLER })).toBe(
      'caller:' + CALLER
    )
    expect(automationAuditTarget('automation.send', {})).toBeNull()
    expect(automationAuditTarget('fs.read', { path: 'x' })).toBeNull()
  })
})
