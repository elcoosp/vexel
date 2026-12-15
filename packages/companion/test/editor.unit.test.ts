/**
 * M163 (milestones/M163.md) — the editor-bridge service host seam.
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Round trip editor → browser → editor works with confirmation." →
 *     createApply → pendingApply → claimApply → confirmApply (id +
 *     fingerprint) → resolveApply is the full cycle over the service.
 *   - "No apply without editor-side acknowledgment (setting)." →
 *     confirmApply without the ack (and without the autoApply setting)
     answers E_DENIED naming ACK_REQUIRED; a wrong fingerprint answers
 *     FINGERPRINT_MISMATCH.
 * Scope pinned here:
 *   - "commands for attach selection/file/diagnostics/diff" → ide.attach
 *     plans onto the M146 automation queue (the automation service sees
 *     an automation.attach / automation.insert request — one executor).
 *   - The dispatch capability gate: ide.* requires the negotiated `ide`
 *     capability (a session without it answers the typed CAPABILITY
 *     error).
 */
import { describe, expect, it } from 'vitest'
import {
  createAutomationService,
  type AutomationPendingRequest,
} from '../src/services/automation.ts'
import { createEditorService } from '../src/services/editor.ts'
import { createServiceHost } from '../src/services/index.ts'
import { createTrustStore } from '../src/trust.ts'
import { BridgeError } from '@vexel/bridge/src/v2/errors.ts'
import { makeWorkspace } from './helpers.ts'

const NOW = 1_700_000_000_000

function selectionParams(): Record<string, unknown> {
  return {
    path: 'src/index.ts',
    start: { line: 0, character: 0 },
    end: { line: 4, character: 0 },
    text: 'export function main() {}',
  }
}

describe('M163 — the editor service apply round trip', () => {
  it('runs create → pending → claim → confirm → resolve with confirmation', () => {
    const automation = createAutomationService({})
    const editor = createEditorService(automation)
    const request = editor.createApply({
      workspaceRoot: '/work/demo',
      workspaceTrusted: true,
      files: [{ path: 'src/a.ts', base: 'const a = 1\n', head: 'const a = 2\n' }],
      now: NOW,
    })
    expect(editor.pendingApply(NOW)).toHaveLength(1)
    const claimed = editor.claimApply({ now: NOW + 1_000 })
    expect(claimed).not.toBeNull()
    expect(editor.pendingApply(NOW + 1_000)).toHaveLength(0)
    const confirmed = editor.confirmApply({
      id: request.id,
      ackId: request.id,
      ackFingerprint: request.fingerprint,
      autoApply: false,
      now: NOW + 2_000,
    })
    expect(confirmed.ack).toBe('editor-confirm')
    expect(editor.resolveApply({ id: request.id, outcome: { ok: true } })).toBe(true)
    expect(editor.applyCount()).toBe(1)
  })

  it('refuses the confirm without an ack — "No apply without editor-side acknowledgment"', () => {
    const automation = createAutomationService({})
    const editor = createEditorService(automation)
    const request = editor.createApply({
      workspaceRoot: '/work/demo',
      workspaceTrusted: true,
      files: [{ path: 'src/a.ts', base: '', head: 'x' }],
      now: NOW,
    })
    expect(() =>
      editor.confirmApply({ id: request.id, autoApply: false, now: NOW + 1_000 })
    ).toThrowError(/ACK_REQUIRED/)
    expect(() =>
      editor.confirmApply({
        id: request.id,
        ackId: request.id,
        ackFingerprint: 'wrong-wrong-wrong',
        autoApply: false,
        now: NOW + 1_000,
      })
    ).toThrowError(/FINGERPRINT_MISMATCH/)
  })

  it('the editor.autoApply setting is the only bypass, and expiry drops requests', () => {
    const automation = createAutomationService({})
    const editor = createEditorService(automation)
    const request = editor.createApply({
      workspaceRoot: '/work/demo',
      workspaceTrusted: true,
      files: [{ path: 'src/a.ts', base: '', head: 'x' }],
      now: NOW,
    })
    const auto = editor.confirmApply({ id: request.id, autoApply: true, now: NOW + 1_000 })
    expect(auto.ack).toBe('auto-apply-setting')
    const stale = editor.createApply({
      workspaceRoot: '/work/demo',
      workspaceTrusted: true,
      files: [{ path: 'src/b.ts', base: '', head: 'y' }],
      now: NOW,
    })
    expect(editor.pendingApply(NOW + 1_000_000)).toHaveLength(0)
    expect(editor.claimApply({ now: NOW + 1_000_000 })).toBeNull()
    // The sweep removed the expired request — it no longer exists to
    // confirm (the honest state, never a fake success).
    expect(() =>
      editor.confirmApply({ id: stale.id, autoApply: true, now: NOW + 1_000_000 })
    ).toThrowError(/unknown editor apply request/)
  })

  it('an untrusted workspace refuses before anything is validated', () => {
    const automation = createAutomationService({})
    const editor = createEditorService(automation)
    expect(() =>
      editor.createApply({
        workspaceRoot: '/work/locked',
        workspaceTrusted: false,
        files: [{ path: 'src/a.ts', base: '', head: 'x' }],
        now: NOW,
      })
    ).toThrowError(/untrusted-workspace/)
  })
})

describe('M163 — ide.attach rides the automation queue (the thin client)', () => {
  it('queues a file attach as automation.attach on the shared service', async () => {
    const automation = createAutomationService({})
    const editor = createEditorService(automation)
    const submit = editor.attach({
      command: 'attach-file',
      params: { path: 'logs/run.txt', note: 'the failed run' },
      actor: 'ide-vscode',
      now: NOW,
    })
    const pending: AutomationPendingRequest[] = automation.pending(NOW)
    expect(pending).toHaveLength(1)
    expect(pending[0]!.method).toBe('automation.attach')
    expect(pending[0]!.params).toMatchObject({ paths: ['logs/run.txt'] })
    // The executor claims and answers — the submitter's deferred settles.
    automation.claim({ id: pending[0]!.id, now: NOW })
    automation.resolve({ id: pending[0]!.id, outcome: { ok: true, detail: 'attached' }, now: NOW })
    const outcome = await submit
    expect(outcome).toMatchObject({ ok: true })
  })

  it('queues a selection attach as automation.insert with the composed payload', async () => {
    const automation = createAutomationService({})
    const editor = createEditorService(automation)
    editor.attach({
      command: 'attach-selection',
      params: selectionParams(),
      actor: 'ide-vscode',
      now: NOW,
    })
    const pending = automation.pending(NOW)
    expect(pending).toHaveLength(1)
    expect(pending[0]!.method).toBe('automation.insert')
    const text = pending[0]!.params['text']
    expect(typeof text).toBe('string')
    expect(text as string).toContain('### Selection — src/index.ts')
  })

  it('refuses an over-cap or hostile command before the queue is touched', async () => {
    const automation = createAutomationService({})
    const editor = createEditorService(automation)
    await expect(
      editor.attach({ command: 'send-composer', params: {}, actor: 'ide-vscode', now: NOW })
    ).rejects.toThrowError(/send-refused|unknown/)
    await expect(
      editor.attach({
        command: 'attach-selection',
        params: {
          path: '../escape.ts',
          start: { line: 0, character: 0 },
          end: { line: 0, character: 1 },
          text: 'x',
        },
        actor: 'ide-vscode',
        now: NOW,
      })
    ).rejects.toThrowError(/workspace-relative/)
    expect(automation.pendingCount()).toBe(0)
  })
})

describe('M164 — the session target rides the same wire (one protocol, two flavors)', () => {
  it('accepts a JetBrains target and an unknown target refuses', async () => {
    const automation = createAutomationService({})
    const editor = createEditorService(automation)
    const submit = editor.attach({
      command: 'attach-selection',
      params: selectionParams(),
      target: 'pycharm',
      actor: 'ide-jetbrains',
      now: NOW,
    })
    const pending = automation.pending(NOW)
    expect(pending).toHaveLength(1)
    automation.claim({ id: pending[0]!.id, now: NOW })
    automation.resolve({ id: pending[0]!.id, outcome: { ok: true }, now: NOW })
    expect(await submit).toMatchObject({ ok: true })

    await expect(
      editor.attach({
        command: 'attach-selection',
        params: selectionParams(),
        // M165 landed the terminal family, so emacs is a known target
        // now — an id from NO family still refuses.
        target: 'textpad',
        actor: 'ide-unknown',
        now: NOW,
      })
    ).rejects.toThrowError(/unknown-editor/)
    expect(automation.pendingCount()).toBe(0)
  })

  it('the wire handler passes the target field through', async () => {
    const ws = makeWorkspace()
    const automation = createAutomationService({})
    const host = createServiceHost({
      workspaces: [ws.record],
      automation,
      editor: createEditorService(automation),
    })
    await expect(
      host.dispatch({
        method: 'ide.attach',
        params: { command: 'attach-selection', params: selectionParams(), target: 'not-an-editor' },
        caps: ['ide'],
        signal: new AbortController().signal,
      })
    ).rejects.toThrowError(/unknown-editor/)
    const submit = host.dispatch({
      method: 'ide.attach',
      params: { command: 'attach-selection', params: selectionParams(), target: 'webstorm' },
      caps: ['ide'],
      signal: new AbortController().signal,
    })
    const pending = automation.pending(Date.now())
    expect(pending).toHaveLength(1)
    automation.claim({ id: pending[0]!.id, now: Date.now() })
    automation.resolve({ id: pending[0]!.id, outcome: { ok: true }, now: NOW })
    await expect(submit).resolves.toMatchObject({ ok: true })
  })
})

describe('M163 — the wire surface (dispatch capability gate + honest degradation)', () => {
  it('ide.* requires the negotiated ide capability', async () => {
    const ws = makeWorkspace()
    const automation = createAutomationService({})
    const host = createServiceHost({
      workspaces: [ws.record],
      automation,
      editor: createEditorService(automation),
    })
    await expect(
      host.dispatch({
        method: 'ide.apply.pending',
        params: {},
        caps: ['fs.read'],
        signal: new AbortController().signal,
      })
    ).rejects.toThrowError(/requires the ide capability/)
    await expect(
      host.dispatch({
        method: 'ide.apply.pending',
        params: {},
        caps: ['fs.read', 'ide'],
        signal: new AbortController().signal,
      })
    ).resolves.toMatchObject({ requests: [] })
    expect(host.capabilityFor('ide.attach')).toBe('ide')
  })

  it('without the service the surface answers the honest degradation', async () => {
    const ws = makeWorkspace()
    const host = createServiceHost({ workspaces: [ws.record] })
    await expect(
      host.dispatch({
        method: 'ide.attach',
        params: { command: 'attach-file', params: { path: 'a.ts' } },
        caps: ['ide'],
        signal: new AbortController().signal,
      })
    ).rejects.toThrowError()
  })

  it('ide.workspaces maps folders over the daemon registry, never client rows', async () => {
    const ws = makeWorkspace()
    const automation = createAutomationService({})
    const trust = createTrustStore(null)
    trust.set(ws.record.id, 'trusted')
    const host = createServiceHost({
      workspaces: [ws.record],
      trust: trust,
      automation,
      editor: createEditorService(automation),
    })
    const answer = (await host.dispatch({
      method: 'ide.workspaces',
      params: { editorFolders: [ws.root, '/elsewhere'] },
      caps: ['ide'],
      signal: new AbortController().signal,
    })) as { plan: { connected: unknown[]; toRegister: string[] } }
    expect(answer.plan.connected).toHaveLength(1)
    expect(answer.plan.toRegister).toEqual(['/elsewhere'])
  })

  it('BridgeError codes stay stable on the ide surface', () => {
    const automation = createAutomationService({})
    const editor = createEditorService(automation)
    editor.createApply({
      workspaceRoot: '/work/demo',
      workspaceTrusted: true,
      files: [{ path: 'src/a.ts', base: '', head: 'x' }],
      now: NOW,
    })
    try {
      editor.confirmApply({ id: 'ide-apply-999', autoApply: false, now: NOW })
      expect.unreachable('confirm of an unknown request must throw')
    } catch (err) {
      expect(err).toBeInstanceOf(BridgeError)
      expect((err as BridgeError).code).toBe('E_NOT_FOUND')
    }
  })
})
