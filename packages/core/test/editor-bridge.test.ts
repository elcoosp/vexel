/**
 * M163 — VS Code extension: send selection and diagnostics, apply from
 * browser (pure half).
 *
 * milestones/M163.md scope, quoted verbatim:
 *   - "Extension with commands for attach selection/file/diagnostics/diff."
 *   - "Apply-from-browser through the companion with confirmation in editor."
 *   - "Workspace sync with Vexel workspaces and policies."
 *   - "Telemetry-free diagnostics."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Round trip editor → browser → editor works with confirmation." —
 *     planIdeApplyRequest → confirmIdeApply is the full cycle: the apply
 *     request the browser produces is answered by an editor-side ack that
 *     must carry the request id AND the request fingerprint before the
 *     write executes.
 *   - "No apply without editor-side acknowledgment (setting)." — the
 *     editor.autoApply setting is the ONLY bypass; with the setting off,
 *     a request confirmed with nothing, with a wrong id or with a wrong
 *     fingerprint refuses with the named reasons (ACK_REQUIRED /
 *     FINGERPRINT_MISMATCH / ACK_EXPIRED) and the write never happens.
 *   - "Works on VS Code and forks." — EDITOR_TARGETS carries the fork
 *     vocabulary (VSCodium, Cursor, Windsurf) over one shared
 *     extension-host contract; an unknown target refuses fail-closed.
 *
 * The risk mitigation ("thin client over the companion protocol") is
 * structural: planIdeAttach plans the four commands onto the EXISTING
 * M146 wire methods (automation.attach for files, automation.insert for
 * the composed selection/diagnostics/diff payload) — no second page
 * executor exists.
 */
import { describe, expect, it } from 'vitest'
import {
  EDITOR_BRIDGE_LIMITS,
  EDITOR_TARGETS,
  composeIdeAttachPayload,
  confirmIdeApply,
  ideAuditTarget,
  parseIdeCommandParams,
  planIdeApplyRequest,
  planIdeAttach,
  planWorkspaceSync,
  resolveEditorTarget,
  resolveIdeCommand,
  type IdeApplyRequest,
} from '../src/editor-bridge.ts'
import { estimateTokens } from '../src/tokens.ts'

const NOW = 1_700_000_000_000

describe('M163 the attach command vocabulary (scope: commands for attach selection/file/diagnostics/diff)', () => {
  it('exposes exactly the four attach commands', () => {
    expect(resolveIdeCommand('attach-selection')).toMatchObject({ ok: true })
    expect(resolveIdeCommand('attach-file')).toMatchObject({ ok: true })
    expect(resolveIdeCommand('attach-diagnostics')).toMatchObject({ ok: true })
    expect(resolveIdeCommand('attach-diff')).toMatchObject({ ok: true })
  })

  it('refuses unknown commands and send-shaped names', () => {
    expect(resolveIdeCommand('send-composer')).toMatchObject({ ok: false, reason: 'send-refused' })
    expect(resolveIdeCommand('')).toMatchObject({ ok: false, reason: 'unknown-command' })
    expect(resolveIdeCommand('attach-everything')).toMatchObject({
      ok: false,
      reason: 'unknown-command',
    })
  })
})

describe('M163 the editor targets (acceptance: works on VS Code and forks)', () => {
  it('carries vscode plus the fork vocabulary over one contract', () => {
    const ids = EDITOR_TARGETS.map((t) => t.id)
    expect(ids).toContain('vscode')
    expect(ids).toContain('vscodium')
    expect(ids).toContain('cursor')
    expect(ids).toContain('windsurf')
    for (const target of EDITOR_TARGETS) {
      expect(target.family).toBe('vscode')
      expect(target.extensionHostContract.length).toBeGreaterThan(0)
    }
  })

  it('resolves every declared target and refuses unknown ones', () => {
    for (const target of EDITOR_TARGETS) {
      expect(resolveEditorTarget(target.id)).toMatchObject({ ok: true })
    }
    expect(resolveEditorTarget('emacs')).toMatchObject({ ok: false, reason: 'unknown-editor' })
    expect(resolveEditorTarget('')).toMatchObject({ ok: false, reason: 'unknown-editor' })
  })
})

describe('M163 param parsing (fail-closed, one named reason per refusal)', () => {
  it('parses a selection with an ordered 0-based range and the selected text', () => {
    const parsed = parseIdeCommandParams('attach-selection', {
      path: 'src/index.ts',
      start: { line: 9, character: 0 },
      end: { line: 19, character: 4 },
      text: 'export function main() {}\n',
    })
    expect(parsed.ok).toBe(true)
  })

  it('refuses an inverted selection range', () => {
    const parsed = parseIdeCommandParams('attach-selection', {
      path: 'src/index.ts',
      start: { line: 19, character: 0 },
      end: { line: 9, character: 0 },
      text: 'x',
    })
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.reason).toContain('start must not be after end')
  })

  it('refuses traversal and absolute paths on every command', () => {
    for (const value of [
      {
        path: '../secrets.env',
        start: { line: 0, character: 0 },
        end: { line: 0, character: 1 },
        text: 'x',
      },
      {
        path: '/etc/passwd',
        start: { line: 0, character: 0 },
        end: { line: 0, character: 1 },
        text: 'x',
      },
    ]) {
      expect(parseIdeCommandParams('attach-selection', value).ok).toBe(false)
    }
    expect(parseIdeCommandParams('attach-file', { path: 'a/../../b' }).ok).toBe(false)
  })

  it('parses diagnostics with the severity vocabulary and caps', () => {
    const parsed = parseIdeCommandParams('attach-diagnostics', {
      diagnostics: [
        { severity: 'error', path: 'src/a.ts', line: 12, message: "Property 'x' does not exist" },
        {
          severity: 'warning',
          path: 'src/b.ts',
          line: 3,
          message: 'unused import',
          source: 'tslint',
        },
      ],
    })
    expect(parsed.ok).toBe(true)
  })

  it('refuses an unknown severity and an empty diagnostics list', () => {
    expect(
      parseIdeCommandParams('attach-diagnostics', {
        diagnostics: [{ severity: 'fatal', path: 'a.ts', line: 1, message: 'x' }],
      }).ok
    ).toBe(false)
    expect(parseIdeCommandParams('attach-diagnostics', { diagnostics: [] }).ok).toBe(false)
    expect(
      parseIdeCommandParams('attach-diagnostics', {
        diagnostics: [{ severity: 'error', path: 'a.ts', line: 1, message: 'm', foreign: 'field' }],
      }).ok
    ).toBe(false)
  })

  it('is telemetry-free: identity-shaped fields are refused by name (scope: telemetry-free diagnostics)', () => {
    for (const key of ['machineId', 'sessionId', 'installId', 'telemetry', 'analytics']) {
      const parsed = parseIdeCommandParams('attach-diagnostics', {
        diagnostics: [
          { severity: 'error', path: 'a.ts', line: 1, message: 'm', [key]: 'tracking-value' },
        ],
      })
      expect(parsed).toMatchObject({ ok: false, reason: 'telemetry-field-refused' })
    }
    const top = parseIdeCommandParams('attach-diagnostics', {
      diagnostics: [{ severity: 'error', path: 'a.ts', line: 1, message: 'm' }],
      machineId: 'abc',
    })
    expect(top).toMatchObject({ ok: false, reason: 'telemetry-field-refused' })
  })

  it('enforces the diagnostics caps (count, message length)', () => {
    const many = Array.from({ length: EDITOR_BRIDGE_LIMITS.maxDiagnostics + 1 }, (_, i) => ({
      severity: 'warning',
      path: 'a.ts',
      line: i,
      message: 'm',
    }))
    expect(parseIdeCommandParams('attach-diagnostics', { diagnostics: many }).ok).toBe(false)
    expect(
      parseIdeCommandParams('attach-diagnostics', {
        diagnostics: [{ severity: 'error', path: 'a.ts', line: 1, message: 'x'.repeat(501) }],
      }).ok
    ).toBe(false)
  })

  it('parses a diff with the M46-shaped mode and ref grammar', () => {
    expect(parseIdeCommandParams('attach-diff', { path: 'src/a.ts', mode: 'unstaged' }).ok).toBe(
      true
    )
    expect(parseIdeCommandParams('attach-diff', { path: 'src/a.ts', mode: 'staged' }).ok).toBe(true)
    expect(
      parseIdeCommandParams('attach-diff', { path: 'src/a.ts', mode: 'range', ref: 'v1.2.0' }).ok
    ).toBe(true)
    expect(parseIdeCommandParams('attach-diff', { path: 'src/a.ts', mode: 'range' }).ok).toBe(false)
    expect(
      parseIdeCommandParams('attach-diff', {
        path: 'src/a.ts',
        mode: 'unstaged',
        ref: '--upload-pack',
      }).ok
    ).toBe(false)
    expect(parseIdeCommandParams('attach-diff', { path: 'src/a.ts', mode: 'banana' }).ok).toBe(
      false
    )
  })
})

describe('M163 payload composition + the thin-client wire plan', () => {
  it('composes a selection payload over the M1 fence with the token estimate', () => {
    const composed = composeIdeAttachPayload('attach-selection', {
      path: 'src/index.ts',
      start: { line: 9, character: 0 },
      end: { line: 10, character: 0 },
      text: 'export function main() {}',
    })
    expect(composed.ok).toBe(true)
    if (composed.ok) {
      expect(composed.text).toContain('src/index.ts')
      expect(composed.text).toContain('L10-L11')
      expect(composed.text).toContain('```')
      expect(composed.tokenEstimate).toBe(estimateTokens(composed.text))
    }
  })

  it('composes a diagnostics payload that names path, line, severity and message', () => {
    const composed = composeIdeAttachPayload('attach-diagnostics', {
      diagnostics: [
        { severity: 'error', path: 'src/a.ts', line: 12, message: "Property 'x' does not exist" },
      ],
    })
    expect(composed.ok).toBe(true)
    if (composed.ok) {
      expect(composed.text).toContain('src/a.ts')
      expect(composed.text).toContain('L13')
      expect(composed.text).toContain('error')
      expect(composed.text).toContain("Property 'x' does not exist")
    }
  })

  it('composes a diff payload naming the mode and ref provenance', () => {
    const composed = composeIdeAttachPayload('attach-diff', {
      path: 'src/a.ts',
      mode: 'staged',
    })
    expect(composed.ok).toBe(true)
    if (composed.ok) {
      expect(composed.text).toContain('src/a.ts')
      expect(composed.text).toContain('staged')
    }
  })

  it('plans attach-file onto the existing automation.attach wire method', () => {
    const plan = planIdeAttach('attach-file', { path: 'logs/run.txt', note: 'the failed run' })
    expect(plan.ok).toBe(true)
    if (plan.ok) {
      expect(plan.wire.method).toBe('automation.attach')
      expect(plan.wire.params).toMatchObject({ paths: ['logs/run.txt'], note: 'the failed run' })
    }
  })

  it('plans selection/diagnostics/diff payloads onto automation.insert — never send', () => {
    for (const command of ['attach-selection', 'attach-diagnostics', 'attach-diff'] as const) {
      const value =
        command === 'attach-selection'
          ? {
              path: 'a.ts',
              start: { line: 0, character: 0 },
              end: { line: 1, character: 0 },
              text: 'hi',
            }
          : command === 'attach-diagnostics'
            ? { diagnostics: [{ severity: 'error', path: 'a.ts', line: 1, message: 'm' }] }
            : { path: 'a.ts', mode: 'unstaged' }
      const plan = planIdeAttach(command, value)
      expect(plan.ok).toBe(true)
      if (plan.ok) {
        expect(plan.wire.method).toBe('automation.insert')
        const text = plan.wire.params['text']
        expect(typeof text).toBe('string')
        expect((text as string).length).toBeGreaterThan(0)
      }
    }
  })

  it('refuses to compose an over-cap selection payload', () => {
    const composed = composeIdeAttachPayload('attach-selection', {
      path: 'a.ts',
      start: { line: 0, character: 0 },
      end: { line: 1, character: 0 },
      text: 'x'.repeat(EDITOR_BRIDGE_LIMITS.maxSelectionChars + 1),
    })
    expect(composed.ok).toBe(false)
  })
})

describe('M163 apply round trip (acceptance: round trip editor → browser → editor works with confirmation)', () => {
  const input = {
    workspaceRoot: '/work/demo',
    workspaceTrusted: true,
    files: [
      { path: 'src/a.ts', base: 'const a = 1\n', head: 'const a = 2\n' },
      { path: 'src/b.ts', base: '', head: 'new file\n' },
    ],
    summary: 'the fix from the chat',
  }

  it('plans a fingerprinted apply request with a TTL', () => {
    const planned = planIdeApplyRequest(input, NOW)
    expect(planned.ok).toBe(true)
    if (planned.ok) {
      expect(planned.request.id.startsWith('ide-apply-')).toBe(true)
      expect(planned.request.fingerprint).toMatch(/^[0-9a-f]{16}$/)
      expect(planned.request.expiresAt).toBe(NOW + EDITOR_BRIDGE_LIMITS.applyAckTtlMs)
      const again = planIdeApplyRequest(input, NOW)
      if (again.ok) expect(again.request.fingerprint).toBe(planned.request.fingerprint)
    }
  })

  it('confirms with id + fingerprint — the full round trip', () => {
    const planned = planIdeApplyRequest(input, NOW)
    if (!planned.ok) throw new Error('planning failed')
    const confirmed = confirmIdeApply({
      request: planned.request,
      ackId: planned.request.id,
      ackFingerprint: planned.request.fingerprint,
      autoApply: false,
      now: NOW + 1_000,
    })
    expect(confirmed).toMatchObject({ ok: true, ack: 'editor-confirm' })
  })

  it('refuses with nothing — "No apply without editor-side acknowledgment (setting)"', () => {
    const planned = planIdeApplyRequest(input, NOW)
    if (!planned.ok) throw new Error('planning failed')
    const confirmed = confirmIdeApply({
      request: planned.request,
      autoApply: false,
      now: NOW + 1_000,
    })
    expect(confirmed).toMatchObject({ ok: false, reason: 'ACK_REQUIRED' })
  })

  it('refuses a swapped or stale plan with FINGERPRINT_MISMATCH', () => {
    const planned = planIdeApplyRequest(input, NOW)
    if (!planned.ok) throw new Error('planning failed')
    const swapped = confirmIdeApply({
      request: planned.request,
      ackId: planned.request.id,
      ackFingerprint: 'deadbeefdeadbeef',
      autoApply: false,
      now: NOW + 1_000,
    })
    expect(swapped).toMatchObject({ ok: false, reason: 'FINGERPRINT_MISMATCH' })
    const other = planIdeApplyRequest({ ...input, files: [input.files[0]!] }, NOW)
    if (!other.ok) throw new Error('planning failed')
    const stale = confirmIdeApply({
      request: other.request,
      ackId: other.request.id,
      ackFingerprint: other.request.fingerprint,
      autoApply: false,
      now: NOW + EDITOR_BRIDGE_LIMITS.applyAckTtlMs + 1,
    })
    expect(stale).toMatchObject({ ok: false, reason: 'ACK_EXPIRED' })
  })

  it('the editor.autoApply setting is the only bypass — and it is honest about it', () => {
    const planned = planIdeApplyRequest(input, NOW)
    if (!planned.ok) throw new Error('planning failed')
    const auto = confirmIdeApply({
      request: planned.request,
      autoApply: true,
      now: NOW + 1_000,
    })
    expect(auto).toMatchObject({ ok: true, ack: 'auto-apply-setting' })
  })

  it('refuses hostile apply inputs (traversal, over-cap byte size, empty list)', () => {
    expect(planIdeApplyRequest({ ...input, files: [] }, NOW).ok).toBe(false)
    expect(
      planIdeApplyRequest({ ...input, files: [{ path: '../escape.ts', base: '', head: 'x' }] }, NOW)
        .ok
    ).toBe(false)
    expect(
      planIdeApplyRequest(
        {
          ...input,
          files: [
            { path: 'big.bin', base: '', head: 'x'.repeat(EDITOR_BRIDGE_LIMITS.maxApplyBytes + 1) },
          ],
        },
        NOW
      ).ok
    ).toBe(false)
  })

  it('refuses an apply request over the file cap', () => {
    const files = Array.from({ length: EDITOR_BRIDGE_LIMITS.maxApplyFiles + 1 }, (_, i) => ({
      path: 'f' + String(i) + '.ts',
      base: '',
      head: 'x',
    }))
    expect(planIdeApplyRequest({ ...input, files }, NOW).ok).toBe(false)
  })
})

describe('M163 workspace sync (scope: workspace sync with Vexel workspaces and policies)', () => {
  const workspaces = [
    { root: '/work/demo', trusted: true },
    { root: '/work/locked', trusted: false },
  ]

  it('connects matching folders and suggests registering the rest', () => {
    const plan = planWorkspaceSync({
      editorFolders: ['/work/demo', '/work/other'],
      workspaces,
    })
    expect(plan.ok).toBe(true)
    if (plan.ok) {
      expect(plan.plan.connected).toHaveLength(1)
      expect(plan.plan.connected[0]).toMatchObject({
        folder: '/work/demo',
        workspace: '/work/demo',
        trusted: true,
      })
      expect(plan.plan.toRegister).toEqual(['/work/other'])
      expect(plan.plan.untrusted).toEqual([])
    }
  })

  it('flags folders that landed on an untrusted workspace', () => {
    const plan = planWorkspaceSync({
      editorFolders: ['/work/locked'],
      workspaces,
    })
    expect(plan.ok).toBe(true)
    if (plan.ok) {
      expect(plan.plan.untrusted).toEqual(['/work/locked'])
      expect(plan.plan.connected).toHaveLength(0)
    }
  })

  it('an untrusted workspace never reaches the apply planner', () => {
    const planned = planIdeApplyRequest(
      {
        workspaceRoot: '/work/locked',
        workspaceTrusted: false,
        files: [{ path: 'a.ts', base: '', head: 'x' }],
      },
      NOW
    )
    expect(planned).toMatchObject({ ok: false, reason: 'untrusted-workspace' })
  })
})

describe('M163 audit targets (the M75 table discipline)', () => {
  it('names the IDE attach and apply targets', () => {
    expect(ideAuditTarget('ide.attach', { command: 'attach-diagnostics' })).toBe(
      'ide-attach:diagnostics'
    )
    expect(ideAuditTarget('ide.attach', { command: 'attach-selection' })).toBe(
      'ide-attach:selection'
    )
    const planned = planIdeApplyRequest(
      {
        workspaceRoot: '/work/demo',
        workspaceTrusted: true,
        files: [{ path: 'a.ts', base: '', head: 'x' }],
      },
      NOW
    )
    if (!planned.ok) throw new Error('planning failed')
    const request = planned.request as IdeApplyRequest
    expect(ideAuditTarget('ide.apply.confirm', { id: request.id })).toBe('ide-apply:' + request.id)
    expect(ideAuditTarget('fs.write', {})).toBeNull()
  })
})
