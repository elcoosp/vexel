/**
 * M146 (milestones/M146.md) — the extension-side automation surfaces.
 *
 * The external messaging gate pins (quoted from the milestone):
 *   - "Externally connectable messaging restricted to allowlisted
 *     extension IDs with permission prompt." — the handler answers
 *     PERMISSION_REQUIRED with the consent copy for an allowlisted but
 *     unconsented caller, and UNKNOWN_CALLER for everything else.
 *   - "No send command (guardrails M96)." — the handler refuses
 *     send-shaped methods with the named SEND_REFUSED code.
 *   - "Rate limits and auditing." — the per-caller sliding window and
 *     the audit entries ride the handler.
 *   - "Security: caller spoofing." — a malformed sender id is an unknown
 *     caller before anything else runs.
 *
 * The executor pins the CLI session flow the daemon serves: poll → claim
 * → execute in the AI Mode tab → report through automation.result.
 */
import { describe, expect, it } from 'vitest'
import {
  createExternalApiHandler,
  type CallerState,
  type ExternalApiAnswer,
} from '../../src/background/external-api.ts'
import {
  automationTabMessage,
  createAutomationExecutor,
} from '../../src/background/automation-executor.ts'

const CALLER = 'abcdefghijklmnopabcdefghijklmnop'
const SPOOF = 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'

function makeDeps(
  overrides: {
    state?: CallerState
    execute?: (action: { method: string; params: Record<string, unknown> }) => {
      ok: boolean
      detail?: string
    }
  } = {}
) {
  const audits: { action: string; target: string | null; outcome: string; detail?: string }[] = []
  const deps = {
    callers: async () => overrides.state ?? { allowlist: [CALLER], consented: [CALLER] },
    execute:
      overrides.execute ??
      (() => ({ ok: true, detail: 'done' }) as { ok: boolean; detail?: string }),
    audit: (entry: {
      action: string
      target: string | null
      outcome: 'ok' | 'denied'
      detail?: string
    }) => audits.push({ ...entry }),
  }
  return { deps, audits }
}

function msg(method: string, params?: unknown): unknown {
  return { vexel: 'automation', method, params }
}

describe('M146 — the externally-connectable gate', () => {
  it('non-automation envelopes are refused before any caller check', async () => {
    const { deps } = makeDeps()
    const handler = createExternalApiHandler(deps)
    const answer: ExternalApiAnswer = await handler({ hello: 1 }, { id: CALLER })
    expect(answer.ok).toBe(false)
    if (!answer.ok) expect(answer.code).toBe('BAD_ENVELOPE')
  })

  it('ACCEPTANCE: unknown callers are rejected — spoofed, unlisted, malformed ids', async () => {
    const { deps, audits } = makeDeps({ state: { allowlist: [CALLER], consented: [CALLER] } })
    const handler = createExternalApiHandler(deps)
    for (const sender of [{ id: SPOOF }, { id: 'short' }, {}]) {
      const answer = await handler(msg('automation.insert', { text: 'x' }), sender)
      expect(answer.ok).toBe(false)
      if (!answer.ok) {
        expect(answer.code).toBe('UNKNOWN_CALLER')
        expect(answer.prompt).toBeUndefined()
      }
    }
    expect(audits.length).toBe(3)
    expect(audits[0]!.outcome).toBe('denied')
  })

  it('an allowlisted but unconsented caller gets the permission prompt copy', async () => {
    const { deps } = makeDeps({ state: { allowlist: [CALLER], consented: [] } })
    const handler = createExternalApiHandler(deps)
    const answer = await handler(msg('automation.insert', { text: 'x' }), { id: CALLER })
    expect(answer.ok).toBe(false)
    if (!answer.ok) {
      expect(answer.code).toBe('PERMISSION_REQUIRED')
      expect(answer.prompt?.callerId).toBe(CALLER)
      expect(answer.prompt?.text.toLowerCase()).toContain('never send')
    }
  })

  it('ACCEPTANCE: scripts cannot trigger sending — send-shaped methods get SEND_REFUSED', async () => {
    const { deps, audits } = makeDeps()
    const handler = createExternalApiHandler(deps)
    for (const hostile of ['automation.send', 'composer.send', 'send']) {
      const answer = await handler(msg(hostile), { id: CALLER })
      expect(answer.ok).toBe(false)
      if (!answer.ok) expect(answer.code).toBe('SEND_REFUSED')
    }
    expect(audits.map((a) => a.detail)).toContain('send-refused')
  })

  it('a consented caller executes insert (no send exists to reach)', async () => {
    const executed: { method: string; params: Record<string, unknown> }[] = []
    const { deps } = makeDeps({
      execute: (action) => {
        executed.push(action)
        return { ok: true, detail: 'inserted at caret' }
      },
    })
    const handler = createExternalApiHandler(deps)
    const answer = await handler(msg('automation.insert', { text: 'review this' }), { id: CALLER })
    expect(answer.ok).toBe(true)
    if (answer.ok) expect(answer.detail).toBe('inserted at caret')
    expect(executed).toEqual([{ method: 'automation.insert', params: { text: 'review this' } }])
  })

  it('the per-caller rate limit refuses the burst and audits the denial', async () => {
    const { deps, audits } = makeDeps()
    const handler = createExternalApiHandler(deps)
    let denied = 0
    for (let i = 0; i < 35; i++) {
      const answer = await handler(msg('automation.insert', { text: 'm' + String(i) }), {
        id: CALLER,
      })
      if (!answer.ok && answer.code === 'RATE_LIMITED') {
        denied++
        expect(answer.retryAfterMs).toBeGreaterThan(0)
      }
    }
    expect(denied).toBe(5) // 30/min cap → the last 5 burst calls are refused
    expect(audits.filter((a) => a.detail === 'rate limited').length).toBe(5)
  })

  it('limits are per caller — a second consented caller keeps its own budget', async () => {
    const OTHER = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
    const { deps } = makeDeps({
      state: { allowlist: [CALLER, OTHER], consented: [CALLER, OTHER] },
    })
    const handler = createExternalApiHandler(deps)
    for (let i = 0; i < 30; i++) {
      await handler(msg('automation.insert', { text: 'm' + String(i) }), { id: CALLER })
    }
    const over = await handler(msg('automation.insert', { text: 'over' }), { id: CALLER })
    expect(over.ok).toBe(false)
    const other = await handler(msg('automation.insert', { text: 'fine' }), { id: OTHER })
    expect(other.ok).toBe(true)
  })

  it('bad params are refused with the core reason and audited', async () => {
    const { deps, audits } = makeDeps()
    const handler = createExternalApiHandler(deps)
    const answer = await handler(msg('automation.attach', { paths: ['../escape'] }), { id: CALLER })
    expect(answer.ok).toBe(false)
    if (!answer.ok) expect(answer.code).toBe('BAD_PARAMS')
    expect(audits[audits.length - 1]!.outcome).toBe('denied')
  })
})

describe('M146 — the session-side executor (poll → claim → execute → report)', () => {
  function makeSession(requests: { method: string; value: unknown }[]) {
    const calls: { method: string; params?: unknown }[] = []
    const queue = [...requests]
    const session = {
      async request(method: string, params?: unknown) {
        calls.push({ method, params })
        const next = queue.shift()
        if (next === undefined || next.method !== method) {
          // Default honest answers for the report call.
          if (method === 'automation.result') return { ok: true, value: { ok: true } }
          return { ok: false, error: { message: 'unexpected ' + method } }
        }
        return { ok: true, value: next.value }
      },
    }
    return { session, calls }
  }

  it('claims a pending request, executes in the AI Mode tab and reports', async () => {
    const { session, calls } = makeSession([
      { method: 'automation.pending', value: { requests: [{ id: 'auto-1' }] } },
      {
        method: 'automation.claim',
        value: { request: { id: 'auto-1', method: 'automation.insert', params: { text: 'hi' } } },
      },
    ])
    const sent: unknown[] = []
    const executor = createAutomationExecutor({
      session,
      findTab: async () => ({ id: 7 }),
      sendToTab: (tabId, message) => {
        sent.push({ tabId, message })
        return Promise.resolve({ ok: true, detail: 'inserted at caret' })
      },
    })
    const result = await executor.cycle()
    expect(result).toBe('claimed')
    expect(sent).toHaveLength(1)
    expect(
      automationTabMessage({
        method: 'automation.insert',
        params: { text: 'hi' },
        requestId: 'auto-1',
      })
    ).toMatchObject({
      vexel: 'automation-execute',
      requestId: 'auto-1',
    })
    const report = calls.find((c) => c.method === 'automation.result')
    expect(report?.params).toMatchObject({ id: 'auto-1', ok: true, detail: 'inserted at caret' })
  })

  it('an empty queue is idle; a claim with no AI Mode tab answers E_NO_TAB honestly', async () => {
    const { session, calls } = makeSession([
      { method: 'automation.pending', value: { requests: [{ id: 'auto-2' }] } },
      {
        method: 'automation.claim',
        value: { request: { id: 'auto-2', method: 'automation.open', params: { threadId: 't' } } },
      },
    ])
    const executor = createAutomationExecutor({
      session,
      findTab: async () => null,
      sendToTab: async () => ({}),
    })
    expect(await executor.cycle()).toBe('no-tab')
    const report = calls.find((c) => c.method === 'automation.result')
    expect(report?.params).toMatchObject({ id: 'auto-2', ok: false, code: 'E_NO_TAB' })

    const idle = makeSession([{ method: 'automation.pending', value: { requests: [] } }])
    const idleExecutor = createAutomationExecutor({
      session: idle.session,
      findTab: async () => null,
      sendToTab: async () => ({}),
    })
    expect(await idleExecutor.cycle()).toBe('idle')
  })

  it('the start loop stops cleanly', async () => {
    const { session } = makeSession([])
    let polls = 0
    const executor = createAutomationExecutor({
      session: {
        async request(method: string) {
          if (method === 'automation.pending') polls++
          return { ok: true, value: { requests: [] } }
        },
      },
      findTab: async () => null,
      sendToTab: async () => ({}),
    })
    void session
    const stop = executor.start(10)
    await new Promise((r) => setTimeout(r, 60))
    stop()
    const afterStop = polls
    await new Promise((r) => setTimeout(r, 40))
    expect(polls).toBe(afterStop)
    expect(polls).toBeGreaterThan(0)
  })
})
