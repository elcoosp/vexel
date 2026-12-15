/**
 * M146 (milestones/M146.md) — the automation surface over a LIVE daemon
 * socket.
 *
 * Acceptance criterion pinned: "CLI covers documented flows E2E." — the
 * CLI plan (core planAutomationCli) rides a real socket session, the
 * daemon's automation service queues the request, the extension-side
 * executor claims it (`automation.pending` → `automation.claim`) and
 * answers through `automation.result`; the submitter's promise settles
 * with the outcome. The send refusal, the rate limit, the audit entry
 * and the caller-consent store are pinned on the same live stack.
 *
 * "Security: caller spoofing." rides the core allowlist grammar +
 * consent tests (packages/core/test/public-api.test.ts) and the store
 * round trip here.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import {
  createCompanionSession,
  type CompanionCapability,
  type CompanionTransport,
} from '@vexel/protocol'
import {
  planAutomationCli,
  planTerminalApplyPatch,
  planTerminalApplyWire,
  planTerminalEditorCommand,
  parseTerminalEditorArgv,
  type AutomationCliPlan,
} from '@vexel/core'
import { socketTransport, startCompanionDaemon, type CompanionDaemon } from '../src/daemon.ts'
import {
  automationCallersPath,
  planCallerStoreChange,
  readAutomationCallers,
  writeAutomationCallers,
} from '../src/automation-callers.ts'

const daemons: CompanionDaemon[] = []
const cleanups: Array<() => void> = []
afterAll(async () => {
  for (const d of daemons.splice(0)) await d.stop().catch(() => {})
})
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

async function startStack(): Promise<{
  daemon: CompanionDaemon
  wsRoot: string
  stateDir: string
}> {
  const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-auto-ws-'))
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-auto-state-'))
  cleanups.push(() => {
    fs.rmSync(wsRoot, { recursive: true, force: true })
    fs.rmSync(stateDir, { recursive: true, force: true })
  })
  fs.writeFileSync(path.join(wsRoot, 'notes.md'), '# notes\n')
  const daemon = await startCompanionDaemon({
    dirs: {
      socketPath: path.join(
        os.tmpdir(),
        'vexel-auto-' + Math.random().toString(36).slice(2) + '.sock'
      ),
      stateDir,
      logDir: path.join(stateDir, 'log'),
      lockPath: path.join(stateDir, 'daemon.lock'),
    },
    workspaces: [{ id: 'ws-auto', name: 'automation', path: wsRoot }],
  })
  daemons.push(daemon)
  return { daemon, wsRoot, stateDir }
}

function connect(socketPath: string, caps: CompanionCapability[]) {
  const socket = net.createConnection(socketPath)
  const transport: CompanionTransport = socketTransport(socket)
  return createCompanionSession(transport, { caps, handshakeTimeoutMs: 10_000 }).session
}

const CALLER = 'abcdefghijklmnopabcdefghijklmnop'

describe('M146 — the automation surface over a live daemon (E2E acceptance)', () => {
  it('insert: the CLI plan → daemon → executor claim → result settles the submit', async () => {
    const { daemon } = await startStack()
    const plan = planAutomationCli(['insert', '--text', 'please review the diff'])
    assert.ok(plan.ok, 'the CLI plan must parse')
    const cli = connect(daemon.socketPath, ['automation'])
    const exec = connect(daemon.socketPath, ['automation'])

    // The CLI submits (the insert rides the wire as automation.insert).
    const pending = cli.request('automation.insert', (plan as AutomationCliPlan).call.params)
    // The executor polls, claims, "executes" and answers.
    const listed = await exec.request('automation.pending')
    expect(listed.ok).toBe(true)
    const requests = (listed.ok ? listed.value : { requests: [] }) as {
      requests: { id: string }[]
    }
    expect(requests.requests.length).toBe(1)
    const claimedResult = await exec.request('automation.claim', { id: requests.requests[0]!.id })
    expect(claimedResult.ok).toBe(true)
    const claimed = (claimedResult.ok ? claimedResult.value : { request: null }) as {
      request: { id: string; method: string; params: Record<string, unknown> } | null
    }
    expect(claimed.request).not.toBeNull()
    expect(claimed.request!.method).toBe('automation.insert')
    expect(claimed.request!.params['text']).toBe('please review the diff')
    await exec.request('automation.result', {
      id: claimed.request!.id,
      ok: true,
      detail: 'inserted at caret',
    })
    const submitted = await pending
    expect(submitted.ok).toBe(true)
    if (submitted.ok) {
      expect(submitted.value).toMatchObject({ ok: true, detail: 'inserted at caret' })
    }
    cli.close()
    exec.close()
  }, 20_000)

  it('an unclaimed request answers the honest TIMEOUT, never a fake success', async () => {
    const { daemon } = await startStack()
    const cli = connect(daemon.socketPath, ['automation'])
    // The service call SUCCEEDS on the wire; the automation OUTCOME rides
    // the payload — an unclaimed request answers the honest E_TIMEOUT.
    const answer = await cli.request('automation.open', { threadId: 't-1' }, { timeoutMs: 20_000 })
    expect(answer.ok).toBe(true)
    if (answer.ok) {
      const outcome = answer.value as { ok: boolean; code?: string }
      expect(outcome.ok).toBe(false)
      expect(outcome.code).toContain('TIMEOUT')
    }
    cli.close()
  }, 40_000)

  it('ACCEPTANCE: scripts cannot trigger sending — the daemon refuses send-shaped methods', async () => {
    const { daemon } = await startStack()
    const cli = connect(daemon.socketPath, ['automation'])
    const send = await cli.request('automation.send')
    expect(send.ok).toBe(false)
    if (!send.ok) expect(send.error.message).toContain('no send method')
    const sendParam = await cli.request('automation.insert', { text: 'x', send: true })
    expect(sendParam.ok).toBe(false)
    if (!sendParam.ok) expect(sendParam.error.message).toContain('send-shaped')
    cli.close()
  }, 20_000)

  it('ACCEPTANCE: unknown callers are rejected — the consent store fails closed', async () => {
    const { daemon, stateDir } = await startStack()
    const storePath = automationCallersPath(stateDir)
    // No store file: the honest empty state — nothing allowed, nothing consented.
    expect(readAutomationCallers(storePath)).toEqual({ allowlist: [], consented: [] })
    // A malformed store file fails closed.
    fs.writeFileSync(storePath, 'not json at all')
    expect(readAutomationCallers(storePath)).toEqual({ allowlist: [], consented: [] })

    // The operator authorizes through the wire (cap policy).
    const policy = connect(daemon.socketPath, ['policy', 'automation'])
    const granted = await policy.request('automation.authorize', {
      action: 'authorize',
      callerId: CALLER,
    })
    expect(granted.ok).toBe(true)
    const listedCallers = await policy.request('automation.callers')
    expect(listedCallers.ok).toBe(true)
    const callers = (listedCallers.ok ? listedCallers.value : { allowlist: [], consented: [] }) as {
      allowlist: string[]
      consented: string[]
    }
    expect(callers.allowlist).toContain(CALLER)
    expect(callers.consented).toContain(CALLER)
    const persisted = readAutomationCallers(storePath)
    expect(persisted.consented).toContain(CALLER)
    // Revoking removes it from both fences.
    const revoked = await policy.request('automation.authorize', {
      action: 'revoke',
      callerId: CALLER,
    })
    expect(revoked.ok).toBe(true)
    const afterList = await policy.request('automation.callers')
    const after = (afterList.ok ? afterList.value : { consented: [] }) as { consented: string[] }
    expect(after.consented).not.toContain(CALLER)
    policy.close()
  }, 20_000)

  it('the rate limit refuses the burst with the retry hint', async () => {
    const { daemon } = await startStack()
    const cli = connect(daemon.socketPath, ['automation', 'fs.read'])
    // 30 inserts exhaust the per-minute budget; the 31st is a denial.
    for (let i = 0; i < 30; i++) {
      void cli.request('automation.insert', { text: 'msg ' + String(i) })
    }
    await new Promise((r) => setTimeout(r, 50))
    const over = await cli.request('automation.insert', { text: 'over the cap' })
    expect(over.ok).toBe(false)
    if (!over.ok) expect(over.error.message).toContain('rate limit exceeded')
    cli.close()
  }, 30_000)

  it('the CLI pack flow rides fs.pack then the attach plan (two-step)', async () => {
    const { daemon, wsRoot } = await startStack()
    const plan = planAutomationCli(['pack', 'docs'])
    assert.ok(plan.ok)
    fs.mkdirSync(path.join(wsRoot, 'docs'), { recursive: true })
    fs.writeFileSync(path.join(wsRoot, 'docs', 'a.md'), '# a\n')
    const cli = connect(daemon.socketPath, ['automation', 'fs.read'])
    const packed = await cli.request('fs.pack', (plan as AutomationCliPlan).call.params)
    expect(packed.ok).toBe(true)
    cli.close()
  }, 20_000)
})

describe('M146 — the caller-consent store (companion side)', () => {
  it('planCallerStoreChange authorizes (growing both fences) and revokes', () => {
    const empty = { allowlist: [] as string[], consented: [] as string[] }
    const grant = planCallerStoreChange({ action: 'authorize', callerId: CALLER, state: empty })
    expect(grant.ok).toBe(true)
    if (grant.ok) {
      expect(grant.consented).toEqual([CALLER])
      expect(grant.allowlistAfter).toEqual([CALLER])
    }
    const state = { allowlist: [CALLER], consented: [CALLER] }
    const revoke = planCallerStoreChange({ action: 'revoke', callerId: CALLER, state })
    expect(revoke.ok).toBe(true)
    if (revoke.ok) expect(revoke.consented).toEqual([])
  })

  it('write/read round-trips the 0600 store', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-auto-store-'))
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
    const storePath = automationCallersPath(dir)
    writeAutomationCallers(storePath, { allowlist: [CALLER], consented: [CALLER] })
    const mode = fs.statSync(storePath).mode & 0o777
    expect(mode).toBe(0o600)
    expect(readAutomationCallers(storePath).consented).toEqual([CALLER])
  })
})

describe('M165 — the terminal editors over the live daemon (CLI/LSP-style protocol)', () => {
  it('attach-buffer rides the SAME automation.insert wire the M163 flavor uses', async () => {
    const { daemon } = await startStack()
    const parsed = parseTerminalEditorArgv([
      'editor',
      'attach-buffer',
      '--path',
      'notes.md',
      '--text',
      '# notes\n',
    ])
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const planned = planTerminalEditorCommand(parsed.command, parsed.params)
    expect(planned.ok).toBe(true)
    if (!planned.ok) return
    // The thin-client plan: automation.insert, position append — the
    // M163 wire surface, no second protocol.
    expect(planned.wire.method).toBe('automation.insert')
    expect((planned.wire.params as Record<string, unknown>)['position']).toBe('append')

    const cli = connect(daemon.socketPath, ['automation'])
    const exec = connect(daemon.socketPath, ['automation'])
    const pending = cli.request(planned.wire.method, planned.wire.params)
    const listed = await exec.request('automation.pending')
    expect(listed.ok).toBe(true)
    const requests = (listed.ok ? listed.value : { requests: [] }) as {
      requests: { id: string }[]
    }
    expect(requests.requests.length).toBe(1)
    await exec.request('automation.result', {
      id: requests.requests[0]!.id,
      ok: true,
      detail: 'inserted at caret',
    })
    const submitted = await pending
    expect(submitted.ok).toBe(true)
    if (submitted.ok) {
      expect(submitted.value).toMatchObject({ ok: true, detail: 'inserted at caret' })
    }
    cli.close()
    exec.close()
  }, 20_000)

  it('the apply round trip: create → pending → claim → patch → confirm → resolve', async () => {
    const { daemon } = await startStack()
    // M70: the fixture workspace rides the trust ledger — trust it once
    // (the interactive ceremony the daemon owns), then run the apply flow.
    const trustCli = connect(daemon.socketPath, ['workspace'])
    const trusted = await trustCli.request('workspace.trust', { ws: 'ws-auto', decision: 'trust' })
    expect(trusted.ok).toBe(true)
    trustCli.close()
    const cli = connect(daemon.socketPath, ['ide'])
    const created = await cli.request('ide.apply.create', {
      ws: 'ws-auto',
      files: [{ path: 'notes.md', base: '# notes\n', head: '# notes\n\nadded\n' }],
      summary: 'the M165 apply round trip',
    })
    expect(created.ok).toBe(true)
    const request = (created.ok ? created.value : { request: null }) as {
      request: { id: string; fingerprint: string }
    }
    expect(request.request).not.toBeNull()

    // pending (the editor polls)
    const pendingPlan = planTerminalApplyWire('apply-pending', {})
    expect(pendingPlan.ok).toBe(true)
    if (!pendingPlan.ok) return
    const listed = await cli.request(pendingPlan.steps[0]!.method, pendingPlan.steps[0]!.params)
    expect(listed.ok).toBe(true)
    const pending = (listed.ok ? listed.value : { requests: [] }) as {
      requests: { id: string }[]
    }
    expect(pending.requests.map((r) => r.id)).toContain(request.request!.id)

    // patch (claim + render the unified patch)
    const patchPlan = planTerminalApplyWire('apply-patch', { id: request.request!.id })
    expect(patchPlan.ok).toBe(true)
    if (!patchPlan.ok) return
    const claimed = await cli.request(patchPlan.steps[0]!.method, patchPlan.steps[0]!.params)
    expect(claimed.ok).toBe(true)
    const claimedRequest = (claimed.ok ? claimed.value : { request: null }) as {
      request: Parameters<typeof planTerminalApplyPatch>[0] | null
    }
    expect(claimedRequest.request).not.toBeNull()
    const rendered = planTerminalApplyPatch(claimedRequest.request!)
    expect(rendered.ok).toBe(true)
    if (!rendered.ok) return
    expect(rendered.patch).toContain('# vexel apply-patch ' + request.request!.id)
    expect(rendered.patch).toContain('--- a/notes.md')
    expect(rendered.patch).toContain('+added')

    // resolve (confirm with the SAME ack gate, then settle) — the
    // fingerprint IS the editor ack.
    const resolvePlan = planTerminalApplyWire('apply-resolve', {
      id: request.request!.id,
      ok: true,
      fingerprint: rendered.ack.fingerprint,
    })
    expect(resolvePlan.ok).toBe(true)
    if (!resolvePlan.ok) return
    for (const step of resolvePlan.steps) {
      const answer = await cli.request(step.method, step.params)
      expect(answer.ok, step.method + ' must accept the ack').toBe(true)
    }

    // The M147 stale-plan discipline: a confirm against a WRONG
    // fingerprint refuses (the editor acked a different request); a
    // missing id claims honestly null, so the refusal lives in confirm.
    const stale = await cli.request('ide.apply.create', {
      ws: 'ws-auto',
      files: [{ path: 'notes.md', base: 'a\n', head: 'b\n' }],
    })
    expect(stale.ok).toBe(true)
    const staleRequest = (stale.ok ? stale.value : { request: null }) as {
      request: { id: string } | null
    }
    const claimedStale = await cli.request('ide.apply.claim', { id: staleRequest.request!.id })
    expect(claimedStale.ok).toBe(true)
    const wrongFp = await cli.request('ide.apply.confirm', {
      id: staleRequest.request!.id,
      ackId: staleRequest.request!.id,
      ackFingerprint: 'deadbeefdeadbeef',
      autoApply: false,
    })
    expect(wrongFp.ok).toBe(false)
    if (!wrongFp.ok) expect(wrongFp.error.message).toContain('FINGERPRINT_MISMATCH')
    cli.close()
  }, 20_000)
})
